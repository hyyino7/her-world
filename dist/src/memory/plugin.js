import { CONTRACT_VERSION } from '../contracts/version.js';
export const name = '10-Memory';
export const inject = ['petCore'];
export function registerRecordCapability(workspace, records) {
    return workspace.runtime.capabilityTable.register({ id: 'memory.records', owner: 'memory', order: 12,
        contractVersion: CONTRACT_VERSION, status: () => {
            const scope = workspace.homeScope();
            if (!scope)
                return { state: 'unavailable', reason: null, supportedOperations: [] };
            const service = records.forWorkspace(scope.workspaceId);
            return { state: !service.ready ? 'initializing' : service.mode === 'readonly' ? 'degraded' : 'ready',
                reason: service.progressMessage ?? null,
                supportedOperations: service.mode === 'readonly' ? ['read'] : ['read', 'write'] };
        } });
}
/** The component lifecycle controls Memory on the next native turn.
 * Native conversations and their full original logs remain owned by DSH. */
export function apply(ctx) {
    const native = ctx.petCore.native;
    if (!native.memory)
        return;
    native.setMemoryEnabledForNewSessions(true);
    ctx.provide('petMemory', native.memory);
    ctx.effect(() => () => { native.setMemoryEnabledForNewSessions(false); });
}
//# sourceMappingURL=plugin.js.map