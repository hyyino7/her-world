import {createHash} from 'node:crypto';
import {closeSync, constants, fstatSync, linkSync, openSync, readFileSync} from 'node:fs';
import type {PetCoreHost} from '../../core/index.js';
import {companionWritingFile, type CompanionWritingScope} from './companion-writing.js';
import {clearSnapshotPartial, fileStat, publishRecord, sameInode} from './export.js';

export const RECORD_BYTES = 2 * 1024 * 1024;
export const RECORD_TEXT_ERROR = '这一份不是有效的文字，只能按原样导出。';
export const RECORDS_UNAVAILABLE = '记忆库暂时不可用，稍后再写。';
export const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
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
  openDays?: readonly string[]; missingDays?: readonly string[];
  validate?: () => void;
}
export interface RecordReceipt {
  status: 'written' | 'existing' | 'stale' | 'expected-version' | 'closed' | 'unavailable' | 'unknown';
  entry?: RecordEntry; exported?: boolean;
}
export type RecordHost = Pick<PetCoreHost, 'workspace'>;

export function recordPath({record, key}: RecordKey) {
  if (record === 'self' && key === 'self') return 'self.md';
  if (record !== 'self' && /^\d{4}-\d{2}-\d{2}$/.test(key))
    return `${record === 'diary' ? 'diary' : 'self.history'}/${key}.md`;
  throw Error('日期无效');
}

export function readRecordFile(checkPath: () => string, limit = RECORD_BYTES) {
  const file = checkPath();
  const before = fileStat(file);
  if (!before) return;
  if (before.size > limit) throw Object.assign(new Error('Companion record exceeds 2 MiB'), {code:'RECORD_OVERSIZE'});
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.nlink !== 1 || !sameInode(opened, before) || opened.size !== before.size)
      throw Error('Companion record file changed');
    const bytes = readFileSync(fd), after = fstatSync(fd);
    checkPath();
    if (!sameInode(fileStat(file), opened) || after.size !== opened.size ||
        after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs || bytes.length !== opened.size)
      throw Error('Companion record file changed');
    return bytes;
  } finally { closeSync(fd); }
}

function fileEntry(key: RecordKey, bytes: Buffer, requestId = ''): RecordEntry {
  let text: string | null;
  try { text = new TextDecoder('utf-8', {fatal:true}).decode(bytes); }
  catch { text = null; }
  return {...key, bytes, text, ...(text === null ? {textError: RECORD_TEXT_ERROR} : {}),
    version: key.record === 'self' && !bytes.length ? '0' : sha256(Buffer.from(text ?? bytes)).slice(0, 12),
    sha256: sha256(bytes), nonempty: Boolean(text?.trim()), requestId};
}

export class MemoryRecords {
  mode: RecordMode = 'file';

  constructor(readonly host: RecordHost, readonly scope: CompanionWritingScope, readonly assertCurrent: () => void) {}

  file(key: RecordKey) {
    this.assertCurrent();
    return companionWritingFile(this.host, this.scope, recordPath(key));
  }

  readFile(key: RecordKey): RecordEntry | undefined {
    const bytes = readRecordFile(() => this.file(key));
    return bytes && fileEntry(key, bytes);
  }

  async read(key: RecordKey): Promise<RecordEntry | undefined> {
    return this.readFile(key);
  }

  async write(input: RecordWrite): Promise<RecordReceipt> {
    return this.writeFile(input);
  }

  private writeFile(input: RecordWrite): RecordReceipt {
    input.validate?.();
    const {record, key, bytes, expected, openDays, missingDays, requestId, source} = input;
    const identity = {record, key}, checkPath = () => this.file(identity);
    const file = checkPath();
    if (this.mode === 'readonly') return {status:'unavailable'};
    if (bytes.length > RECORD_BYTES) throw Error('Companion record exceeds 2 MiB');
    let partial: string | undefined;
    if (record === 'self-snapshot') partial = clearSnapshotPartial(file, key);
    const entry = this.readFile(identity), current = entry?.version ?? '0';
    if (record === 'self-snapshot' && entry) return {status:'existing', entry, exported:true};
    if (record === 'diary' && source !== 'migrated' && source !== 'reupgrade' && !openDays?.includes(key)) {
      if (!missingDays?.includes(key) || entry) return {status:'closed'};
    } else if (record === 'diary' && entry && expected === undefined) {
      return {status:'expected-version', entry};
    } else if (record !== 'self-snapshot' && (expected ?? '0') !== current) {
      return {status:'stale', entry};
    }
    publishRecord(file, bytes, checkPath, partial ? linkSync : undefined, partial);
    const saved = partial ? this.readFile(identity) : fileEntry(identity, bytes, requestId);
    return {status:'written', entry:saved, exported:true};
  }
}
