import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
export declare const companionPresets: {
    readonly face: {
        readonly id: "chatpet-companion-face";
        readonly name: "当面";
        readonly purpose: "原生对话、房间和桌宠";
    };
    readonly life: {
        readonly id: "chatpet-companion-life";
        readonly name: "生活";
        readonly purpose: "当前 home";
    };
};
export declare const companionPresetIds: ("chatpet-companion-face" | "chatpet-companion-life")[];
export type CompanionPresetId = typeof companionPresetIds[number];
export declare function recordedPreset(header: {
    agentPreset?: unknown;
}, events: readonly {
    type: unknown;
    data?: unknown;
}[]): string | null;
export declare function checkCompanionComposition(ctx: Context, agent: Agent, preset: CompanionPresetId): void;
