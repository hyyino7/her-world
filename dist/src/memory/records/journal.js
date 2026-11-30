import { join } from 'node:path';
import { createDiaryReader } from '../../world/reflection.js';
import { readCompanionWriting, companionWritingFile } from './companion-writing.js';
import { checked } from '../../core/record-paths.js';
import { bytesDigest } from '../../core/storage.js';
export async function readSelf(host, scope) {
    const file = companionWritingFile(host, scope, 'self.md');
    const content = await readCompanionWriting(host, scope, 'self.md');
    companionWritingFile(host, scope, 'self.md');
    return { text: content ?? '', revision: bytesDigest(Buffer.from(content ?? '')), path: file };
}
export function diaryDates(diaryDir) {
    checked(diaryDir, true);
    return createDiaryReader(diaryDir).dates();
}
export function checkJournalDay(diaryDir, day) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day))
        throw Error('日期无效');
    checked(diaryDir, true);
    checked(join(diaryDir, day + '.md'));
}
//# sourceMappingURL=journal.js.map