import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {captureServer,scriptedSSE} from '../../scripts/measure/capture-server.mjs';
import {budget,hardCap,paidLock,withinPilot} from '../../scripts/measure/lib/budget.mjs';
import {metrics,order,summarize} from '../../scripts/measure/lib/statistics.mjs';
import {paidRuns} from '../../scripts/measure/paid-ab.mjs';

function directory(t) {
  const dir = mkdtempSync(join(tmpdir(),'paid-fake-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}
async function setup(t,cap,handler) {
  const dir=directory(t), file=join(dir,'http.jsonl'), journal=join(dir,'budget.json');
  const receipts = [], key='SYNTHETIC_upstream_credential', guard=budget(journal,cap);
  const upstream=createServer(async(req,res)=>{
    let bytes=''; for await (const part of req) bytes+=part;
    receipts.push({key:req.headers['x-api-key'],url:req.url,beta:req.headers['anthropic-beta'],trace:req.headers['x-measure-trace']});
    await handler(res,JSON.parse(bytes));
  });
  upstream.listen(0,'127.0.0.1'); await once(upstream,'listening');
  t.after(()=>new Promise(resolve=>upstream.close(resolve)));
  const server=await captureServer({file,proxy:{testURL:'http://127.0.0.1:'+upstream.address().port+'/v1/messages',key,budget:guard}});
  t.after(server.close);
  let n=0;
  async function post(body={model:'deepseek-flash',max_tokens:100,messages:[]}, step='s') {
    const trace={run:'r',step,attempt:1,session:'h',request:++n,httpAttempt:1};
    const res=await fetch(server.baseURL+'/v1/messages',{method:'POST',headers:{'x-api-key':server.token,
      'anthropic-version':'2023-06-01','anthropic-beta':'synthetic-beta','x-measure-trace':Buffer.from(JSON.stringify(trace)).toString('base64url')},
    body:JSON.stringify(body)});
    await res.text(); return res.status;
  }
  return {file,journal,guard,post,receipts,key,server};
}
const reply = res => {res.writeHead(200,{'content-type':'text/event-stream'});res.end(scriptedSSE({text:'SYNTHETIC_ok'},'deepseek-flash'));};

test('本机假上游收到替换后的令牌，第二条在途请求不会穿过剩余额度',async t=>{
  const started=Promise.withResolvers(), finish=Promise.withResolvers();
  const f=await setup(t,3,async res=>{started.resolve(); await finish.promise; reply(res);});
  const one=f.post();
  await started.promise;
  assert.equal(await f.post(),502);
  assert.equal(f.receipts.length,1);
  finish.resolve();
  assert.equal(await one,200);
  assert.deepEqual(f.receipts[0],{key:f.key,url:'/v1/messages',beta:'synthetic-beta',trace:undefined});
  assert.ok(f.guard.spent>0);
  for (const path of [f.file,f.journal]) for (const secret of [f.key,f.server.token]) assert.ok(!readFileSync(path,'utf8').includes(secret));
  assert.equal(f.guard.stopped,'cap');
});
test('200 流不完整或缺少有效用量时保留预留并暂停后续放行',async t=>{
  for (const mode of ['incomplete','missing','missing-cache-write','no-final-output','invalid-final-output']) {
    const f=await setup(t,10,res=>{
      res.writeHead(200,{'content-type':'text/event-stream'});
      const full = scriptedSSE({text:'SYNTHETIC_ok'},'deepseek-flash');
      const events = {
        incomplete:full.split('event: message_stop')[0],
        missing:'data: {"type":"message_stop"}\n\n',
        'missing-cache-write':full.replace(',"cache_creation_input_tokens":0',''),
        'no-final-output':full.replace('"output_tokens":7',''),
        'invalid-final-output':full.replace('"output_tokens":7','"output_tokens":-1'),
      }[mode];
      res.end(events);
    });
    await f.post(); await f.post();
    assert.equal(f.receipts.length,1);
    assert.equal(f.guard.stopped,'unknown-usage');
    assert.equal(Object.keys(JSON.parse(readFileSync(f.journal)).holds).length,1);
    assert.throws(()=>budget(f.journal,10),/核对/);
  }
});
test('上游 200 已开始转发后断流，保留该笔预留等待账单',async t=>{
  const f=await setup(t,10,async res=>{
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.write(scriptedSSE({text:'SYNTHETIC_partial'},'deepseek-flash').split('event: message_delta')[0]);
    await delay(10);
    res.destroy();
  });
  assert.equal(await f.post(),200);
  assert.equal(f.server.posts[0].complete,false);
  assert.equal(f.guard.stopped,'unknown-usage');
  assert.equal(Object.keys(JSON.parse(readFileSync(f.journal)).holds).length,1);
});

test('429 原样返回，重试成功只计成功一次，连续错误按逻辑步计数',async t=>{
  const codes=[429,200,503,429,503,502];
  const f=await setup(t,50,res=>{
    const code=codes.shift();
    if (code===200) return reply(res);
    res.writeHead(code);res.end();
  });
  for (const [step,code] of [['s',429],['s',200],['s',503],['other',429],['s',503],['s',502]]) {
    assert.equal(f.guard.stopped,null);
    assert.equal(await f.post(undefined,step),code);
  }
  assert.match(f.guard.stopped,/non-200/);
  assert.equal(await f.post(),502);
  assert.equal(f.receipts.length,6);
  assert.deepEqual(f.server.posts.slice(0,6).map(p=>p.status),[429,200,503,429,503,502]);
  assert.ok(f.guard.spent>0);
  assert.equal(f.guard.spent,f.server.posts[1].yuan);
  const cost=metrics({posts:f.server.posts,streams:[],answers:[],evidence:{denials:0}});
  assert.deepEqual([cost.calls,cost.totalInput,cost.output,cost.yuan,cost.unknownAttempts],[6,19,7,f.guard.spent,0]);
  assert.deepEqual(JSON.parse(readFileSync(f.journal)).holds,{});
});
test('401 和重定向立即暂停，账本释放预留，上游没有再次收到请求',async t=>{
  for (const code of [401,307]) {
    const f=await setup(t,10,res=>{res.writeHead(code,{location:'/another'});res.end();});
    assert.equal(await f.post(),code);
    assert.match(f.guard.stopped,new RegExp(String(code)));
    assert.equal(await f.post(),502);
    assert.equal(f.receipts.length,1);
    assert.equal(f.server.posts[0].yuan,0);
    assert.deepEqual(JSON.parse(readFileSync(f.journal)).holds,{});
  }
});

test('主人从另一工作目录运行核对命令，实际账单只补记一次，残锁给出处理方法',async t=>{
  const home=directory(t), cwd=directory(t);
  const file=join(home,'.cache/her-world/cost-baseline-1b/paid-budget.json');
  const lockFile=join(home,'paid.lock');
  const cli=new URL('../../scripts/measure/paid-ab.mjs',import.meta.url);
  const entry='import {runPaidCommand} from '+JSON.stringify(cli.href)+'; await runPaidCommand(process.argv.slice(1),'+
    JSON.stringify({lockFile})+')';
  const command=input=>spawnSync(process.execPath,['--input-type=module','-e',entry,'--','--reconcile'],
    {env:{HOME:home,PATH:'/usr/bin:/bin'},cwd,input,encoding:'utf8'});
  // 打开命令创建共享目录。没有挂账时直接退出。
  assert.equal(command('').status,0);
  const guard=budget(file,50), record={run:'r',step:'remember',attempt:1,session:'h',request:1,httpAttempt:1,usage:{}};
  const settled=guard.reserve({model:'deepseek-flash',max_tokens:42},record);
  guard.settle(settled,{...record,complete:true,status:200,startedAt:Date.now(),usage:{input_tokens:17,output_tokens:7,cache_read_input_tokens:2,cache_creation_input_tokens:0}});
  const spent=guard.spent;
  guard.settle(guard.reserve({model:'deepseek-flash',max_tokens:42},record),record);
  const release=paidLock(lockFile);
  try {assert.match(command('1\n').stderr,/锁.*进程.*确认.*删除/);} finally {release();}
  for (const value of ['-1\n','\n']) {
    assert.notEqual(command(value).status,0);
    assert.equal(JSON.parse(readFileSync(file)).stopped,'unknown-usage');
  }
  const result=command('1.25\n');
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/unknown-usage/);assert.match(result.stdout,/remember/);
  assert.equal(budget(file,50).spent,spent+1.25);
  assert.equal(command('1.25\n').status,0);
  assert.equal(budget(file,50).spent,spent+1.25);
  const next=budget(file,50);
  next.settle(next.reserve({model:'deepseek-flash',max_tokens:42},record),record);
  assert.equal(command('0\n').status,0);
  assert.equal(budget(file,50).spent,spent+1.25);
});
test('未知模型或输出上界不转发；锁、累计金额和试跑跨遍生效',async t=>{
  const f=await setup(t,10,reply);
  assert.equal(await f.post(),200);
  const reopened=budget(f.journal,10);
  assert.equal(reopened.spent,f.guard.spent);
  assert.equal(await f.post({model:'SYNTHETIC_unknown',max_tokens:1}),502);
  assert.equal(f.receipts.length,1);
  const path=join(directory(t),'lock'), unlock=paidLock(path);
  assert.throws(()=>paidLock(path),{code:'EEXIST'});unlock();paidLock(path)();
  assert.deepEqual([hardCap(0),hardCap(12),hardCap(61)],[50,43,0]);
  assert.equal(withinPilot(1,12),true);assert.equal(withinPilot(1,11),false);
});
test('四组轮换、无效遍开销、未知缓存和三遍容差分别统计',async t=>{
  const output=directory(t), answers=Array.from({length:10},(_,i)=>({id:'q'+String(i+1).padStart(2,'0'),answer:'SYNTHETIC_回答',firstQQ:50}));
  const sample={errors:[],answers,streams:[],evidence:{denials:0},posts:[{forwarded:true,complete:true,route:'deepseek-official',model:'deepseek-flash',
    startedAt:Date.parse('2026-11-26T10:00:00+08:00'),firstTextAt:Date.parse('2026-11-26T10:00:01+08:00'),
    usage:{input_tokens:10,output_tokens:3,cache_read_input_tokens:1},yuan:0.00004404}]};
  const guard={spent:0,remaining:50}, receipts=[], ids=[];
  const runner={output,save:(_name,report)=>receipts.push(report),async run({off}) {
    ids.push(off??'baseline');guard.spent+=0.01;
    return {...sample,id:String(ids.length),valid:ids.length!==2};
  }};
  await paidRuns(runner,{budget:guard,key:'SYNTHETIC_local'});
  const final=receipts.at(-1);
  assert.deepEqual(ids,order.flatMap(({group},i)=>i===1?[group,group]:[group]));
  assert.equal(final.byGroup.recall.invalid,1);
  assert.equal(final.byGroup.recall.valid,3);
  assert.equal(final.byGroup.recall.knownYuan,sample.posts[0].yuan*4);
  assert.equal(metrics(sample).totalInput,null);assert.equal(final.tolerance.calls,0);
  assert.equal(summarize([]).byGroup.baseline.status,'未测');
  assert.equal(readFileSync(join(output,'coherence.md'),'utf8').match(/主人评分/g).length,10);
});

test('真实的试跑控制器从回环代理结算支出，超出外推额度只跑一遍',async t=>{
  const output=directory(t), f=await setup(t,3,res=>{
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.end(scriptedSSE({text:'SYNTHETIC_pilot'},'deepseek-flash').replace('"input_tokens":17','"input_tokens":900000'));
  });
  const reports=[];
  const runner={output,save:(_file,r)=>reports.push(r),async run() {
    assert.equal(await f.post(),200);
    return {id:'pilot',valid:true,errors:[],answers:Array.from({length:10},(_,i)=>({id:'q'+String(i+1).padStart(2,'0'),answer:'SYNTHETIC_有效遍',firstQQ:1})),streams:[],evidence:{denials:0},posts:f.server.posts};
  }};
  await assert.rejects(paidRuns(runner,{budget:f.guard,key:f.key}),/超出剩余额度/);
  assert.equal(f.receipts.length,1);
  assert.ok(reports[0].byGroup.baseline.knownYuan>0);
  assert.equal(reports[0].byGroup.baseline.valid,1);
  assert.equal(reports[0].byGroup.retire.status,'未测');
});

test('基线重跑只用首个有效遍外推，失败花费从剩余额度扣除',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-11-26T10:00:00+08:00')});
  const output=directory(t), tokens=[900000,130000];
  const f=await setup(t,5,res=>res.end(scriptedSSE({text:'SYNTHETIC_输出'},'deepseek-flash')
    .replace('"input_tokens":17','"input_tokens":'+tokens.shift())));
  const reports=[];
  const runner={output,save:(_name,data)=>reports.push(data),async run({off}){
    assert.equal(off,undefined);
    assert.equal(await f.post(),200);
    const valid=f.receipts.length===2;
    const answers=Array.from({length:10},(_,i)=>({id:'q'+String(i+1).padStart(2,'0'),firstQQ:10,
      answer:valid?'SYNTHETIC_有效遍':'SYNTHETIC_作废遍'}));
    return {id:String(f.receipts.length),valid,errors:valid?[]:['missing-summary'],answers,streams:[],evidence:{denials:0},posts:f.server.posts.slice(-1)};
  }};
  await assert.rejects(paidRuns(runner,{budget:f.guard}),/超出剩余额度/);
  assert.equal(f.receipts.length,2);
  const sheet=readFileSync(join(output,'coherence.md'),'utf8');
  assert.equal(sheet.match(/SYNTHETIC_有效遍/g)?.length,10);
  assert.doesNotMatch(sheet,/SYNTHETIC_作废遍/);
  const [failed,valid]=f.server.posts;
  assert.ok(valid.yuan*12 <= 5-valid.yuan && valid.yuan*12 > f.guard.remaining);
  assert.equal(reports.at(-1).byGroup.baseline.knownYuan,failed.yuan+valid.yuan);
});
test('基线两遍都无效时保存两笔并退出，不产生评分表',async t=>{
  const output=directory(t), f=await setup(t,10,reply), reports=[];
  const runner={output,save:(_name,data)=>reports.push(data),async run({off}){
    assert.equal(off,undefined);
    await f.post();
    return {id:String(f.receipts.length),valid:false,errors:['missing-summary'],answers:[],streams:[],evidence:{denials:0},posts:f.server.posts.slice(-1)};
  }};
  await assert.rejects(paidRuns(runner,{budget:f.guard}),/两次.*无效/);
  assert.equal(f.receipts.length,2);
  assert.equal(reports.at(-1).byGroup.baseline.invalid,2);
  assert.equal(existsSync(join(output,'coherence.md')),false);
});
