import { type CompanionWritingScope } from './companion-writing.js';
import type { PetCoreHost } from '../../core/index.js';
export declare function readSelf(host: Pick<PetCoreHost, 'workspace'>, scope: CompanionWritingScope): Promise<{
    text: string;
    revision: string;
    path: string;
}>;
export declare function diaryDates(diaryDir: string): string[];
export declare function checkJournalDay(diaryDir: string, day: string): void;
