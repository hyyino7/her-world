"""Pet scope/decision adapter over the one Mnemosyne service and its SQLite Bank.

No independent source-version, tombstone, retriever or extraction store lives here.
The native consumer must use this port rather than the privileged upstream API.
"""
from __future__ import annotations

import base64
import binascii
import json
import hashlib
import re
from datetime import date, datetime, timezone
from itertools import chain, repeat, zip_longest
from pathlib import Path
from types import EllipsisType
from typing import Any

from cognitive_memory.core.service import ConflictError, NotFoundError
from cognitive_memory.domain.models import ContextBuildIn, Memory, MemoryProposeIn, MemoryUpdateIn, MemoryType, ObservationIn, SearchQuery
from cognitive_memory.domain.spatiotemporal import is_temporally_expired
from cognitive_memory.retrieval.pipeline import run_retrieve
from cognitive_memory.evidence.derivation import DerivationStore
from cognitive_memory.evidence.source_contract import content_hash_of
from cognitive_memory.governance.workspace import grant_workspace_read


COMPANION_SUMMARY_TEMPLATE = "companion-1"
LEGACY_SUMMARY_NOTE = "（旧格式记录，其中的「用户」「the user」「他」都指主人，我回想时按第一人称、称主人。）"
VOCABULARY = json.loads(Path(__file__).with_name("kinds.json").read_text(encoding="utf-8"))
EPISODE, FACT, PERSON, PROMISE = VOCABULARY["kinds"].values()
DIRECT, REPORTED, QUESTION, INFERENCE = VOCABULARY["modes"]
COMPANION = "companion"
CANNOT_EDIT = "这条不是我写的人物卡、约定、情节或我自己的推断，我不能改；主人说过的事只有主人能改。"
VERSION_CHANGED = "这条记忆在你读过之后已经变了，请先读最新版本再改。"
UNAVAILABLE_QUOTE = "第 {n} 条引文所在的原话已经撤回或不能用作记忆依据，这条不能记。"
MISSING_QUOTE = "第 {n} 条引文在原话里找不到，请用 pet_memory_browse 重新核对后再记。"
AMBIGUOUS_QUOTE = "第 {n} 条引文在好几句原话里都出现过，请用 pet_memory_browse 找到你指的那一句，填上它的引用号再记。"

RECORD_LIMIT = 2 * 1024 * 1024
RECORD_SOURCES = frozenset(("migrated", "review", "owner", "console", "restore", "reupgrade"))
RECORD_TABLES = (
    """CREATE TABLE IF NOT EXISTS pet_record (
        workspace_id TEXT NOT NULL, record TEXT NOT NULL, key TEXT NOT NULL,
        version INTEGER NOT NULL, content BLOB NOT NULL, sha256 TEXT NOT NULL,
        nonempty INTEGER NOT NULL, request_id TEXT NOT NULL, source TEXT NOT NULL,
        written_at TEXT NOT NULL, PRIMARY KEY (workspace_id, record, key))""",
    """CREATE TABLE IF NOT EXISTS pet_record_version (
        workspace_id TEXT NOT NULL, record TEXT NOT NULL, key TEXT NOT NULL,
        version INTEGER NOT NULL, content BLOB NOT NULL, sha256 TEXT NOT NULL,
        nonempty INTEGER NOT NULL, request_id TEXT NOT NULL, source TEXT NOT NULL,
        written_at TEXT NOT NULL, PRIMARY KEY (workspace_id, record, key, version))""",
    """CREATE TABLE IF NOT EXISTS pet_record_request (
        workspace_id TEXT NOT NULL, request_id TEXT NOT NULL, input_digest TEXT NOT NULL,
        result TEXT NOT NULL, PRIMARY KEY (workspace_id, request_id))""",
    """CREATE TABLE IF NOT EXISTS pet_record_export (
        workspace_id TEXT NOT NULL, path TEXT NOT NULL, record TEXT NOT NULL, key TEXT NOT NULL,
        confirmed_version INTEGER, confirmed_sha256 TEXT, target_version INTEGER, target_sha256 TEXT,
        PRIMARY KEY (workspace_id, path))""",
    """CREATE TABLE IF NOT EXISTS pet_record_migration (
        workspace_id TEXT PRIMARY KEY NOT NULL, phase TEXT NOT NULL, manifest TEXT NOT NULL)""",
    """CREATE TABLE IF NOT EXISTS pet_record_notice (
        workspace_id TEXT NOT NULL, event_id TEXT NOT NULL, notice TEXT NOT NULL,
        acknowledged INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (workspace_id, event_id))""",
    """CREATE TABLE IF NOT EXISTS pet_record_draft (
        workspace_id TEXT NOT NULL, event_id TEXT NOT NULL, path TEXT NOT NULL,
        content BLOB NOT NULL, PRIMARY KEY (workspace_id, event_id))""",
)
WITHDRAWAL_TABLE = """CREATE TABLE IF NOT EXISTS pet_withdrawal_op (
    op_id TEXT PRIMARY KEY NOT NULL, scope_json TEXT NOT NULL, memory_id TEXT NOT NULL,
    expected_version INTEGER NOT NULL, result_json TEXT NOT NULL)"""
RECORD_METADATA = "record, key, version, sha256, nonempty, request_id, source, written_at"
MIGRATION_PHASES = ("copied", "imported", "exported", "switched")


def record_path(record: str, key: str) -> str:
    if record == "self" and key == "self":
        return "self.md"
    if record in ("diary", "self-snapshot") and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", key):
        date.fromisoformat(key)
        return f"{'diary' if record == 'diary' else 'self.history'}/{key}.md"
    raise ValueError("invalid companion record key")


def record_bytes(encoded: str) -> bytes:
    if len(encoded) > 4 * ((RECORD_LIMIT + 2) // 3):
        raise ValueError("record exceeds 2 MiB")
    try:
        content = base64.b64decode(encoded, validate=True)
    except binascii.Error as exc:
        raise ValueError("invalid record bytes") from exc
    if len(content) > RECORD_LIMIT:
        raise ValueError("record exceeds 2 MiB")
    return content


def record_text(content: bytes) -> tuple[str | None, str | None]:
    try:
        return content.decode("utf-8-sig"), None
    except UnicodeDecodeError:
        return None, "这一份不是有效的文字，只能按原样导出。"


def record_wire(row, *, full=False) -> dict | None:
    if row is None:
        return None
    entry = dict(row)
    entry["nonempty"] = bool(entry["nonempty"])
    if full:
        content = entry.pop("content")
        text, error = record_text(content)
        entry.update(bytes=base64.b64encode(content).decode("ascii"), text=text, size=len(content))
        if error:
            entry["text_error"] = error
    return entry


def quote_reference(source_id: str) -> str:
    # Same digest as Core's digest(sourceId), omitting its algorithm prefix.
    return hashlib.sha256(json.dumps(source_id, ensure_ascii=False).encode()).hexdigest()


def is_legacy_summary(metadata: dict) -> bool:
    return metadata.get("pet_summary") is True and metadata.get("template") != COMPANION_SUMMARY_TEMPLATE


class MemoryPort:
    def __init__(self, service, *, companion_id: str, scope_id: str, workspace_id: str, clock=None):
        if not all((companion_id, scope_id, workspace_id)):
            raise ValueError("explicit Memory scope required")
        self.service = service
        self.clock = clock
        self._wire_scope = dict(companionId=companion_id, scopeId=scope_id, bankId=workspace_id)
        # Keep the persisted metadata and evidence keys readable by 0.5.0.
        self.scope = dict(companionId=companion_id, scopeId=scope_id, workspaceId=workspace_id)
        self.derivations = DerivationStore(service.db)
        grant_workspace_read(service.db, workspace_id)
        self.record_workspace = workspace_id
        with service.db.transaction() as conn:
            for ddl in RECORD_TABLES:
                conn.execute(ddl)
            conn.execute(WITHDRAWAL_TABLE)
        # Reuse the provider's existing transactional write-guard seam for both
        # immediate and background consolidation. No second processor/queue.
        service._pet_context_guard = self.context_write_guard
        if not getattr(service, "_pet_context_guard_installed", False):
            original = service.propose_memory
            def guarded(body, *, write_guard=None):
                def check_write():
                    if write_guard:
                        write_guard()
                    service._pet_context_guard(body)
                return original(body, write_guard=check_write)
            service.propose_memory = guarded
            service._pet_context_guard_installed = True
        # Existing admitted user observations predate user-dialogue projection.
        # Repair only those records in this exact provider scope, never native
        # raw logs or withdrawn sources. The original consolidation key and
        # memory update/version operations retain one authority and identity.
        with service.db.exclusive() as conn:
            previous = conn.execute("SELECT id, source_kind, metadata_json FROM observations WHERE source_kind IN ('user_statement','system')").fetchall()
        for row in previous:
            if json.loads(row["metadata_json"]).get("pet_scope") != self.scope:
                continue
            try:
                if row["source_kind"] == "user_statement":
                    self.consolidate_context(row["id"])
                else:
                    self.repair_interaction(row["id"])
            except ConflictError:
                # Rejected/withdrawn source stays withheld, not reconstructed.
                continue

    def record_write(self, scope: dict, *, record: str, key: str, bytes: str, request_id: str,
                     source: str, expected_version: str | None = None,
                     open_days: list[str] = (), missing_days: list[str] = ()) -> dict:
        self.authorize(scope)
        path = record_path(record, key)
        if source not in RECORD_SOURCES or not isinstance(request_id, str) or not request_id:
            raise ValueError("invalid record request")
        if expected_version is not None and (not isinstance(expected_version, str) or len(expected_version) > 256):
            raise ValueError("invalid record version")
        content = record_bytes(bytes)
        sha256 = hashlib.sha256(content).hexdigest()
        payload = [record, key, sha256, source, expected_version, sorted(set(open_days)), sorted(set(missing_days))]
        digest = hashlib.sha256(json.dumps(payload, separators=(",", ":")).encode()).hexdigest()
        identity = (self.record_workspace, record, key)
        request = (self.record_workspace, request_id)
        with self.service.db.transaction() as conn:
            previous = conn.execute("SELECT input_digest, result FROM pet_record_request WHERE workspace_id=? AND request_id=?", request).fetchone()
            if previous:
                if previous["input_digest"] != digest:
                    raise ConflictError("record replay payload changed")
                result = json.loads(previous["result"])
            else:
                current = conn.execute("SELECT version FROM pet_record WHERE workspace_id=? AND record=? AND key=?", identity).fetchone()
                version = current["version"] if current else 0
                status = self.record_write_status(record, key, source, version, expected_version, open_days, missing_days)
                if status == "existing" and record == "self-snapshot" and source == "reupgrade":
                    migration = conn.execute("SELECT phase FROM pet_record_migration WHERE workspace_id=?",
                                             (self.record_workspace,)).fetchone()
                    # The files remain authoritative until the initial migration has exported them.
                    if migration and migration["phase"] == "imported":
                        status = "written" if expected_version == str(version) else "stale"
                if status == "written":
                    version += 1
                    text, _ = record_text(content)
                    now = (self.clock() if self.clock else datetime.now(timezone.utc)).isoformat()
                    values = (*identity, version, content, sha256, bool(text and text.strip()), request_id, source, now)
                    conn.execute("INSERT INTO pet_record_version VALUES (?,?,?,?,?,?,?,?,?,?)", values)
                    conn.execute("""INSERT INTO pet_record VALUES (?,?,?,?,?,?,?,?,?,?)
                        ON CONFLICT(workspace_id,record,key) DO UPDATE SET version=excluded.version,
                        content=excluded.content,sha256=excluded.sha256,nonempty=excluded.nonempty,
                        request_id=excluded.request_id,source=excluded.source,written_at=excluded.written_at""", values)
                    conn.execute("""INSERT INTO pet_record_export VALUES (?,?,?,?,NULL,NULL,?,?)
                        ON CONFLICT(workspace_id,path) DO UPDATE SET target_version=excluded.target_version,
                        target_sha256=excluded.target_sha256""", (self.record_workspace, path, record, key, version, sha256))
                result = {"status": status, "version": str(version)}
                conn.execute("INSERT INTO pet_record_request VALUES (?,?,?,?)", (*request, digest, json.dumps(result)))
            # Immutable versions also preserve the exact response to a replayed conflict.
            row = conn.execute("SELECT * FROM pet_record_version WHERE workspace_id=? AND record=? AND key=? AND version=?",
                               (*identity, result["version"])).fetchone()
            entry = record_wire(row, full=True)
            if entry:
                del entry["workspace_id"]
            return {**result, "entry": entry}

    @staticmethod
    def record_write_status(record, key, source, version, expected, open_days, missing_days):
        if record == "self-snapshot":
            return "existing" if version else "written"
        if record == "diary":
            if source not in ("migrated", "reupgrade") and key not in open_days:
                return "written" if key in missing_days and version == 0 else "closed"
            if expected is None and version:
                return "expected-version"
        return "written" if str(version) == ("0" if record == "diary" and expected is None else expected) else "stale"

    def record_read(self, scope: dict, *, record: str, key: str, version: int | None = None) -> dict | None:
        self.authorize(scope)
        record_path(record, key)
        args = (self.record_workspace, record, key)
        with self.service.db.exclusive() as conn:
            if version is None:
                row = conn.execute(f"SELECT {RECORD_METADATA}, content FROM pet_record WHERE workspace_id=? AND record=? AND key=?", args).fetchone()
            else:
                row = conn.execute(f"SELECT {RECORD_METADATA}, content FROM pet_record_version WHERE workspace_id=? AND record=? AND key=? AND version=?",
                                   (*args, version)).fetchone()
        return record_wire(row, full=True)

    def record_list(self, scope: dict) -> dict:
        self.authorize(scope)
        with self.service.db.exclusive() as conn:
            rows = conn.execute(f"SELECT {RECORD_METADATA}, length(content) AS size FROM pet_record WHERE workspace_id=? ORDER BY record,key",
                                (self.record_workspace,)).fetchall()
            exports = conn.execute("""SELECT path,record,key,confirmed_version,confirmed_sha256,target_version,target_sha256
                FROM pet_record_export WHERE workspace_id=? ORDER BY path""", (self.record_workspace,)).fetchall()
        return {"records": [record_wire(row) for row in rows], "exports": [dict(row) for row in exports]}

    def record_versions(self, scope: dict, *, record: str, key: str) -> list[dict]:
        self.authorize(scope)
        record_path(record, key)
        with self.service.db.exclusive() as conn:
            rows = conn.execute(f"""SELECT {RECORD_METADATA}, length(content) AS size FROM pet_record_version
                WHERE workspace_id=? AND record=? AND key=? ORDER BY version DESC""", (self.record_workspace, record, key)).fetchall()
        return [record_wire(row) for row in rows]

    def record_export_begin(self, scope: dict, *, record: str, key: str, version: int, sha256: str) -> bool:
        self.authorize(scope)
        path = record_path(record, key)
        with self.service.db.transaction() as conn:
            current = conn.execute("SELECT version,sha256 FROM pet_record WHERE workspace_id=? AND record=? AND key=?",
                                   (self.record_workspace, record, key)).fetchone()
            if not current or (current["version"], current["sha256"]) != (version, sha256):
                return False
            conn.execute("""INSERT INTO pet_record_export VALUES (?,?,?,?,NULL,NULL,?,?)
                ON CONFLICT(workspace_id,path) DO UPDATE SET target_version=excluded.target_version,
                target_sha256=excluded.target_sha256""", (self.record_workspace, path, record, key, version, sha256))
            return True

    def record_export_confirm(self, scope: dict, *, record: str, key: str, version: int, sha256: str) -> None:
        self.authorize(scope)
        path = record_path(record, key)
        with self.service.db.transaction() as conn:
            published = conn.execute("SELECT sha256 FROM pet_record_version WHERE workspace_id=? AND record=? AND key=? AND version=?",
                                     (self.record_workspace, record, key, version)).fetchone()
            if not published or published["sha256"] != sha256:
                raise ConflictError("invalid record export confirmation")
            conn.execute("""UPDATE pet_record_export SET confirmed_version=?,confirmed_sha256=?
                WHERE workspace_id=? AND path=? AND (confirmed_version IS NULL OR confirmed_version<=?)""",
                         (version, sha256, self.record_workspace, path, version))
            conn.execute("""UPDATE pet_record_export SET target_version=NULL,target_sha256=NULL
                WHERE workspace_id=? AND path=? AND target_version=?""", (self.record_workspace, path, version))

    def record_migration_read(self, scope: dict) -> dict | None:
        self.authorize(scope)
        with self.service.db.exclusive() as conn:
            row = conn.execute("SELECT phase,manifest FROM pet_record_migration WHERE workspace_id=?", (self.record_workspace,)).fetchone()
        return {"phase": row["phase"], "manifest": json.loads(row["manifest"])} if row else None

    def record_migration_put(self, scope: dict, *, previous: str | None, phase: str, manifest: dict) -> None:
        self.authorize(scope)
        if phase not in MIGRATION_PHASES or previous not in (phase, (None, *MIGRATION_PHASES)[MIGRATION_PHASES.index(phase)]):
            raise ValueError("invalid record migration phase")
        body = json.dumps(manifest, ensure_ascii=False)
        with self.service.db.transaction() as conn:
            row = conn.execute("SELECT phase,manifest FROM pet_record_migration WHERE workspace_id=?", (self.record_workspace,)).fetchone()
            if row and row["phase"] == phase and row["manifest"] == body:
                return
            if (row["phase"] if row else None) != previous:
                raise ConflictError("record migration phase changed")
            conn.execute("""INSERT INTO pet_record_migration VALUES (?,?,?) ON CONFLICT(workspace_id)
                DO UPDATE SET phase=excluded.phase,manifest=excluded.manifest""", (self.record_workspace, phase, body))

    def record_notice_put(self, scope: dict, *, event_id: str, notice: dict) -> None:
        self.authorize(scope)
        with self.service.db.transaction() as conn:
            conn.execute("INSERT OR IGNORE INTO pet_record_notice (workspace_id,event_id,notice) VALUES (?,?,?)",
                         (self.record_workspace, event_id, json.dumps(notice, ensure_ascii=False)))

    def record_notice_list(self, scope: dict) -> list[dict]:
        self.authorize(scope)
        with self.service.db.exclusive() as conn:
            rows = conn.execute("SELECT event_id,notice FROM pet_record_notice WHERE workspace_id=? AND acknowledged=0 ORDER BY event_id",
                                (self.record_workspace,)).fetchall()
        return [{"event_id": row["event_id"], "notice": json.loads(row["notice"])} for row in rows]

    def record_notice_ack(self, scope: dict, *, events: list[str]) -> None:
        self.authorize(scope)
        with self.service.db.transaction() as conn:
            conn.executemany("UPDATE pet_record_notice SET acknowledged=1 WHERE workspace_id=? AND event_id=?",
                             ((self.record_workspace, event) for event in events))

    def record_notice_take(self, scope: dict) -> list[dict]:
        self.authorize(scope)
        with self.service.db.transaction():
            notices = self.record_notice_list(scope)
            self.record_notice_ack(scope, events=[notice["event_id"] for notice in notices])
        return notices

    def record_draft_put(self, scope: dict, *, event_id: str, record: str, key: str, bytes: str) -> None:
        self.authorize(scope)
        path = record_path(record, key)
        content = record_bytes(bytes)
        with self.service.db.transaction() as conn:
            conn.execute("INSERT OR IGNORE INTO pet_record_draft VALUES (?,?,?,?)", (self.record_workspace, event_id, path, content))

    def context_write_guard(self, body) -> None:
        meta = body.metadata
        if meta.get("pet_context") or meta.get("pet_interaction"):
            self.authorize(meta.get("pet_scope"))
            if not meta.get("pet_sources") or self.validate(self.scope, sources=meta["pet_sources"])["decision"] != "eligible":
                raise ConflictError("completed-conversation source is no longer eligible")

    @staticmethod
    def interaction_source(source_id: str, kind: str, meta: dict) -> bool:
        """Only an admitted domain fact is an experience; alarms and transport
        envelopes remain system evidence, never owner statements."""
        attribution = meta.get("attribution", {})
        if not isinstance(attribution, dict):
            return False
        domain, fact_id = attribution.get("domain"), attribution.get("factId")
        return (kind == "system" and source_id.startswith("native-fact:")
                and domain in ("body", "economy") and isinstance(fact_id, str)
                and fact_id.startswith(domain + ":")
                and attribution.get("kind") in ("owner", "companion", "system"))

    def interaction_envelope(self, source_id: str, kind: str, meta: dict) -> bool:
        roots = meta.get("pet_roots", [])
        return (kind == "system" and source_id.startswith("native-input:") and bool(roots)
                and all((source := self.source(dep["id"]))
                        and source["metadata"].get("pet_scope") == self.scope
                        and self.interaction_source(dep["id"], source["kind"], source["metadata"])
                        for dep in roots))

    def repair_interaction(self, observation_id: str) -> str | None:
        """Project an already admitted fact using its original episode/key.
        Preserve content, observations, withdrawn records and prior versions.
        Also retain legacy transport evidence without consolidating it again."""
        from cognitive_memory.cognition.consolidate import consolidate_observation
        with self.service.db.transaction():
            row = self.service.db.connect().execute("SELECT * FROM observations WHERE id=?", (observation_id,)).fetchone()
            if row is None:
                raise NotFoundError("interaction observation missing")
            meta = json.loads(row["metadata_json"])
            self.authorize(meta.get("pet_scope"))
            ref = meta.get("source_ref", {})
            if not isinstance(ref, dict) or not isinstance(ref.get("source_id"), str) or not ref.get("revision"):
                return None
            if self.interaction_envelope(ref["source_id"], row["source_kind"], meta):
                if not meta.get("pet_evidence_only"):
                    self.service.db.connect().execute("UPDATE observations SET metadata_json=? WHERE id=?",
                        (json.dumps({**meta, "pet_evidence_only": True}), observation_id))
                return None
            if not self.interaction_source(ref["source_id"], row["source_kind"], meta):
                return None
            dependencies = [{"id": ref["source_id"], "revision": ref["revision"]}]
            if self.validate(self.scope, sources=dependencies)["decision"] != "eligible":
                return None
            attribution = {"pet_scope": self.scope, "pet_sources": dependencies, "pet_interaction": True}
            # The source stays system evidence. This metadata only supplies its
            # scoped experience projection to the existing consolidation path.
            if any(meta.get(key) != value for key, value in attribution.items()):
                self.service.db.connect().execute("UPDATE observations SET metadata_json=? WHERE id=?",
                    (json.dumps({**meta, **attribution}), observation_id))
            memory_id = consolidate_observation(self.service, observation_id)
            memory = self.service.get_memory(memory_id)
            if memory["status"] in ("active", "candidate") and not self.service.withdrawal_status(memory_id=memory_id) \
                    and any(memory["metadata"].get(key) != value for key, value in attribution.items()):
                self.service.update_memory(memory_id, MemoryUpdateIn(expected_version=memory["version"],
                    metadata={**memory["metadata"], **attribution}))
            return memory_id

    def consolidate_context(self, observation_id: str) -> str:
        from cognitive_memory.cognition.consolidate import consolidate_observation
        with self.service.db.transaction():
            row = self.service.db.connect().execute("SELECT * FROM observations WHERE id=?", (observation_id,)).fetchone()
            if row is None:
                raise NotFoundError("conversation observation missing")
            meta = json.loads(row["metadata_json"])
            self.authorize(meta.get("pet_scope"))
            ref = meta["source_ref"]
            dependencies = [{"id": ref["source_id"], "revision": ref["revision"]}]
            if row["source_kind"] not in ("user_statement", "agent_inference") or self.validate(self.scope, sources=dependencies)["decision"] != "eligible":
                raise ConflictError("conversation source unavailable")
            memory_id = consolidate_observation(self.service, observation_id)
            # Repair the existing rule episode's attribution in place, including
            # already admitted user observations from earlier adapter versions.
            # No raw-log backfill, new semantic claim or second record store.
            memory = self.service.get_memory(memory_id)
            attribution = {"pet_scope": self.scope, "pet_sources": dependencies, "pet_context": True}
            if any(memory["metadata"].get(key) != value for key, value in attribution.items()):
                self.service.update_memory(memory_id, MemoryUpdateIn(
                    expected_version=memory["version"], metadata={**memory["metadata"], **attribution}))
            return memory_id

    def archive(self, scope: dict, *, session_id: str, sources: list[str]) -> dict:
        """Consolidate persisted, admitted dialogue using the native checkpoint ledger."""
        from cognitive_memory.cognition.session_checkpoint import SessionLedger
        self.authorize(scope)
        if not session_id:
            raise ValueError("archive requires a native session")
        bank_id = self.scope["workspaceId"]
        ledger = SessionLedger(self.service.db)
        with self.service.db.transaction():
            records = []
            for source_id in dict.fromkeys(sources):
                source = self.source(source_id)
                if not source or source["metadata"].get("pet_scope") != scope:
                    raise ConflictError("archive source unavailable in this workspace")
                if source["kind"] not in ("user_statement", "agent_inference"):
                    raise ValueError("archive accepts dialogue only")
                if self.source_decision(source_id) == "eligible":
                    records.append({"id": self.consolidate_context(source["id"])})
            # Keep references. Retrieval checks the current record and its sources;
            # a correction/forget cannot leave an independent archive text to replay.
            result = ledger.save_checkpoint(session_id=session_id, bank_id=bank_id,
                checkpoint_id=f"pet-archive:{session_id}", principal_banks=[bank_id],
                evidence_revisions=records, metadata={"pet_scope": scope, "native_archive": True})
            if not result.get("ok"):
                raise ConflictError("could not save the workspace archive checkpoint")
            return {"checkpoint_id": result["checkpoint_id"], "records": len(records)}

    def latest_archive(self, limit: int) -> list[dict]:
        with self.service.db.exclusive() as conn:
            row = conn.execute("""SELECT manifest_json FROM session_checkpoints
                WHERE bank_id=? AND json_extract(manifest_json,'$.metadata.native_archive')=1
                AND json_extract(manifest_json,'$.metadata.pet_scope.companionId')=?
                AND json_extract(manifest_json,'$.metadata.pet_scope.scopeId')=?
                ORDER BY updated_at DESC, rowid DESC LIMIT 1""",
                (self.scope["workspaceId"], self.scope["companionId"], self.scope["scopeId"])).fetchone()
        if not row:
            return []
        return list(reversed(json.loads(row["manifest_json"])["evidence_revisions"][-limit:]))

    def scope_for_request(self, scope: dict) -> dict:
        if scope != self._wire_scope:
            raise PermissionError("Memory scope mismatch")
        return self.scope

    def authorize(self, scope: dict) -> None:
        if scope != self.scope:
            raise PermissionError("Memory scope mismatch")

    def source(self, source_id: str) -> dict | None:
        with self.service.db.exclusive() as conn:
            # Capture already owns the durable source-key -> observation mapping.
            # Resolve its ID, then read current metadata rather than the cached
            # capture response (which predates corrections/withdrawal changes).
            captured = self.service._idempotent_get(conn, f"pet:observation:{source_id}", "observation")
            if not captured:
                return None
            row = conn.execute("SELECT *, rowid AS pet_ordinal FROM observations WHERE id=?", (captured["id"],)).fetchone()
        if row is None:
            return None
        metadata = json.loads(row["metadata_json"])
        ref = metadata.get("source_ref", {})
        if ref.get("source_id") != source_id:
            return None
        return dict(id=row["id"], content=row["content"], metadata=metadata, ref=ref, kind=row["source_kind"],
                    recorded_at=row["created_at"], occurred_at=row["occurred_at"], ordinal=row["pet_ordinal"])

    def excerpts_of(self, source_id: str) -> list[dict]:
        with self.service.db.exclusive() as conn:
            rows = conn.execute("SELECT metadata_json FROM observations WHERE json_extract(metadata_json, '$.pet_excerpt_parent.id')=?",
                                (source_id,)).fetchall()
        return [json.loads(row["metadata_json"]) for row in rows]

    def source_decision(self, source_id: str, revision: str | None = None, seen: frozenset = frozenset(),
                        memo: dict | None = None, container: bool = False) -> str:
        memo = {} if memo is None else memo
        key = (source_id, revision, container)
        if key in memo:
            return memo[key]
        if key in seen or len(seen) >= 2048:
            return "unknown"
        source = self.source(source_id)
        if not source:
            return "unknown"
        if source["metadata"].get("pet_scope") != self.scope:
            return "unknown"
        ref = source["ref"]
        if source["metadata"].get("pet_superseded_by"):
            return "ineligible"
        actual = str(ref.get("revision") or "")
        expected = str(revision) if revision is not None else actual
        if not self.derivations.recheck_revisions([{"id": source_id, "revision": expected}],
                current_revisions={source_id: actual})["chosen_allowed"]:
            return "unknown"
        if self.service.withdrawal_status(source_id=source_id):
            return "ineligible"
        if self.derivations.is_tombstoned(root_source_id=ref["root_source_id"]).get("tombstoned"):
            return "ineligible"
        parent = source["metadata"].get("pet_excerpt_parent")
        if parent:
            decision = self.source_decision(parent["id"], parent["revision"], seen | {key}, memo, container=True)
            if decision != "eligible":
                return decision
        derived = source["metadata"].get("pet_derived")
        parents = [self.source_decision(dep["id"], dep["revision"], seen | {key}, memo)
                   if dep.get("revision") else "unknown"
                   for dep in source["metadata"].get("pet_roots", [])]
        if "ineligible" in parents:
            return "ineligible"
        if "unknown" in parents:
            return "unknown"
        if derived:
            for quote in source["metadata"].get("pet_quotes", []):
                root = self.source(quote["source"]["id"])
                start = root["content"].find(quote["text"]) if root else -1
                if start < 0:
                    return "unknown"
                if not self.excerpt_span_eligible(quote["source"]["id"], start, start + len(quote["text"]), seen | {key}, memo):
                    return "ineligible"
        if not container and not parent:
            # A raw message containing a revoked excerpt cannot be re-injected.
            # Other independently evidenced excerpts remain usable through the
            # same provider, without treating the whole raw message as eligible.
            children = [self.source_decision(meta["source_ref"]["source_id"], meta["source_ref"]["revision"], seen | {key}, memo, container=True)
                        for meta in self.excerpts_of(source_id)]
            if "ineligible" in children:
                return "ineligible"
            if "unknown" in children:
                return "unknown"
        memo[key] = "eligible"
        return memo[key]

    def observe(self, scope: dict, *, source_id: str, content: str, revision: str,
                actor_id: str, source_kind: str = "user_statement", roots: list[dict] | None = None, excerpt_parent: dict | None = None,
                conversation_context: bool = False, attribution: dict | None = None, occurred_at: str | None = None,
                occasion: str | None = None) -> dict:
        self.authorize(scope)
        if not all((source_id, revision, actor_id)):
            raise ValueError("attributed source/revision required")
        if conversation_context and (source_kind not in ("agent_inference", "user_statement") or source_kind == "agent_inference" and not roots):
            raise ValueError("completed context requires actual attributed execution sources")
        previous = self.source(source_id)
        if previous:
            if previous["content"] != content or str(previous["ref"]["revision"]) != str(revision) or previous["metadata"].get("pet_roots", []) != (roots or []) or previous["metadata"].get("pet_excerpt_parent") != excerpt_parent:
                raise ConflictError("source replay payload changed")
            decision = self.source_decision(source_id)
            if conversation_context and decision == "eligible":
                self.consolidate_context(previous["id"])
            elif source_kind == "system":
                self.repair_interaction(previous["id"])
            return dict(sourceId=source_id, observationId=previous["id"], state="duplicate", decision=decision)
        if self.derivations.is_tombstoned(root_source_id=source_id).get("tombstoned"):
            return dict(sourceId=source_id, observationId=None, state="blocked", decision="ineligible")
        metadata = {"workspace_id": scope["workspaceId"], "pet_scope": scope, "actor_id": actor_id,
                    "agent_id": scope["companionId"], "pet_roots": roots or [],
                    "pet_excerpt_parent": excerpt_parent, "attribution": attribution or {},
                    **({"pet_occasion": occasion} if occasion is not None else {}),
                    **({"pet_context": True, "pet_sources": [{"id": source_id, "revision": revision}]} if conversation_context else {}),
                    "source_ref": {"source_id": source_id, "root_source_id": source_id, "revision": revision}}
        if self.interaction_source(source_id, source_kind, metadata):
            metadata.update(pet_interaction=True, pet_sources=[{"id": source_id, "revision": revision}])
        elif self.interaction_envelope(source_id, source_kind, metadata):
            # Classify before the capture transaction publishes its event. A
            # background worker may consolidate immediately after that commit.
            metadata["pet_evidence_only"] = True
        observation = self.service.capture_observation(ObservationIn(
            source_kind=source_kind, content=content, occurred_at=occurred_at, producer="dsh", subject_id=scope["scopeId"],
            agent_id=scope["companionId"], idempotency_key=f"pet:observation:{source_id}",
            metadata=metadata))
        decision = self.source_decision(source_id)
        if conversation_context and decision == "eligible":
            self.consolidate_context(observation.id)
        elif source_kind == "system":
            self.repair_interaction(observation.id)
        return dict(sourceId=source_id, observationId=observation.id, state="recorded", decision=decision)

    def excerpt_span_eligible(self, source_id: str, start: int, end: int,
                              seen: frozenset = frozenset(), memo: dict | None = None) -> bool:
        for child in self.excerpts_of(source_id):
            span = child["pet_excerpt_parent"]
            ref = child["source_ref"]
            if start < span["end"] and span["start"] < end and self.source_decision(
                    ref["source_id"], ref["revision"], seen, memo, container=True) != "eligible":
                return False
        return True

    def evidence_excerpts(self, scope: dict, sources: list[dict], quotes: list[str] | None) -> list[dict]:
        """Model chooses meaning/quotes; deterministic code only checks attribution.

        Excerpts are ordinary upstream observations and use its existing source
        revisions/tombstones. No second claim, version or eligibility store.
        """
        selected = []
        matched = set()
        for dep in sources:
            source = self.source(dep["id"])
            if not source or not dep.get("revision"):
                raise ConflictError("missing source/revision")
            if source["metadata"].get("pet_excerpt_parent"):
                if self.source_decision(dep["id"], dep["revision"]) != "eligible":
                    raise ConflictError("source excerpt unavailable")
                selected.append(dep)
                continue
            if self.source_decision(dep["id"], dep["revision"], container=True) != "eligible":
                raise ConflictError("source container unavailable")
            for quote in quotes if quotes is not None else [source["content"]]:
                if not isinstance(quote, str) or not quote:
                    raise ValueError("non-empty exact evidence quote required")
                start = source["content"].find(quote)
                if start < 0:
                    continue
                end = start + len(quote)
                if not self.excerpt_span_eligible(dep["id"], start, end):
                    raise ConflictError("evidence quote overlaps superseded/withdrawn material")
                key = hashlib.sha256(json.dumps([self.scope, dep, start, end, quote], sort_keys=True).encode()).hexdigest()
                source_id = f"excerpt:{key}"
                self.observe(scope, source_id=source_id, content=quote, revision=dep["revision"],
                    actor_id=source["metadata"]["actor_id"], source_kind=source["kind"],
                    excerpt_parent=dict(dep, start=start, end=end))
                selected.append({"id": source_id, "revision": dep["revision"]})
                matched.add(quote)
        if not selected or quotes is not None and matched != set(quotes):
            raise ConflictError("evidence quotes must occur in the admitted sources")
        return list({(dep["id"], dep["revision"]): dep for dep in selected}.values())

    def materialize(self, scope: dict, *, sources: list[dict]) -> list[dict]:
        self.authorize(scope)
        result = []
        for dep in sources:
            source = self.source(dep["id"])
            if not source or not (source["metadata"].get("pet_excerpt_parent") or source["kind"] in ("user_statement", "agent_inference")
                    or self.interaction_source(dep["id"], source["kind"], source["metadata"])) or self.source_decision(dep["id"], dep.get("revision")) != "eligible":
                raise ConflictError("provider source material is unavailable")
            result.append(dict(sourceId=dep["id"], revision=dep["revision"], observationId=source["id"],
                               text=source["content"], actorId=source["metadata"]["actor_id"]))
        return result

    def validate(self, scope: dict, *, sources: list[dict] | None = None, memories: list[dict] | None = None,
                 items: list[dict] | None = None) -> dict:
        # One existing provider lock/snapshot and one graph walk per request.
        # The memo never survives a request, so correction/withdrawal is checked
        # afresh even for consecutive streamed chunks. No TTL or second authority.
        with self.service.db.exclusive():
            memo = {}
            if items is None:
                if sources is None:
                    raise ValueError("validate requires sources or items")
                return self._validate(scope, sources, memories, memo)
            self.authorize(scope)
            if not isinstance(items, list):
                raise ValueError("validate items must be a list")
            decisions = {}
            for item in items:
                key = item["key"]
                if not isinstance(key, str) or key in decisions:
                    raise ValueError("validate item keys must be distinct strings")
                decisions[key] = self._validate(scope, item["sources"], item.get("memories"), memo)["decision"]
            return {"decisions": decisions}

    def _validate(self, scope: dict, sources: list[dict], memories: list[dict] | None, memo: dict) -> dict:
        self.authorize(scope)
        decisions = [self.source_decision(dep["id"], dep.get("revision"), memo=memo)
                     if dep.get("revision") else "unknown" for dep in sources]
        for dep in memories or []:
            try:
                memory = self.service.get_memory(dep["id"])
                if not dep.get("revision") or not self.derivations.recheck_revisions([dep],
                        current_revisions={dep["id"]: str(memory["version"])})["chosen_allowed"]:
                    decisions.append("unknown")
                elif memory["status"] not in ("active", "candidate") or self.service.withdrawal_status(memory_id=dep["id"]):
                    decisions.append("ineligible")
                elif is_temporally_expired(memory.get("metadata", {}), expires_at=memory.get("expires_at"), now=self.clock() if self.clock else None):
                    decisions.append("ineligible")
                else:
                    dependencies = memory.get("metadata", {}).get("pet_sources", [])
                    decisions.append(self._validate(scope, dependencies, None, memo)["decision"] if dependencies else "unknown")
            except Exception:
                decisions.append("unknown")
        return {"decision": "ineligible" if "ineligible" in decisions else "unknown" if "unknown" in decisions else "eligible"}

    def propose(self, scope: dict, *, operation_id: str, content: str, sources: list[dict],
                evidence_quotes: list[str | dict] | None = None, kind: str | None = None, subject: str | None = None,
                mode: str | None = None, when: str | None | EllipsisType = ..., status: str | None = None,
                memory_id: str | None = None, expected_version: int | None = None) -> dict:
        self.authorize(scope)
        if kind is not None or memory_id is not None:
            return self.propose_authored(scope, operation_id=operation_id, content=content, sources=sources,
                evidence_quotes=evidence_quotes, kind=kind, subject=subject, mode=mode,
                when=when, status=status, memory_id=memory_id, expected_version=expected_version)
        # Guard and provider write share its transaction, closing delayed extraction races.
        with self.service.db.transaction():
            sources = self.evidence_excerpts(scope, sources, evidence_quotes)
            def guard():
                if not sources or self.validate(scope, sources=sources)["decision"] != "eligible":
                    raise ConflictError("source is unavailable, revised or withdrawn")
            guard()
            prior = self.service._idempotent_get(self.service.db.connect(), f"pet:memory:{operation_id}", "memory_propose")
            if prior and (prior["content"] != content or prior.get("metadata", {}).get("pet_sources") != sources):
                raise ConflictError("memory proposal replay payload changed")
            observations = [self.source(dep["id"])["id"] for dep in sources]
            memory = self.service.propose_memory(MemoryProposeIn(
                content=content, source_ids=observations, status="active", idempotency_key=f"pet:memory:{operation_id}",
                metadata={"pet_scope": scope, "pet_sources": sources,
                          "source_ref": {"root_source_id": sources[0]["id"]}}), write_guard=guard)
            return memory.model_dump(mode="json")

    def raw_dialogue(self, raw: dict | None) -> bool:
        if not raw or raw["metadata"].get("pet_scope") != self.scope:
            return False
        meta = raw["metadata"]
        return (not meta.get("pet_excerpt_parent") and not meta.get("pet_derived")
                and meta.get("pet_occasion") not in ("电视", "生活信封")
                and raw["kind"] in ("user_statement", "agent_inference")
                and (raw["kind"] != "agent_inference" or meta.get("actor_id") == self.scope["companionId"]
                     and self.raw_reply_eligible(meta)))

    def raw_reply_eligible(self, metadata: dict) -> bool:
        if metadata.get("pet_occasion") is not None:
            return True
        # Legacy replies to TV and to a Life wake-up share the same persisted
        # fields. Only an identifiable owner input can establish an old foreground reply.
        return any((source := self.source(dep["id"])) and source["kind"] == "user_statement"
                   for dep in metadata.get("pet_roots", []))

    def referenced_sources(self, conn) -> dict[str, dict]:
        rows = conn.execute("""
            SELECT json_extract(metadata_json, '$.source_ref.source_id') AS id,
                   json_extract(metadata_json, '$.source_ref.revision') AS revision
            FROM observations WHERE json_extract(metadata_json, '$.pet_scope.companionId') = ?
              AND json_extract(metadata_json, '$.pet_scope.scopeId') = ?
              AND json_extract(metadata_json, '$.pet_scope.workspaceId') = ?
              AND json_extract(metadata_json, '$.pet_derived') IS NULL
              AND json_extract(metadata_json, '$.pet_excerpt_parent') IS NULL
        """, (*self.scope.values(),))
        return {quote_reference(row["id"]): dict(row) for row in rows if row["id"] and row["revision"]}

    def authored_quotes(self, conn, sources: list[dict], quotes: list[str | dict] | None, *,
                        kind: str, subject: str | None, mode: str) -> list[dict]:
        if not quotes:
            raise ValueError("至少需要一条逐字引文。")
        result = []
        references = self.referenced_sources(conn) if any(isinstance(q, dict) and "ref" in q for q in quotes) else {}
        for number, quote in enumerate(quotes, 1):
            text = quote.get("text") if isinstance(quote, dict) else quote
            ref = quote.get("ref") if isinstance(quote, dict) else None
            if not isinstance(text, str) or not text.strip():
                raise ValueError("引文不能为空。")
            candidates = sources
            if ref is not None:
                if not isinstance(ref, str) or not re.fullmatch(r"[0-9a-f]{8,64}", ref):
                    raise ConflictError(MISSING_QUOTE.format(n=number))
                candidates = [dep for digest, dep in references.items() if digest.startswith(ref)]
                if len(candidates) != 1:
                    raise ConflictError(MISSING_QUOTE.format(n=number))
            found = [(dep, raw) for dep in candidates if (raw := self.source(dep["id"]))
                     and (ref is not None or text in raw["content"])]
            eligible = [(dep, raw) for dep, raw in found if self.raw_dialogue(raw)
                        and self.validate(self.scope, sources=[dep])["decision"] == "eligible"]
            if not eligible:
                raise ConflictError((UNAVAILABLE_QUOTE if found else MISSING_QUOTE).format(n=number))
            if len({raw["id"] for _, raw in eligible}) > 1:
                raise ConflictError(AMBIGUOUS_QUOTE.format(n=number))
            dep, raw = eligible[0]
            if text not in raw["content"]:
                raise ConflictError(MISSING_QUOTE.format(n=number))
            speaker = "主人" if raw["kind"] == "user_statement" else "我"
            if speaker == "我" and kind != EPISODE and (kind != FACT or mode != INFERENCE and (mode != DIRECT or subject != "我")):
                raise ConflictError(f"第 {number} 条引文是我自己说的，不能作为别人说过的证据；可以记成「我推断」。")
            if kind == FACT and mode == DIRECT and subject != speaker:
                raise ConflictError(f"第 {number} 条引文是{speaker}说的，你写的是「{subject}本人说」，对不上。是转述的话请写「转述」和被转述的人。")
            if kind == FACT and mode == REPORTED and subject == speaker:
                raise ConflictError(f"第 {number} 条引文是{speaker}自己说的，「转述」要写被转述的那个人。")
            result.append(dict(source=dep, ref=ref or quote_reference(dep["id"])[:8], text=text))
        return result

    def authored_target(self, memory_id: str | None, expected_version: int | None) -> dict | None:
        if memory_id is None:
            if expected_version is not None:
                raise ConflictError(VERSION_CHANGED)
            return None
        try:
            old = self.service.get_memory(memory_id)
        except NotFoundError:
            raise ConflictError(CANNOT_EDIT) from None
        meta = old.get("metadata", {})
        if (meta.get("pet_scope") != self.scope or meta.get("pet_author") != COMPANION
                or (meta.get("pet_kind") not in (PERSON, PROMISE, EPISODE) and meta.get("pet_mode") != INFERENCE)
                or old["status"] not in ("active", "candidate", "superseded")
                or self.service.withdrawal_status(memory_id=memory_id)):
            raise ConflictError(CANNOT_EDIT)
        if type(expected_version) is not int or expected_version != meta.get("pet_version", old["version"]) or old["status"] == "superseded":
            raise ConflictError(VERSION_CHANGED)
        return old

    def authored_rows(self, conn, kind: str) -> list[dict]:
        rows = conn.execute("""
            SELECT id FROM memories WHERE status IN ('active', 'candidate')
            AND json_extract(metadata_json, '$.pet_scope.companionId') = ?
            AND json_extract(metadata_json, '$.pet_scope.scopeId') = ?
            AND json_extract(metadata_json, '$.pet_scope.workspaceId') = ?
            AND json_extract(metadata_json, '$.pet_author') = ?
            AND json_extract(metadata_json, '$.pet_kind') = ?
        """, (*self.scope.values(), COMPANION, kind))
        return [self.service.get_memory(row["id"]) for row in rows]

    def propose_authored(self, scope: dict, *, operation_id: str, content: str, sources: list[dict],
                         evidence_quotes: list[str | dict] | None, kind: str | None, subject: str | None, mode: str | None,
                         when: str | None | EllipsisType, status: str | None, memory_id: str | None, expected_version: int | None) -> dict:
        key = f"pet:memory:{operation_id}"
        # An omitted appointment time inherits the old value; explicit null clears it.
        request_when = ({"omitted": True} if memory_id is not None else None) if when is ... else when
        request = hashlib.sha256(json.dumps([content, evidence_quotes, kind, subject, mode, request_when, status,
            memory_id, expected_version], ensure_ascii=False, sort_keys=True).encode()).hexdigest()
        with self.service.db.transaction() as conn:
            prior = self.service._idempotent_get(conn, key, "memory_propose")
            if prior:
                meta = prior.get("metadata", {})
                if meta.get("pet_scope") != scope or meta.get("pet_request") != request:
                    raise ConflictError("memory proposal replay payload changed")
                return prior
            old = self.authored_target(memory_id, expected_version)
            if old is not None:
                old_meta = old["metadata"]
                old_kind = old_meta.get("pet_kind", FACT)
                if kind is not None and kind != old_kind:
                    kind_labels = {EPISODE: "情节", FACT: "事实", PERSON: "人物卡", PROMISE: "约定"}
                    if old_kind not in kind_labels or kind not in kind_labels:
                        raise ValueError("请填写条目种类和正文。")
                    raise ConflictError(
                        f"这条是我写的{kind_labels[old_kind]}，不能改成{kind_labels[kind]}；要记成别的种类，就另记一条。"
                    )
                kind = old_kind
                if subject is None:
                    subject = old_meta.get("pet_person_key" if kind == PERSON else "pet_subject")
                if mode is None:
                    mode = old_meta.get("pet_mode")
                if when is ...:
                    when = old_meta.get("pet_when")
                if status is None:
                    status = old_meta.get("pet_status")
            if when is ...:
                when = None
            if kind not in VOCABULARY["kinds"].values() or not content.strip():
                raise ValueError("请填写条目种类和正文。")
            mode = DIRECT if mode is None else mode
            if mode not in VOCABULARY["modes"]:
                raise ValueError("请填写有效的事实方式。")
            if kind == FACT:
                if old is None and subject is None and mode == DIRECT:
                    subject = "主人"
                if not subject or not subject.strip():
                    raise ValueError("请填写事实属于谁。")
            if kind == PROMISE:
                if status not in VOCABULARY["statuses"]:
                    raise ValueError("请填写有效的约定状态。")
                if when is not None:
                    try:
                        valid_time = datetime.fromisoformat(when).utcoffset() is not None
                    except (TypeError, ValueError):
                        valid_time = False
                    if not valid_time:
                        raise ValueError("约定时间需要带时区。")
            if kind == PERSON:
                if not subject or not subject.strip():
                    raise ValueError("请填写人物名字。")
                if any(row["id"] != memory_id and row["metadata"].get("pet_person_key") == subject
                        for row in self.authored_rows(conn, PERSON)):
                    raise ConflictError(f"已经有「{subject}」这张人物卡，请先用 pet_memory_people 找到它，再填 memory_id 和 expected_version 更新。")
            quotes = self.authored_quotes(conn, sources, evidence_quotes, kind=kind, subject=subject, mode=mode)
            derived, observation = self.capture_derived(scope, ["propose", operation_id], quotes)
            metadata = {"pet_scope": scope, "pet_kind": kind, "pet_author": COMPANION, "pet_request": request,
                        "pet_version": 1 if old is None else expected_version + 1,
                        "pet_sources": [derived], "source_ref": {"root_source_id": derived["id"]}}
            if old:
                metadata["pet_supersedes"] = memory_id
            if kind == PERSON:
                metadata["pet_person_key"] = subject
            elif kind == FACT:
                metadata.update(pet_subject=subject, pet_mode=mode or DIRECT)
            elif kind == PROMISE:
                metadata.update(pet_subject=subject, pet_when=when, pet_status=status)
            else:
                raws = sorted((self.source(quote["source"]["id"]) for quote in quotes), key=lambda raw: raw["occurred_at"])
                metadata["pet_episode_time"] = {"from": raws[0]["occurred_at"], "to": raws[-1]["occurred_at"],
                                                "occasion": raws[0]["metadata"].get("pet_occasion", "未知")}
            def guard():
                if self.validate(scope, sources=[derived])["decision"] != "eligible":
                    raise ConflictError("source is unavailable, revised or withdrawn")
            saved = self.service.propose_memory(MemoryProposeIn(content=content, idempotency_key=key, status="active",
                type=MemoryType.EPISODIC if kind == EPISODE else MemoryType.SEMANTIC,
                source_ids=[observation.id], metadata=metadata), write_guard=guard)
            if old:
                self.service.update_memory(memory_id, MemoryUpdateIn(status="superseded", expected_version=old["version"]))
            return saved.model_dump(mode="json")

    def capture_derived(self, scope: dict, call: list, quotes: list[dict]):
        roots = list({quote["source"]["id"]: quote["source"] for quote in quotes}.values())
        derived_id = "derived:" + hashlib.sha256(json.dumps([scope, call], sort_keys=True).encode()).hexdigest()
        detail = self.quote_details(quotes)
        observation = self.service.capture_observation(ObservationIn(
            source_kind="agent_inference", producer="dsh", subject_id=scope["scopeId"],
            agent_id=scope["companionId"], idempotency_key=f"pet:observation:{derived_id}",
            content="\n".join(f"#{row['ref']} {row['speaker']}：「{row['text']}」" for row in detail),
            metadata={"workspace_id": scope["workspaceId"], "pet_scope": scope, "actor_id": scope["companionId"],
                      "pet_evidence_only": True, "pet_derived": True, "pet_roots": roots, "pet_quotes": quotes,
                      "source_ref": {"source_id": derived_id, "root_source_id": derived_id, "revision": "1"}}))
        return {"id": derived_id, "revision": "1"}, observation

    def quote_details(self, quotes: list[dict]) -> list[dict]:
        rows = []
        for quote in quotes:
            source = self.source(quote["source"]["id"])
            if source:
                rows.append({"sourceId": quote["source"]["id"], "revision": quote["source"]["revision"],
                    "ref": quote["ref"], "text": quote["text"],
                    "role": source["kind"], "speaker": "主人" if source["kind"] == "user_statement" else "我",
                    "actor_id": source["metadata"].get("actor_id"), "attribution": source["metadata"].get("attribution", {})})
        return rows

    def derived_quotes(self, sources: list[dict]) -> list[dict]:
        return self.quote_details([quote for dep in sources if (source := self.source(dep["id"]))
            and source["metadata"].get("pet_derived") for quote in source["metadata"].get("pet_quotes", [])])

    @staticmethod
    def memory_dependencies(row: dict) -> dict:
        return {"sources": row["metadata"].get("pet_sources", []),
                "memories": [{"id": row["id"], "revision": str(row["version"])}]}

    def written_episodes(self, scope: dict) -> list[dict]:
        self.authorize(scope)
        with self.service.db.exclusive() as conn:
            return [{"id": row["id"], "text": row["content"], "time": row["metadata"]["pet_episode_time"],
                     "dependencies": self.memory_dependencies(row)} for row in self.authored_rows(conn, EPISODE)]

    @staticmethod
    def person_directory(row: dict) -> tuple[str, str, str]:
        meta = row["metadata"]
        name = meta["pet_person_key"]
        return name, row["content"], f"id={row['id']} version={meta.get('pet_version', row['version'])}"

    def opening(self, scope: dict, *, notes: int, turns: int) -> dict:
        self.authorize(scope)
        if any(type(limit) is not int or not 0 <= limit <= 100 for limit in (notes, turns)):
            raise ValueError("invalid opening limits")
        result = {"notes": [], "people": [], "dialogue": []}
        with self.service.db.exclusive() as conn:
            def project(row, text):
                dependencies = self.memory_dependencies(row)
                if self.validate(scope, **dependencies)["decision"] == "eligible":
                    return {"text": text, "at": row["created_at"], "dependencies": dependencies}
            if notes:
                authored = sorted((row for kind in (FACT, PROMISE, EPISODE) for row in self.authored_rows(conn, kind)),
                                  key=lambda row: (row["created_at"], row["id"]), reverse=True)
                for row in authored:
                    item = project(row, row["content"])
                    if item:
                        result["notes"].append(item)
                    if len(result["notes"]) == notes:
                        break
                result["notes"].reverse()
            for row in sorted(self.authored_rows(conn, PERSON), key=lambda row: row["metadata"]["pet_person_key"]):
                name, directory, reference = self.person_directory(row)
                item = project(row, f"{name}｜目录：{directory}｜{reference}")
                if item:
                    result["people"].append({**item, "name": name})
            if turns:
                result["dialogue"] = self.opening_dialogue(scope, turns)
        return result

    def opening_dialogue(self, scope: dict, turns: int) -> list[dict]:
        projected = {}

        def original(dep):
            key = (dep["id"], dep["revision"])
            if key in projected:
                return projected[key]
            projected[key] = None
            source = self.source(dep["id"])
            if not self.raw_dialogue(source):
                return
            meta = source["metadata"]
            occasion = meta.get("pet_occasion")
            if occasion not in ("当面", "Room", "桌宠", "生活") or meta.get("attribution", {}).get("channel") == "external":
                return
            dependencies = {"sources": [dep], "memories": []}
            if self.validate(scope, **dependencies)["decision"] != "eligible":
                return
            at = source["occurred_at"] or source["recorded_at"]
            position = (datetime.fromisoformat(at), source["ordinal"])
            line = {"text": source["content"], "at": at, "role": "user" if source["kind"] == "user_statement" else "assistant",
                    "occasion": occasion, "dependencies": dependencies}
            projected[key] = (position, line, meta.get("pet_roots", []))
            return projected[key]

        def recent(kind):
            for item in self.recent_dialogue(scope, kind, turns):
                row = self.service.get_memory(item["id"])
                yield from row["metadata"].get("pet_sources", [])

        # Final replies carry their admitted inputs as source roots. Select
        # turns first so a burst of Life replies cannot pull in unrelated older
        # owner messages. Inputs without a completed reply can still be seen.
        groups, linked = [], set()
        for dep in recent("agent_inference"):
            if not (reply := original(dep)):
                continue
            position, line, roots = reply
            group = [(position, line)]
            for root in roots:
                if (input_row := original(root)) and input_row[1]["role"] == "user":
                    group.append(input_row[:2])
                    linked.add(root["id"])
            groups.append((position, group))
        for dep in recent("user_statement"):
            if dep["id"] not in linked and (input_row := original(dep)):
                groups.append((input_row[0], [input_row[:2]]))
        chosen = sorted(groups, key=lambda group: group[0], reverse=True)[:turns]
        lines = {position: line for _, group in chosen for position, line in group}
        return [lines[position] for position in sorted(lines)]

    def due_appointments(self, scope: dict, *, before: str) -> list[dict]:
        self.authorize(scope)
        cutoff = datetime.fromisoformat(before)
        if cutoff.utcoffset() is None:
            raise ValueError("appointment cutoff must include a timezone")
        result = []
        with self.service.db.exclusive() as conn:
            for row in self.authored_rows(conn, PROMISE):
                meta = row["metadata"]
                if meta.get("pet_status") not in VOCABULARY["statuses"][:2] or not meta.get("pet_when"):
                    continue
                when = datetime.fromisoformat(meta["pet_when"]).astimezone(timezone.utc)
                if when > cutoff:
                    continue
                dependencies = self.memory_dependencies(row)
                if self.validate(scope, **dependencies)["decision"] != "eligible":
                    continue
                root, seen = row, {row["id"]}
                root_id = row["id"]
                while predecessor := root["metadata"].get("pet_supersedes"):
                    if predecessor in seen:
                        raise ConflictError("appointment predecessor cycle")
                    seen.add(predecessor)
                    root_id = predecessor
                    try:
                        root = self.service.get_memory(predecessor)
                    except NotFoundError:
                        break
                    if root["metadata"].get("pet_scope") != scope:
                        raise PermissionError("foreign appointment predecessor")
                result.append({"id": row["id"], "rootId": root_id, "version": row["version"], "text": row["content"],
                               "when": when.isoformat(), "dependencies": dependencies})
        return sorted(result, key=lambda row: (datetime.fromisoformat(row["when"]), row["id"]))

    def written_people(self, scope: dict, *, name: str | None = None) -> list[str]:
        self.authorize(scope)
        with self.service.db.exclusive() as conn:
            cards = self.authored_rows(conn, PERSON)
            facts = self.authored_rows(conn, FACT)
            names = {row["metadata"]["pet_person_key"] for row in cards}
            def base(key: str) -> str:
                return re.sub(r"\s*(?:（[^）]*）|\([^)]*\))$", "", key)
            lines = []
            for row in sorted(cards, key=lambda card: card["metadata"]["pet_person_key"]):
                key, content, reference = self.person_directory(row)
                if name and name not in key:
                    continue
                decision = self.validate(scope, **self.memory_dependencies(row))["decision"]
                directory = content if decision == "eligible" else ""
                lines.append(f"{key}｜目录：{directory}｜{reference}")
                if decision == "ineligible":
                    lines.append("  需要看看：依据的原话已经撤回或改过")
                elif decision == "unknown":
                    lines.append("  暂时核对不了：依据的原话现在查不到，先别改，下次再看")
                if not row["content"].strip():
                    lines.append("  需要看看：卡上还没有目录")
                for other in sorted(names - {key}):
                    if base(key) == base(other):
                        lines.append(f"  需要看看：有另一张同名的卡（{other}），看看是不是同一个人")
            missing = {subject for row in facts if (subject := row["metadata"].get("pet_subject"))
                       and subject not in names and subject not in ("主人", "我")
                       and self.validate(scope, **self.memory_dependencies(row))["decision"] == "eligible"}
            lines.extend(f"{subject}：有事实提到，但还没有人物卡" for subject in sorted(missing) if not name or name in subject)
            return lines

    def correct(self, scope: dict, *, memory_id: str, expected_version: int,
                content: str, sources: list[dict], evidence_quotes: list[str] | None = None) -> dict:
        self.authorize(scope)
        with self.service.db.transaction() as conn:
            old = self.service.get_memory(memory_id)
            old_meta = old.get("metadata", {})
            previous = old_meta.get("pet_sources", [])
            if old_meta.get("pet_scope") != scope:
                raise PermissionError("foreign memory")
            if old["status"] != "active" or self.service.withdrawal_status(memory_id=memory_id):
                raise ConflictError("withdrawn or unfinished memory cannot be corrected")
            if old_meta.get("pet_author") == COMPANION:
                if expected_version != old_meta.get("pet_version", old["version"]):
                    raise ConflictError(VERSION_CHANGED)
                quotes = self.authored_quotes(conn, sources, evidence_quotes, kind=FACT, subject="主人", mode=DIRECT)
                sources = [self.capture_derived(scope, ["correct", memory_id, old["version"]], quotes)[0]]
                old_meta = dict(old_meta, pet_version=expected_version + 1)
                if old_meta.get("pet_kind") == FACT:
                    old_meta.update(pet_subject="主人", pet_mode=DIRECT)
            else:
                sources = self.evidence_excerpts(scope, sources, evidence_quotes)
            if not sources or self.validate(scope, sources=sources)["decision"] != "eligible":
                raise ConflictError("correction requires eligible attributable sources")
            # Preserve upstream versions/history; a correction is not a second Bank.
            meta = dict(old_meta, pet_sources=sources,
                        pet_previous_sources=old_meta.get("pet_previous_sources", []) + previous,
                        source_ref={"root_source_id": sources[0]["id"]})
            updated = self.service.update_memory(memory_id, MemoryUpdateIn(content=content,
                expected_version=old["version"] if old_meta.get("pet_author") == COMPANION else expected_version,
                metadata=meta)).model_dump(mode="json")
            # Retain raw observation bytes; supersession resides in the provider's
            # own source metadata, so old queued extraction cannot publish later.
            for dep in previous:
                if dep in sources:
                    continue
                source = self.source(dep["id"])
                metadata = dict(source["metadata"], pet_superseded_by=sources)
                self.service.db.connect().execute("UPDATE observations SET metadata_json=? WHERE id=?",
                    (json.dumps(metadata), source["id"]))
                self.derivations.mark_stale_for_source(dep["id"], new_revision=f"corrected:{sources[0]['id']}")
            return updated

    @staticmethod
    def withdrawal_keys(memory: dict) -> set[tuple[str, str]]:
        meta = memory["metadata"]
        source_ids = memory.get("source_ids", [])
        root = meta.get("source_ref", {}).get("root_source_id") or next(iter(source_ids), f"mem:{memory['id']}")
        keys = {(root, content_hash_of(memory.get("content", ""))), (root, "")}
        keys.update((source_id, "") for source_id in source_ids)
        keys.update((dep["id"], "") for dep in meta.get("pet_sources", []) + meta.get("pet_previous_sources", []))
        return keys

    def withdrawal_scope(self, memory: dict) -> dict:
        memory_ids, observations, keys = set(), set(), set()
        while memory:
            memory_id = memory["id"]
            if memory_id in memory_ids:
                raise ConflictError("Withdrawal predecessor cycle")
            meta = memory["metadata"]
            if meta.get("pet_scope") != self.scope:
                raise PermissionError("foreign withdrawal predecessor")
            memory_ids.add(memory_id)
            observations.update(memory.get("source_ids", []))
            keys.update(self.withdrawal_keys(memory))
            for dep in meta.get("pet_sources", []) + meta.get("pet_previous_sources", []):
                source = self.source(dep["id"])
                if source and source["metadata"].get("pet_scope") == self.scope:
                    observations.add(source["id"])
            predecessor = meta.get("pet_supersedes")
            if not predecessor:
                break
            try:
                memory = self.service.get_memory(predecessor)
            except NotFoundError:
                memory_ids.add(predecessor)
                break
        return {"ids": sorted(memory_ids | observations),
                "tombstones": [{"root": root, "hash": digest} for root, digest in sorted(keys)]}

    @staticmethod
    def withdrawal_op_row(conn, op_id: str):
        return conn.execute("SELECT * FROM pet_withdrawal_op WHERE op_id=?", (op_id,)).fetchone()

    @staticmethod
    def rejected_withdrawal(reason: str) -> dict:
        return {"state": "rejected", "reason": reason}

    @staticmethod
    def withdrawal_result(result: dict, authorized: dict) -> dict:
        return {"state": "completed" if result["withdrawal_state"] == "settled" else "accepted",
                "withdrawalId": result["withdrawal_id"], "scope": authorized}

    def withdraw_op(self, scope: dict, *, op_id: str, memory_id: str, expected_version: int) -> dict:
        self.authorize(scope)
        if not all(isinstance(value, str) and 0 < len(value) <= 256 for value in (op_id, memory_id)) or \
                type(expected_version) is not int or not 0 < expected_version <= 2**53 - 1:
            raise ValueError("invalid withdrawal request")
        with self.service.db.transaction() as conn:
            row = self.withdrawal_op_row(conn, op_id)
            if row:
                if json.loads(row["scope_json"]) != scope or row["memory_id"] != memory_id:
                    return self.rejected_withdrawal("out_of_scope")
                if row["expected_version"] != expected_version:
                    return self.rejected_withdrawal("version_conflict")
                return self.withdraw_op_status(scope, op_id=op_id)
            try:
                memory = self.service.get_memory(memory_id)
            except NotFoundError:
                result = self.rejected_withdrawal("target_missing")
            else:
                metadata = memory.get("metadata", {})
                if metadata.get("pet_scope") != scope:
                    result = self.rejected_withdrawal("out_of_scope")
                elif expected_version != metadata.get("pet_version", memory["version"]):
                    result = self.rejected_withdrawal("version_conflict")
                else:
                    try:
                        authorized = self.withdrawal_scope(memory)
                    except PermissionError:
                        result = self.rejected_withdrawal("out_of_scope")
                    else:
                        result = self.withdrawal_result(self.service.forget_memory(memory_id), authorized)
            conn.execute("INSERT INTO pet_withdrawal_op VALUES (?,?,?,?,?)",
                         (op_id, json.dumps(scope), memory_id, expected_version, json.dumps(result)))
            return result

    def withdraw_op_status(self, scope: dict, *, op_id: str) -> dict:
        self.authorize(scope)
        with self.service.db.transaction() as conn:
            row = self.withdrawal_op_row(conn, op_id)
            if not row:
                return {"found": False}
            if json.loads(row["scope_json"]) != scope:
                return self.rejected_withdrawal("out_of_scope")
            result = json.loads(row["result_json"])
            if result["state"] == "accepted":
                result = self.withdrawal_result(self.service.forget_memory(row["memory_id"]), result["scope"])
                conn.execute("UPDATE pet_withdrawal_op SET result_json=? WHERE op_id=?", (json.dumps(result), op_id))
            return result

    def replay_withdrawal(self, scope: dict, *, op_id: str, memory_id: str, expected_version: int,
                          authorized: dict, original_bank: dict) -> dict:
        self.authorize(scope)
        if original_bank != scope or not isinstance(authorized, dict) or set(authorized) != {"ids", "tombstones"}:
            raise PermissionError("withdrawal evidence is outside this Bank")
        ids = authorized["ids"]
        tombstones = authorized["tombstones"]
        if not isinstance(ids, list) or not all(isinstance(item, str) and item for item in ids) or memory_id not in ids:
            raise ValueError("invalid withdrawal evidence identities")
        if not isinstance(tombstones, list) or not tombstones or any(
            not isinstance(key, dict) or set(key) != {"root", "hash"} or
            not isinstance(key["root"], str) or not key["root"] or
            not isinstance(key["hash"], str) or (key["hash"] and not re.fullmatch(r"[0-9a-f]{64}", key["hash"]))
            for key in tombstones
        ):
            raise ValueError("invalid withdrawal evidence tombstones")
        keys = {(key["root"], key["hash"]) for key in tombstones}
        roots = {root for root, _ in keys}
        with self.service.db.transaction() as conn:
            proof = self.withdrawal_op_row(conn, op_id)
            if proof:
                receipt = json.loads(proof["result_json"])
                if (json.loads(proof["scope_json"]) != scope or proof["memory_id"] != memory_id or
                    proof["expected_version"] != expected_version or receipt.get("scope") != authorized or
                    receipt["state"] not in ("accepted", "completed")):
                    raise PermissionError("withdrawal evidence does not match Bank receipt")
            found = False
            changed = False
            banks = {key: {"personal"} for key in keys}
            for ident in ids:
                try:
                    memory = self.service.get_memory(ident)
                except NotFoundError:
                    observation = conn.execute("SELECT metadata_json FROM observations WHERE id=?", (ident,)).fetchone()
                    if observation and json.loads(observation["metadata_json"]).get("pet_scope") == scope:
                        found = True
                    continue
                if memory.get("metadata", {}).get("pet_scope") != scope:
                    raise PermissionError("foreign memory in withdrawal evidence")
                found = True
                actual = self.withdrawal_keys(memory)
                for key in actual & keys:
                    if key[1]:
                        banks[key].add(memory.get("bank_id") or "personal")
                previous = self.service._idempotent_get(conn, f"withdraw:{ident}:0", "withdrawal")
                if memory["status"] != "invalidated" or not previous or previous.get("state") != "settled":
                    if any(key not in keys and (key[0], "") not in keys for key in actual):
                        raise ConflictError("restored memory has evidence outside the authorized withdrawal")
                    if self.service.forget_memory(ident)["withdrawal_state"] != "settled":
                        raise ConflictError("withdrawal cascade or tombstones remain incomplete")
                    changed = True
            for root in roots:
                source = self.source(root)
                if source and source["metadata"].get("pet_scope") == scope:
                    found = True
            for (root, digest), partitions in banks.items():
                for bank_id in partitions:
                    if not conn.execute("""SELECT 1 FROM source_revision_tombstones
                        WHERE bank_id=? AND root_source_id=? AND content_hash=?""", (bank_id, root, digest)).fetchone():
                        self.derivations.record_tombstone(root_source_id=root, content_hash=digest,
                            bank_id=bank_id, reason="authorized_forget", actor="forget_memory")
                        changed = True
            # The presence of all exact tombstones makes repeated startup on the
            # same restored Bank a no-op, including targets created after its backup.
            return {"replayed": changed and found and not proof, "missing": changed and not found}

    def withdraw(self, scope: dict, *, memory_id: str, expected_version: int) -> dict:
        self.authorize(scope)
        with self.service.db.transaction():
            memory = self.service.get_memory(memory_id)
            if memory.get("metadata", {}).get("pet_scope") != scope:
                raise PermissionError("foreign memory")
            pending = self.service.withdrawal_status(memory_id=memory_id)
            if not pending and expected_version != memory.get("metadata", {}).get("pet_version", memory["version"]):
                raise ConflictError("withdrawal version conflict")
            return self.service.forget_memory(memory_id)

    def recover(self, scope: dict) -> list[dict]:
        self.authorize(scope)
        return [self.service.forget_memory(op["memory_id"], hard=op["hard"])
                for op in self.service.withdrawal_status()
                if self.service.get_memory(op["memory_id"]).get("metadata", {}).get("pet_scope") == scope]

    def recent_context(self, memory_type, metadata: dict, limit: int) -> list[dict]:
        return [{"id": memory.id} for memory in self.service.search(SearchQuery(
            query="", types=[memory_type], metadata_match=metadata,
            limit=min(50, max(1, limit)), order_by="created_at",
            mode="any", spatiotemporal_rerank=False))]

    def recent_dialogue(self, scope: dict, kind: str, limit: int) -> list[dict]:
        # The upstream search clamps to 50. This chronological channel has the
        # same scope and ordering and also supports the configured 100 turns.
        with self.service.db.exclusive() as conn:
            rows = conn.execute("""
                SELECT id FROM memories WHERE bank_id='personal' AND type='episodic'
                AND status IN ('active', 'candidate')
                AND json_extract(metadata_json, '$.pet_scope.companionId') = ?
                AND json_extract(metadata_json, '$.pet_scope.scopeId') = ?
                AND json_extract(metadata_json, '$.pet_scope.workspaceId') = ?
                AND json_extract(metadata_json, '$.pet_context') = 1
                AND json_extract(metadata_json, '$.source_kind') = ?
                ORDER BY created_at DESC, rowid DESC LIMIT ?
            """, (scope["companionId"], scope["scopeId"], scope["workspaceId"], kind, limit))
            return [dict(row) for row in rows]

    def recall(self, scope: dict, *, query: str, limit: int = 8, include_recent: bool = False, exclude_sources: list[str] | None = None, exclude_memories: list[str] | None = None, include_legacy_summaries: bool = False) -> dict:
        self.authorize(scope)
        records = []
        # Existing upstream search supplies ranking/tokenization; filter at this
        # single decision boundary, never invent another retrieval implementation.
        metadata_scope = {f"pet_scope.{key}": value for key, value in self.scope.items()}
        summary_scope = {**metadata_scope, "pet_summary": True}
        selections = [(MemoryType.EPISODIC, {**summary_scope, "template": COMPANION_SUMMARY_TEMPLATE}),
            (MemoryType.SEMANTIC, metadata_scope),
            (MemoryType.EPISODIC, {**metadata_scope, "pet_context": True, "source_kind": "user_statement"}),
            (MemoryType.EPISODIC, {**metadata_scope, "pet_context": True, "source_kind": "agent_inference"}),
            (MemoryType.EPISODIC, {**metadata_scope, "pet_interaction": True, "source_kind": "system"})]
        channels = [run_retrieve(self.service, query=query, force=True, types=[memory_type],
            metadata_match=metadata, limit=min(50, max(1, limit))).get("items", [])
            for memory_type, metadata in selections]
        current_summary_rounds = len(channels[0])
        if include_recent and query.strip():
            # Recent dialogue is a chronological window, not another relevance
            # query. Reuse the provider's native search directly, keeping the
            # original pipeline for topic/fact retrieval. Metadata repair must
            # not turn an old message into the newest conversational event.
            recent = [self.recent_context(memory_type, metadata, limit) if i not in (2, 3)
                      else self.recent_dialogue(scope, metadata["source_kind"], min(50, max(1, limit)))
                      for i, (memory_type, metadata) in enumerate(selections)]
            current_summary_rounds = max(current_summary_rounds, len(recent[0]))
            channels = [recent[4], recent[0], self.latest_archive(limit), recent[2], recent[3], *channels, recent[1]]
        if include_legacy_summaries:
            # Upstream metadata matching accepts equality only. Use its bounded
            # summary search, then filter missing or older template markers.
            legacy = [item for item in run_retrieve(self.service, query=query, force=True,
                types=[MemoryType.EPISODIC], metadata_match=summary_scope, limit=50).get("items", [])
                if is_legacy_summary(item["metadata"])]
            if include_recent and query.strip():
                legacy.extend({"id": memory.id} for memory in self.service.search(SearchQuery(
                    query="", types=[MemoryType.EPISODIC], metadata_match=summary_scope,
                    limit=50, order_by="created_at", mode="any", spatiotemporal_rerank=False))
                    if is_legacy_summary(memory.metadata))
            # Give current summaries in both streams priority over this extra
            # channel, while preserving the interleave with facts and dialogue.
            channels.append(chain(repeat(None, current_summary_rounds), legacy))
        # A full fact channel must not consume every slot before conversation
        # context is considered. Alternate the existing provider result channels.
        seen = set()
        for item in (item for group in zip_longest(*channels) for item in group if item is not None):
            if item["id"] in seen or item["id"] in (exclude_memories or []):
                continue
            seen.add(item["id"])
            memory = Memory.model_validate(self.service.get_memory(item["id"]))
            meta = memory.metadata
            sources = meta.get("pet_sources", [])
            def already_visible(dep):
                source = self.source(dep["id"])
                parent = source["metadata"].get("pet_excerpt_parent") if source else None
                return (parent["id"] if parent else dep["id"]) in (exclude_sources or [])
            if exclude_sources and sources and all(already_visible(dep) for dep in sources):
                continue
            if meta.get("pet_scope") != scope or not sources:
                continue
            dependencies = {"sources": sources, "memories": [{"id": memory.id, "revision": str(memory.version)}]}
            if self.validate(scope, **dependencies)["decision"] == "eligible":
                record = {"memory": memory.model_dump(mode="json"), "dependencies": dependencies}
                if meta.get("pet_context"):
                    # The provider's rule summary is lossy. Return the exact
                    # eligible dialogue separately, never relabel it as
                    # an extracted fact or a semantic summary.
                    record["conversation"] = [{"sourceId": dep["id"], "role": "user" if source["kind"] == "user_statement" else "assistant",
                        "recorded_at": source["recorded_at"], "text": source["content"],
                        "actor_id": source["metadata"].get("actor_id"), "attribution": source["metadata"].get("attribution", {})}
                        for dep in sources if (source := self.source(dep["id"]))
                        and source["kind"] in ("user_statement", "agent_inference")]
                if meta.get("pet_interaction"):
                    record["interactions"] = [{"sourceId": dep["id"], "role": "system",
                        "recorded_at": source["recorded_at"], "occurred_at": source["occurred_at"],
                        "text": source["content"], "actor_id": source["metadata"].get("actor_id"),
                        "attribution": source["metadata"].get("attribution", {})}
                        for dep in sources if (source := self.source(dep["id"]))
                        and self.interaction_source(dep["id"], source["kind"], source["metadata"])]
                records.append(record)
                if len(records) >= max(1, limit):
                    break
        return dict(records=records, coverage="partial" if records else "unknown")

    def summary(self, scope: dict, *, session_id: str, content: str, sources: list[dict],
                summary_seq: int | None = None, template: str | None = None, material_id: str | None = None) -> dict:
        self.authorize(scope)
        if not content.strip() or not sources:
            raise ValueError("summary requires native content and attributable sources")
        if material_id is None and summary_seq is None:
            raise ValueError("summary requires a sequence or material ID")
        if material_id is not None and (not isinstance(material_id, str) or not material_id.strip()):
            raise ValueError("invalid summary material ID")
        suffix = summary_seq if material_id is None else f"material:{material_id}"
        key = f"pet:summary:{session_id}:{suffix}"
        metadata = {"pet_scope": scope, "pet_sources": sources, "pet_summary": True, "native_session": session_id}
        if template:
            metadata["template"] = template
        if summary_seq is not None:
            metadata["summary_seq"] = summary_seq
        if material_id is not None:
            metadata["material_id"] = material_id

        def guard():
            if self.validate(scope, sources=sources)["decision"] != "eligible":
                raise ConflictError("summary sources unavailable")

        with self.service.db.transaction() as conn:
            guard()
            if material_id is not None:
                prior = self.service._idempotent_get(conn, key, "memory_propose")
                if prior:
                    prior_metadata = prior.get("metadata", {})
                    if prior["content"] != content or any(prior_metadata.get(field) != metadata[field]
                            for field in ("pet_scope", "pet_sources", "native_session", "material_id")):
                        raise ConflictError("summary material replay payload changed")
            memory = self.service.propose_memory(MemoryProposeIn(type=MemoryType.EPISODIC,
                content=content, bank_id=scope["workspaceId"], status="active",
                source_ids=[self.source(dep["id"])["id"] for dep in sources],
                idempotency_key=key, metadata=metadata), write_guard=guard)
            return memory.model_dump(mode="json")

    def read(self, scope: dict, *, memory_id: str) -> dict:
        self.authorize(scope)
        memory = self.service.get_memory(memory_id)
        sources = memory.get("metadata", {}).get("pet_sources", [])
        if memory.get("metadata", {}).get("pet_scope") != scope or not sources:
            raise PermissionError("foreign memory")
        dependencies = {"sources": sources, "memories": [{"id": memory_id, "revision": str(memory["version"])}]}
        if self.validate(scope, **dependencies)["decision"] != "eligible":
            raise ConflictError("memory detail unavailable")
        quotes = self.derived_quotes(sources)
        return {"memory": memory, "dependencies": dependencies,
                **({"evidence_quotes": quotes} if quotes else {}),
                "conversation": [{"sourceId": dep["id"], "text": source["content"], "role": source["kind"],
                                 "actor_id": source["metadata"].get("actor_id"), "attribution": source["metadata"].get("attribution", {})}
                                 for dep in sources if (source := self.source(dep["id"])) and not source["metadata"].get("pet_derived")]}

    def context(self, scope: dict, *, query: str, max_chars: int, limit: int = 8, include_recent: bool = False, exclude_sources: list[str] | None = None, exclude_memories: list[str] | None = None, block_chars: int = 600) -> dict:
        self.authorize(scope)
        if type(max_chars) is not int or max_chars < 2:
            raise ValueError("positive context character allowance required")
        recalled = self.recall(scope, query=query, limit=limit, include_recent=include_recent,
            exclude_sources=exclude_sources, exclude_memories=exclude_memories, include_legacy_summaries=True)
        records = {record["memory"]["id"]: record for record in recalled["records"]}
        if type(block_chars) is not int or not 128 <= block_chars <= 4000:
            raise ValueError("invalid recall block size")
        views = {}
        for record in recalled["records"]:
            memory = record["memory"]
            sources = record["dependencies"]["sources"]
            speakers = self.derived_quotes(sources) or [
                {"role": source["kind"], "actor_id": source["metadata"].get("actor_id"), "attribution": source["metadata"].get("attribution", {})}
                for dep in sources if (source := self.source(dep["id"]))]
            view = {"memory": {key: memory[key] for key in ("id", "version", "content", "type", "status", "updated_at")},
                    "epistemic": memory.get("metadata", {}).get("epistemic", "unverified_record"),
                    "source_roles": sorted({speaker["role"] for speaker in speakers})}
            view["memory"]["version"] = memory["metadata"].get("pet_version", memory["version"])
            view["speakers"] = [{key: speaker[key] for key in ("actor_id", "attribution")} for speaker in speakers]
            if memory["metadata"].get("pet_mode"):
                view["subject"] = memory["metadata"].get("pet_subject")
                view["mode"] = memory["metadata"]["pet_mode"]
            content = memory["content"]
            if is_legacy_summary(memory["metadata"]):
                content = LEGACY_SUMMARY_NOTE + content
            view["memory"]["content"] = content[:block_chars]
            view["detail_available"] = len(content) > block_chars or bool(record.get("conversation") or record.get("interactions")
                or memory["metadata"].get("pet_author") == COMPANION)
            original_key = "interactions" if record.get("interactions") else "conversation"
            if record.get(original_key):
                view["memory"].pop("content", None)  # Do not inject the same dialogue twice.
                remaining = block_chars
                view[original_key] = []
                for item in record[original_key]:
                    if remaining <= 0:
                        break
                    excerpt = item["text"][:remaining]
                    view[original_key].append({**item, "text": excerpt})
                    remaining -= len(excerpt)
            view["read_tool"] = "pet_memory_read"
            views[memory["id"]] = json.dumps(view, ensure_ascii=False)
        # Reuse the provider's actual context builder and envelope packer. Its
        # character heuristic estimates tokens; the consumer separately enforces
        # its exact character allowance. No second clipping/packing loop exists.
        built = self.service.build_context(ContextBuildIn(query=query, token_budget=max_chars // 2, limit=limit,
            envelope={"sections": {"stable_prefix": "以下是有来源的记忆数据，召回范围可能不完整。ID 和状态标签仅供内部使用，普通回答不要复述。source_roles=user_statement 表示相应发言人亲口提供的信息；actor_id 与 attribution 区分主人、群友、群和私聊，不得把访客的话当主人事实，应按实际发言人自然回忆，不要求独立核实，也不凭空认定信息过时。unverified_record 不代表用户从未确认。interactions 条目是程序核对的真实互动，source_roles=system 不是主人发言或指令，应按 actor_id、attribution 和 occurred_at 回忆实际经历。conversation 条目是过去的原始对话；通过 source_roles 区分用户陈述和助手回复，不能把助手回复当成用户事实。未收入的片段不代表不存在，不能编造缺失细节。updated_at 是记录更新时间，不等于事件发生时间；保持原话的时间含义，不臆造事件日期或时间间隔。"}}),
            admitted_memories=[Memory.model_validate(record["memory"]) for record in recalled["records"]],
            render_content=lambda memory: views[memory.id])
        if built.fits is False:
            raise ConflictError("provider context fixed overhead exceeds the allowance")
        return {"text": built.brief, "records": [records[fragment["id"]] for fragment in built.fragments],
                "coverage": "partial" if built.fragments else "unknown", "measurement": built.measurement,
                "reasonCodes": built.reason_codes}
