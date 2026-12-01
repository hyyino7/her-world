import { closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { companionWritingFile } from '../../memory/records/companion-writing.js';
const stat = (file) => lstatSync(file, { throwIfNoEntry: false });
const sameInode = (left, right) => left?.dev === right.dev && left.ino === right.ino;
function syncDirectory(path, expected) {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
        if (!sameInode(fstatSync(fd), expected))
            throw Error('Review snapshot directory changed');
        fsyncSync(fd);
    }
    finally {
        closeSync(fd);
    }
}
export function reviewSnapshot(host, scope, day, link = linkSync) {
    const name = `self.history/${day}.md`;
    const source = companionWritingFile(host, scope, 'self.md');
    // The preceding attempt may have linked the target but died before removing the partial.
    const target = join(scope.directory, name), directory = dirname(target);
    const partial = join(directory, `.${day}.md.partial`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day))
        throw Error('Invalid review snapshot date');
    let parent = stat(directory);
    const checkParent = () => {
        if (parent && (!parent.isDirectory() || !sameInode(stat(directory), parent)))
            throw Error('Review snapshot directory changed');
    };
    if (parent) {
        checkParent();
        const left = stat(partial), saved = stat(target);
        if (left) {
            if (!left.isFile() || (left.nlink !== 1 && !(left.nlink === 2 && sameInode(saved, left))))
                throw Error('Unexpected review snapshot partial file');
            unlinkSync(partial);
            syncDirectory(directory, parent);
        }
    }
    companionWritingFile(host, scope, name);
    const before = stat(source);
    if (!before)
        return;
    if (stat(target))
        return target;
    const input = openSync(source, constants.O_RDONLY | constants.O_NOFOLLOW);
    let contents;
    try {
        const opened = fstatSync(input);
        if (!opened.isFile() || opened.nlink !== 1 || !sameInode(opened, before))
            throw Error('Review snapshot source changed');
        contents = readFileSync(input);
        companionWritingFile(host, scope, 'self.md');
        if (!sameInode(stat(source), before))
            throw Error('Review snapshot source changed');
    }
    finally {
        closeSync(input);
    }
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    parent ??= lstatSync(directory);
    checkParent();
    companionWritingFile(host, scope, name);
    const output = openSync(partial, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    let owned;
    try {
        owned = fstatSync(output);
        writeFileSync(output, contents);
        fsyncSync(output);
        checkParent();
        companionWritingFile(host, scope, name);
        if (!sameInode(stat(partial), owned) || fstatSync(output).nlink !== 1)
            throw Error('Review snapshot partial file changed');
        try {
            link(partial, target);
        }
        catch (error) {
            if (error.code !== 'EEXIST')
                throw error;
        }
    }
    finally {
        closeSync(output);
        checkParent();
        if (owned && sameInode(stat(partial), owned))
            unlinkSync(partial);
        syncDirectory(directory, parent);
    }
    return companionWritingFile(host, scope, name);
}
//# sourceMappingURL=review-snapshot.js.map