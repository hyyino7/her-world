import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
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
  async function post(body={model:'deepseek-flash',max_tokens:100,messages:[]}) {
    const trace={run:'r',step:'s',attempt:1,session:'h',request:++n,httpAttempt:1};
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
test('上游重定向或没有完整用量时保留预留并暂停后续放行',async t=>{
  for (const mode of ['redirect','missing','missing-cache-write']) {
    const f=await setup(t,10,res=>{
      if (mode==='redirect') {res.writeHead(307,{location:'/another'}); res.end();return;}
      res.writeHead(200,{'content-type':'text/event-stream'});
      const events = mode === 'missing-cache-write'
        ? scriptedSSE({text:'SYNTHETIC_ok'},'deepseek-flash').replace(',"cache_creation_input_tokens":0','')
        : 'data: {"type":"message_start","message":{}}\n\ndata: {"type":"message_stop"}\n\n';
      res.end(events);
    });
    await f.post(); await f.post();
    assert.equal(f.receipts.length,1);
    assert.equal(f.guard.stopped,'unknown-usage');
    assert.throws(()=>budget(f.journal,10),/待核对/);
  }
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
    return {id:'pilot',valid:false,errors:['missing-sample'],answers:[],streams:[],evidence:{denials:0},posts:f.server.posts};
  }};
  await assert.rejects(paidRuns(runner,{budget:f.guard,key:f.key}),/超出剩余额度/);
  assert.equal(f.receipts.length,1);
  assert.ok(reports[0].byGroup.baseline.knownYuan>0);
  assert.equal(reports[0].byGroup.baseline.invalid,1);
  assert.equal(reports[0].byGroup.retire.status,'未测');
});
