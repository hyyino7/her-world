import type { MemoryRecords } from './store.js';
export declare function readSelf(records: MemoryRecords): Promise<{
    text: string;
    revision: string;
    path: string;
}>;
export declare function diaryDates(diaryDir: string): string[];
export declare function checkJournalDay(diaryDir: string, day: string): void;
export declare function recordDiaryDates(records: MemoryRecords): Promise<string[]>;
