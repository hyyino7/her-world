import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { type ContentBlock, type Message, type ToolSchema } from '@deepseek-ai/dsh-llm';
import type { SessionSeq } from '@deepseek-ai/dsh-session';
import { type CoreStore } from './storage.js';
import type { SourceDependency } from '../memory/client.js';
export declare const COMPANION_TEMPLATE = "companion-1";
type Session = Agent['session'];
type SummaryInput = {
    readonly messages: readonly Message[];
    readonly tools?: readonly ToolSchema[];
};
type CompactionResult = Awaited<ReturnType<BasicCompactionEngine['compactIfNeeded']>>;
export interface CompactionSpan {
    position: number;
    seqs: SessionSeq[];
    projections: string[];
}
export interface PreparedCompaction {
    summary: ContentBlock[];
    sources: SourceDependency[];
    provider: string;
    model: string;
}
export interface ReadyCompaction extends PreparedCompaction {
    id: string;
    span: CompactionSpan;
}
export declare function freezeCompactionPrefix(session: Session, position: number, seqs: SessionSeq[]): {
    span: CompactionSpan;
    input: {
        messages: Message[];
        tools: ToolSchema[] | undefined;
    };
    projection: {
        head: Message | null;
        region: (Message | null)[];
    };
    route: import("@deepseek-ai/dsh-llm").LlmCallConfig | undefined;
};
export declare function companionSummaryText(parts: readonly ContentBlock[]): string;
export declare function readCompanionTemplate(store: CoreStore, sessionId: string, compactionId: string, content: string): "companion-1" | undefined;
export declare class CompanionCompactionEngine extends BasicCompactionEngine {
    private readonly landing;
    private readonly replacement;
    useReplacement(session: Session, text?: string): void;
    compactIfNeeded(agent: Agent, trigger: Parameters<BasicCompactionEngine['compactIfNeeded']>[1], signal: AbortSignal): Promise<CompactionResult>;
    private firstStep;
    private landMaterial;
    prepareMaterial(agent: Agent, frozen: ReturnType<typeof freezeCompactionPrefix>, signal: AbortSignal): Promise<PreparedCompaction>;
    protected summarize(input: SummaryInput, agent: Agent, signal?: AbortSignal): Promise<{
        usage?: import("@deepseek-ai/dsh-llm").TokenUsage | undefined;
        summary: import("@deepseek-ai/dsh-llm").TextBlock[];
        rawOutput: ContentBlock[];
        llmStreamCall: true;
        provider: string;
        model: string;
        maxTokens: number;
    } | {
        summary: ContentBlock[];
        provider: string;
        model: string;
    }>;
    private recordSummary;
    private summaryTarget;
    private generateSummary;
}
export {};
