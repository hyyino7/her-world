import { join } from 'node:path';
import { createDiaryReader } from '../../world/reflection.js';
import { readCompanionWriting, companionWritingFile, type CompanionWritingScope } from './companion-writing.js';
import { checked } from '../../core/record-paths.js';
import { bytesDigest } from '../../core/storage.js';
import type { PetCoreHost } from '../../core/index.js';

export async function readSelf(host: Pick<PetCoreHost, 'workspace'>, scope: CompanionWritingScope) {
  const file = companionWritingFile(host, scope, 'self.md');
  const content = await readCompanionWriting(host, scope, 'self.md');
  companionWritingFile(host, scope, 'self.md');
  return {text:content ?? '', revision:bytesDigest(Buffer.from(content ?? '')), path:file};
}

export function diaryDates(diaryDir: string) {
  checked(diaryDir, true);
  return createDiaryReader(diaryDir).dates();
}

export function checkJournalDay(diaryDir: string, day: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw Error('日期无效');
  checked(diaryDir, true); checked(join(diaryDir, day + '.md'));
}
