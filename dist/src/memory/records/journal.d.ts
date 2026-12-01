import type { MemoryRecords, RecordEntry } from './store.js';
export declare function selfFormValue(records: MemoryRecords, entry?: RecordEntry): {
    text: string;
    revision: string;
    path: string;
    mode: import("./store.js").RecordMode;
    canRestore: boolean;
};
export declare function readSelf(records: MemoryRecords): Promise<{
    text: string;
    revision: string;
    path: string;
    mode: import("./store.js").RecordMode;
    canRestore: boolean;
}>;
export declare function diaryDates(diaryDir: string): string[];
export declare function checkJournalDay(diaryDir: string, day: string): void;
export declare function recordDiaryDates(records: MemoryRecords): Promise<string[]>;
