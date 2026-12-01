import {createHash} from 'node:crypto';
import {closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readdirSync, type Stats} from 'node:fs';
import {join} from 'node:path';
import type {ExportReceipt, RecordKey} from './store.js';

export const RECORD_BYTES = 2 * 1024 * 1024;
export const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
export const SELF_RECORD = {record:'self', key:'self'} as const;
export const fileStat = (file: string) => lstatSync(file, {throwIfNoEntry:false});
export const sameInode = (left: Stats | undefined, right: Stats) => left?.dev === right.dev && left.ino === right.ino;

export function validRecordDay(day: string) {
  const instant = Date.parse(day);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && day.slice(0, 4) !== '0000' &&
    Number.isFinite(instant) && new Date(instant).toISOString().slice(0, 10) === day;
}

export function recordPath({record, key}: RecordKey) {
  if (record === 'self' && key === 'self') return 'self.md';
  if ((record === 'diary' || record === 'self-snapshot') && validRecordDay(key))
    return (record === 'diary' ? 'diary' : 'self.history') + '/' + key + '.md';
  throw Error('日期无效');
}

export function recordFileKeys(directory: string, partial?: (day: string) => void): RecordKey[] {
  const keys: RecordKey[] = [SELF_RECORD];
  const folders = {diary:'diary', 'self.history':'self-snapshot'} as const;
  for (const name of ['diary', 'self.history'] as const) {
    const path = join(directory, name), stat = fileStat(path);
    if (!stat) continue;
    if (!stat.isDirectory()) throw Error(name + ' 不是普通文件，没有处理。');
    for (const entry of readdirSync(path).sort()) {
      const day = /^(\d{4}-\d{2}-\d{2})\.md$/.exec(entry)?.[1];
      if (day && validRecordDay(day)) keys.push({record:folders[name], key:day});
      if (partial && name === 'self.history') {
        const partialDay = /^\.(\d{4}-\d{2}-\d{2})\.md\.partial$/.exec(entry)?.[1];
        if (partialDay && validRecordDay(partialDay)) partial(partialDay);
      }
    }
  }
  return keys;
}

export function readRecordFile(checkPath: () => string, limit = RECORD_BYTES) {
  const file = checkPath(), before = fileStat(file);
  if (!before) return;
  if (!before.isFile() || before.nlink !== 1) throw Error('Unexpected companion record file');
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

export type ExportFile = {state:'read'; sha256:string; size:number} | {state:'missing' | 'oversize' | 'unsafe'};
export function readExportFile(checkPath: () => string): ExportFile {
  try {
    const bytes = readRecordFile(checkPath);
    return bytes ? {state:'read', sha256:sha256(bytes), size:bytes.length} : {state:'missing'};
  } catch (error) {
    return {state:(error as NodeJS.ErrnoException)?.code === 'RECORD_OVERSIZE' ? 'oversize' : 'unsafe'};
  }
}

type CurrentRecord = RecordKey & {version:number; sha256:string};
export interface ExportCheckInput {
  schema: 'absent' | 'complete' | 'incomplete';
  phase: string | null;
  records: readonly CurrentRecord[];
  exports: readonly ExportReceipt[];
  files: ReadonlyMap<string, ExportFile>;
}
export interface ExportCheck {
  state:'file' | 'migrating' | 'switched' | 'unknown';
  ok:boolean; total:number; pending:{path:string; reason:string}[];
  reason?:string;
}
export function unknownExportState(reason: string): ExportCheck {
  return {state:'unknown', ok:false, total:0, pending:[], reason};
}

const validHash = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const validVersion = (value: number) => Number.isSafeInteger(value) && value > 0;

export function checkRecordExports(input: ExportCheckInput): ExportCheck {
  const {schema, phase, records, exports, files} = input;
  const inconsistent = () => unknownExportState('导出记录和记忆库对不上');
  if (schema === 'incomplete') return unknownExportState('记忆库记录表结构不完整');
  if (phase === null) {
    if (records.length || exports.length) return inconsistent();
    return {state:'file', ok:true, total:0, pending:[]};
  }
  if (schema !== 'complete') return inconsistent();
  if (phase === 'copied' || phase === 'imported' || phase === 'exported')
    return {state:'migrating', ok:false, total:records.length, pending:[]};
  if (phase !== 'switched') return unknownExportState('无法识别迁移阶段');

  const current = new Map<string, CurrentRecord>(), ledger = new Map<string, ExportReceipt>();
  try {
    for (const record of records) {
      const path = recordPath(record);
      if (current.has(path) || !validVersion(record.version) || !validHash(record.sha256)) return inconsistent();
      current.set(path, record);
    }
    for (const row of exports) {
      const entry = current.get(row.path);
      if (!entry || ledger.has(row.path) || recordPath(row) !== row.path) return inconsistent();
      for (const [version, hash] of [[row.confirmed_version, row.confirmed_sha256], [row.target_version, row.target_sha256]] as const) {
        if (version === null && hash === null) continue;
        if (version === null || !validVersion(version) || !validHash(hash) || version > entry.version ||
            (version === entry.version && hash !== entry.sha256)) return inconsistent();
      }
      ledger.set(row.path, row);
    }
  } catch { return inconsistent(); }

  const pending: ExportCheck['pending'] = [];
  for (const [path, entry] of current) {
    const file = files.get(path), receipt = ledger.get(path);
    let reason: string | undefined;
    if (file?.state === 'unsafe') reason = '不是普通文件，没有处理。';
    else if (file?.state === 'oversize') reason = '超过 2 MiB，没有迁入，保持原样。';
    else if (!file || file.state === 'missing') reason = '正式文件缺失，尚未重新导出。';
    else if (file.state === 'read' && file.sha256 !== entry.sha256) reason = '导出和记忆库对不上。';
    else if (receipt?.confirmed_version !== entry.version || receipt.confirmed_sha256 !== entry.sha256 ||
        receipt.target_version !== null || receipt.target_sha256 !== null) reason = '导出尚未确认。';
    if (reason) pending.push({path, reason});
  }
  for (const [path, file] of files) {
    if (current.has(path)) continue;
    if (file.state === 'read' && (path !== 'self.md' || file.size !== 0))
      pending.push({path, reason:'旧版内容尚未导入记忆库。'});
    else if (file.state === 'unsafe')
      pending.push({path, reason:'不是普通文件，没有处理。'});
  }
  return {state:'switched', ok:!pending.length, total:records.length, pending};
}
