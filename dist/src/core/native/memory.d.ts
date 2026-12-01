import type { CoreRuntime } from '../runtime.js';
import { MemoryConnection, type Dependencies, type MemoryConfig } from '../../memory/client.js';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import type { AssistantMessage, UserMessage } from '@deepseek-ai/dsh-llm';
import { recordAppointment, type AppointmentReference } from '../../memory/appointment-reminders.js';
import type { MemoryRecords, RecordBank } from '../../memory/records/store.js';
import { type DialogueQuery, type MemoryBrowseQuery } from '../../memory/browse.js';
/** One asynchronous Memory operation, using the existing configuration revision.
 * This is an ephemeral scope snapshot, not another conversation execution. */
export interface NativeMemoryBinding {
    workspaceId: string;
    path: string;
    storageId: string;
    preferencesRevision: number;
}
export interface Appointment extends AppointmentReference {
    id: string;
    version: number;
    text: string;
    dependencies: Dependencies;
}
interface OpeningLine {
    text: string;
    at: string;
    dependencies: Dependencies;
}
interface OpeningProjection {
    people: {
        name: string;
        directory: string;
        dependencies: Dependencies;
    }[];
    notes: OpeningLine[];
    dialogue: (OpeningLine & {
        role: (UserMessage | AssistantMessage)['role'];
        occasion: string;
    })[];
}
export declare function formatOpening(projection: OpeningProjection | undefined, ownerAt: number | undefined, now: number, zone: string, name: string, missed?: readonly Appointment[]): {
    text: string;
    dependencies: {
        sources: import("../../memory/client.js").SourceDependency[];
        memories: import("../../memory/client.js").SourceDependency[];
    };
};
/** Core-owned durable acknowledgement/source join. Provider owns all decisions. */
export declare class NativeMemory {
    readonly runtime: CoreRuntime;
    readonly connection: MemoryConnection;
    private readonly contextBySession;
    private readonly deferredStatements;
    private closed;
    lastError?: string;
    clear(sessionId: string): void;
    unavailable(error: unknown): void;
    constructor(runtime: CoreRuntime, config: MemoryConfig);
    takeWithdrawalMessages(bankId: string): string[];
    context(sessionId: string): string;
    private binding;
    assertBinding(binding: NativeMemoryBinding): void;
    private assertWorkspaceBinding;
    private connect;
    private ownerBank;
    openRecordBank(expected: {
        workspaceId: string;
        path: string;
        storageId: string;
    }, assertHome: () => void): Promise<RecordBank>;
    /** Owner archive reads use the same Bank and eligibility rules as chat.
     * Browsing has no chat session and does not record conversation dependencies. */
    findForOwner(workspaceId: string, query: string): Promise<{
        items: {
            id: string;
            excerpt: string;
        }[];
        limit: number;
    }>;
    readForOwner(workspaceId: string, memoryId: string): Promise<{
        evidenceQuotes?: {
            speaker: string;
            text: string;
        }[] | undefined;
        id: string;
        content: string;
        dialogue: {
            role: string;
            text: string;
        }[];
    }>;
    browse(input: MemoryBrowseQuery, expected: NativeMemoryBinding | {
        workspaceId: string;
        path: string;
        storageId: string;
    }, sessions: () => readonly string[] | undefined, diaries?: () => MemoryRecords): Promise<string>;
    dialogueForDay(workspaceId: string, sessionIds: readonly string[], input: DialogueQuery): Promise<{
        items: import("../../memory/browse.js").DialogueLine[];
        nextOffset: number | undefined;
        coverage: "partial" | "eligible";
    }>;
    private materialize;
    private contextFor;
    capture(sourceIds: readonly string[], binding: NativeMemoryBinding): Promise<void>;
    /** Only native turn admission may hold queued inputs across the first recall. */
    static deferStatements(memory: NativeMemory, storageId: string, inputs: readonly string[]): {
        sourceIds: string[];
        release: () => void;
    } | undefined;
    prepare(sessionId: string, expected?: {
        workspaceId: string;
        path: string;
        storageId: string;
    }): Promise<NativeMemoryBinding>;
    needsArchive(sessionId: string, workspaceId: string, path: string): boolean;
    archive(sessionId: string, workspaceId: string, path: string, events: readonly SessionEvent[]): Promise<void>;
    opening(binding: NativeMemoryBinding): Promise<OpeningProjection>;
    dueAppointments(binding: NativeMemoryBinding, at?: number): Promise<{
        timely: Appointment[];
        missed: Appointment[];
    }>;
    appointmentSettled(appointment: AppointmentReference): boolean;
    recordAppointment(appointment: AppointmentReference, state: Parameters<typeof recordAppointment>[2]): void;
    recall(sessionId: string, query: string, includeRecent: boolean, binding: NativeMemoryBinding): Promise<string[]>;
    detail(memoryId: string, binding: NativeMemoryBinding): Promise<{
        text: string;
        sources: string[];
    }>;
    close(): Promise<void>;
}
export {};
