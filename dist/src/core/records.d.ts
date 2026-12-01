import type { CoreWorkspace, HomeBinding } from './workspace.js';
import type { CoreNative } from './native/conversation.js';
import type { ActivityReader } from './tables/companion-ports.js';
import { companionRecordPaths } from './record-paths.js';
import { MemoryRecords } from '../memory/records/store.js';
/** The original diary reader and album store, owned by Core rather than a scheduler. */
export declare class CompanionRecordLibrary {
    readonly root: string;
    readonly timeZone: string;
    private photos?;
    readonly paths: ReturnType<typeof companionRecordPaths>;
    constructor(root: string, timeZone: string);
    album(): {
        list(limit?: number, offset?: number): {
            photos: import("../world/life/photos.js").PhotoSummary[];
            total: number;
            hasMore: boolean;
            limit: number;
            offset: number;
        };
        keep(image: StoredImageAttachment, description?: string, tags?: readonly string[]): import("../world/life/photos.js").PhotoSummary;
        image(id: string): StoredImageAttachment | undefined;
        forget(id: string): void;
        close(): void;
    };
    readonly photoTools: Readonly<{
        keep: (image: StoredImageAttachment, description?: string | undefined, tags?: readonly string[] | undefined) => import("../world/life/photos.js").PhotoSummary;
        list: (limit?: number | undefined, offset?: number | undefined) => {
            photos: import("../world/life/photos.js").PhotoSummary[];
            total: number;
            hasMore: boolean;
            limit: number;
            offset: number;
        };
        forget: (id: string) => void;
    }>;
    dates(activityDays?: () => readonly string[]): string[];
    journal(day: string, readActivity?: (day: string) => ReturnType<ActivityReader['activity']>): {
        day: string;
        activity: readonly import("../world/life/types.js").ActivityRecord[];
    };
    close(): void;
}
export type RecordOperation = 'dates' | 'journal' | 'album' | 'photo' | 'forgetPhoto' | 'search';
type NativeWorkspace = {
    path: string;
    sessionIds: readonly string[];
};
export declare class CoreRecords {
    private workspace;
    private native;
    private closed;
    private sealing;
    private missingSelf?;
    private active?;
    activate?: (records: MemoryRecords, binding: HomeBinding) => Promise<void>;
    private current?;
    private lookup;
    readonly timeZone: string;
    constructor(workspace: CoreWorkspace, native: CoreNative);
    connect(lookup: (id: string) => NativeWorkspace | undefined): void;
    getLibrary(workspaceId: string): CompanionRecordLibrary;
    private scope;
    readSelf(workspaceId: string): Promise<{
        text: string;
        revision: string;
        path: string;
        mode: import("../memory/records/store.js").RecordMode;
        canRestore: boolean;
    }>;
    forWorkspace(workspaceId: string): MemoryRecords;
    captureMissingSelf(target: {
        id: string;
        path: string;
    }): () => void;
    isCurrent(records: MemoryRecords): boolean;
    takeNoticeMessages(workspaceId: string): Promise<string[]>;
    prepareSwap(workspaceId: string): import("../memory/records/export-check.js").ExportCheck | Promise<import("../memory/records/export-check.js").ExportCheck>;
    saveSelf(workspaceId: string, expectedRevision: string, value: string, validate?: () => void, requestId?: string): Promise<{
        text: string;
        revision: string;
        path: string;
        mode: import("../memory/records/store.js").RecordMode;
        canRestore: boolean;
    }>;
    restoreSelf(workspaceId: string, expectedRevision: string, validate: () => void, requestId: string): Promise<{
        restoredFrom: string;
        text: string;
        revision: string;
        path: string;
        mode: import("../memory/records/store.js").RecordMode;
        canRestore: boolean;
    }>;
    private migrationTimeout;
    private selfReceipt;
    library(workspaceId: string, operation: RecordOperation, input?: unknown): Promise<string[] | {
        photos: import("../world/life/photos.js").PhotoSummary[];
        total: number;
        hasMore: boolean;
        limit: number;
        offset: number;
    } | {
        day: string;
        activity: readonly import("../world/life/types.js").ActivityRecord[];
        diary: string | null;
        dialogue?: undefined;
        diaries?: undefined;
        removed?: undefined;
        mediaType?: undefined;
        data?: undefined;
    } | {
        dialogue: {
            items: import("../memory/browse.js").DialogueLine[];
            nextOffset: number | undefined;
            coverage: "partial" | "eligible";
        } | undefined;
        diaries: {
            date: string;
            excerpt: string;
        }[];
        day?: undefined;
        activity?: undefined;
        diary?: undefined;
        removed?: undefined;
        mediaType?: undefined;
        data?: undefined;
    } | {
        removed: boolean;
        day?: undefined;
        activity?: undefined;
        diary?: undefined;
        dialogue?: undefined;
        diaries?: undefined;
        mediaType?: undefined;
        data?: undefined;
    } | {
        mediaType: any;
        data: string;
        day?: undefined;
        activity?: undefined;
        diary?: undefined;
        dialogue?: undefined;
        diaries?: undefined;
        removed?: undefined;
    }>;
    seal(): void;
    close(): Promise<void>;
}
export {};
