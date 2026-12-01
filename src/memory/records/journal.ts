import { join } from 'node:path';
import { createDiaryReader } from '../../world/reflection.js';
import { checked } from '../../core/record-paths.js';
import { bytesDigest } from '../../core/storage.js';
import type { MemoryRecords } from './store.js';

export async function readSelf(records: MemoryRecords) {
  await records.awaitWriteReady();
  const entry = await records.read({record:'self', key:'self'});
  const content = entry?.text ?? '';
  const revision = records.mode === 'file' ? bytesDigest(Buffer.from(content)) : entry?.version ?? '0';
  records.assertCurrent();
  return {text:entry?.textError ?? content, revision, path:join(records.scope.directory, 'self.md')};
}

export function diaryDates(diaryDir: string) {
  checked(diaryDir, true);
  return createDiaryReader(diaryDir).dates();
}

export function checkJournalDay(diaryDir: string, day: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw Error('日期无效');
  checked(diaryDir, true); checked(join(diaryDir, day + '.md'));
}

export async function recordDiaryDates(records: MemoryRecords) {
  await records.awaitWriteReady();
  if (records.mode !== 'bank') return diaryDates(join(records.scope.directory, 'diary'));
  const {records: index} = await records.bankIndex();
  return index.filter(entry => entry.record === 'diary').map(entry => entry.key);
}
