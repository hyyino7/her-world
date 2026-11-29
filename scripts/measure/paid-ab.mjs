import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createInterface} from 'node:readline/promises';
import {offline} from './request-diff.mjs';
import {experiment} from './run-sequence.mjs';
import {budget,hardCap,paidBudgetFile,paidLock,paidLockFile,reconcileBudget,withinPilot} from './lib/budget.mjs';
import {metrics,order,summarize} from './lib/statistics.mjs';

export async function paidRuns(runner,proxy) {
  const attempts = [], {budget} = proxy;
  const sequence = JSON.parse(readFileSync(new URL('./sequence.json',import.meta.url)));
  for (const {group,round} of order) {
    const pilot = round===1 && group==='baseline';
    for (let tryRun=1; tryRun<=2; tryRun++) {
      const before = budget.spent;
      const result = await runner.run({off:group==='baseline'?undefined:group,proxy});
      const item = {id:result.id,group,round,tryRun,valid:result.valid,errors:result.errors,metrics:metrics(result)};
      attempts.push(item);
      runner.save('paid.json',{attempts,...summarize(attempts)});
      if (budget.stopped) throw Error('额度暂停 '+budget.stopped);
      if (result.errors.includes('unexpected-slim-projection')) throw Error('新历史发生瘦身');
      if (pilot && !result.valid && tryRun===2) throw Error('基线第 1 轮两次尝试均无效，详见 paid.json');
      if (pilot && result.valid) {
        const questions = sequence.steps.filter(step=>/^q\d\d$/.test(step.id));
        const sheet = questions.map((q,i)=>{
          const answer = result.answers.find(a=>a.id===q.id);
          return '## '+(i+1)+'. '+q.text+'\n\n'+(answer?.answer ?? '本遍未回答')+'\n\n主人评分（0–2）____';
        });
        writeFileSync(join(runner.output,'coherence.md'),'# 基线首遍连贯性评分\n\n'+sheet.join('\n\n')+'\n',{mode:0o600});
        const cost = budget.spent-before;
        if (item.metrics.unknownAttempts || !withinPilot(cost,budget.remaining))
          throw Error('基线首个有效遍开销乘 12 超出剩余额度或无法估算，已花 '+budget.spent+' 元，剩余 '+budget.remaining+' 元');
      }
      if (result.valid) break;
    }
  }
}

async function phaseTwoCap(args) {
  let value;
  if (!args.length && process.stdin.isTTY) {
    const rl = createInterface({input:process.stdin,output:process.stdout});
    try {value=await rl.question('账本二期隔离验收的实际花费（元） ');} finally {rl.close();}
  } else if (args.length === 2 && args[0] === '--phase2-yuan') value = args[1];
  assert.ok(typeof value==='string' && /^\d+(?:\.\d+)?$/.test(value),'请通过 --phase2-yuan 提供账本二期实际金额');
  return hardCap(Number(value));
}

export async function runPaidCommand(argv,{file=paidBudgetFile,lockFile=paidLockFile}={}) {
  const args = argv[0]==='--' ? argv.slice(1) : argv;
  const reconcile = args.length===1 && args[0]==='--reconcile';
  const cap = reconcile ? undefined : await phaseTwoCap(args);
  mkdirSync(dirname(file),{recursive:true,mode:0o700});
  const release = paidLock(lockFile);
  try {
    if (reconcile) {
      const rl = createInterface({input:process.stdin,output:process.stdout});
      try {await reconcileBudget(file,prompt=>rl.question(prompt),console.log);} finally {rl.close();}
      return;
    }
    const guard = budget(file,cap);
    await experiment(async runner=>{
      await offline(runner);
      const key = process.env.DEEPSEEK_API_KEY;
      assert.ok(key,'请在主人终端设置官方 API Key');
      await paidRuns(runner,{budget:guard,key});
    },{confine:true});
  } finally {release();}
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await runPaidCommand(process.argv.slice(2));
