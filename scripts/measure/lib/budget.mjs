import {closeSync, existsSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync} from 'node:fs';
import {priceCall} from '../../../dist/src/world/usage.js';

const unit = 100_000_000, route = 'deepseek-official', model = 'deepseek-flash';
const peak = Date.parse('2026-11-26T10:00:00+08:00');
export function hardCap(phaseTwo) {
  if (typeof phaseTwo !== 'number' || !Number.isFinite(phaseTwo) || phaseTwo < 0) throw Error('请提供账本二期实际花费');
  return Math.max(0,Math.min(50,60-5-phaseTwo));
}
function bound(body) {
  if (body.model !== model || !Number.isSafeInteger(body.max_tokens) || body.max_tokens < 1 || body.max_tokens > 256000)
    throw Error('unknown-request-bound');
  // The installed Flash catalog bounds the entire context. Serializing to
  // characters would not bound provider framing or image tokens.
  const cost = priceCall({inputTokens:1048576,outputTokens:body.max_tokens},route,model,peak);
  if (cost.yuan === null || cost.missing.length) throw Error('unknown-request-bound');
  return Math.ceil(cost.yuan*unit);
}
export function paidLock(path) {
  const fd = openSync(path,'wx',0o600);
  try {writeFileSync(fd,String(process.pid));} finally {closeSync(fd);}
  return () => unlinkSync(path);
}
export function withinPilot(spent, remaining) {
  return Number.isFinite(spent) && spent > 0 && spent * 12 <= remaining;
}

export function budget(file, cap) {
  if (!Number.isFinite(cap) || cap < 0 || cap > 50) throw Error('invalid-cap');
  const state = existsSync(file) ? JSON.parse(readFileSync(file,'utf8')) : {spent:0,holds:{},stopped:null};
  const limit = Math.floor(cap*unit);
  if (!Number.isSafeInteger(state.spent) || state.spent < 0 || !state.holds ||
      Object.keys(state.holds).length || state.stopped) throw Error('前遍存在待核对的额度记录');
  function save() {
    writeFileSync(file+'.tmp',JSON.stringify(state),{mode:0o600,flush:true});
    renameSync(file+'.tmp',file);
  }
  const available = () => limit - state.spent - Object.values(state.holds).reduce((a,b)=>a+b,0);
  function stop(reason) {state.stopped = reason; save();}
  return {
    get spent(){return state.spent/unit;}, get remaining(){return available()/unit;}, get stopped(){return state.stopped;},
    reserve(body, record) {
      if (state.stopped) throw Error(state.stopped);
      let upper;
      try {upper = bound(body);} catch {stop('unknown-request-bound'); throw Error(state.stopped);}
      if (upper > available()) {stop('cap'); throw Error('cap');}
      const id = JSON.stringify([record.run,record.step,record.attempt,record.session,record.request,record.httpAttempt]);
      if (Object.hasOwn(state.holds,id)) throw Error('duplicate-in-flight');
      state.holds[id] = upper;
      save(); // Durable before fetch, including process interruption.
      record.forwarded = true;
      return id;
    },
    settle(id, record) {
      const {input_tokens:inputTokens,output_tokens:outputTokens,cache_read_input_tokens:cacheReadTokens,
        cache_creation_input_tokens:cacheWriteTokens} = record.usage;
      if (!record.complete || [inputTokens,outputTokens,cacheReadTokens,cacheWriteTokens].includes(undefined)) {
        stop('unknown-usage'); return; // Keep the whole reservation for reconciliation.
      }
      const cost = priceCall({inputTokens,outputTokens,cacheReadTokens,cacheWriteTokens},route,model,record.startedAt);
      if (cost.yuan === null || cost.missing.length) {stop('unknown-price'); return;}
      const charged = Math.round(cost.yuan*unit);
      if (charged > state.holds[id]) {stop('bound-exceeded'); return;}
      state.spent += charged;
      delete state.holds[id];
      record.yuan = cost.yuan;
      save();
    },
  };
}
