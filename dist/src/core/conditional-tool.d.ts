import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
/** Register a tool that an Agent sees only while `when` holds, re-evaluated at every lookup.
 * Views without an Agent (catalogs, restriction names) always list it. */
export declare function registerConditionalTool(ctx: Context, tool: ToolDefinition, when: (context: {
    agent?: Agent;
}) => boolean): () => void;
