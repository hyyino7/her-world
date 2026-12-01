import { linkSync, type Stats } from 'node:fs';
import { type MemoryRecords, type RecordKey } from './store.js';
export { fileStat, sameInode } from './export-check.js';
export declare function syncRecordDirectory(path: string, expected: Stats): void;
/** Reuse the review snapshot's durable publication for both replacing an export
 * and publishing a first snapshot. Keep the parent pinned through publication. */
export declare function publishRecord(file: string, contents: Buffer | ((fd: number) => void), checkPath: () => unknown, link?: typeof linkSync, partial?: string): void;
export declare function clearSnapshotPartial(target: string, day: string): string;
type ExportOrigin = 'write' | 'reconcile' | 'migration';
export declare function exportRecord(records: MemoryRecords, key: RecordKey, origin?: ExportOrigin): Promise<void>;
type RecordNotice = {
    kind: 'deleted' | 'conflict';
    path: string;
};
export interface PendingRecordNotice {
    event_id: string;
    notice: RecordNotice;
}
export declare function reconcileRecordExports(records: MemoryRecords): Promise<string[]>;
