import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readdirSync, readSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clearSnapshotPartial, exportRecord, fileStat, publishRecord, sameInode } from './export.js';
import { RECORD_BYTES, readRecordFile, recordPath, sha256 } from './store.js';
const startedProfiles = Symbol.for('her-world.records.process-start');
/** A process marker catches later Her World reloads. AppReady also catches the
 * first load of this code when the running release has no marker yet. */
export function coldRecordStart(ctx, profile) {
    const profiles = (process[startedProfiles] ??= new Set());
    const ready = ctx.get('appReady');
    let hot = profiles.has(profile);
    ready?.onReady(() => { hot = true; })();
    profiles.add(profile);
    return !hot;
}
export const SELF_RECORD = { record: 'self', key: 'self' };
const dateName = /^(\d{4}-\d{2}-\d{2})\.md$/;
function validDay(day) {
    const instant = Date.parse(day);
    return day.slice(0, 4) !== '0000' && Number.isFinite(instant) && new Date(instant).toISOString().slice(0, 10) === day;
}
function listDirectory(records, name) {
    records.assertCurrent();
    const path = join(records.scope.directory, name);
    const stat = fileStat(path);
    if (!stat)
        return [];
    if (!stat.isDirectory())
        throw Error(`${name} 不是普通文件，没有处理。`);
    return readdirSync(path).sort();
}
export function fileRecordKeys(records, recoverPartials = false) {
    const keys = [SELF_RECORD];
    const folders = { diary: 'diary', 'self.history': 'self-snapshot' };
    for (const name of ['diary', 'self.history']) {
        for (const entry of listDirectory(records, name)) {
            const day = dateName.exec(entry)?.[1];
            if (day && validDay(day))
                keys.push({ record: folders[name], key: day });
            if (recoverPartials && name === 'self.history') {
                const partialDay = /^\.(\d{4}-\d{2}-\d{2})\.md\.partial$/.exec(entry)?.[1];
                if (partialDay && validDay(partialDay))
                    clearSnapshotPartial(join(records.scope.directory, name, partialDay + '.md'), partialDay);
            }
        }
    }
    return keys;
}
function backupPath(records, backup, path) {
    records.assertCurrent();
    if (!/^[a-zA-Z0-9-]+$/.test(backup))
        throw Error('Invalid companion record migration folder');
    let current = records.scope.directory;
    const parts = ['data', 'memory', 'records-migration', backup, ...path.split('/')];
    for (const [index, name] of parts.entries()) {
        current = join(current, name);
        const stat = fileStat(current);
        if (stat && (index === parts.length - 1 ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory()))
            throw Error(`${path} 不是普通文件，没有处理。`);
    }
    return current;
}
/** Hash while copying, including oversized files, with bounded memory. */
function copyRecord(records, key, backup) {
    const path = recordPath(key), source = records.file(key), stat = fileStat(source);
    if (!stat)
        return;
    const check = () => backupPath(records, backup, path), destination = check();
    const input = openSync(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const sha = createHash('sha256');
    try {
        const initial = fstatSync(input);
        if (!initial.isFile() || initial.nlink !== 1 || !sameInode(stat, initial))
            throw Error('Migration source changed');
        publishRecord(destination, output => {
            const chunk = Buffer.alloc(64 * 1024);
            let size = 0;
            while (size < initial.size) {
                const count = readSync(input, chunk, 0, Math.min(chunk.length, initial.size - size), null);
                if (!count)
                    throw Error('Migration source changed');
                const bytes = chunk.subarray(0, count);
                writeFileSync(output, bytes);
                sha.update(bytes);
                size += count;
            }
            const current = fstatSync(input);
            if (!sameInode(fileStat(records.file(key)), initial) || current.size !== size ||
                current.mtimeMs !== initial.mtimeMs || current.ctimeMs !== initial.ctimeMs)
                throw Error('Migration source changed');
        }, check);
        return { ...key, path, sha256: sha.digest('hex'), size: initial.size };
    }
    finally {
        closeSync(input);
    }
}
async function checkpoint(records, migration, phase) {
    await records.call('record_migration_put', { previous: migration.phase, phase, manifest: migration.manifest });
    migration.phase = phase;
}
export async function migrateRecords(records, cold) {
    let migration = await records.call('record_migration_read');
    if (migration?.phase !== 'switched' && !cold) {
        records.progressMessage = '日记和自述：重启 DSH 后迁入记忆库';
        records.mode = 'file';
        return;
    }
    if (!migration) {
        const backup = new Date().toISOString().replace(/[^0-9]/g, '') + '-' + randomUUID();
        const keys = fileRecordKeys(records, true);
        records.progressMessage = `日记和自述：正在迁入记忆库（0/${keys.length}）`;
        const files = keys.flatMap(key => {
            const copy = copyRecord(records, key, backup);
            return copy ? [copy] : [];
        });
        migration = { phase: 'copied', manifest: { backup, files } };
        await records.call('record_migration_put', { previous: null, ...migration });
    }
    const { files, backup } = migration.manifest;
    if (migration.phase === 'copied') {
        let done = files.filter(file => file.disposition).length;
        records.progressMessage = `日记和自述：正在迁入记忆库（${done}/${files.length}）`;
        for (const file of files) {
            if (file.disposition)
                continue;
            if (file.size > RECORD_BYTES)
                file.disposition = 'too-large';
            else if (file.record === 'self' && file.size === 0)
                file.disposition = 'empty-self';
            else {
                const bytes = readRecordFile(() => backupPath(records, backup, file.path));
                if (!bytes || bytes.length !== file.size || sha256(bytes) !== file.sha256)
                    throw Error('Migration backup changed');
                const result = await records.writeBank({ record: file.record, key: file.key, bytes, expected: '0',
                    requestId: `migrate:${file.path}:${file.sha256}`, source: 'migrated' }, false);
                if (result.status !== 'written' && (result.status !== 'existing' || result.entry?.sha256 !== file.sha256))
                    throw Error(`${file.path} 无法迁入记忆库。`);
                file.disposition = 'written';
            }
            await checkpoint(records, migration, 'copied');
            records.progressMessage = `日记和自述：正在迁入记忆库（${++done}/${files.length}）`;
        }
        await checkpoint(records, migration, 'imported');
    }
    if (migration.phase === 'imported') {
        const keys = new Map(fileRecordKeys(records).map(key => [recordPath(key), key]));
        for (const file of files)
            keys.set(file.path, file);
        const oversized = new Set(files.filter(file => file.disposition === 'too-large').map(file => file.path));
        for (const [path, key] of keys) {
            if (oversized.has(path))
                continue;
            let current = await records.readBank(key);
            const read = () => readRecordFile(() => records.file(key));
            let bytes;
            try {
                bytes = read();
            }
            catch (error) {
                if (error?.code === 'RECORD_OVERSIZE')
                    continue;
                throw error;
            }
            // Before switching, the formal files may contain writes made after the copy.
            if (bytes && (current || key.record !== 'self' || bytes.length) && sha256(bytes) !== current?.sha256) {
                const expected = current?.version ?? '0';
                const result = await records.writeBank({ record: key.record, key: key.key, bytes, expected, source: 'reupgrade',
                    requestId: `reupgrade:${path}:${expected}:${sha256(bytes)}` }, false);
                if (result.status !== 'written' || !result.entry)
                    throw Error(`${path} 的旧版内容无法导入。`);
                current = result.entry;
            }
            if (current) {
                await exportRecord(records, key, 'migration');
                const exported = read();
                if (!exported || sha256(exported) !== current.sha256)
                    throw Error(`${path} 的导出和记忆库对不上。`);
            }
        }
        await checkpoint(records, migration, 'exported');
    }
    if (migration.phase === 'exported')
        await checkpoint(records, migration, 'switched');
    records.assertCurrent();
    records.mode = 'bank';
    const notes = files.filter(file => file.disposition === 'too-large')
        .map(file => `${file.path} 超过 2 MiB，没有迁入，保持原样。`);
    records.progressMessage = notes.join('\n') || undefined;
}
//# sourceMappingURL=migrate.js.map