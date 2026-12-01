import type { Context } from '@deepseek-ai/cordis';
import type {} from '../core/plugin.js';
import type { NativeMemory } from '../core/native/memory.js';
import type {CoreWorkspace} from '../core/workspace.js';
import type {CoreRecords} from '../core/records.js';
import {CONTRACT_VERSION} from '../contracts/version.js';

export const name = '10-Memory';
export const inject = ['petCore'];
declare module '@deepseek-ai/cordis' { interface Context { petMemory: NativeMemory } }

export function registerRecordCapability(workspace: CoreWorkspace, records: CoreRecords) {
  return workspace.runtime.capabilityTable.register({id:'memory.records', owner:'memory', order:12,
    contractVersion:CONTRACT_VERSION, status:() => {
      const scope = workspace.homeScope();
      if (!scope) return {state:'unavailable', reason:null, supportedOperations:[]};
      const service = records.forWorkspace(scope.workspaceId);
      return {state:!service.ready ? 'initializing' : service.mode === 'readonly' ? 'degraded' : 'ready',
        reason:service.progressMessage ?? null,
        supportedOperations:service.mode === 'readonly' ? ['read'] : ['read','write']};
    }});
}
/** The component lifecycle controls Memory on the next native turn.
 * Native conversations and their full original logs remain owned by DSH. */
export function apply(ctx: Context): void {
  const native = ctx.petCore.native;
  if (!native.memory) return;
  native.setMemoryEnabledForNewSessions(true);
  ctx.provide('petMemory', native.memory);
  ctx.effect(() => () => { native.setMemoryEnabledForNewSessions(false); });
}
