import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { type Message, type ToolSchema } from '@deepseek-ai/dsh-llm';
export declare class CompanionCompactionEngine extends BasicCompactionEngine {
    protected summarize(input: {
        readonly messages: readonly Message[];
        readonly tools?: readonly ToolSchema[];
    }, agent: Agent, signal?: AbortSignal): Promise<{
        usage?: import("@deepseek-ai/dsh-llm").TokenUsage | undefined;
        summary: import("@deepseek-ai/dsh-llm").TextBlock[];
        rawOutput: import("@deepseek-ai/dsh-llm").ContentBlock[];
        llmStreamCall: true;
        provider: string;
        model: string;
        maxTokens: number;
    }>;
}
