import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {compileFunction} from 'node:vm';
import {traceSeries} from '../../scripts/measure/lib/trace.mjs';
import {test} from 'node:test';
import {scenario} from '../../scripts/measure/lib/scenario.mjs';
import {reconcile} from '../../scripts/measure/run-sequence.mjs';

const sequence=JSON.parse(readFileSync(new URL('../../scripts/measure/sequence.json',import.meta.url)));
function events(tool,args,result,callId='tool-1') {
  return [{type:'tool/call',data:{name:tool,arguments:JSON.stringify(args),callId}},
    {type:'tool/result',data:{message:{toolCallId:callId,content:[{type:'text',text:JSON.stringify(result)}]}}}];
}

test('按改写过的 remember 回执撤回，并检查按 ID 读取和非对话召回',async()=>{
  const fact={memoryId:'SYNTHETIC_id',revision:3,content:'主人的风铃编号：青杏七号'};
  let log=events('pet_memory_remember',{},fact), readable=false, leaked=false, reads=[];
  const connection={async call(op,args) {
    if (op==='read') {
      reads.push(args.memory_id);
      if (readable) return {memory:{id:fact.memoryId}};
      throw Object.assign(Error('detail unavailable'),{status:409,data:{detail:'memory detail unavailable'}});
    }
    assert.equal(op,'recall');
    return {records:[{memory:{id:'other',content:'编号为青杏七号',metadata:{pet_context:!leaked}}}]};
  }};
  const state={}, profile={ctx:{},root:'/tmp',host:{native:{memory:{connection}}},
    agent:{session:{append(){},snapshotEvents:()=>log}}};
  const driver=scenario(profile,state,sequence,()=>{});
  await driver.after({id:'remember'},0);
  assert.equal(driver.evidence.rememberReceipts,1);
  const forget=sequence.steps.find(s=>s.id==='forget');
  driver.prepare(forget);
  const {input}=state.reply({request:1});
  assert.deepEqual(input,{memory_id:fact.memoryId,expected_version:fact.revision});
  log=events('pet_memory_forget',input,{state:'settled',withdrawalId:'withdraw:'+fact.memoryId+':0'});
  for (const [canRead,leak,expected] of [[false,false,true],[true,false,false],[false,true,false]]) {
    readable=canRead;leaked=leak;
    await driver.after(forget,0);
    assert.equal(driver.evidence.withdrawn,expected);
  }
  assert.deepEqual(reads,[fact.memoryId,fact.memoryId,fact.memoryId]);
});

test('remember 有零个或两个成功回执时继续跑，最终判为无效',async()=>{
  for (const ids of [[],['first','second'],['same','same']]) {
    let log=ids.flatMap((memoryId,i)=>events('pet_memory_remember',{},{memoryId,revision:1},'call-'+i));
    const state={series:{agent:{},prompt:{}}};
    const driver=scenario({ctx:{},root:'/tmp',host:{native:{memory:{}}},
      agent:{session:{append(){},snapshotEvents:()=>log}}},state,sequence,()=>{});
    await driver.after({id:'remember'},0);
    assert.equal(driver.evidence.rememberReceipts,ids.length);
    const forget=sequence.steps.find(s=>s.id==='forget');
    driver.prepare(forget);
    assert.deepEqual(state.reply({request:1}).input,{});
    log=events('pet_memory_forget',{memory_id:'first',expected_version:1},{state:'settled',withdrawalId:'withdraw:first:0'});
    await driver.after(forget,0);
    assert.ok(driver.validate().includes('withdrawal-unverified'));
  }
});

test('对账逐流核对 QQ、Life、回顾与压缩的入口',()=>{
  for (const [step,purpose,entry] of [['cover',null,'qq-owner'],['life-first',null,'life'],['water',null,'life'],
    ['review',null,'review'],['review','compaction','maintenance'],['compact','compaction','maintenance']]) {
    const trace={run:'run',step,attempt:1,session:'home',request:1,httpAttempt:1};
    const stream={...trace,ended:true,purpose,ledgerRow:1};
    const row={rowid:1,session_id:'home',purpose,entry};
    const result={blocked:[],streams:[stream],ledger:[row]};
    assert.deepEqual(reconcile(result,[trace]).errors,[]);
    row.entry='unknown';
    assert.ok(reconcile(result,[trace]).errors.length>0);
  }
});

test('系列标记归给最近的登记者，agent 调用 prompt 时两者可分开',async()=>{
  const listeners=[];
  class Events {on(_name,listener){listeners.push(listener);}}
  const events=new Events(), state={}, prefix='/SYNTHETIC_package';
  traceSeries(Events,prefix,state);
  const register=owner=>compileFunction('work()', ['work'],{filename:prefix+'/dist/src/core/native/'+owner+'.js'});
  const agent=register('agent'), prompt=register('prompt');
  const mark=()=>events.on('agent/pre-step',async(_payload,next)=>({...await next(),startsRequestSeries:true}));
  agent(()=>{mark();prompt(mark);});
  for (const listener of listeners) await listener({},async()=>({kind:'enter'}));
  assert.deepEqual(state.series,{agent:{entered:1,added:1},prompt:{entered:1,added:1}});
});

test('评分前的第二天 Life 回合及动作、原因两题均有可重放的合成回复',()=>{
  const questions=sequence.steps.filter(s=>/^q\d\d$/.test(s.id));
  assert.equal(questions.length,10);
  const wake=sequence.steps[sequence.steps.indexOf(questions[0])-1];
  assert.equal(wake.day,2);assert.equal(wake.action,'wake');
  assert.match(questions[0].text,/^SYNTHETIC_.*刚才.*做什么/);
  assert.match(questions[1].text,/^SYNTHETIC_.*为什么/);
  const state={};
  const driver=scenario({agent:{session:{append(){}}},ctx:{},root:'/tmp',host:{native:{memory:{}}}},state,sequence,()=>{});
  driver.prepare(wake);
  assert.deepEqual(wake.script.map((_,i)=>state.reply({request:i+1}).name),['room_state','plan_next']);
  for (const [s,request] of [[wake,3],[questions[0],1],[questions[1],1]]) {
    driver.prepare(s);
    const reply=state.reply({request}).text;
    assert.match(reply,/^SYNTHETIC_/);
    assert.match(reply,s===questions[1] ? /东窗/ : /房间/);
  }
});
