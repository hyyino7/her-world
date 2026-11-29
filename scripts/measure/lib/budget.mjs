import {closeSync, existsSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {priceCall} from '../../../dist/src/world/usage.js';

const unit = 100_000_000, route = 'deepseek-official', model = 'deepseek-flash';
export const paidBudgetFile = join(homedir(),'.cache/her-world/cost-baseline-1b/paid-budget.json');
export const paidLockFile = join('/tmp','her-world-1b-paid-'+process.getuid()+'.lock');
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
  let fd;
  try { fd = openSync(path,'wx',0o600); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw Object.assign(Error('额度锁已存在 '+path+'。请检查锁内的进程号，确认测量和核对进程均已退出后删除此锁，再运行 pnpm run measure:reconcile。'),{code:'EEXIST'});
  }
  try {writeFileSync(fd,String(process.pid));} finally {closeSync(fd);}
  return () => unlinkSync(path);
}
export function withinPilot(spent, remaining) {
  return Number.isFinite(spent) && spent > 0 && spent * 12 <= remaining;
}

function readState(file) {
  const state = existsSync(file) ? JSON.parse(readFileSync(file,'utf8')) : {spent:0,holds:{},stopped:null};
  if (!Number.isSafeInteger(state.spent) || state.spent < 0 || !state.holds || Array.isArray(state.holds) ||
      typeof state.holds !== 'object' || !Object.values(state.holds).every(n=>Number.isSafeInteger(n) && n>=0) ||
      !(state.stopped===null || typeof state.stopped==='string')) throw Error('额度账本格式无效');
  return state;
}
function save(file,state) {
  writeFileSync(file+'.tmp',JSON.stringify(state),{mode:0o600,flush:true});
  renameSync(file+'.tmp',file);
}

// The caller holds the same exclusive lock as a paid run throughout the prompt.
export async function reconcileBudget(file,ask,print) {
  const state = readState(file);
  print('暂停原因 '+(state.stopped ?? '无')+'，已结算 '+state.spent/unit+' 元');
  for (const [id,upper] of Object.entries(state.holds)) print('未结预留 '+id+'，上界 '+upper/unit+' 元');
  if (!state.stopped && !Object.keys(state.holds).length) {print('没有待核对项目');return;}
  const value = (await ask('请输入本次待核对项目尚未计入的账单实际合计（元，可填 0） ')).trim();
  if (!/^\d+(?:\.\d{1,8})?$/.test(value)) throw Error('请输入非负金额，最多八位小数');
  const spent = state.spent + Math.round(Number(value)*unit);
  if (!Number.isSafeInteger(spent)) throw Error('金额超出可记录范围');
  save(file,{spent,holds:{},stopped:null});
  print('已核对，累计已花 '+spent/unit+' 元');
}

export function budget(file, cap) {
  if (!Number.isFinite(cap) || cap < 0 || cap > 50) throw Error('invalid-cap');
  const state = readState(file), limit = Math.floor(cap*unit);
  if (Object.keys(state.holds).length || state.stopped) throw Error('前遍存在待核对的额度记录，请运行 pnpm run measure:reconcile');
  const failures = new Map();
  const available = () => limit - state.spent - Object.values(state.holds).reduce((a,b)=>a+b,0);
  function stop(reason) {state.stopped = reason; save(file,state);}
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
      save(file,state); // Durable before fetch, including process interruption.
      record.forwarded = true;
      return id;
    },
    settle(id, record) {
      const step = JSON.stringify([record.run,record.step]);
      if (record.status != null && record.status !== 200) {
        const count = (failures.get(step) ?? 0)+1;
        failures.set(step,count);
        record.yuan = 0;
        delete state.holds[id];
        if (record.status !== 429 && !(record.status>=500 && record.status<=599)) state.stopped ??= 'upstream-'+record.status;
        else if (count>=3) state.stopped ??= 'consecutive-non-200-'+record.status;
        save(file,state);
        return;
      }
      failures.delete(step);
      const {input_tokens:inputTokens,output_tokens:outputTokens,cache_read_input_tokens:cacheReadTokens,
        cache_creation_input_tokens:cacheWriteTokens} = record.usage;
      if (!record.complete || ![inputTokens,outputTokens,cacheReadTokens,cacheWriteTokens].every(n=>Number.isSafeInteger(n) && n>=0)) {
        stop('unknown-usage'); return; // Keep the whole reservation for reconciliation.
      }
      const cost = priceCall({inputTokens,outputTokens,cacheReadTokens,cacheWriteTokens},route,model,record.startedAt);
      if (cost.yuan === null || cost.missing.length) {stop('unknown-price'); return;}
      const charged = Math.round(cost.yuan*unit);
      if (charged > state.holds[id]) {stop('bound-exceeded'); return;}
      state.spent += charged;
      delete state.holds[id];
      record.yuan = cost.yuan;
      save(file,state);
    },
  };
}
