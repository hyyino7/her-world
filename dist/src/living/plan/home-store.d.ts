import type { LifeStore } from '../../world/life/lifeStore.js';
import type { LifeState } from '../../world/life/types.js';
import type { CoreWorkspace, HomeBinding } from '../../core/workspace.js';
export declare function createHomeStore(raw: LifeStore, directory: string, workspace: CoreWorkspace, scope: HomeBinding, changed: () => void): {
    applyArrival: (sessionId: string) => boolean;
    readRaw: () => LifeState;
    refresh: () => void;
    sessionId: () => string | undefined;
    store: {
        read: () => LifeState;
        refresh: (state: LifeState) => LifeState;
        write(state: LifeState): void;
        update: (change: (state: LifeState) => void) => LifeState;
        appendWake: (record: import("../../world/life/types.js").WakeRecord) => void;
        appendCompaction: (record: import("../../world/life/types.js").CompactionRecord) => void;
        appendActivity(record: import("../../world/life/types.js").ActivityRecord): boolean;
        wakes: () => import("../../world/life/types.js").WakeRecord[];
        compactions: () => import("../../world/life/types.js").CompactionRecord[];
        activity: (day: string) => import("../../world/life/types.js").ActivityRecord[];
        activityDays: () => string[];
    };
};
