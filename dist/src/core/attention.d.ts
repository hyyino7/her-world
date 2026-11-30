import type { CoreStore } from './storage.js';
import type { HomeBinding } from './workspace.js';
interface TurnToken {
    readonly binding: Readonly<HomeBinding>;
    readonly sessionId: string;
    readonly turn: number;
    readonly admittedSeq: number;
    observedSeq: number;
}
export type AttentionToken = Readonly<TurnToken>;
export type Attention = Pick<CompanionAttention, 'token' | 'current' | 'observe' | 'issueSequence' | 'markOwnerEffect' | 'latestOwnerEffect' | 'stale'>;
export declare class CompanionAttention {
    private readonly store;
    private readonly homeScope;
    private readonly warn;
    private binding?;
    private issued;
    private ownerEffect;
    private readonly sessions;
    constructor(store: CoreStore, homeScope: () => HomeBinding | undefined, warn: () => void);
    private refreshBinding;
    private issue;
    beginTurn(sessionId: string, turn: number): void;
    admit(sessionId: string, turn: number, binding: HomeBinding): AttentionToken | undefined;
    finishTurn(sessionId: string, turn: number): void;
    dropSession(sessionId: string): void;
    clear(): void;
    token(sessionId: string, turn: number): AttentionToken | undefined;
    current(sessionId: string): AttentionToken | undefined;
    observe(token: AttentionToken): void;
    issueSequence(binding: HomeBinding): number | undefined;
    markOwnerEffect(binding: HomeBinding): number | undefined;
    latestOwnerEffect(binding: HomeBinding): number;
    bindingCurrent(token: AttentionToken): boolean;
    stale(token: AttentionToken): boolean;
}
export {};
