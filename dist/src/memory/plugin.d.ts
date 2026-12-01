import type { Context } from '@deepseek-ai/cordis';
import type { NativeMemory } from '../core/native/memory.js';
import type { CoreWorkspace } from '../core/workspace.js';
import type { CoreRecords } from '../core/records.js';
export declare const name = "10-Memory";
export declare const inject: string[];
declare module '@deepseek-ai/cordis' {
    interface Context {
        petMemory: NativeMemory;
    }
}
export declare function registerRecordCapability(workspace: CoreWorkspace, records: CoreRecords): import("../contracts/tables.js").TableRegistration;
export declare function registerWithdrawalCapability(workspace: CoreWorkspace, memory: NativeMemory): import("../contracts/tables.js").TableRegistration;
/** The component lifecycle controls Memory on the next native turn.
 * Native conversations and their full original logs remain owned by DSH. */
export declare function apply(ctx: Context): void;
