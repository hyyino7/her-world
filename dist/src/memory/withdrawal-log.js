import { canonical, check, now } from '../core/storage.js';
const withdrawalLog = 'memory-withdrawal-log';
function recordReceipt(store, entry, result) {
    check(result && (result.state === 'rejected' ? typeof result.reason === 'string'
        : (result.state === 'accepted' || result.state === 'completed') &&
            typeof result.withdrawalId === 'string' && Array.isArray(result.scope?.ids) &&
            Array.isArray(result.scope?.tombstones)), 'Invalid Bank withdrawal receipt');
    store.transaction(() => store.put(withdrawalLog, entry.opId, {
        ...entry, state: result.state, settledAt: now(),
        ...(result.state === 'rejected' ? { reason: result.reason } : { scope: result.scope }),
    }));
}
export async function requestWithdrawal(store, connection, bankId, opId, memoryId, expectedVersion, validate) {
    check(typeof memoryId === 'string' && memoryId.length > 0 && memoryId.length <= 256, 'Invalid memory id');
    check(typeof expectedVersion === 'number' && Number.isSafeInteger(expectedVersion) && expectedVersion > 0, 'Invalid memory version');
    validate();
    const identity = { opId, bankId, memoryId, expectedVersion };
    const entry = store.transaction(() => {
        const previous = store.get(withdrawalLog, opId);
        if (previous) {
            check(previous.bankId === bankId && previous.memoryId === memoryId && previous.expectedVersion === expectedVersion, 'Withdrawal operation reused with different input');
            return previous;
        }
        const intent = { version: 1, ...identity, state: 'intent', requestedAt: now() };
        store.put(withdrawalLog, opId, intent);
        return intent;
    });
    const result = await connection.call('withdraw_op', {
        op_id: opId, memory_id: memoryId, expected_version: expectedVersion,
    }, bankId);
    validate();
    recordReceipt(store, entry, result);
    // Preserve the tool's established pending/settled wire response.
    return canonical(result.state === 'rejected' ? result
        : { withdrawalId: result.withdrawalId, state: result.state === 'completed' ? 'settled' : 'pending' });
}
export async function settleWithdrawalIntents(store, connection, bankId, validate) {
    const entries = () => store.all(withdrawalLog).filter(entry => entry.bankId === bankId);
    for (const entry of entries()) {
        if (entry.state !== 'intent' && entry.state !== 'accepted')
            continue;
        validate();
        const result = await connection.call('withdraw_op_status', { op_id: entry.opId }, bankId);
        validate();
        if (!result)
            throw Error('Invalid Bank withdrawal status');
        if ('found' in result && result.found === false) {
            if (entry.state === 'intent')
                store.transaction(() => store.put(withdrawalLog, entry.opId, { ...entry, state: 'unresolved', settledAt: now() }));
        }
        else {
            recordReceipt(store, entry, result);
        }
    }
    return entries();
}
//# sourceMappingURL=withdrawal-log.js.map