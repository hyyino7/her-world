import type { Session } from '@deepseek-ai/dsh-session';
import type { Decision, Dependencies, ValidationItem } from '../../memory/client.js';
type Opening = {
    kind: 'chatpet-recall';
    form: 'opening';
    bank: string;
    dependencies: Dependencies;
};
declare module '@deepseek-ai/dsh-llm' {
    interface MessageSourceMap {
        'chatpet-recall': Opening | {
            kind: 'chatpet-recall';
            form: 'recall';
            bank: string;
        };
        'chatpet-hint': {
            kind: 'chatpet-hint';
        };
    }
}
export declare const dayMs: number;
export declare const memoryHint: () => {
    source: {
        kind: "chatpet-hint";
    };
    content: {
        type: "text";
        text: string;
    }[];
} & Pick<import("@deepseek-ai/dsh-llm").UserMessage, "id" | "role">;
export declare function relativeTime(at: number, now: number, zone: string): string;
export declare class WorldRecall {
    private readonly compactedSessions;
    refresh(session: Session, bank: string, lastRequest: number | undefined, idleMs: number, now: number): boolean;
    compacted(session: Session): void;
    prepare(session: Session, bank: string, text: string, dependencies: Dependencies): {
        source: {
            kind: "chatpet-recall";
            form: "opening";
            bank: string;
            dependencies: Dependencies;
        };
        content: {
            type: "text";
            text: string;
        }[];
    } & Pick<import("@deepseek-ai/dsh-llm").UserMessage, "id" | "role">;
    request(session: Session, turn: number, step: number, bank: string | undefined, validate: (items: ValidationItem[]) => Promise<Record<string, Decision>>, isCurrent: () => boolean): Promise<void>;
}
export {};
