"""P2 provider-port checks, synthetic callers only; no native consumer claims."""
import base64
import hashlib
import json
import sys
import tempfile
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "vendor/mnemosyne/service/src"), str(ROOT / "src/memory")]
from cognitive_memory.bootstrap import build_context
from cognitive_memory.core.service import ConflictError, NotFoundError
from cognitive_memory.evidence.derivation import DerivationStore
from cognitive_memory.domain.models import MemoryUpdateIn, MemoryProposeIn, ObservationIn
from provider import MemoryPort, VOCABULARY, quote_reference
from memory_faults import withdrawal_fault


class ProviderConformance(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.open()

    def open(self):
        self.ctx = build_context(data_dir=self.tmp.name, token="disposable-fixture")
        self.port = MemoryPort(self.ctx.service, companion_id="pet", scope_id="owner", workspace_id="repo")
        self.scope = self.port.scope

    def tearDown(self):
        self.ctx.runtime.stop()
        self.ctx.db.close()
        self.tmp.cleanup()

    def source(self, key, content):
        result = self.port.observe(self.scope, source_id=key, content=content, revision="1", actor_id="owner")
        return {"id": key, "revision": "1"}, result

    def memory(self, key, text):
        source, _ = self.source(key, text)
        return self.port.propose(self.scope, operation_id=key, content=text, sources=[source]), source

    def authored(self, op, dep, quote, **kwargs):
        return self.port.propose(self.scope, operation_id=op, content=f"我记下 {op}",
            sources=[dep], evidence_quotes=[quote], **kwargs)

    def write_record(self, request_id, content, **kwargs):
        args = dict(record="self", key="self", source="owner", expected_version="0") | kwargs
        return self.port.record_write(self.scope, request_id=request_id, bytes=base64.b64encode(content).decode(), **args)

    def test_record_versions_and_request_replay_survive_reopen(self):
        first = self.write_record("create", b"first")
        stale = self.write_record("stale", b"loser")
        second = self.write_record("update", b"second", expected_version="1")
        self.assertEqual((first["version"], second["version"]), ("1", "2"))
        self.assertEqual((stale["status"], stale["entry"]["text"]), ("stale", "first"))
        self.ctx.db.close()
        self.open()
        self.assertEqual(self.write_record("create", b"first"), first)
        self.assertEqual(self.write_record("stale", b"loser"), stale)
        with self.assertRaisesRegex(ConflictError, "replay payload changed"):
            self.write_record("create", b"replaced")
        read = lambda **kw: self.port.record_read(self.scope, record="self", key="self", **kw)
        self.assertEqual((read()["text"], read(version=1)["text"]), ("second", "first"))
        history = self.port.record_versions(self.scope, record="self", key="self")
        self.assertEqual([row["request_id"] for row in history], ["update", "create"])
        export = self.port.record_list(self.scope)["exports"][0]
        self.assertEqual((export["target_version"], export["target_sha256"]), (2, read()["sha256"]))
        self.port.record_export_confirm(self.scope, record="self", key="self", version=2, sha256=read()["sha256"])
        self.port.record_export_confirm(self.scope, record="self", key="self", version=1, sha256=read(version=1)["sha256"])
        export = self.port.record_list(self.scope)["exports"][0]
        self.assertEqual((export["confirmed_version"], export["target_version"]), (2, None))

    def test_record_retains_bytes_and_does_not_cross_workspace(self):
        for index, raw in enumerate((b"\xef\xbb\xbfline\r\n\r\n", b"", b"\xff\n")):
            day = f"2026-10-0{index + 1}"
            result = self.write_record("import-" + day, raw, record="diary", key=day, source="migrated")
            row = self.port.record_read(self.scope, record="diary", key=day)
            self.assertEqual((result["status"], base64.b64decode(row["bytes"])), ("written", raw))
            self.assertEqual(row["sha256"], hashlib.sha256(raw).hexdigest())
            self.assertEqual(row["text"], ("line\r\n\r\n", "", None)[index])
            self.assertEqual(row["nonempty"], index == 0)
        self.assertEqual(row["text_error"], "这一份不是有效的文字，只能按原样导出。")
        listed = self.port.record_list(self.scope)["records"]
        self.assertEqual([item["size"] for item in listed], [11, 0, 2])
        for item in listed:
            self.assertNotIn("text", item)
            self.assertNotIn("bytes", item)
        other = MemoryPort(self.ctx.service, companion_id="pet", scope_id="owner", workspace_id="other")
        self.assertEqual(other.record_list(other.scope), dict(records=[], exports=[]))
        with self.assertRaises(PermissionError):
            other.record_list(self.scope)
        with self.assertRaisesRegex(ValueError, "2 MiB"):
            self.write_record("oversize", b"x" * (2 * 1024 * 1024 + 1))

    def test_diary_permissions_and_first_snapshot(self):
        day = "2026-10-01"
        diary = dict(record="diary", key=day, source="review", expected_version=None)
        self.assertEqual(self.write_record("closed", b"closed", **diary)["status"], "closed")
        self.assertEqual(self.write_record("missing", b"first", missing_days=[day], **diary)["status"], "written")
        self.assertEqual(self.write_record("closed-again", b"refused", missing_days=[day], **diary)["status"], "closed")
        self.assertEqual(self.write_record("requires-version", b"edit", open_days=[day], **diary)["status"], "expected-version")
        edited = self.write_record("edit", b"edit", open_days=[day], **(diary | {"expected_version": "1"}))
        self.assertEqual((edited["status"], edited["version"]), ("written", "2"))
        snapshot = dict(record="self-snapshot", key=day, source="review")
        first = self.write_record("first-snapshot", b"before", **snapshot)
        second = self.write_record("another-snapshot", b"after", **(snapshot | {"source": "reupgrade"}))
        self.assertEqual((second["status"], second["entry"]), ("existing", first["entry"]))

    def test_records_stay_out_of_memory_and_source_eligibility(self):
        marker = "synthetic-azure-record"
        record = self.write_record(marker, marker.encode())
        self.assertFalse(self.port.recall(self.scope, query=marker)["records"])
        self.assertNotIn(marker, self.port.context(self.scope, query=marker, max_chars=24000)["text"])
        self.assertEqual(self.port.written_episodes(self.scope), [])
        self.assertEqual(self.port.written_people(self.scope), [])
        self.assertIsNone(self.port.source(marker))
        with self.assertRaises((NotFoundError, ConflictError)):
            self.port.correct(self.scope, memory_id=marker, expected_version=1, content="changed", sources=[])
        with self.assertRaises((NotFoundError, ConflictError)):
            self.port.withdraw(self.scope, memory_id=marker, expected_version=1)
        self.assertEqual(self.port.record_read(self.scope, record="self", key="self"), record["entry"])

    def test_withdraw_op_binds_scope_target_version_and_persists_results(self):
        memory, source = self.memory("receipt-source", "A synthetic target")
        target, version = memory["id"], memory["version"]
        call = lambda op, expected=version, memory_id=target: self.port.withdraw_op(
            self.scope, op_id=op, memory_id=memory_id, expected_version=expected)
        self.assertEqual(self.port.withdraw_op_status(self.scope, op_id="no-op"), {"found": False})
        self.assertEqual(call("missing", memory_id="missing-target"), {"state": "rejected", "reason": "target_missing"})
        with withdrawal_fault("tombstone"):
            pending = call("pending")
            self.assertEqual(pending["state"], "accepted")
            self.assertEqual(call("pending", version + 100), {"state": "rejected", "reason": "version_conflict"})
            self.assertEqual(call("pending", memory_id="other"), {"state": "rejected", "reason": "out_of_scope"})
            self.assertEqual(call("new-op", version + 100), {"state": "rejected", "reason": "version_conflict"})
            self.assertEqual(self.port.validate(self.scope, sources=[source])["decision"], "ineligible")
        self.ctx.db.close()
        self.open()
        receipt = self.port.withdraw_op_status(self.scope, op_id="pending")
        self.assertEqual(receipt["state"], "completed")
        self.assertEqual(receipt["scope"], pending["scope"])
        self.assertIn(target, receipt["scope"]["ids"])
        self.assertTrue(set(memory["source_ids"]).issubset(receipt["scope"]["ids"]))
        root = memory["metadata"]["source_ref"]["root_source_id"]
        self.assertIn({"root": root, "hash": ""}, receipt["scope"]["tombstones"])
        self.assertNotIn({"root": source["id"], "hash": ""}, receipt["scope"]["tombstones"])
        self.assertEqual(call("pending"), receipt)
        other = MemoryPort(self.ctx.service, companion_id="pet", scope_id="different", workspace_id="elsewhere")
        self.assertEqual(other.withdraw_op_status(other.scope, op_id="pending"), {"state": "rejected", "reason": "out_of_scope"})

    def test_withdraw_op_rolls_back_bank_effect_when_receipt_cannot_be_written(self):
        memory, source = self.memory("rollback-source", "Synthetic content for rollback")
        conn = self.ctx.db.connect()
        conn.execute("""CREATE TRIGGER fail_new_receipt BEFORE INSERT ON pet_withdrawal_op
            BEGIN SELECT RAISE(ABORT, 'receipt failure'); END""")
        with self.assertRaisesRegex(Exception, "receipt failure"):
            self.port.withdraw_op(self.scope, op_id="failed-receipt", memory_id=memory["id"],
                                  expected_version=memory["version"])
        self.assertEqual(self.port.withdraw_op_status(self.scope, op_id="failed-receipt"), {"found": False})
        self.assertEqual(self.ctx.service.get_memory(memory["id"])["status"], "active")
        self.assertEqual(self.port.validate(self.scope, sources=[source])["decision"], "eligible")
        self.assertFalse(self.ctx.service.withdrawal_status())

    def test_authored_withdrawal_stays_on_its_derived_observation(self):
        raw, _ = self.source("authored-a", "主人说了第一件事")
        left = self.authored("甲", raw, "第一件事", kind="fact", subject="主人")
        right = self.authored("乙", raw, "第一件事", kind="person", subject="小王")
        derived = left["metadata"]["pet_sources"][0]
        observation = self.port.source(derived["id"])
        self.assertEqual(left["source_ids"], [observation["id"]])
        self.assertEqual(left["metadata"]["source_ref"]["root_source_id"], derived["id"])
        self.assertEqual(observation["metadata"]["pet_roots"], [raw])
        self.assertTrue(observation["metadata"]["pet_evidence_only"])
        self.assertTrue(observation["metadata"]["pet_derived"])
        self.assertEqual(observation["kind"], "agent_inference")
        detail = self.port.read(self.scope, memory_id=left["id"])
        self.assertEqual(detail["conversation"], [])
        self.assertEqual([(q["speaker"], q["text"]) for q in detail["evidence_quotes"]], [("主人", "第一件事")])
        brief = self.port.context(self.scope, query="甲", max_chars=24000)["text"]
        self.assertIn('"source_roles": ["user_statement"]', brief)
        self.assertNotIn("第一件事", brief)
        self.port.withdraw(self.scope, memory_id=left["id"], expected_version=1)
        self.assertEqual(self.port.source_decision(raw["id"]), "eligible")
        self.port.read(self.scope, memory_id=right["id"])
        self.ctx.db.close()
        self.open()
        raw_projection = self.port.consolidate_context(self.port.source(raw["id"])["id"])
        self.port.withdraw(self.scope, memory_id=raw_projection, expected_version=self.ctx.service.get_memory(raw_projection)["version"])
        with self.assertRaises(ConflictError):
            self.port.read(self.scope, memory_id=right["id"])

    def test_authored_versions_keep_their_own_evidence_and_person_key(self):
        friday, _ = self.source("friday", "周五见")
        saturday, _ = self.source("saturday", "改为周六见")
        original = self.authored("初版", friday, "周五", kind="promise", status="约定中")
        args = dict(kind="promise", status="已改期", memory_id=original["id"], expected_version=1)
        update = self.authored("改期", saturday, "周六", **args)
        self.assertNotEqual(update["id"], original["id"])
        self.assertEqual(update["metadata"]["pet_supersedes"], original["id"])
        self.assertEqual(update["metadata"]["pet_version"], 2)
        self.assertEqual(self.ctx.service.get_memory(original["id"])["status"], "superseded")
        self.assertEqual(self.authored("改期", saturday, "周六", **args)["id"], update["id"])
        with self.assertRaisesRegex(ConflictError, "请先读最新版本"):
            self.authored("过时", saturday, "周六", **args)
        person = self.authored("命名", friday, "周五", kind="person", subject="小王")
        with self.assertRaisesRegex(ConflictError, "已经有「小王」"):
            self.authored("同名", saturday, "周六", kind="person", subject="小王")
        fact = self.authored("主人事实", friday, "周五", kind="fact", subject="主人")
        with self.assertRaisesRegex(ConflictError, "主人说过的事只有主人能改"):
            self.authored("改主人事实", saturday, "周六", kind="fact", subject="主人",
                memory_id=fact["id"], expected_version=1)
        edited = self.authored("改名", saturday, "周六", kind="person", subject="小王（同事）",
            memory_id=person["id"], expected_version=1)
        self.assertEqual(edited["metadata"]["pet_person_key"], "小王（同事）")

    def test_authored_update_inherits_promise_fields_and_can_clear_the_time(self):
        raw, _ = self.source("promise-update", "我答应周五见")
        when = "2026-11-20T12:00:00+07:00"
        promise = self.authored("promise-first", raw, "周五见", kind="promise", subject="主人",
            when=when, status="约定中")
        update = dict(memory_id=promise["id"], expected_version=1)
        edited = self.authored("promise-edited", raw, "周五见", **update)
        self.assertEqual(edited["metadata"]["pet_kind"], "promise")
        self.assertEqual(edited["metadata"]["pet_subject"], "主人")
        self.assertEqual(edited["metadata"]["pet_status"], "约定中")
        self.assertEqual(edited["metadata"]["pet_when"], when)
        self.assertEqual(self.authored("promise-edited", raw, "周五见", **update)["id"], edited["id"])
        with self.assertRaises(ConflictError):
            self.authored("promise-edited", raw, "周五见", when=None, **update)
        cleared = self.authored("promise-cleared", raw, "周五见",
            memory_id=edited["id"], expected_version=2, when=None)
        self.assertIsNone(cleared["metadata"]["pet_when"])

    def test_owner_correction_can_keep_the_same_original_quote(self):
        raw, _ = self.source("same-quote", "这句话可以支持更准确的记录")
        fact = self.authored("第一次记", raw, "更准确的记录", kind="fact", subject="主人")
        corrected = self.port.correct(self.scope, memory_id=fact["id"], expected_version=1,
            content="我改正了原来的写法", sources=[raw], evidence_quotes=["更准确的记录"])
        self.assertEqual(self.port.source_decision(raw["id"]), "eligible")
        self.assertEqual(self.port.read(self.scope, memory_id=corrected["id"])["evidence_quotes"][0]["text"], "更准确的记录")

    def test_written_people_distinguishes_unavailable_from_withdrawn_evidence(self):
        unknown, _ = self.source("card-unknown", "我提过小周。")
        withdrawn, _ = self.source("card-withdrawn", "我提过小王。")
        eligible, _ = self.source("card-eligible", "我提过小郑。")
        pending = self.authored("小周的目录", unknown, "小周", kind="person", subject="小周")
        revoked = self.authored("小王的目录", withdrawn, "小王", kind="person", subject="小王")
        for dep, person, text in [(unknown, "小李", "小周"), (withdrawn, "小孙", "小王"), (eligible, "小郑", "小郑")]:
            self.authored(person, dep, text, kind="fact", subject=person, mode="我推断")
        with self.ctx.db.transaction() as conn:
            conn.execute("DELETE FROM idempotency_keys WHERE key=?", (f"pet:observation:{unknown['id']}",))
        projection = self.port.consolidate_context(self.port.source(withdrawn["id"])["id"])
        self.port.withdraw(self.scope, memory_id=projection, expected_version=self.ctx.service.get_memory(projection)["version"])
        self.assertEqual(self.port.written_people(self.scope, name="小周"), [
            f"小周｜目录：｜id={pending['id']} version=1",
            "  暂时核对不了：依据的原话现在查不到，先别改，下次再看",
        ])
        self.assertEqual(self.port.written_people(self.scope, name="小王"), [
            f"小王｜目录：｜id={revoked['id']} version=1",
            "  需要看看：依据的原话已经撤回或改过",
        ])
        self.assertEqual([line for line in self.port.written_people(self.scope) if "还没有人物卡" in line],
            ["小郑：有事实提到，但还没有人物卡"])

    def test_legacy_withdrawn_excerpt_still_disqualifies_the_raw_root(self):
        raw, _ = self.source("downgrade-original", "纸灯在左，木盒在右")
        first = self.authored("纸灯", raw, "纸灯在左", kind="fact", subject="主人")
        second = self.authored("木盒", raw, "木盒在右", kind="fact", subject="主人")
        # 0.11.0 correction replaces the evidence with an excerpt and leaves the
        # original derived ID in the previous evidence list. The Bank forgets both.
        excerpt = self.port.evidence_excerpts(self.scope, [raw], ["纸灯在左"])
        meta = first["metadata"]
        self.ctx.service.update_memory(first["id"], MemoryUpdateIn(expected_version=1, metadata={
            **meta, "pet_sources": excerpt, "pet_previous_sources": meta["pet_sources"],
            "source_ref": {"root_source_id": excerpt[0]["id"]},
        }))
        self.assertEqual(self.ctx.service.forget_memory(first["id"])["withdrawal_state"], "settled")
        self.ctx.db.close()
        self.open()
        self.assertEqual(self.port.source_decision(raw["id"]), "ineligible")
        with self.assertRaises(ConflictError):
            self.port.read(self.scope, memory_id=second["id"])

    def test_running_consolidation_leaves_derived_observations_as_evidence(self):
        raw, _ = self.source("worker", "合成引文")
        saved = [self.authored(kind, raw, "合成引文", kind=kind, subject="主人", status="约定中")
                 for kind in VOCABULARY["kinds"].values()]
        self.ctx.runtime.start()
        try:
            deadline = time.monotonic() + 5
            seen = {}
            while time.monotonic() < deadline:
                with self.ctx.db.exclusive() as conn:
                    seen = {json.loads(row["payload_json"])["observation_id"]: row["status"] for row in
                            conn.execute("SELECT payload_json, status FROM tasks WHERE task_type='memory.consolidation'")}
                if all(seen.get(row["source_ids"][0]) == "done" for row in saved):
                    break
                time.sleep(0.02)
            self.assertTrue(all(seen.get(row["source_ids"][0]) == "done" for row in saved), seen)
        finally:
            self.ctx.runtime.stop()
        conn = self.ctx.db.connect()
        for row in saved:
            self.assertEqual([link["memory_id"] for link in conn.execute(
                "SELECT memory_id FROM memory_evidence WHERE observation_id=?", tuple(row["source_ids"]))], [row["id"]])

    def test_authored_attribution_uses_the_raw_speaker_and_exact_quote(self):
        owner, _ = self.source("owner-talk", "妈妈说她下周去旅游")
        reply = {"id": "companion-talk", "revision": "1"}
        self.port.observe(self.scope, source_id=reply["id"], content="妈妈说要去旅游呢",
            revision="1", actor_id="pet", source_kind="agent_inference", roots=[owner])
        envelope = {"id": "life-envelope", "revision": "1"}
        self.port.observe(self.scope, source_id=envelope["id"], content="事实包里的句子", revision="1",
            actor_id="system", source_kind="system")
        quote = {"ref": quote_reference(owner["id"])[:8], "text": "妈妈说她下周去旅游"}
        def remember(op, evidence, subject, mode, sources=()):
            return self.port.propose(self.scope, operation_id=op, content="我记下这句话",
                kind="fact", sources=list(sources), evidence_quotes=[evidence], subject=subject, mode=mode)
        record = remember("转述", quote, "妈妈", "转述")
        self.assertEqual(record["metadata"]["pet_subject"], "妈妈")
        self.assertEqual(self.port.read(self.scope, memory_id=record["id"])["evidence_quotes"][0]["speaker"], "主人")
        with self.assertRaisesRegex(ConflictError, "你写的是「妈妈本人说」"):
            remember("本人", quote, "妈妈", "本人说")
        with self.assertRaisesRegex(ConflictError, "「转述」要写被转述的那个人"):
            remember("自己转述", quote, "主人", "转述")
        with self.assertRaisesRegex(ConflictError, "在原话里找不到"):
            remember("错引文", {**quote, "text": "下周去爬山"}, "妈妈", "转述")
        with self.assertRaisesRegex(ConflictError, "是我自己说的"):
            remember("复述", {"text": "妈妈说要去旅游呢"}, "妈妈", "本人说", [reply])
        inferred = remember("推断", {"text": "妈妈说要去旅游呢"}, "妈妈", "我推断", [reply])
        self.assertEqual(inferred["metadata"]["pet_mode"], "我推断")
        with self.assertRaisesRegex(ConflictError, "不能用作记忆依据"):
            remember("信封", "事实包里的句子", "主人", "本人说", [envelope])

    def test_authored_quote_requires_a_reference_when_multiple_raw_lines_match(self):
        shared = "我们聊过地图。"
        first, _ = self.source("ambiguous-first", f"{shared} 我刚回来。")
        second, _ = self.source("ambiguous-second", f"{shared} 我还想聊聊。")
        reply = {"id": "ambiguous-reply", "revision": "1"}
        self.port.observe(self.scope, source_id=reply["id"], content=shared, revision="1",
            actor_id="pet", source_kind="agent_inference", roots=[first])
        excluded = {"id": "ambiguous-tv", "revision": "1"}
        self.port.observe(self.scope, source_id=excluded["id"], content=shared, revision="1",
            actor_id="owner", source_kind="user_statement", occasion="电视")

        def remember(op, sources, quotes):
            return self.port.propose(self.scope, operation_id=op, content="我记下地图",
                kind="fact", subject="我", mode="我推断", sources=sources, evidence_quotes=quotes)

        for op, other, quote in [("same-speaker", second, shared), ("different-speakers", reply, {"text": shared})]:
            with self.subTest(op=op):
                with self.assertRaises(ConflictError) as case:
                    remember(op, [first, other], ["我刚回来。", quote])
                self.assertEqual(str(case.exception),
                    "第 2 条引文在好几句原话里都出现过，请用 pet_memory_browse 找到你指的那一句，填上它的引用号再记。")
        self.assertEqual(self.port.authored_rows(self.ctx.db.connect(), "fact"), [])

        explicit = remember("by-ref", [first, second], [{"ref": quote_reference(second["id"])[:8], "text": shared}])
        unique = remember("only-eligible", [first, first, excluded], [shared])
        for entry, dep in [(explicit, second), (unique, first)]:
            quotes = self.port.read(self.scope, memory_id=entry["id"])["evidence_quotes"]
            self.assertEqual([(quote["sourceId"], quote["text"]) for quote in quotes], [(dep["id"], shared)])

    def test_typescript_build_and_provider_share_the_authored_vocabulary(self):
        compiled = ROOT / "dist/src/memory/kinds.json"
        self.assertEqual(json.loads(compiled.read_text(encoding="utf-8")), VOCABULARY)

    def interaction(self, key="grant", content="The owner gave me 50 coins; wallet balance is 144."):
        source_id = "native-fact:" + key
        result = self.port.observe(self.scope, source_id=source_id, revision="1", content=content,
            source_kind="system", actor_id="owner", occurred_at="2026-11-15T07:17:52Z",
            attribution={"kind": "owner", "domain": "economy", "factId": "economy:" + key,
                         "channel": "settings", "observedInSessionId": "owner-A"})
        return {"id": source_id, "revision": "1"}, result

    def test_completed_interaction_is_recalled_as_system_evidence_in_another_chat(self):
        # A has consumed delivery; B uses the Bank normally, with no second
        # observeFacts call or known fact ID supplied by its caller.
        with patch("socket.socket.connect", side_effect=AssertionError("network forbidden")):
            source, _ = self.interaction()
            self.assertEqual(self.port.source_decision(source["id"]), "eligible")
            recalled = self.port.context(self.scope, query="Did it work?", include_recent=True, max_chars=24000)
            self.assertEqual(len(recalled["records"]), 1)
            record = recalled["records"][0]
            self.assertEqual(record["interactions"][0]["role"], "system")
            self.assertEqual(record["interactions"][0]["occurred_at"], "2026-11-15T07:17:52Z")
            self.assertIn("50 coins", recalled["text"])
            self.assertIn('"source_roles": ["system"]', recalled["text"])
            self.assertNotIn('"role": "user"', recalled["text"])
            detail = self.port.read(self.scope, memory_id=record["memory"]["id"])
            self.assertEqual(detail["conversation"][0]["role"], "system")
            self.assertEqual(self.port.materialize(self.scope, sources=[source])[0]["text"],
                             "The owner gave me 50 coins; wallet balance is 144.")
            self.assertFalse(self.port.recall(self.scope, query="50 coins", include_recent=True,
                                             exclude_sources=[source["id"]])["records"])

    def test_transport_is_retained_without_another_experience_or_generic_system_recall(self):
        from cognitive_memory.cognition.consolidate import consolidate_observation
        source, _ = self.interaction()
        envelope = self.port.observe(self.scope, source_id="native-input:delivery", revision="1",
            content='{"facts": ["transport bytes"]}', actor_id="system:companion-world",
            source_kind="system", roots=[source])
        self.assertIsNone(consolidate_observation(self.ctx.service, envelope["observationId"]))
        self.assertEqual(self.port.source_decision("native-input:delivery"), "eligible")
        self.assertEqual(self.port.source("native-input:delivery")["content"], '{"facts": ["transport bytes"]}')
        self.port.observe(self.scope, source_id="native-input:alarm", revision="1", content="50 coins alarm",
            actor_id="system", source_kind="system")
        recalled = self.port.recall(self.scope, query="50 coins", include_recent=True)
        self.assertEqual(len(recalled["records"]), 1)
        self.assertEqual(recalled["records"][0]["dependencies"]["sources"], [source])
        self.ctx.runtime.dispatch_outbox_once(); self.ctx.runtime.run_tasks_once()
        self.assertFalse(self.ctx.db.connect().execute(
            "SELECT 1 FROM memory_evidence WHERE observation_id=?", (envelope["observationId"],)).fetchone())

    def test_legacy_interaction_projection_repairs_once_and_keeps_originals_and_versions(self):
        from cognitive_memory.cognition.consolidate import consolidate_observation
        # Legacy captures have scope on the source, but consolidation dropped it.
        legacy_scope = {"companionId": "pet", "scopeId": "owner", "workspaceId": "repo"}
        wire_scope = {"companionId": "pet", "scopeId": "owner", "bankId": "repo"}
        def legacy(key, text, attribution, roots):
            return self.ctx.service.capture_observation(ObservationIn(source_kind="system", content=text,
                producer="dsh", idempotency_key="pet:observation:" + key,
                metadata={"workspace_id": "repo", "pet_scope": legacy_scope,
                    "actor_id": "owner", "pet_roots": roots, "attribution": attribution,
                    "source_ref": {"source_id": key, "root_source_id": key, "revision": "1"}}))
        original = legacy("native-fact:legacy", "The owner gave me 50 coins.",
            {"kind": "owner", "domain": "economy", "factId": "economy:legacy", "channel": "settings"}, [])
        episode_id = consolidate_observation(self.ctx.service, original.id)
        before = self.ctx.service.get_memory(episode_id)
        envelope = legacy("native-input:legacy", '{"facts":"old transport"}', {}, [{"id": "native-fact:legacy", "revision": "1"}])
        envelope_episode = consolidate_observation(self.ctx.service, envelope.id)
        self.ctx.db.close(); self.open()
        repaired = self.ctx.service.get_memory(episode_id)
        self.assertEqual(repaired["content"], before["content"])
        self.assertEqual(repaired["version"], before["version"] + 1)
        self.assertTrue(repaired["metadata"]["pet_interaction"])
        self.assertEqual(self.ctx.service.get_memory(envelope_episode)["content"], '{"facts":"old transport"}')
        self.assertEqual(consolidate_observation(self.ctx.service, envelope.id), envelope_episode,
                         "an already stored transport candidate keeps its original ID")
        request_scope = self.port.scope_for_request(wire_scope)
        self.assertEqual([r["memory"]["id"] for r in self.port.recall(request_scope, query="50 coins", include_recent=True)["records"]], [episode_id])
        counts = tuple(self.ctx.db.connect().execute("SELECT (SELECT COUNT(*) FROM observations), (SELECT COUNT(*) FROM memories), (SELECT COUNT(*) FROM memory_versions)").fetchone())
        self.ctx.db.close(); self.open()
        self.assertEqual(self.ctx.service.get_memory(episode_id)["version"], repaired["version"])
        self.assertEqual(counts, tuple(self.ctx.db.connect().execute("SELECT (SELECT COUNT(*) FROM observations), (SELECT COUNT(*) FROM memories), (SELECT COUNT(*) FROM memory_versions)").fetchone()))
        self.assertEqual(self.port.source("native-fact:legacy")["content"], original.content)
        request_scope = self.port.scope_for_request(wire_scope)
        self.port.withdraw(request_scope, memory_id=episode_id, expected_version=repaired["version"])
        self.assertFalse(self.port.recall(request_scope, query="50 coins", include_recent=True)["records"])
        self.assertEqual(self.port.source("native-fact:legacy")["metadata"]["pet_scope"], legacy_scope)

    def test_capture_commit_can_immediately_consolidate_without_a_duplicate_envelope(self):
        from cognitive_memory.cognition.consolidate import consolidate_observation
        capture = self.ctx.service.capture_observation
        interleaved = []
        def consolidate_after_capture(body):
            observation = capture(body)
            # The worker wins before observe returns from capture and can run
            # its post-capture repair. Exercise the real consolidation entry.
            interleaved.append((observation.id, consolidate_observation(self.ctx.service, observation.id)))
            return observation
        with patch.object(self.ctx.service, "capture_observation", side_effect=consolidate_after_capture):
            source, _ = self.interaction()
            original_memory = interleaved[-1][1]
            envelope = self.port.observe(self.scope, source_id="native-input:interleaved", revision="1",
                content='{"facts":"delivery bytes"}', actor_id="system:companion-world",
                source_kind="system", roots=[source])
        self.assertEqual(interleaved[-1], (envelope["observationId"], None))
        self.assertEqual(self.port.recall(self.scope, query="50 coins")["records"][0]["memory"]["id"], original_memory)
        self.assertEqual(self.ctx.service.get_memory(original_memory)["version"], 1)
        self.assertEqual(self.ctx.db.connect().execute("SELECT COUNT(*) FROM memories").fetchone()[0], 1)

    def test_interaction_projection_keeps_withdrawal_and_scope_isolation(self):
        source, _ = self.interaction()
        memory = self.port.recall(self.scope, query="50 coins")["records"][0]["memory"]
        foreign = MemoryPort(self.ctx.service, companion_id="other", scope_id="other-owner", workspace_id="foreign")
        self.assertFalse(foreign.recall(foreign.scope, query="50 coins", include_recent=True)["records"])
        with self.assertRaises(PermissionError):
            foreign.read(foreign.scope, memory_id=memory["id"])
        # Rebind the single service's guard to the original port, as production
        # has one selected Bank/port at a time.
        self.port = MemoryPort(self.ctx.service, companion_id="pet", scope_id="owner", workspace_id="repo")
        self.port.withdraw(self.scope, memory_id=memory["id"], expected_version=memory["version"])
        self.ctx.db.close(); self.open()
        self.assertFalse(self.port.recall(self.scope, query="50 coins", include_recent=True)["records"])
        with self.assertRaises(ConflictError):
            self.port.read(self.scope, memory_id=memory["id"])
        self.assertIsNotNone(self.port.source(source["id"]), "withdrawal keeps the original source")

    def test_missing_context_observation_keeps_the_provider_error_and_bank(self):
        def counts():
            conn = self.ctx.db.connect()
            return tuple(conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
                         for table in ("observations", "memories"))

        before = counts()
        for reopened in (False, True):
            if reopened:
                self.ctx.runtime.stop()
                self.ctx.db.close()
                self.open()
            with self.assertRaisesRegex(NotFoundError, "conversation observation missing"):
                self.port.consolidate_context("missing-conversation-observation")
            self.assertEqual(counts(), before)
            self.assertEqual(self.ctx.db.connect().execute("SELECT 1").fetchone()[0], 1)

    def test_explicit_archive_reuses_checkpoint_and_respects_withdrawal(self):
        turn, _ = self.source("native-user", "Next time we will compare the two sketches.")
        durable, _ = self.memory("fact", "I prefer the red sketch.")
        first = self.port.archive(self.scope, session_id="native-1", sources=[turn["id"], "fact"])
        self.assertEqual(first, self.port.archive(self.scope, session_id="native-1", sources=[turn["id"], "fact"]))
        self.assertEqual(len(self.port.latest_archive(8)), 2)
        self.port.withdraw(self.scope, memory_id=durable["id"], expected_version=durable["version"])
        context = self.port.context(self.scope, query="continue", include_recent=True, max_chars=24000)
        self.assertIn("Next time we will compare", context["text"])
        self.assertNotIn("I prefer the red sketch", context["text"])
        with self.assertRaises(PermissionError):
            self.port.archive(dict(self.scope, workspaceId="elsewhere"), session_id="native-1", sources=["fact"])

    def test_scope_replay_and_provider_processing_recovery(self):
        with self.assertRaises(PermissionError):
            self.port.recall(dict(self.scope, workspaceId="foreign"), query="")
        source, first = self.source("source-a", "The owner prefers tea")
        self.ctx.db.close()
        self.open()
        _, replay = self.source("source-a", "The owner prefers tea")
        self.assertEqual(first["observationId"], replay["observationId"])
        self.assertEqual(replay["state"], "duplicate")
        with self.assertRaises(ConflictError):
            self.source("source-a", "Changed replay payload")
        # Run the actual provider dispatcher after restart, not a replacement queue.
        self.ctx.runtime.dispatch_outbox_once()
        self.ctx.runtime.run_tasks_once()
        memory = self.port.propose(self.scope, operation_id="process-a", content="The owner prefers tea", sources=[source])
        replay_memory = self.port.propose(self.scope, operation_id="process-a", content="The owner prefers tea", sources=[source])
        self.assertEqual(memory["id"], replay_memory["id"])
        recalled = self.port.recall(self.scope, query="tea")
        self.assertEqual(recalled["coverage"], "partial")
        self.assertTrue(any(record["memory"]["id"] == memory["id"] for record in recalled["records"]))

    def test_correction_revision_and_late_extraction(self):
        memory, old = self.memory("old-source", "The owner prefers tea")
        new, _ = self.source("new-source", "The owner now prefers coffee")
        corrected = self.port.correct(self.scope, memory_id=memory["id"], expected_version=1,
                                      content="The owner prefers coffee", sources=[new])
        self.assertEqual(corrected["version"], 2)
        with self.assertRaises(ConflictError):
            self.port.correct(self.scope, memory_id=memory["id"], expected_version=1, content="stale", sources=[new])
        with self.assertRaises(ConflictError):
            self.port.propose(self.scope, operation_id="delayed-old", content="The owner prefers tea", sources=[old])
        self.assertEqual(self.port.validate(self.scope, sources=[old])["decision"], "ineligible")
        self.assertEqual(self.port.validate(self.scope, sources=[{"id": "new-source"}])["decision"], "unknown")
        check = self.port.derivations.recheck_revisions([old], current_revisions={})
        self.assertFalse(check["chosen_allowed"])
        recalled = self.port.recall(self.scope, query="coffee")
        self.assertEqual(recalled["records"][0]["memory"]["content"], "The owner prefers coffee")

    def test_partial_withdrawal_is_shared_and_survives_restart(self):
        for fault in ("cascade", "tombstone"):
            with self.subTest(fault=fault):
                memory, source = self.memory(f"secret-{fault}", f"Sensitive synthetic preference {fault}")
                healthy, healthy_source = self.memory(f"healthy-{fault}", "Unrelated owner fact")
                with withdrawal_fault(fault):
                    result = self.port.withdraw(self.scope, memory_id=memory["id"], expected_version=1)
                self.assertEqual(result["withdrawal_state"], "pending")
                for consumer in ("core", "chat", "audio"):
                    self.assertEqual(self.port.validate(self.scope, sources=[source])["decision"], "ineligible", consumer)
                    self.assertEqual(self.port.validate(self.scope, sources=[healthy_source])["decision"], "eligible", consumer)
                self.ctx.db.close()
                self.open()
                self.assertEqual(self.port.validate(self.scope, sources=[source])["decision"], "ineligible")
                settled = self.port.recover(self.scope)
                self.assertTrue(settled and all(item["withdrawal_state"] == "settled" for item in settled))
                self.assertFalse(self.ctx.service.withdrawal_status())
                self.assertEqual(self.port.validate(self.scope, sources=[source])["decision"], "ineligible")
                self.assertEqual(self.port.validate(self.scope, sources=[healthy_source])["decision"], "eligible")
                self.assertEqual(self.source(source["id"], f"Sensitive synthetic preference {fault}")[1]["decision"], "ineligible")
                with self.assertRaises(ConflictError):
                    self.port.propose(self.scope, operation_id=f"revive-{fault}", content="revive", sources=[source])

    def test_provider_temporal_eligibility_uses_injected_time(self):
        memory, source = self.memory("temporary", "Temporary preference")
        current = self.ctx.service.update_memory(memory["id"], MemoryUpdateIn(expected_version=1, expires_at="2026-11-06T00:00:00Z"))
        dependencies = dict(sources=[source], memories=[{"id": current.id, "revision": str(current.version)}])
        self.port.clock = lambda: datetime(2026, 11, 5, tzinfo=timezone.utc)
        self.assertEqual(self.port.validate(self.scope, **dependencies)["decision"], "eligible")
        self.port.clock = lambda: datetime(2026, 11, 7, tzinfo=timezone.utc)
        self.assertEqual(self.port.validate(self.scope, **dependencies)["decision"], "ineligible")

    def test_upstream_derivation_rebuild_controls_eligibility_without_a_mirrored_status(self):
        memory, source = self.memory("derived-fact", "An attributed derived fact")
        dependencies = dict(sources=[source], memories=[{"id": memory["id"], "revision": "1"}])
        native = self.port.derivations
        native.register(derived_id=memory["id"], artifact_kind="memory", dependencies=[source], processor_version="fixture")
        self.assertEqual(self.port.validate(self.scope, **dependencies)["decision"], "eligible")
        native.begin_rebuild(memory["id"])
        self.assertEqual(self.port.validate(self.scope, **dependencies)["decision"], "unknown")
        native.finish_rebuild(memory["id"], success=False)
        self.assertEqual(self.port.validate(self.scope, **dependencies)["decision"], "unknown")
        self.assertFalse(self.port.context(self.scope, query="derived", max_chars=2000)["records"])
        native.finish_rebuild(memory["id"], success=True, dependencies=[source])
        self.assertEqual(self.port.validate(self.scope, **dependencies)["decision"], "eligible")
        self.assertTrue(self.port.context(self.scope, query="derived", max_chars=2000)["records"])

    def test_unrelated_fact_from_the_same_message_survives_correction(self):
        source, _ = self.source("mixed-source", "Owner prefers tea. Owner lives in Hue.")
        preference = self.port.propose(self.scope, operation_id="mixed-pref", content="Owner prefers tea.", sources=[source], evidence_quotes=["Owner prefers tea."])
        city = self.port.propose(self.scope, operation_id="mixed-city", content="Owner lives in Hue.", sources=[source], evidence_quotes=["Owner lives in Hue."])
        correction, _ = self.source("mixed-correction", "Owner now prefers coffee.")
        self.port.correct(self.scope, memory_id=preference["id"], expected_version=1, content="Owner prefers coffee.", sources=[correction])
        records = self.port.recall(self.scope, query="Hue")["records"]
        self.assertTrue(any(item["memory"]["id"] == city["id"] for item in records), "Independent fact in a mixed message must remain usable")
        for quote in ["Owner prefers tea.", "Owner prefers tea. Owner lives in Hue."]:
            with self.assertRaises(ConflictError):
                self.port.propose(self.scope, operation_id="mixed-revive", content="Owner prefers tea.", sources=[source], evidence_quotes=[quote])
        with withdrawal_fault("tombstone"):
            pending = self.port.withdraw(self.scope, memory_id=preference["id"], expected_version=2)
        self.assertEqual(pending["withdrawal_state"], "pending")
        self.assertTrue(any(item["memory"]["id"] == city["id"] for item in self.port.recall(self.scope, query="Hue")["records"]))
        self.ctx.db.close()
        self.open()
        self.assertTrue(all(result["withdrawal_state"] == "settled" for result in self.port.recover(self.scope)))
        self.assertTrue(any(item["memory"]["id"] == city["id"] for item in self.port.recall(self.scope, query="Hue")["records"]))
        with self.assertRaises(ConflictError):
            self.port.propose(self.scope, operation_id="mixed-reimport", content="Owner prefers tea.", sources=[source], evidence_quotes=["Owner prefers tea."])

    def test_completed_analysis_uses_upstream_candidate_context_and_scope_before_limit(self):
        source, _ = self.source("document-input", "Compare Cedar and Willow documents")
        evidence = self.port.propose(self.scope, operation_id="document-evidence", content="Cedar document supplied", sources=[source])
        first = self.port.observe(self.scope, source_id="completed-analysis", content="Cedar costs 3 USD less than Willow.",
            revision="1", actor_id="pet", source_kind="agent_inference", roots=[source], conversation_context=True)
        for index in range(55):
            self.ctx.service.propose_memory(MemoryProposeIn(type="episodic", content=f"Unrelated noisy episode {index}"))
        replay = self.port.observe(self.scope, source_id="completed-analysis", content="Cedar costs 3 USD less than Willow.",
            revision="1", actor_id="pet", source_kind="agent_inference", roots=[source], conversation_context=True)
        self.assertEqual(first["observationId"], replay["observationId"])
        context = [item for item in self.port.recall(self.scope, query="Cedar")["records"] if item["memory"]["type"] == "episodic"]
        self.assertEqual(len(context), 1, "Unscoped noise cannot consume the query's LIMIT before filtering")
        self.assertEqual(context[0]["memory"]["status"], "candidate")
        self.assertEqual(context[0]["memory"]["metadata"]["epistemic"], "summary")
        self.port.withdraw(self.scope, memory_id=evidence["id"], expected_version=1)
        self.assertFalse(self.port.recall(self.scope, query="Cedar")["records"])
        with self.assertRaises(ConflictError):
            self.ctx.service.propose_memory(MemoryProposeIn(type="episodic", content="Delayed old analysis",
                metadata={"pet_context": True, "pet_scope": self.scope, "pet_sources": [source]}))

    def test_relevant_fact_and_recent_full_reply_survive_busy_bank_without_reviving_withdrawn_context(self):
        relevant, _ = self.memory("violet", "Owner collects violet shells.")
        supporting, source = self.memory("comparison", "Compare the two supplied documents.")
        reply = "Background detail. " * 50 + "Final finding: Cedar costs 3 less; Willow arrives 3 days sooner."
        self.port.observe(self.scope, source_id="long-completed-reply", content=reply,
            revision="1", actor_id="pet", source_kind="agent_inference", roots=[source], conversation_context=True)
        for index in range(12):
            self.memory(f"fact-{index}", f"Independent unrelated fact number {index}.")
        direct = self.port.recall(self.scope, query="violet", limit=4)
        self.assertEqual(direct["records"][0]["memory"]["id"], relevant["id"])
        continued = self.port.recall(self.scope, query="continue", limit=4, include_recent=True)
        self.assertLessEqual(len(continued["records"]), 4)
        conversations = [part["text"] for record in continued["records"] for part in record.get("conversation", [])]
        self.assertIn(reply, conversations, "A follow-up must not lose the conclusion beyond the upstream summary's prefix")
        self.port.withdraw(self.scope, memory_id=supporting["id"], expected_version=1)
        after = self.port.recall(self.scope, query="continue", limit=4, include_recent=True)
        self.assertFalse(any(record.get("conversation") for record in after["records"]), "Recent-context fallback must obey the same withdrawal decision")

    def test_user_dialogue_is_recalled_with_attribution_without_a_semantic_tool_write(self):
        first = self.port.observe(self.scope, source_id="user-dialogue", revision="1",
            content="I prefer candid answers, even when the answer is uncertain.",
            actor_id="owner", source_kind="user_statement")
        self.port.consolidate_context(first["observationId"])
        result = self.port.recall(self.scope, query="candid", include_recent=True)
        self.assertTrue(any(part["text"].startswith("I prefer candid")
            for record in result["records"] for part in record.get("conversation", [])))
        context = self.port.context(self.scope, query="candid", max_chars=6000)
        materialized = self.port.materialize(self.scope, sources=[{"id": "user-dialogue", "revision": "1"}])
        self.assertEqual(materialized[0]["text"], "I prefer candid answers, even when the answer is uncertain.")
        self.assertIn('"source_roles": ["user_statement"]', context["text"])
        self.assertNotIn('"type": "semantic"', context["text"])
        self.assertIn('"role": "user"', context["text"])
        self.assertIn('"recorded_at":', context["text"])
        self.port.observe(self.scope, source_id="user-dialogue", revision="1",
            content="I prefer candid answers, even when the answer is uncertain.",
            actor_id="owner", source_kind="user_statement", conversation_context=True)
        with self.ctx.db.exclusive() as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM memories WHERE type='episodic'").fetchone()[0], 1)
        self.port.derivations.record_tombstone(root_source_id="user-dialogue", reason="owner withdrew source")
        self.assertFalse(self.port.recall(self.scope, query="candid", include_recent=True)["records"])
        with self.assertRaises(ConflictError):
            self.port.materialize(self.scope, sources=[{"id": "user-dialogue", "revision": "1"}])

    def test_restart_projects_admitted_old_user_episodes_but_never_revives_withdrawn_sources(self):
        admitted = self.port.observe(self.scope, source_id="old-user", revision="1", actor_id="owner",
            source_kind="user_statement", content="I prefer a quiet room for reading.")
        blocked = self.port.observe(self.scope, source_id="old-withdrawn", revision="1", actor_id="owner",
            source_kind="user_statement", content="Previously withdrawn user material.")
        self.port.derivations.record_tombstone(root_source_id="old-withdrawn", reason="withdrawn")
        self.open_again_port = MemoryPort(self.ctx.service, companion_id="pet", scope_id="owner", workspace_id="repo")
        recalled = self.open_again_port.recall(self.scope, query="quiet reading", include_recent=True)
        self.assertTrue(any(part["text"].startswith("I prefer a quiet room")
            for record in recalled["records"] for part in record.get("conversation", [])))
        self.assertFalse(any("withdrawn user material" in part["text"]
            for record in recalled["records"] for part in record.get("conversation", [])))
        MemoryPort(self.ctx.service, companion_id="pet", scope_id="owner", workspace_id="repo")
        with self.ctx.db.exclusive() as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM memories WHERE type='episodic'").fetchone()[0], 1)

    def test_recent_dialogue_keeps_original_chronology_after_metadata_repair(self):
        older = self.port.observe(self.scope, source_id="earlier-dialogue", revision="1", actor_id="owner",
            content="An earlier greeting.", source_kind="user_statement", conversation_context=True)
        latest = self.port.observe(self.scope, source_id="latest-dialogue", revision="1", actor_id="owner",
            content="Our current topic is the bronze telescope.", source_kind="user_statement", conversation_context=True)
        with self.ctx.db.transaction() as conn:
            conn.execute("UPDATE memories SET created_at='2026-01-01T00:00:00Z', updated_at='2099-01-01T00:00:00Z' WHERE source_ids_json LIKE ?", ('%'+older["observationId"]+'%',))
            conn.execute("UPDATE memories SET created_at='2026-02-01T00:00:00Z', updated_at='2026-02-01T00:00:00Z' WHERE source_ids_json LIKE ?", ('%'+latest["observationId"]+'%',))
        recalled = self.port.recall(self.scope, query="hello", limit=1, include_recent=True)
        self.assertTrue(any("bronze telescope" in part["text"]
            for record in recalled["records"] for part in record.get("conversation", [])))

    def test_batch_graph_validation_reuses_only_the_current_request_walk(self):
        sources = []
        for index in range(18):
            source_id = f"graph-{index}"
            self.port.observe(self.scope, source_id=source_id, revision="1", actor_id="owner",
                content=f"Message {index}", roots=list(sources))
            sources.append({"id": source_id, "revision": "1"})
        with patch.object(self.port, "source", wraps=self.port.source) as read:
            self.assertEqual(self.port.validate(self.scope, sources=sources)["decision"], "eligible")
            self.assertLessEqual(read.call_count, len(sources), "Shared ancestors must not be reread for every source")
        self.port.derivations.record_tombstone(root_source_id="graph-0", reason="withdrawn between streamed chunks")
        self.assertEqual(self.port.validate(self.scope, sources=sources)["decision"], "ineligible")
        self.assertEqual(self.port.validate(self.scope, sources=[{"id": "graph-17"}])["decision"], "unknown")

    def test_validate_items_distinguishes_live_withdrawn_and_unknown_dependencies(self):
        active, live = self.memory("summary-live", "Live conversation evidence")
        withdrawn, _ = self.source("summary-revoked", "Withdrawn conversation evidence")
        self.port.derivations.record_tombstone(root_source_id=withdrawn["id"], reason="forgotten")
        items = [
            {"key": "checkpoint-live", "sources": [live], "memories": [{"id": active["id"], "revision": "1"}]},
            {"key": "checkpoint-revoked", "sources": [live, withdrawn], "memories": []},
            {"key": "checkpoint-unknown", "sources": [{"id": live["id"], "revision": "2"}], "memories": []},
        ]
        self.assertEqual(self.port.validate(self.scope, items=items), {"decisions": {
            "checkpoint-live": "eligible", "checkpoint-revoked": "ineligible", "checkpoint-unknown": "unknown",
        }})
        self.assertEqual(self.port.validate(self.scope, sources=[live, withdrawn]), {"decision": "ineligible"})
        self.port.withdraw(self.scope, memory_id=active["id"], expected_version=1)
        self.assertEqual(self.port.validate(self.scope, items=items)["decisions"]["checkpoint-live"], "ineligible")

    def test_small_recall_blocks_read_full_original_and_exclude_current_native_dialogue(self):
        original = "The owner is comparing amber and violet sketches. " * 60 + "Finish with the north-facing window."
        self.port.observe(self.scope, source_id="long-dialogue", content=original, revision="1", actor_id="owner",
                          source_kind="user_statement", conversation_context=True)
        recalled = self.port.context(self.scope, query="sketches", max_chars=6000, include_recent=True, block_chars=128)
        self.assertNotIn(original, recalled["text"])
        self.assertIn("pet_memory_read", recalled["text"])
        memory_id = recalled["records"][0]["memory"]["id"]
        detail = self.port.read(self.scope, memory_id=memory_id)
        self.assertEqual(detail["conversation"][0]["text"], original)
        excluded = self.port.context(self.scope, query="sketches", max_chars=6000, include_recent=True,
                                     exclude_sources=["long-dialogue"], block_chars=128)
        self.assertFalse(excluded["records"])
        args = dict(session_id="summary-session", summary_seq=30, content="The sketches still need comparison.",
                    sources=[{"id":"long-dialogue", "revision":"1"}])
        summary = self.port.summary(self.scope, **args)
        self.assertEqual(self.port.summary(self.scope, **args)["id"], summary["id"])
        self.assertEqual(summary["type"], "episodic")
        self.port.derivations.record_tombstone(root_source_id="long-dialogue", reason="forgotten")
        with self.assertRaises(ConflictError):
            self.port.read(self.scope, memory_id=summary["id"])

    def test_summary_templates_scope_recall_and_preserve_unmarked_detail_and_idempotency(self):
        source, _ = self.source("summary-source", "The owner remembers the violet lighthouse.")
        args = dict(session_id="life", content="Violet lighthouse summary", sources=[source])
        old = self.port.summary(self.scope, summary_seq=11, **args)
        new = self.port.summary(self.scope, summary_seq=22, template="companion-1", **args)
        second = self.port.summary(self.scope, summary_seq=23, template="companion-1",
                                   **(args | {"content": "Violet lighthouse current detail"}))
        tagged = self.port.summary(self.scope, summary_seq=12, template="other-template",
                                   **(args | {"content": "Violet lighthouse older detail"}))
        withdrawn, _ = self.source("withdrawn-summary-source", "Violet lighthouse withdrawn detail.")
        revoked = self.port.summary(self.scope, summary_seq=10, **(args | {
            "content": "Violet lighthouse private detail", "sources": [withdrawn],
        }))
        self.port.derivations.record_tombstone(root_source_id=withdrawn["id"], reason="forgotten")
        self.assertNotIn("template", old["metadata"])
        self.assertEqual(new["metadata"]["template"], "companion-1")
        retry = self.port.summary(self.scope, summary_seq=11, template="companion-1", **args)
        self.assertEqual(retry["id"], old["id"])
        self.assertNotIn("template", retry["metadata"])
        for recent in (True, False):
            options = {"query": "violet lighthouse", "include_recent": recent}
            archive = self.port.recall(self.scope, **options)
            self.assertCountEqual([row["memory"]["id"] for row in archive["records"]],
                                  [new["id"], second["id"]])
            context = self.port.context(self.scope, max_chars=6000, block_chars=128, **options)
            ids = [row["memory"]["id"] for row in context["records"]]
            self.assertCountEqual(ids[:2], [new["id"], second["id"]])
            self.assertCountEqual(ids[2:], [old["id"], tagged["id"]])
            self.assertNotIn(revoked["id"], ids)
            self.assertNotIn(revoked["content"], context["text"])
            note = "（旧格式记录，其中的「用户」「the user」「他」都指主人，我回想时按第一人称、称主人。）"
            for summary in (old, tagged):
                self.assertIn(note + summary["content"], context["text"])
            self.assertNotIn(note + second["content"], context["text"])
        excluded = self.port.context(self.scope, query="violet lighthouse", max_chars=6000,
                                     exclude_sources=[source["id"]])
        self.assertFalse(excluded["records"])
        generic = self.port.context(self.scope, query="continue", max_chars=6000, include_recent=True)
        self.assertIn(note + tagged["content"], generic["text"])
        detail = self.port.read(self.scope, memory_id=old["id"])
        self.assertEqual(detail["memory"]["content"], args["content"])

    def test_summary_material_replays_after_reopen_and_rejects_payload_changes(self):
        source, _ = self.source("material-dialogue", "We discussed the violet lighthouse.")
        other, _ = self.source("material-other", "Independent conversation evidence.")
        args = dict(session_id="material-session", content="Violet lighthouse summary", sources=[source],
                    template="companion-1")
        old = self.port.summary(self.scope, summary_seq=30, **args)
        material = self.port.summary(self.scope, material_id="ready-checkpoint", **args)
        self.assertNotEqual(old["id"], material["id"])
        self.assertEqual(old["metadata"]["summary_seq"], 30)
        self.assertNotIn("material_id", old["metadata"])
        self.assertEqual(material["metadata"]["material_id"], "ready-checkpoint")
        self.assertNotIn("summary_seq", material["metadata"])
        self.ctx.db.close()
        self.open()
        self.assertEqual(self.port.summary(self.scope, material_id="ready-checkpoint", **args)["id"], material["id"])
        for changes in ({"content": "Changed text"}, {"sources": [other]}):
            with self.assertRaisesRegex(ConflictError, "replay payload changed"):
                self.port.summary(self.scope, material_id="ready-checkpoint", **(args | changes))
        with self.assertRaises(ValueError):
            self.port.summary(self.scope, **args)
        self.port.derivations.record_tombstone(root_source_id=source["id"], reason="forgotten")
        with self.assertRaisesRegex(ConflictError, "sources unavailable"):
            self.port.summary(self.scope, material_id="ready-checkpoint", **args)

    def test_original_context_builder_only_packs_admitted_scope_and_keeps_budget_honest(self):
        self.ctx.service.propose_memory(MemoryProposeIn(type="semantic", content="PRIVATE foreign-only secret"))
        empty = self.port.context(self.scope, query="foreign-only", max_chars=2000)
        self.assertFalse(empty["records"], "An empty admitted list must not trigger unscoped upstream retrieval")
        self.assertNotIn("PRIVATE", empty["text"])
        memory, source = self.memory("own-context", "Owner collects violet shells.")
        context = self.port.context(self.scope, query="violet", max_chars=2000)
        self.assertIn("violet shells", context["text"])
        self.assertIn('"source_roles": ["user_statement"]', context["text"])
        self.assertIn('"updated_at":', context["text"])
        self.assertEqual(context["records"][0]["memory"]["id"], memory["id"])
        self.assertEqual(context["measurement"], "estimated")
        self.assertLessEqual(len(context["text"]), 2000)
        self.port.withdraw(self.scope, memory_id=memory["id"], expected_version=1)
        forgotten = self.port.context(self.scope, query="violet", max_chars=2000, include_recent=True)
        self.assertNotIn("violet shells", forgotten["text"])
        with self.assertRaises(ConflictError):
            self.port.context(self.scope, query="", max_chars=10)

    def test_shared_bank_recent_context_preserves_guest_actor_and_group(self):
        self.port.observe(self.scope, source_id="guest-turn", content="The guest grew a sunflower.", revision="1",
                          actor_id="qq:friend", source_kind="user_statement", conversation_context=True,
                          attribution={"channel": "qq", "accountId": "fixture", "conversationId": "garden-group", "speakerId": "qq:friend"})
        self.port.observe(self.scope, source_id="guest-reply", content="I liked hearing about the sunflower.", revision="1",
                          actor_id="fish", source_kind="agent_inference", conversation_context=True,
                          roots=[{"id": "guest-turn", "revision": "1"}])
        context = self.port.context(self.scope, query="what did the guest grow", include_recent=True, max_chars=24000)
        self.assertIn("sunflower", context["text"])
        self.assertIn("qq:friend", context["text"])
        self.assertIn("garden-group", context["text"])


if __name__ == "__main__":
    unittest.main()
