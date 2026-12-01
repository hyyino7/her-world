import { canonical, check, now } from '../core/storage.js';
const withdrawalLog = 'memory-withdrawal-log';
function withdrawalEntries(store, bankId) {
    return store.all(withdrawalLog).filter(entry => entry.bankId === bankId);
}
function recordReceipt(store, opId, result) {
    check(result && (result.state === 'rejected' ? typeof result.reason === 'string'
        : (result.state === 'accepted' || result.state === 'completed') &&
            typeof result.withdrawalId === 'string' && Array.isArray(result.scope?.ids) &&
            Array.isArray(result.scope?.tombstones)), 'Invalid Bank withdrawal receipt');
    store.transaction(() => {
        const current = store.require(withdrawalLog, opId);
        store.put(withdrawalLog, opId, {
            ...current, state: result.state, settledAt: now(),
            ...(result.state === 'rejected' ? { reason: result.reason } : { scope: result.scope }),
        });
    });
}
export async function requestWithdrawal(store, connection, bankId, opId, memoryId, expectedVersion, validate) {
    check(typeof memoryId === 'string' && memoryId.length > 0 && memoryId.length <= 256, 'Invalid memory id');
    check(typeof expectedVersion === 'number' && Number.isSafeInteger(expectedVersion) && expectedVersion > 0, 'Invalid memory version');
    validate();
    const identity = { opId, bankId, memoryId, expectedVersion };
    store.transaction(() => {
        const previous = store.get(withdrawalLog, opId);
        if (previous) {
            check(previous.bankId === bankId && previous.memoryId === memoryId && previous.expectedVersion === expectedVersion, 'Withdrawal operation reused with different input');
            return;
        }
        const intent = { version: 1, ...identity, state: 'intent', requestedAt: now() };
        store.put(withdrawalLog, opId, intent);
    });
    const result = await connection.call('withdraw_op', {
        op_id: opId, memory_id: memoryId, expected_version: expectedVersion,
    }, bankId);
    validate();
    recordReceipt(store, opId, result);
    // Preserve the tool's established pending/settled wire response.
    return canonical(result.state === 'rejected' ? result
        : { withdrawalId: result.withdrawalId, state: result.state === 'completed' ? 'settled' : 'pending' });
}
export async function settleWithdrawalIntents(store, connection, bankId, validate) {
    for (const entry of withdrawalEntries(store, bankId)) {
        if (entry.state !== 'intent' && entry.state !== 'accepted')
            continue;
        validate();
        const result = await connection.call('withdraw_op_status', { op_id: entry.opId }, bankId);
        validate();
        if (!result)
            throw Error('Invalid Bank withdrawal status');
        if ('found' in result && result.found === false) {
            if (entry.state === 'intent') {
                store.transaction(() => {
                    const current = store.require(withdrawalLog, entry.opId);
                    if (current.state === 'intent')
                        store.put(withdrawalLog, entry.opId, {
                            ...current, state: 'unresolved', settledAt: now(), pendingNotice: 'unresolved',
                        });
                });
            }
        }
        else {
            recordReceipt(store, entry.opId, result);
        }
    }
}
export async function replayWithdrawalLog(store, connection, scope, validate) {
    const { bankId, companionId, scopeId } = scope;
    await settleWithdrawalIntents(store, connection, bankId, validate);
    for (const entry of withdrawalEntries(store, bankId)) {
        if (entry.state !== 'accepted' && entry.state !== 'completed')
            continue;
        validate();
        const result = await connection.call('replay_withdrawal', {
            op_id: entry.opId, memory_id: entry.memoryId, expected_version: entry.expectedVersion, authorized: entry.scope,
            original_bank: { companionId, scopeId, workspaceId: bankId },
        }, bankId);
        validate();
        if (!result || typeof result.replayed !== 'boolean' || typeof result.missing !== 'boolean')
            throw Error('撤回补做回执读不出来');
        const pendingNotice = result.replayed ? 'replayed' : result.missing ? 'missing' : undefined;
        if (pendingNotice)
            store.transaction(() => {
                const current = store.require(withdrawalLog, entry.opId);
                store.put(withdrawalLog, entry.opId, { ...current, pendingNotice });
            });
    }
}
export function takeWithdrawalMessages(store, bankId) {
    const entries = withdrawalEntries(store, bankId);
    if (!entries.some(entry => entry.pendingNotice))
        return [];
    return store.transaction(() => {
        const counts = { replayed: 0, missing: 0, unresolved: 0 };
        for (const { pendingNotice, ...entry } of entries) {
            if (!pendingNotice)
                continue;
            counts[pendingNotice]++;
            store.put(withdrawalLog, entry.opId, entry);
        }
        const { replayed, missing, unresolved } = counts;
        return [
            `恢复备份后补做了 ${replayed} 条撤回。`,
            ...(missing ? [`另有 ${missing} 条在备份里找不到，无需处理。`] : []),
            ...(unresolved ? [`另有 ${unresolved} 条撤回在恢复前没确认是否生效，没有自动补做，需要的话请重新撤回。`] : []),
        ];
    });
}
//# sourceMappingURL=withdrawal-log.js.map