import { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ActivityRecord } from '../../world/life/types.js';
import type { HomeBinding } from '../workspace.js';
import type { ReadyCompaction } from '../companion-compaction.js';
export interface CompanionBinding {
    workspaceId: string;
    path: string;
    storageId: string;
}
export interface ActivityReader {
    activityDays(binding: CompanionBinding): readonly string[];
    activity(binding: CompanionBinding, day: string): readonly ActivityRecord[];
}
export interface DiaryWindow {
    open: ReadonlySet<string>;
    backfill: ReadonlySet<string>;
}
type OwnerScope = (agent: Agent) => CompanionBinding | undefined;
interface Ports {
    bodyAvailable(): boolean;
    activities: ActivityReader;
    lifeOwnsAlbum(sessionId: string): boolean;
    watchingTelevision(sessionId: string): boolean;
    isRunningLifeHome(sessionId: string): boolean;
    faceBusyUntil(): number | undefined;
    lifeTransactionsBusy(scope: HomeBinding): boolean;
    applyHomeArrival(scope: HomeBinding, sessionId: string): boolean;
    recordsReady(scope: HomeBinding): boolean;
    diaryWindow(scope: HomeBinding, today: string): DiaryWindow | undefined;
    readyCompactionMaterial(agent: Agent): ReadyCompaction | undefined;
    reportCompactionLanding(agent: Agent, materialId: string, compactionId: string | null): void;
}
type OpenRoomWindow = (workspaceId: string) => Promise<{
    running: boolean;
    ready: boolean;
    workspaceId: string | null;
}>;
export declare class CompanionPorts {
    private readonly roomWindows;
    private scope?;
    private readonly slots;
    bind(ctx: Context, ownerScope: OwnerScope): () => void;
    /** Match the consumer's Cordis visibility for this provider's service. */
    scopeFor(provider: Context, service: string): {
        ctx: Context;
        ownerScope: OwnerScope;
    } | undefined;
    registerRoomWindow(scope: Context, open: OpenRoomWindow): {
        revoke: () => Promise<void>;
    };
    roomWindowFor(ctx: Context): OpenRoomWindow | undefined;
    register<K extends keyof Ports>(name: K, port: Ports[K]): import("../../contracts/tables.js").TableRegistration;
    get<K extends keyof Ports>(name: K): Ports[K] | undefined;
}
export {};
