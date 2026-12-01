import {linkSync, readdirSync} from 'node:fs';
import {dirname, join} from 'node:path';
import type {Stats} from 'node:fs';
import type {PetCoreHost} from '../../core/index.js';
import {companionWritingFile, type CompanionWritingScope} from './companion-writing.js';
import {clearSnapshotPartial, exportRecord, fileStat, publishRecord, reconcileRecordExports, sameInode, type PendingRecordNotice} from './export.js';

import {checkRecordExports, readExportFile, readRecordFile, recordFileKeys, recordPath,
  RECORD_BYTES, sha256, unknownExportState, type ExportCheck, type ExportFile} from './export-check.js';

export {readRecordFile, recordPath, RECORD_BYTES, sha256} from './export-check.js';
export const RECORD_TEXT_ERROR = '这一份不是有效的文字，只能按原样导出。';
export const RECORDS_UNAVAILABLE = '记忆库暂时不可用，稍后再写。';
export const RECORDS_MIGRATING = '正在把日记和自述迁进记忆库，稍后再写。';
export const RECORDS_UNKNOWN = '这次写入结果未知，先读一下当前版本再决定。';
export type RecordKind = 'diary' | 'self' | 'self-snapshot';
export type RecordSource = 'migrated' | 'review' | 'owner' | 'console' | 'restore' | 'reupgrade';
export type RecordMode = 'file' | 'bank' | 'readonly';
export interface RecordKey {record: RecordKind; key: string}
export interface RecordEntry extends RecordKey {
  version: string; bytes: Buffer; text: string | null; textError?: string;
  sha256: string; nonempty: boolean; requestId: string;
}
export interface RecordWrite extends RecordKey {
  bytes: Buffer; requestId: string; source: RecordSource; expected?: string;
  expectedFileRevision?: string;
  openDays?: readonly string[]; missingDays?: readonly string[];
  validate?: () => void;
}
export interface RecordReceipt {
  status: 'written' | 'existing' | 'stale' | 'expected-version' | 'closed' | 'unavailable' | 'unknown' | 'migrating';
  entry?: RecordEntry; exported?: boolean;
}
export type RecordHost = Pick<PetCoreHost, 'workspace'>;
export type RecordBank = <T>(operation: string, input?: Record<string, unknown>, validate?: () => void) => Promise<T>;
export interface BankRecord extends RecordKey {
  version: number; sha256: string; size: number; nonempty: boolean; request_id: string;
}
interface BankEntry extends BankRecord {bytes: string; text: string | null; text_error?: string}
export interface ExportReceipt extends RecordKey {
  path: string; confirmed_version: number | null; confirmed_sha256: string | null;
  target_version: number | null; target_sha256: string | null;
}
interface BankIndex {records: BankRecord[]; exports: ExportReceipt[]}
const fromBank = ({record, key, version, bytes, text, text_error, sha256, nonempty, request_id}: BankEntry): RecordEntry => ({
  record, key, version:String(version), bytes:Buffer.from(bytes, 'base64'), text, textError:text_error,
  sha256, nonempty, requestId:request_id,
});

export function diaryRequestPrefix(storageId: string, sessionId: string, turn: number) {
  return 'turn:' + JSON.stringify([storageId, sessionId, turn]).slice(0, -1) + ',';
}

function fileEntry(key: RecordKey, bytes: Buffer, requestId = ''): RecordEntry {
  let text: string | null;
  try { text = new TextDecoder('utf-8', {fatal:true}).decode(bytes); }
  catch { text = null; }
  return {...key, bytes, text, ...(text === null ? {textError: RECORD_TEXT_ERROR} : {}),
    version: key.record === 'self' && !bytes.length ? '0' : sha256(Buffer.from(text ?? bytes)).slice(0, 12),
    sha256: sha256(bytes), nonempty: Boolean(text?.trim()), requestId};
}

type DiaryIndexEntry = Pick<RecordEntry,'requestId'|'version'|'nonempty'>;

export class MemoryRecords {
  private backendMode: RecordMode = 'file';
  bank?: RecordBank;
  bankOnline?: () => boolean;
  progressMessage?: string;
  recreatedSelf = false;
  ready = false;
  private diaryIndex = new Map<string, DiaryIndexEntry | null>();
  private starting?: Promise<void>;
  private sealed = false;
  private swapping?: Promise<ExportCheck>;
  private readonly pending = new Set<Promise<unknown>>();
  private readonly parents = new Map<string, Stats>();

  get mode(): RecordMode {
    return this.backendMode === 'bank' && this.bankOnline?.() === false ? 'readonly' : this.backendMode;
  }
  set mode(mode: RecordMode) { this.backendMode = mode; }

  constructor(readonly host: RecordHost, readonly scope: CompanionWritingScope, readonly assertCurrent: () => void) {
    for (const directory of [scope.directory, join(scope.directory, 'diary'), join(scope.directory, 'self.history')]) {
      const stat = fileStat(directory);
      if (stat) this.parents.set(directory, stat);
    }
  }

  start(activate: (records: MemoryRecords) => Promise<void>) {
    this.starting ??= activate(this);
    return this.starting;
  }

  pause(error: unknown) {
    this.mode = 'readonly';
    this.progressMessage = `日记和自述：迁移暂停：${error instanceof Error ? error.message : String(error)}`;
  }

  async loadDiaryIndex() {
    this.assertCurrent();
    const entries = new Map<string, DiaryIndexEntry | null>();
    if (this.mode === 'bank') {
      const {records} = await this.bankIndex();
      for (const row of records) if (row.record === 'diary')
        entries.set(row.key, {requestId:row.request_id, version:String(row.version), nonempty:row.nonempty});
    } else {
      const directory = join(this.scope.directory, 'diary');
      for (const name of readdirSync(directory)) {
        const day = /^(\d{4}-\d{2}-\d{2})\.md$/.exec(name)?.[1];
        if (!day) continue;
        try {
          const entry = this.readFile({record:'diary', key:day});
          if (entry) entries.set(day, entry.text === null ? null : entry);
        } catch { entries.set(day, null); }
      }
    }
    this.assertCurrent();
    this.diaryIndex = entries;
    this.ready = true;
  }

  diaryStatus(day: string) {
    this.assertCurrent();
    return this.diaryIndex.get(day);
  }

  private rememberDiary(entry: RecordEntry) {
    if (entry.record !== 'diary') return;
    const previous = this.diaryIndex.get(entry.key);
    if (this.mode !== 'bank' || !previous || Number(entry.version) >= Number(previous.version))
      this.diaryIndex.set(entry.key, entry.text === null ? null : entry);
  }

  private async refreshDiaryAfterUnknown(key: string) {
    const previous = this.diaryIndex.get(key);
    try {
      const entry = await this.readBank({record:'diary', key});
      this.assertCurrent();
      if (entry) this.rememberDiary(entry);
    } catch {
      this.assertCurrent();
      if (this.diaryIndex.get(key) === previous) this.diaryIndex.set(key, null);
    }
  }

  async awaitWriteReady(): Promise<boolean> {
    if (!this.starting) return true;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([this.starting.then(() => true),
        new Promise<boolean>(resolve => { timeout = setTimeout(() => resolve(false), 30_000); })]);
    } finally { clearTimeout(timeout); }
  }

  file(key: RecordKey) {
    this.assertCurrent();
    const file = companionWritingFile(this.host, this.scope, recordPath(key));
    const directory = dirname(file);
    for (const parent of new Set([this.scope.directory, directory])) {
      const expected = this.parents.get(parent), actual = fileStat(parent);
      if (expected && !sameInode(actual, expected)) throw Error('Companion record directory changed');
      if (!expected && actual) this.parents.set(parent, actual);
    }
    return file;
  }

  readFile(key: RecordKey): RecordEntry | undefined {
    const bytes = readRecordFile(() => this.file(key));
    return bytes && fileEntry(key, bytes);
  }

  async read(key: RecordKey, version?: string): Promise<RecordEntry | undefined> {
    if (this.mode === 'bank') return this.readBank(key, version);
    const entry = this.readFile(key);
    return entry && this.mode === 'readonly' ? {...entry, version:''} : entry;
  }

  async readBank({record, key}: RecordKey, version?: string) {
    const row = await this.call<BankEntry | null>('record_read', {record, key, version});
    return row ? fromBank(row) : undefined;
  }

  call<T>(operation: string, input: Record<string, unknown> = {}, validate?: () => void): Promise<T> {
    this.assertCurrent();
    if (!this.bank) throw Error(RECORDS_UNAVAILABLE);
    return this.bank<T>(operation, input, validate);
  }

  async bankIndex() {
    return this.call<BankIndex>('record_list');
  }

  async takeNoticeMessages() {
    if (!this.ready || this.mode !== 'bank') return [];
    const events = await this.call<PendingRecordNotice[]>('record_notice_take');
    const n = events.filter(event => event.notice.kind === 'deleted').length;
    const messages = n ? [`降级期间删掉了 ${n} 个日记或自述文件，记忆库里的版本保留，已重新导出。`] : [];
    for (const {notice} of events) if (notice.kind === 'conflict')
      messages.push(`降级期间改过的 ${notice.path} 和新版的修改冲突，旧版改的内容另存了，没有生效。`);
    return messages;
  }

  async write(input: RecordWrite): Promise<RecordReceipt> {
    if (!await this.awaitWriteReady()) return {status:'migrating'};
    while (this.swapping) await this.swapping;
    this.assertCurrent();
    if (this.sealed) return {status:'unavailable'};
    return this.trackWrite(this.mode === 'bank' ? this.writeBank(input) : Promise.resolve(this.writeFile(input)));
  }

  private async trackWrite<T>(write: Promise<T>): Promise<T> {
    this.pending.add(write);
    try { return await write; } finally { this.pending.delete(write); }
  }

  private async publishSnapshot(day: string, validate: () => void) {
    const key = {record:'self-snapshot', key:day} as const;
    const bytes = (await this.readBank({record:'self', key:'self'}))?.bytes ?? Buffer.alloc(0);
    const receipt = await this.writeBank({...key, bytes, requestId:`snapshot:${day}:${sha256(bytes)}`, source:'review', validate});
    if (!receipt.exported) throw Error('同日自述快照尚未导出');
    return this.file(key);
  }

  async writeBank(input: RecordWrite, publish = true): Promise<RecordReceipt> {
    const {record, key, bytes, expected, openDays, missingDays, requestId, source, validate} = input;
    const identity = {record, key};
    recordPath(identity);
    if (bytes.length > RECORD_BYTES) throw Error('Companion record exceeds 2 MiB');
    validate?.();
    let saved: {status:RecordReceipt['status']; entry:BankEntry | null};
    try {
      saved = await this.call('record_write', {...identity, bytes:bytes.toString('base64'), expected_version:expected,
        source, request_id:requestId, open_days:openDays, missing_days:missingDays}, validate);
    } catch (error) {
      this.assertCurrent();
      validate?.();
      const status = (error as {status?: number})?.status;
      if (status && status >= 400 && status < 500) throw error;
      if (record === 'diary') await this.refreshDiaryAfterUnknown(key);
      return {status:'unknown'};
    }
    this.assertCurrent();
    const entry = saved.entry ? fromBank(saved.entry) : undefined;
    if (entry) this.rememberDiary(entry);
    if (!publish || !entry || (saved.status !== 'written' && saved.status !== 'existing')) return {status:saved.status, entry};
    let exported = false;
    try { await exportRecord(this, identity); exported = true; }
    catch { this.assertCurrent(); }
    return {status:saved.status, entry, exported};
  }

  async restorePrevious(expected: string, requestId: string, validate?: () => void) {
    const identity = {record:'self', key:'self'} as const;
    if (this.mode !== 'bank') return {status:'unavailable'} as RecordReceipt;
    const previous = Number(expected) > 1 ? await this.readBank(identity, String(Number(expected) - 1)) : undefined;
    if (!previous) return {status:'stale'} as RecordReceipt;
    return this.write({...identity, bytes:previous.bytes, expected, requestId, source:'restore', validate});
  }

  snapshotFile(day: string, link = linkSync) {
    if (this.sealed || this.swapping || this.mode === 'readonly') throw Error(RECORDS_UNAVAILABLE);
    const contents = this.readFile({record:'self', key:'self'});
    if (!contents) return;
    const key = {record:'self-snapshot', key:day} as const;
    const receipt = this.writeFile({...key, bytes:contents.bytes, requestId:`snapshot:${day}`, source:'review'}, link);
    if (receipt.exported) return this.file(key);
  }

  async snapshot(day: string, validate: () => void) {
    if (!await this.awaitWriteReady()) throw Error(RECORDS_MIGRATING);
    while (this.swapping) await this.swapping;
    validate();
    if (this.sealed || this.mode === 'readonly') throw Error(RECORDS_UNAVAILABLE);
    if (this.mode === 'file') return this.snapshotFile(day);
    return this.trackWrite(this.publishSnapshot(day, validate));
  }

  waitForSwap() { return this.swapping; }

  prepareSwap(): Promise<ExportCheck> {
    if (this.swapping) return this.swapping;
    if (this.sealed) return Promise.resolve(unknownExportState('记录服务正在关闭'));
    this.swapping = Promise.resolve().then(async () => {
      await this.starting;
      await Promise.allSettled(this.pending);
      this.assertCurrent();
      const files = new Map<string, ExportFile>();
      if (!this.bank) return this.mode === 'file'
        ? checkRecordExports({schema:'absent', phase:null, records:[], exports:[], files})
        : unknownExportState('记忆库暂时不可用');
      const phase = (await this.call<{phase:string} | null>('record_migration_read'))?.phase ?? null;
      const initial = await this.bankIndex();
      const before = checkRecordExports({schema:'complete', phase, ...initial, files});
      if (before.state !== 'switched') return before;
      let failure: unknown;
      try {
        const issues = await reconcileRecordExports(this);
        if (this.mode === 'bank') this.progressMessage = issues.join('\n') || undefined;
      } catch (error) { failure = error ?? new Error('导出核对失败'); }
      const index = await this.bankIndex();
      this.assertCurrent();
      const keys = [...recordFileKeys(this.scope.directory), ...index.records];
      for (const key of keys) files.set(recordPath(key), readExportFile(() => this.file(key)));
      const result = checkRecordExports({schema:'complete', phase, ...index, files});
      return failure && result.ok ? unknownExportState(failure instanceof Error ? failure.message : '导出核对失败') : result;
    }).catch(error => unknownExportState(error instanceof Error ? error.message : '工作区或记忆库暂时不可用'))
      .finally(() => { this.swapping = undefined; });
    return this.swapping;
  }

  async close() {
    this.seal();
    await this.swapping;
    await this.starting;
    await Promise.allSettled(this.pending);
    await this.reconcile();
  }

  async reconcile() {
    if (this.mode === 'bank') this.progressMessage = (await reconcileRecordExports(this)).join('\n') || undefined;
  }

  seal() { this.sealed = true; }

  private writeFile(input: RecordWrite, link = linkSync): RecordReceipt {
    input.validate?.();
    const {record, key, bytes, expected, openDays, missingDays, requestId, source} = input;
    const identity = {record, key}, checkPath = () => this.file(identity);
    if (this.mode === 'readonly') return {status:'unavailable'};
    if (bytes.length > RECORD_BYTES) throw Error('Companion record exceeds 2 MiB');
    let partial: string | undefined;
    if (record === 'self-snapshot') {
      this.file({record:'self', key:'self'});
      partial = clearSnapshotPartial(join(this.scope.directory, recordPath(identity)), key);
    }
    const file = checkPath();
    const entry = this.readFile(identity), current = entry?.version ?? '0';
    if (input.expectedFileRevision !== undefined &&
        ('sha256:' + sha256(Buffer.from(entry?.text ?? ''))) !== input.expectedFileRevision) return {status:'stale', entry};
    if (record === 'self-snapshot' && entry) return {status:'existing', entry, exported:true};
    if (record === 'diary' && source !== 'migrated' && source !== 'reupgrade' && !openDays?.includes(key)) {
      if (!missingDays?.includes(key) || entry) return {status:'closed'};
    } else if (record === 'diary' && entry && expected === undefined) {
      return {status:'expected-version', entry};
    } else if (record !== 'self-snapshot' && (expected ?? '0') !== current) {
      return {status:'stale', entry};
    }
    publishRecord(file, bytes, checkPath, partial ? link : undefined, partial);
    const saved = partial ? this.readFile(identity) : fileEntry(identity, bytes, requestId);
    if (saved) this.rememberDiary(saved);
    return {status:'written', entry:saved, exported:true};
  }
}
