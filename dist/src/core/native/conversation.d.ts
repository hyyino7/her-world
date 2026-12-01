import type { CoreRuntime } from '../runtime.js';
import type { NativeRunResult } from './result.js';
import type { UserMessage, SessionEvent } from '@deepseek-ai/dsh-session';
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { NativeMemory } from './memory.js';
import { type CompanionFact } from '../../contracts/interaction.js';
import { type CompanionToolDeclaration, type SourceAdmission } from '../../contracts/tables.js';
import { SourceAdapterTable } from '../tables/sources.js';
import { CompanionToolTable } from '../tables/tools.js';
import { CompanionPorts, type CompanionBinding } from '../tables/companion-ports.js';
import { VoiceTable } from '../tables/voice.js';
import { UsageEvidence } from '../usage/evidence.js';
import { ConsoleTable } from '../tables/console.js';
import { type Attention } from '../attention.js';
import type { MemoryRecords, RecordKind } from '../../memory/records/store.js';
export declare const OWNER_LIFE_TOOL_SOURCES: readonly ("life" | "owner" | "review")[];
export interface NativeScope extends CompanionBinding {
    guest: boolean;
}
export declare function matchesNativeScope(current: NativeScope | undefined, expected: NativeScope): boolean;
export interface NativeSourceContext {
    readonly policyKey: string;
    readonly reviewDay?: string;
    readonly guardDuringTakeover?: boolean;
    fileAccessKey?(): string;
    continueAfterInterrupt?(scope: NativeScope): () => void;
}
export type NativeSourceSelection = Extract<SourceAdmission<NativeSourceContext>, {
    kind: 'accepted';
}>;
export declare const RECORD_OWNER = "owner";
export declare const RECORD_REVIEW = "review";
export type RecordToolSource = typeof RECORD_OWNER | typeof RECORD_REVIEW;
export declare function companionRecordTools(write: (kind: Exclude<RecordKind, 'self-snapshot'>, args: {
    day?: string;
    text: string;
    expected_version?: string;
}, exec: ToolRunContext) => Promise<string>): (ToolDefinition & Pick<CompanionToolDeclaration, 'sources'>)[];
type ResolvePlaybackEvidence = (sessionId: string, playbackId: string) => {
    text: string;
    occurredAt: number;
    associated(memoryId: string): void;
} | undefined;
/** Scoped services for the existing DSH Agent; only autonomous inputs have extra allowances. */
export declare class CoreNative {
    #private;
    readonly runtime: CoreRuntime;
    readonly measureOff: import("./measure.js").MeasureSwitches;
    readonly usageEvidence: UsageEvidence;
    memory?: NativeMemory;
    private memoryEnabled;
    readonly toolTable: CompanionToolTable;
    browseDiaryRecords?: (scope: NativeScope) => MemoryRecords;
    browseSessions?: (scope: NativeScope) => readonly string[] | undefined;
    readonly sourceTable: SourceAdapterTable<NativeSourceContext>;
    readonly companionPorts: CompanionPorts;
    readonly voiceTable: VoiceTable;
    readonly consoleOperations: ConsoleTable;
    readonly attention: Attention;
    warnAttentionUnavailable: () => void;
    private readonly playbackProviders;
    private readonly reviewCompaction;
    resolveNativeScope?: (sessionId: string) => NativeScope | undefined;
    private readonly turns;
    private readonly activityReads;
    forgetActivity(sessionId: string): void;
    private readonly preparedFactInputs;
    nativeScopeFor(sessionId: string): NativeScope | undefined;
    isGuest(sessionId: string): boolean;
    registerPlaybackEvidence(resolve: ResolvePlaybackEvidence): import("../../contracts/tables.js").TableRegistration;
    emotionAllowed(sessionId: string, turn: number, permission: 'footer' | 'tool'): boolean;
    captureEmotionFooter(sessionId: string, turn: number): (() => boolean) | undefined;
    private current;
    acceptsInput(sessionId: string, message: UserMessage): boolean;
    setMemoryEnabledForNewSessions(enabled: boolean): void;
    memoryEnabledForNewSessions(): boolean;
    memoryFor(_sessionId: string): NativeMemory | undefined;
    registerReviewCompaction(request: (sessionId: string, day?: string) => void): import("../../contracts/tables.js").TableRegistration;
    requestReviewCompaction(sessionId: string, day?: string): void;
    private appointmentHome;
    dueAppointments(): Promise<{
        timely: import("./memory.js").Appointment[];
        missed: import("./memory.js").Appointment[];
    }>;
    appointmentDelivered(rootId: string, when: string): void;
    /** Native DSH owns the turn. Core retains only input references and selected policy metadata. */
    observeInputs(sessionId: string, turn: number, messages: readonly UserMessage[], scope?: NativeScope, companionPreset?: boolean, freshInbox?: ReadonlySet<string>): string[];
    /** Called only by scoped native input/prompt adapters, never a model tool. */
    clearPreparedFacts(sessionId: string): void;
    observeFacts(sessionId: string, facts: readonly CompanionFact[], scope?: NativeScope): string[];
    private workspaceDialogue;
    private sessionDialogue;
    lastOwnerDialogue(scope: NativeScope, exclude: readonly string[]): number | undefined;
    activityContext(sessionId: string, scope: NativeScope, zone: string): string;
    private markActivityRead;
    finishTurn(sessionId: string, turn: number, result: NativeRunResult): Promise<void>;
    private readonly active;
    private closing;
    constructor(runtime: CoreRuntime);
    manages(sessionId: string): boolean;
    /** Autonomous planning submits durable intent; it must not bypass it with ad-hoc body goals. */
    isAutonomous(sessionId: string): boolean;
    /** Read selected sources through the owning Memory service. This does not
     * enroll a runner or attach dependencies to the whole native conversation. */
    useSources(sessionId: string, sourceIds: string[]): Promise<void>;
    useTranscript(sessionId: string, nodes: readonly number[], events: readonly SessionEvent[]): void;
    begin(sessionId: string, turn: number, messages: readonly UserMessage[], signal: AbortSignal, lifecycle: {
        cancel(): void;
    }): Promise<void>;
    validate(sessionId: string): void;
    guardTool(sessionId: string): void;
    tools(sessionId?: string): (ToolDefinition & Pick<CompanionToolDeclaration, 'sources'>)[];
    context(): {
        identity: string;
        user: string;
    };
    finish(sessionId: string): void;
    end(sessionId: string): Promise<void>;
    close(): Promise<void>;
}
export {};
