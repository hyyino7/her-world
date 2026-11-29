import {add,measure,total} from '../../../dist/src/core/usage/totals.js';

export const groups = ['baseline','recall','retire','lifeTools'];
export const order = [0,1,2].flatMap(round=>groups.map((_,i)=>({round:round+1,group:groups[(i+round)%groups.length]})));
const mean = xs => xs.length ? xs.reduce((a,b)=>a+b,0)/xs.length : null;

export function metrics(run) {
  const sums = total(), dispatched = run.posts.filter(p=>p.forwarded), unknown = dispatched.filter(p=>p.yuan == null);
  // HTTP is the billing grain. The ledger prices its stream only once even if
  // transport recovered within that stream. Price every forwarded attempt here.
  const metered = dispatched.filter(p=>!(p.status !== 200 && p.yuan === 0 && !p.complete));
  for (const p of metered) {
    const u = p.usage;
    add(sums,measure({started_at:p.startedAt,provider:p.route,model:p.model,
      input_miss:u.input_tokens ?? null,output:u.output_tokens ?? null,
      cache_read:u.cache_read_input_tokens ?? null,cache_write:u.cache_creation_input_tokens ?? null}));
  }
  const hasUsage = !sums.missingUsage && metered.every(p=>p.usage.output_tokens != null);
  const elapsed = dispatched.filter(p=>p.firstTextAt != null).map(p=>p.firstTextAt-p.startedAt);
  const lifeRows = new Set((run.ledger ?? []).filter(r=>r.entry==='life' && !r.purpose).map(r=>r.rowid));
  const tools = run.streams.filter(s=>lifeRows.has(s.ledgerRow));
  const lifeSteps = new Set(tools.map(s=>JSON.stringify([s.session,s.position?.turn,s.position?.step]))).size;
  return {totalInput:hasUsage && !sums.missingRead && !sums.missingWrite ? sums.input+sums.read+sums.write : null,
    miss:hasUsage ? sums.input : null, cacheRead:hasUsage && !sums.missingRead ? sums.read : null,
    cacheWrite:hasUsage && !sums.missingWrite ? sums.write : null, output:hasUsage ? sums.output : null,
    calls:dispatched.length, streams:run.streams.length, yuan:unknown.length ? null : sums.yuan,
    denials:run.evidence.denials, lifeSteps, declaredLifeTools:tools.map(s=>s.tools),
    proxyFirstMs:mean(elapsed), qqFirstMs:mean(run.answers.map(a=>a.firstQQ)),
    knownYuan:dispatched.reduce((n,p)=>n+(p.yuan ?? 0),0), unknownAttempts:unknown.length,
    stepRetries:run.answers.reduce((n,a)=>n+Math.max(0,(a.attempt ?? 1)-1),0),
    failedHttp:run.posts.filter(p=>!p.complete).length};
}
const fields = ['totalInput','miss','cacheRead','cacheWrite','output','calls','streams','yuan','denials','lifeSteps','proxyFirstMs','qqFirstMs'];
function stats(values) {
  if (!values.length || values.some(v=>v===null || !Number.isFinite(v))) return {mean:null,range:null};
  return {mean:mean(values),range:Math.max(...values)-Math.min(...values)};
}
export function summarize(attempts) {
  const byGroup = {};
  for (const name of groups) {
    const samples = attempts.filter(r=>r.group===name), valid = samples.filter(r=>r.valid);
    byGroup[name] = {status:valid.length === 3 ? '已测' : valid.length ? '部分' : '未测',valid:valid.length,
      invalid:samples.length-valid.length,attempts:samples.length,failedHttp:samples.reduce((v,r)=>v+r.metrics.failedHttp,0),
      stepRetries:samples.reduce((v,r)=>v+r.metrics.stepRetries,0),
      unpricedYuan:samples.some(r=>r.metrics.unknownAttempts) ? null : 0,
      unpriced:samples.reduce((v,r)=>v+r.metrics.unknownAttempts,0),knownYuan:samples.reduce((v,r)=>v+r.metrics.knownYuan,0),
      metrics:Object.fromEntries(fields.map(f=>[f,stats(valid.map(r=>r.metrics[f]))]))};
  }
  for (const group of Object.values(byGroup)) {
    group.delta = Object.fromEntries(fields.map(f=>{
      const a = byGroup.baseline.metrics[f].mean, b = group.metrics[f].mean;
      return [f,a===null || b===null ? null : b-a];
    }));
  }
  return {byGroup,tolerance:byGroup.baseline.valid===3 ? Object.fromEntries(fields.map(f=>[f,byGroup.baseline.metrics[f].range])) : null,
    note:'差值仅表示本序列的整体效应。各组差值不可相加。lifeSteps 的差值为额外步数。金额按各 HTTP 尝试的实际开始时段计。'};
}
