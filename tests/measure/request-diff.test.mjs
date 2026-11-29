import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {difference, perspectiveReport, report} from '../../scripts/measure/request-diff.mjs';
const [a,b,c] = JSON.parse(readFileSync(new URL('../../scripts/measure/fixtures/requests.json',import.meta.url)));
test('区分正常追加、工具撤销、请求截短和扩展字段变化', () => {
  assert.equal(difference(a,a).kind,'same');
  assert.equal(difference(a,b).kind,'append');
  assert.equal(difference(b,c).after,'messages[0].content[1].tool_removal');
  assert.equal(difference(b,a).kind,'rewrite');
  assert.equal(difference(a,{...a,thinking:{type:'enabled'}}).after,'thinking');
  assert.equal(difference(a,{...a,system:'new'}).before,'system');
  assert.equal(difference(a,{...a,tools:[{name:'other'}]}).before,'tools[0]');
});
test('按逻辑步骤对齐，某组额外的请求不移动之后的步骤', () => {
  const post = (step,body) => ({step,attempt:1,session:'home',request:1,httpAttempt:1,raw:Buffer.from(JSON.stringify(body)).toString('base64')});
  const rows = report([post('one',a),post('two',b)],[post('extra',a),post('two',c)]);
  assert.deepEqual(rows.byStep.map(r=>r.kind),['added-request','rewrite','missing-request']);
});

const sequence = JSON.parse(readFileSync(new URL('../../scripts/measure/sequence.json',import.meta.url)));
const oldDescription = 'user 是伙伴说的话，assistant 是助手的回复';
const newDescription = 'user 是主人说的原话，assistant 是你当时的回复';
const markers = {owner:sequence.steps.find(s=>s.id==='arrival').text, assistant:'SYNTHETIC_我来给灯塔笔记画封面。'};

function reviewBody(description,items) {
  const name = 'read_review_dialogue', id = 'read-1';
  return {tools:[{name,description}], messages:items ? [
    {role:'assistant',content:[{type:'tool_use',name,id}]},
    {role:'user',content:[{type:'tool_result',tool_use_id:id,content:JSON.stringify({items})}]},
  ] : []};
}

const dialogue = [
  {sessionId:'home',role:'user',text:markers.owner},
  {sessionId:'home',role:'assistant',text:markers.assistant},
];

function perspectiveSample(reviews = [reviewBody(oldDescription,dialogue)]) {
  const instruction = [
    'You are now acting as a compaction engine for this AI coding assistant.',
    'Write concise English engineering prose.',
    '## Primary Request and Intent','## Key Technical Concepts','## Files and Code','## Errors and Fixes',
    '## Pending Jobs','## Current Work','## Next Step','## Critical Context','under the same structure.',
  ].join('\n');
  const checkpoint = {messages:[{role:'user',content:[
    {type:'text',text:'This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context. Treat the captured context as established background and build on it without restating it. Continue the task directly from the messages that follow, without acknowledging this checkpoint.\n<compacted-summary>'},
    {type:'text',text:sequence.summary}, {type:'text',text:'</compacted-summary>'},
  ]}]};
  const run = {errors:[],alignmentErrors:[],streams:[],joined:[],evidence:{
    review:true, manual:true, reviewReads:[{id:'read-1',input:{day:sequence.days[0].slice(0,10)}}],
    perspective:{home:'home',agentPreset:'standard',markers,originalsRetained:true,recallHashes:[]},
  }};
  const posts = [];
  function add(step,body,attributes = {}) {
    const request = posts.length+1;
    const ids = {run:'sample',step,attempt:1,session:'home',request};
    run.streams.push({...ids,ledgerRow:request,...attributes});
    run.joined.push({key:JSON.stringify([ids.run,step,ids.attempt,ids.session,request]),ledgerRow:request});
    posts.push({...ids,httpAttempt:1,complete:true,status:200,raw:Buffer.from(JSON.stringify(body)).toString('base64')});
  }
  for (const body of reviews) add('review',body);
  add('compact',{messages:[{role:'user',content:instruction}]},{purpose:'compaction',trigger:'manual'});
  add('life-day-two',checkpoint,{manualCheckpoint:[true]});
  add('q01',checkpoint,{manualCheckpoint:[true]});
  return {run,posts};
}

test('已对齐的回顾和手动压缩续轮均可复现', () => {
  const {run,posts} = perspectiveSample();
  const result = perspectiveReport(run,posts,sequence);
  assert.deepEqual(result.review,{status:'已复现',errors:[]});
  assert.deepEqual(result.compaction,{status:'已复现',errors:[]});
  assert.equal(result.summary.review.owner.httpHits,1);
  assert.equal(result.summary.ownerQuestion.checkpointSummary.occurrences,1);
});

test('q01 后超时使两条路径无效，保留已取得的逐笔证据和计数', () => {
  const {run,posts} = perspectiveSample();
  const complete = perspectiveReport(run,posts,sequence);
  const reason = 'q02 timeout';
  run.errors.push(reason);
  const partial = perspectiveReport(run,posts,sequence);
  for (const path of [partial.review,partial.compaction]) {
    assert.equal(path.status,'本遍无效');
    assert.deepEqual(path.errors,[reason]);
  }
  assert.equal(partial.rows.length,4);
  assert.deepEqual(partial.rows,complete.rows);
  assert.deepEqual(partial.summary,complete.summary);
  assert.deepEqual(partial.total,complete.total);
});

test('q01 之前中断时，已取得的压缩和首轮计数仍可复核', () => {
  const {run,posts} = perspectiveSample();
  run.errors.push('q01 timeout');
  run.streams.pop();
  run.joined.pop();
  posts.pop();
  const result = perspectiveReport(run,posts,sequence);
  assert.equal(result.compaction.status,'本遍无效');
  assert.equal(result.summary.compaction?.englishInstruction.httpHits,1);
  assert.equal(result.summary.firstAfter?.checkpointSummary.httpHits,1);
  assert.equal(result.summary.ownerQuestion.checkpointSummary,null);
});

test('旧说明和双方原话分属两笔回顾 POST 时只计命中次数', () => {
  const {run,posts} = perspectiveSample([reviewBody(oldDescription),reviewBody(newDescription,dialogue)]);
  const result = perspectiveReport(run,posts,sequence);
  assert.deepEqual(result.review,{status:'未命中',errors:[]});
  for (const kind of ['oldRole','newRole','owner','assistant']) {
    assert.deepEqual(result.summary.review[kind],{
      logicalHits:1,logicalChecked:2,httpHits:1,httpChecked:2,occurrences:1,
    });
  }
  assert.equal(result.compaction.status,'已复现');
});

test('一笔回顾命中全部证据，另一笔写错任一角色仍判无效', () => {
  for (const line of dialogue) {
    const wrong = {...line,role:line.role==='user' ? 'assistant' : 'user'};
    const {run,posts} = perspectiveSample([reviewBody(oldDescription,dialogue),reviewBody(newDescription,[wrong])]);
    const result = perspectiveReport(run,posts,sequence);
    assert.equal(result.review.status,'本遍无效');
    assert.ok(result.review.errors.includes('回顾缺少成功回执或双方原话归属'));
  }
});
