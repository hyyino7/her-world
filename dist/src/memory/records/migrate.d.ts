import type { Context } from '@deepseek-ai/cordis';
import { type MemoryRecords, type RecordKey } from './store.js';
/** A process marker catches later Her World reloads. AppReady also catches the
 * first load of this code when the running release has no marker yet. */
export declare function coldRecordStart(ctx: Context, profile: string): boolean;
export declare const SELF_RECORD: {
    readonly record: "self";
    readonly key: "self";
};
export declare function fileRecordKeys(records: MemoryRecords, recoverPartials?: boolean): RecordKey[];
export declare function migrateRecords(records: MemoryRecords, cold: boolean): Promise<void>;
