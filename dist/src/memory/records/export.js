import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileRecordKeys } from './migrate.js';
import { readRecordFile, recordPath, sha256 } from './store.js';
export const fileStat = (file) => lstatSync(file, { throwIfNoEntry: false });
export const sameInode = (left, right) => left?.dev === right.dev && left.ino === right.ino;
export function syncRecordDirectory(path, expected) {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
        if (!sameInode(fstatSync(fd), expected))
            throw Error('Companion record directory changed');
        fsyncSync(fd);
    }
    finally {
        closeSync(fd);
    }
}
/** Reuse the review snapshot's durable publication for both replacing an export
 * and publishing a first snapshot. Keep the parent pinned through publication. */
export function publishRecord(file, contents, checkPath, link, partial = file + '.' + randomUUID() + '.tmp') {
    checkPath();
    const directory = dirname(file);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const parent = lstatSync(directory);
    const checkParent = () => {
        if (!parent.isDirectory() || !sameInode(fileStat(directory), parent))
            throw Error('Companion record directory changed');
    };
    checkPath();
    const output = openSync(partial, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    let owned;
    try {
        owned = fstatSync(output);
        if (typeof contents === 'function')
            contents(output);
        else
            writeFileSync(output, contents);
        fsyncSync(output);
        checkParent();
        checkPath();
        if (!sameInode(fileStat(partial), owned) || fstatSync(output).nlink !== 1)
            throw Error('Companion record temporary file changed');
        if (!link)
            renameSync(partial, file);
        else
            try {
                link(partial, file);
            }
            catch (error) {
                if (error.code !== 'EEXIST')
                    throw error;
            }
    }
    finally {
        closeSync(output);
        checkParent();
        if (owned && sameInode(fileStat(partial), owned))
            unlinkSync(partial);
        syncRecordDirectory(directory, parent);
    }
}
export function clearSnapshotPartial(target, day) {
    const directory = dirname(target), partial = join(directory, `.${day}.md.partial`);
    const parent = fileStat(directory);
    if (parent) {
        if (!parent.isDirectory())
            throw Error('Review snapshot directory changed');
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
const publishing = new Map();
export async function exportRecord(records, key) {
    const file = join(records.scope.directory, recordPath(key));
    const pending = (publishing.get(file) ?? Promise.resolve()).catch(() => { }).then(async () => {
        let entry = await records.readBank(key);
        while (entry) {
            const confirmation = { record: key.record, key: key.key, version: Number(entry.version), sha256: entry.sha256 };
            if (await records.call('record_export_begin', confirmation)) {
                const actual = records.file(key);
                publishRecord(actual, entry.bytes, () => records.file(key));
                await records.call('record_export_confirm', confirmation);
            }
            const latest = await records.readBank(key);
            if (latest?.version === entry.version)
                break;
            entry = latest;
        }
    });
    publishing.set(file, pending);
    try {
        await pending;
    }
    finally {
        if (publishing.get(file) === pending)
            publishing.delete(file);
    }
}
async function confirmBytes(records, current, ledger) {
    const confirmation = { record: current.record, key: current.key, version: current.version, sha256: current.sha256 };
    if (!ledger && !await records.call('record_export_begin', confirmation))
        return;
    if (ledger?.confirmed_version !== current.version || ledger.confirmed_sha256 !== current.sha256 ||
        ledger.target_version === current.version)
        await records.call('record_export_confirm', confirmation);
}
export async function reconcileRecordExports(records) {
    const index = await records.bankIndex();
    const stored = new Map(index.records.map(row => [recordPath(row), row]));
    const receipts = new Map(index.exports.map(row => [row.path, row]));
    const keys = new Map(fileRecordKeys(records).map(key => [recordPath(key), key]));
    for (const row of [...index.records, ...index.exports])
        keys.set(recordPath(row), row);
    const issues = [];
    for (const [path, key] of keys) {
        let bytes;
        try {
            bytes = readRecordFile(() => records.file(key));
        }
        catch (error) {
            records.assertCurrent();
            const tooLarge = error?.code === 'RECORD_OVERSIZE';
            issues.push(tooLarge ? `${path} 超过 2 MiB，没有迁入，保持原样。` : `${path} 不是普通文件，没有处理。`);
            continue;
        }
        const current = stored.get(path), ledger = receipts.get(path);
        if (ledger && !current) {
            issues.push(`${path} 的导出记录和记忆库对不上，没有处理。`);
            continue;
        }
        if (!current)
            continue;
        const actual = bytes && sha256(bytes);
        if (actual === current.sha256)
            await confirmBytes(records, current, ledger);
        else if (!bytes && !ledger?.confirmed_version ||
            bytes && (actual === ledger?.confirmed_sha256 || actual === ledger?.target_sha256))
            await exportRecord(records, key);
    }
    return issues;
}
//# sourceMappingURL=export.js.map