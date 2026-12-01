import { type Stats } from 'node:fs';
import type { ExportReceipt, RecordKey } from './store.js';
export declare const RECORD_BYTES: number;
export declare const sha256: (bytes: Buffer) => string;
export declare const SELF_RECORD: {
    readonly record: "self";
    readonly key: "self";
};
export declare const fileStat: (file: string) => Stats | undefined;
export declare const sameInode: (left: Stats | undefined, right: Stats) => boolean;
export declare function validRecordDay(day: string): boolean;
export declare function recordPath({ record, key }: RecordKey): string;
export declare function recordFileKeys(directory: string, partial?: (day: string) => void): RecordKey[];
export declare function readRecordFile(checkPath: () => string, limit?: number): NonSharedBuffer | undefined;
export type ExportFile = {
    state: 'read';
    sha256: string;
    size: number;
} | {
    state: 'missing' | 'oversize' | 'unsafe';
};
export declare function readExportFile(checkPath: () => string): ExportFile;
type CurrentRecord = RecordKey & {
    version: number;
    sha256: string;
};
export interface ExportCheckInput {
    schema: 'absent' | 'complete' | 'incomplete';
    phase: string | null;
    records: readonly CurrentRecord[];
    exports: readonly ExportReceipt[];
    files: ReadonlyMap<string, ExportFile>;
}
export interface ExportCheck {
    state: 'file' | 'migrating' | 'switched' | 'unknown';
    ok: boolean;
    total: number;
    pending: {
        path: string;
        reason: string;
    }[];
    reason?: string;
}
export declare function unknownExportState(reason: string): ExportCheck;
export declare function checkRecordExports(input: ExportCheckInput): ExportCheck;
export {};
