import type { AssistantMessage, UserMessage } from '@deepseek-ai/dsh-llm';
import { type EvidenceOccasion } from '../contracts/common.js';
import type { CoreRuntime } from '../core/runtime.js';
import type { Decision, Dependencies, ValidationItem } from './client.js';
export declare const browseOccasions: readonly ["当面", "Room", "桌宠", "生活"];
export declare const browseKinds: readonly ["原话", "情节", "日记"];
export declare const browseSpeakers: readonly ["主人", "我"];
export declare const memoryNotFound = "\u6CA1\u627E\u5230\u3002\u53EF\u4EE5\u6362\u4E2A\u8BF4\u6CD5\uFF0C\u6216\u8005\u6309\u4EBA\u3001\u6309\u65E5\u671F\u7528 pet_memory_browse \u7FFB\u539F\u8BDD\u548C\u65E5\u8BB0\uFF1B\u6CA1\u627E\u5230\u4E0D\u4EE3\u8868\u6CA1\u53D1\u751F\u8FC7\u3002";
export declare const unavailableBrowse = "\u6CA1\u627E\u5230\u3002\u53EF\u4EE5\u6362\u4E2A\u8BF4\u6CD5\uFF0C\u6216\u8005\u6309\u4EBA\u3001\u6309\u65E5\u671F\u7528 pet_memory_browse \u7FFB\u539F\u8BDD\u548C\u65E5\u8BB0\uFF1B\u6CA1\u627E\u5230\u4E0D\u4EE3\u8868\u6CA1\u53D1\u751F\u8FC7\u3002\n\u90E8\u5206\u5185\u5BB9\u6682\u65F6\u65E0\u6CD5\u6821\u9A8C\uFF0C\u6CA1\u6709\u5217\u51FA\u3002";
export interface MemoryBrowseQuery {
    what?: string;
    day?: string;
    from?: string;
    to?: string;
    speaker?: string;
    occasion?: string;
    cursor?: string;
}
export interface WrittenEpisode {
    id: string;
    text: string;
    time: {
        from: string;
        to: string;
        occasion?: EvidenceOccasion;
    };
    dependencies: Dependencies;
}
interface BrowseReader {
    sessions(): readonly string[] | undefined;
    capture(ids: string[]): Promise<void>;
    validate(items: readonly ValidationItem[]): Promise<Record<string, Decision>>;
    episodes(): Promise<WrittenEpisode[]>;
    diaryDates?(): Promise<string[]>;
    diary?(day: string): Promise<string | undefined>;
}
export interface DialogueQuery {
    day?: string;
    timeZone: string;
    query?: string;
    offset?: number;
}
export interface DialogueLine {
    id: string;
    sessionId: string;
    time: string;
    role: (UserMessage | AssistantMessage)['role'];
    text: string;
}
/** The owner's existing archive search still uses a text query and character
 * offsets. It shares the original admission check with the companion's browse. */
export declare function searchArchiveDialogue(runtime: CoreRuntime, bank: string, sessionIds: readonly string[], input: DialogueQuery, validate: (ids: string[]) => Promise<Decision>, captureQueued: (ids: string[]) => Promise<void>): Promise<{
    items: DialogueLine[];
    nextOffset: number | undefined;
    coverage: "partial" | "eligible";
}>;
/** Read admitted originals from Core. The owning Bank checks the candidates
 * and rechecks the exact page immediately before any source text is released. */
export declare function browseMemory(runtime: CoreRuntime, bank: string, input: MemoryBrowseQuery, timeZone: string, reader: BrowseReader): Promise<string>;
export {};
