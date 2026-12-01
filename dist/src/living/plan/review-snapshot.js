import { closeSync, constants, fstatSync, linkSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { companionWritingFile } from '../../memory/records/companion-writing.js';
import { clearSnapshotPartial, fileStat, publishRecord, sameInode } from '../../memory/records/export.js';
export function reviewSnapshot(host, scope, day, link = linkSync) {
    const name = `self.history/${day}.md`;
    const source = companionWritingFile(host, scope, 'self.md');
    // The preceding attempt may have linked the target but died before removing the partial.
    const target = join(scope.directory, name);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day))
        throw Error('Invalid review snapshot date');
    const checkTarget = () => companionWritingFile(host, scope, name);
    const partial = clearSnapshotPartial(target, day);
    checkTarget();
    const before = fileStat(source);
    if (!before)
        return;
    if (fileStat(target))
        return target;
    const input = openSync(source, constants.O_RDONLY | constants.O_NOFOLLOW);
    let contents;
    try {
        const opened = fstatSync(input);
        if (!opened.isFile() || opened.nlink !== 1 || !sameInode(opened, before))
            throw Error('Review snapshot source changed');
        contents = readFileSync(input);
        companionWritingFile(host, scope, 'self.md');
        if (!sameInode(fileStat(source), before))
            throw Error('Review snapshot source changed');
    }
    finally {
        closeSync(input);
    }
    publishRecord(target, contents, checkTarget, link, partial);
    return checkTarget();
}
//# sourceMappingURL=review-snapshot.js.map