export interface MemoryConfig {
    dataDir: string;
    python: string;
    serviceEntry?: string;
    runtimeRoot?: string;
}
export declare function memoryDirectory(config: MemoryConfig, workspacePath: string, useConfiguredDirectory: boolean): string;
export interface MemoryScope {
    companionId: string;
    scopeId: string;
    bankId: string;
}
export interface SourceDependency {
    id: string;
    revision: string;
}
export interface Dependencies {
    sources: SourceDependency[];
    memories: SourceDependency[];
}
export interface ValidationItem extends Dependencies {
    key: string;
}
export type Decision = 'eligible' | 'ineligible' | 'unknown';
export interface RecalledMemory {
    memory: {
        id: string;
        version: number;
        content: string;
        type?: string;
        status?: string;
        epistemic?: string;
        metadata?: {
            epistemic?: string;
            pet_version?: number;
        };
    };
    dependencies: Dependencies;
    conversation?: {
        sourceId: string;
        text: string;
        role?: string;
    }[];
    evidence_quotes?: {
        sourceId: string;
        text: string;
        speaker: string;
        ref: string;
    }[];
}
/** One selected provider/client artifact, not a replacement REST or process host. */
export declare class MemoryConnection {
    readonly config: MemoryConfig;
    private readonly resumeWithdrawals?;
    private host;
    private client;
    private scope?;
    private directory?;
    private transition;
    private withdrawalReady;
    withdrawalError?: string;
    private withdrawalMessages;
    constructor(config: MemoryConfig, resumeWithdrawals?: ((scope: Readonly<MemoryScope>, assertConnection: () => void) => Promise<string[]>) | undefined);
    private connected;
    get lifecycle(): 'ready' | 'stopped' | 'unresolved';
    eligibilityEpoch(bankId?: string): object | undefined;
    assertEligibility(bankId?: string): void;
    private assertBank;
    takeWithdrawalMessages(bankId: string): string[];
    start({ companionId, scopeId, bankId }: MemoryScope, workspacePath: string, useConfiguredDirectory: boolean): Promise<void>;
    private open;
    call<T>(operation: string, args: Record<string, unknown>, expectedBankId?: string): Promise<T>;
    validate(dependencies: Dependencies, expectedBankId?: string): Promise<Decision>;
    validateEach(items: readonly ValidationItem[], expectedBankId?: string): Promise<Record<string, Decision>>;
    close(): Promise<void>;
    private stop;
}
