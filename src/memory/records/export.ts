import {closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync,
  renameSync, unlinkSync, writeFileSync, type Stats} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {dirname, join} from 'node:path';
import {fileRecordKeys} from './migrate.js';
import {readRecordFile, recordPath, sha256, type BankRecord, type ExportReceipt, type MemoryRecords, type RecordKey} from './store.js';

export const fileStat = (file: string) => lstatSync(file, {throwIfNoEntry:false});
export const sameInode = (left: Stats | undefined, right: Stats) => left?.dev === right.dev && left.ino === right.ino;

export function syncRecordDirectory(path: string, expected: Stats) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (!sameInode(fstatSync(fd), expected)) throw Error('Companion record directory changed');
    fsyncSync(fd);
  } finally { closeSync(fd); }
}

/** Reuse the review snapshot's durable publication for both replacing an export
 * and publishing a first snapshot. Keep the parent pinned through publication. */
export function publishRecord(file: string, contents: Buffer | ((fd: number) => void), checkPath: () => unknown,
  link?: typeof linkSync, partial = file + '.' + randomUUID() + '.tmp') {
  checkPath();
  const directory = dirname(file);
  mkdirSync(directory, {recursive:true, mode:0o700});
  const parent = lstatSync(directory);
  const checkParent = () => {
    if (!parent.isDirectory() || !sameInode(fileStat(directory), parent)) throw Error('Companion record directory changed');
  };
  checkPath();
  const output = openSync(partial, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  let owned: Stats | undefined;
  try {
    owned = fstatSync(output);
    if (typeof contents === 'function') contents(output);
    else writeFileSync(output, contents);
    fsyncSync(output);
    checkParent();
    checkPath();
    if (!sameInode(fileStat(partial), owned) || fstatSync(output).nlink !== 1)
      throw Error('Companion record temporary file changed');
    if (!link) renameSync(partial, file);
    else try { link(partial, file); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  } finally {
    closeSync(output);
    checkParent();
    if (owned && sameInode(fileStat(partial), owned)) unlinkSync(partial);
    syncRecordDirectory(directory, parent);
  }
}

export function clearSnapshotPartial(target: string, day: string) {
  const directory = dirname(target), partial = join(directory, `.${day}.md.partial`);
  const parent = fileStat(directory);
  if (parent) {
    if (!parent.isDirectory()) throw Error('Review snapshot directory changed');
    const left = fileStat(partial), saved = fileStat(target);
    if (left) {
      if (!left.isFile() || (left.nlink !== 1 && !(left.nlink === 2 && sameInode(saved, left))))
        throw Error('Unexpected review snapshot partial file');
      if (!sameInode(fileStat(directory), parent) || !sameInode(fileStat(partial), left))
        throw Error('Review snapshot directory changed');
      unlinkSync(partial);
      syncRecordDirectory(directory, parent);
    }
  }
  return partial;
}

const publishing = new Map<string, Promise<void>>();

export async function exportRecord(records: MemoryRecords, key: RecordKey) {
  const file = join(records.scope.directory, recordPath(key));
  const pending = (publishing.get(file) ?? Promise.resolve()).catch(() => {}).then(async () => {
    let entry = await records.readBank(key);
    while (entry) {
      const confirmation = {record:key.record, key:key.key, version:Number(entry.version), sha256:entry.sha256};
      if (await records.call<boolean>('record_export_begin', confirmation)) {
        const actual = records.file(key);
        publishRecord(actual, entry.bytes, () => records.file(key));
        await records.call('record_export_confirm', confirmation);
      }
      const latest = await records.readBank(key);
      if (latest?.version === entry.version) break;
      entry = latest;
    }
  });
  publishing.set(file, pending);
  try { await pending; } finally { if (publishing.get(file) === pending) publishing.delete(file); }
}

async function confirmBytes(records: MemoryRecords, current: BankRecord, ledger?: ExportReceipt) {
  const confirmation = {record:current.record, key:current.key, version:current.version, sha256:current.sha256};
  if (!ledger && !await records.call<boolean>('record_export_begin', confirmation)) return;
  if (ledger?.confirmed_version !== current.version || ledger.confirmed_sha256 !== current.sha256 ||
      ledger.target_version === current.version) await records.call('record_export_confirm', confirmation);
}

type RecordNotice = {kind:'deleted' | 'conflict'; path:string};
export interface PendingRecordNotice {event_id:string; notice:RecordNotice}

async function holdDraft(records: MemoryRecords, key: RecordKey, path: string, current: BankRecord, bytes: Buffer) {
  const event_id = `conflict:${path}:${current.version}:${sha256(bytes)}`;
  await records.call('record_draft_put', {event_id, record:key.record, key:key.key, bytes:bytes.toString('base64')});
  if (key.record !== 'self-snapshot') await records.call('record_notice_put', {event_id, notice:{kind:'conflict', path}});
}

async function importLegacy(records: MemoryRecords, key: RecordKey, path: string, bytes: Buffer, expected: number) {
  const result = await records.writeBank({record:key.record, key:key.key, bytes, expected:String(expected),
    source:'reupgrade', requestId:`reupgrade:${path}:${expected}:${sha256(bytes)}`}, false);
  if (result.status !== 'written') throw Error(`${path} 的旧版内容无法导入。`);
  await exportRecord(records, key);
}

async function hasRecordVersion(records: MemoryRecords, {record, key}: RecordKey, hash: string) {
  const versions = await records.call<BankRecord[]>('record_versions', {record, key});
  return versions.some(version => version.sha256 === hash);
}

export async function reconcileRecordExports(records: MemoryRecords) {
  const index = await records.bankIndex();
  const stored = new Map(index.records.map(row => [recordPath(row), row]));
  const receipts = new Map(index.exports.map(row => [row.path, row]));
  const keys = new Map(fileRecordKeys(records).map(key => [recordPath(key), key]));
  for (const row of [...index.records, ...index.exports]) keys.set(recordPath(row), row);
  const issues: string[] = [];
  for (const [path, key] of keys) {
    let bytes: Buffer | undefined;
    try { bytes = readRecordFile(() => records.file(key)); }
    catch (error) {
      records.assertCurrent();
      const tooLarge = (error as {code?: string})?.code === 'RECORD_OVERSIZE';
      issues.push(tooLarge ? `${path} 超过 2 MiB，没有迁入，保持原样。` : `${path} 不是普通文件，没有处理。`);
      continue;
    }
    const current = stored.get(path), ledger = receipts.get(path);
    if (ledger && !current) {
      issues.push(`${path} 的导出记录和记忆库对不上，没有处理。`);
      continue;
    }
    // The directory initializer creates an empty compatibility file. It is
    // absent from the Bank until there is a real self-description to retain.
    if (key.record === 'self' && bytes?.length === 0 &&
        (!ledger?.confirmed_version || records.recreatedSelf)) bytes = undefined;
    if (!current) {
      if (bytes) await importLegacy(records, key, path, bytes, 0);
      continue;
    }
    if (!bytes) {
      if (ledger?.confirmed_version) await records.call('record_notice_put', {
        event_id:`deleted:${path}:${ledger.confirmed_version}:${current.version}`, notice:{kind:'deleted', path},
      });
      await exportRecord(records, key);
      continue;
    }
    const actual = sha256(bytes);
    if (actual === current.sha256) await confirmBytes(records, current, ledger);
    else if (actual === ledger?.confirmed_sha256 || actual === ledger?.target_sha256 ||
             await hasRecordVersion(records, key, actual)) {
      await exportRecord(records, key);
    } else if (key.record !== 'self-snapshot' && current.version === ledger?.confirmed_version) {
      await importLegacy(records, key, path, bytes, current.version);
    } else {
      await holdDraft(records, key, path, current, bytes);
      await exportRecord(records, key);
    }
  }
  records.recreatedSelf = false;
  return issues;
}
