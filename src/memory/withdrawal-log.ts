import {canonical, check, now, type CoreStore} from '../core/storage.js';
import type {MemoryConnection} from './client.js';

const withdrawalLog = 'memory-withdrawal-log';
export type WithdrawalScope = {ids:string[]; tombstones:{root:string; hash:string}[]};
type WithdrawalReceipt = {state:'accepted' | 'completed'; withdrawalId:string; scope:WithdrawalScope}
  | {state:'rejected'; reason:'version_conflict' | 'out_of_scope' | 'target_missing'};
export interface WithdrawalEntry {
  version:1;
  opId:string;
  bankId:string;
  memoryId:string;
  expectedVersion:number;
  state:'intent' | 'unresolved' | WithdrawalReceipt['state'];
  reason?:string;
  scope?:WithdrawalScope;
  requestedAt:string;
  settledAt?:string;
}

function recordReceipt(store: CoreStore, entry: WithdrawalEntry, result: WithdrawalReceipt) {
  check(result && (result.state === 'rejected' ? typeof result.reason === 'string'
    : (result.state === 'accepted' || result.state === 'completed') &&
      typeof result.withdrawalId === 'string' && Array.isArray(result.scope?.ids) &&
      Array.isArray(result.scope?.tombstones)), 'Invalid Bank withdrawal receipt');
  store.transaction(() => store.put(withdrawalLog, entry.opId, {
    ...entry, state:result.state, settledAt:now(),
    ...(result.state === 'rejected' ? {reason:result.reason} : {scope:result.scope}),
  }));
}

export async function requestWithdrawal(store: CoreStore, connection: MemoryConnection,
  bankId: string, opId: string, memoryId: unknown, expectedVersion: unknown, validate: () => void) {
  check(typeof memoryId === 'string' && memoryId.length > 0 && memoryId.length <= 256, 'Invalid memory id');
  check(typeof expectedVersion === 'number' && Number.isSafeInteger(expectedVersion) && expectedVersion > 0, 'Invalid memory version');
  validate();
  const identity = {opId, bankId, memoryId, expectedVersion} as const;
  const entry = store.transaction(() => {
    const previous = store.get<WithdrawalEntry>(withdrawalLog, opId);
    if (previous) {
      check(previous.bankId === bankId && previous.memoryId === memoryId && previous.expectedVersion === expectedVersion,
        'Withdrawal operation reused with different input');
      return previous;
    }
    const intent = {version:1, ...identity, state:'intent', requestedAt:now()} as const;
    store.put(withdrawalLog, opId, intent);
    return intent;
  });
  const result = await connection.call<WithdrawalReceipt>('withdraw_op', {
    op_id:opId, memory_id:memoryId, expected_version:expectedVersion,
  }, bankId);
  validate();
  recordReceipt(store, entry, result);
  // Preserve the tool's established pending/settled wire response.
  return canonical(result.state === 'rejected' ? result
    : {withdrawalId:result.withdrawalId, state:result.state === 'completed' ? 'settled' : 'pending'});
}

export async function settleWithdrawalIntents(store: CoreStore, connection: MemoryConnection,
  bankId: string, validate: () => void) {
  const entries = () => store.all<WithdrawalEntry>(withdrawalLog).filter(entry => entry.bankId === bankId);
  for (const entry of entries()) {
    if (entry.state !== 'intent' && entry.state !== 'accepted') continue;
    validate();
    const result = await connection.call<WithdrawalReceipt | {found:false}>('withdraw_op_status', {op_id:entry.opId}, bankId);
    validate();
    if (!result) throw Error('Invalid Bank withdrawal status');
    if ('found' in result && result.found === false) {
      if (entry.state === 'intent') store.transaction(() => store.put(withdrawalLog, entry.opId,
        {...entry, state:'unresolved', settledAt:now()}));
    } else {
      recordReceipt(store, entry, result as WithdrawalReceipt);
    }
  }
  return entries();
}
