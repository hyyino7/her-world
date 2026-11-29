import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { type ContentBlock, type Message, type ToolSchema } from '@deepseek-ai/dsh-llm';
import { type CoreStore } from './storage.js';
export declare const COMPANION_TEMPLATE = "companion-1";
export declare function companionSummaryText(parts: readonly ContentBlock[]): string;
export declare function readCompanionTemplate(store: CoreStore, sessionId: string, compactionId: string, content: string): "companion-1" | undefined;
export declare class CompanionCompactionEngine extends BasicCompactionEngine {
    protected summarize(input: {
        readonly messages: readonly Message[];
        readonly tools?: readonly ToolSchema[];
    }, agent: Agent, signal?: AbortSignal): Promise<{
        usage?: import("@deepseek-ai/dsh-llm").TokenUsage | undefined;
        summary: import("@deepseek-ai/dsh-llm").TextBlock[];
        rawOutput: ContentBlock[];
        llmStreamCall: true;
        provider: string;
        model: string;
        maxTokens: number;
    }>;
}
