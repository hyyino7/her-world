import { type CoreStore } from '../core/storage.js';
import type { MemoryConnection, MemoryScope } from './client.js';
export type WithdrawalScope = {
    ids: string[];
    tombstones: {
        root: string;
        hash: string;
    }[];
};
type WithdrawalReceipt = {
    state: 'accepted' | 'completed';
    withdrawalId: string;
    scope: WithdrawalScope;
} | {
    state: 'rejected';
    reason: 'version_conflict' | 'out_of_scope' | 'target_missing';
};
export interface WithdrawalEntry {
    version: 1;
    opId: string;
    bankId: string;
    memoryId: string;
    expectedVersion: number;
    state: 'intent' | 'unresolved' | WithdrawalReceipt['state'];
    reason?: string;
    scope?: WithdrawalScope;
    requestedAt: string;
    settledAt?: string;
    pendingNotice?: 'replayed' | 'missing' | 'unresolved';
}
export declare function requestWithdrawal(store: CoreStore, connection: MemoryConnection, bankId: string, opId: string, memoryId: unknown, expectedVersion: unknown, validate: () => void): Promise<string>;
export declare function settleWithdrawalIntents(store: CoreStore, connection: MemoryConnection, bankId: string, validate: () => void): Promise<void>;
export declare function replayWithdrawalLog(store: CoreStore, connection: MemoryConnection, scope: Readonly<MemoryScope>, validate: () => void): Promise<void>;
export declare function takeWithdrawalMessages(store: CoreStore, bankId: string): string[];
export {};
