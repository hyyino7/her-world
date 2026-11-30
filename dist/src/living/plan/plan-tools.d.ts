import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { type ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { PetCoreHost } from '../../core/index.js';
import type { CompanionLife } from './plugin.js';
import type { CompanionToolDeclaration } from '../../contracts/tables.js';
import type { CompanionToolTable } from '../../core/tables/tools.js';
type PlanTool = ToolDefinition & Partial<Omit<CompanionToolDeclaration, 'name'>>;
export declare const stalePlanMessage = "\u4E3B\u4EBA\u5728\u4F60\u4E0A\u6B21\u8BFB\u8BA1\u5212\u4E4B\u540E\u53C8\u505A\u4E86\u5B89\u6392\uFF0C\u4F60\u624B\u4E0A\u7684\u5224\u65AD\u5DF2\u7ECF\u8FC7\u65F6\u3002\u8BF7\u5148\u7528 life_plan_read \u8BFB\u5F53\u524D\u8BA1\u5212\u548C\u72B6\u6001\uFF0C\u518D\u51B3\u5B9A\u8981\u4E0D\u8981\u8C03\u6574\u3002";
export declare const lifePlanReadToolDeclaration: {
    name: string;
    sources: readonly ("life" | "owner" | "review")[];
    historyOverview(_args: unknown, value: unknown): ({
        plan: object | null;
    } & {
        view: string;
    }) | undefined;
};
/** Normal owner conversations use the same Life authority, never a per-chat plan. */
export declare function registerPlanTools(ctx: Context, host: PetCoreHost, life: CompanionLife): (() => void)[];
export declare function registerPlanTool(ctx: Context, table: CompanionToolTable, tool: PlanTool, when: (context: {
    agent?: Agent;
}) => boolean): () => void;
export {};
