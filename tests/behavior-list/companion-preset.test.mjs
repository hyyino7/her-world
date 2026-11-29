import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixture.mjs';
import {createChannelHomes} from '../../dist/src/channels/sessions.js';
import {createQQInbox, probeQQAdmission} from '../../dist/src/channels/qq-inbox.js';

test('C1 标准会话在绑定区内仍使用普通首步权限', async t => {
  const f = await fixture(t, {policy:true, life:false, emotion:true});
  const {sessionId} = await f.service('sessionController').create({
    sessionId:'ordinary', workspaceId:'world', agentPreset:'standard',
  });
  const turn = await f.begin(sessionId);
  assert.ok(!f.schemas(turn).includes('pet_emotion_update'), '标准首步暴露了情绪工具');
  assert.ok(!JSON.stringify(turn.prompt.sections).includes('Synthetic companion'));
  await assert.rejects(f.tool(turn,'pet_emotion_update',{}),/不可用/);
  await f.end(turn);
});

test('C1 原 QQ 凭证在过渡期旧 home 结清，换家后旧 home 失去资格', async t => {
  const f = await fixture(t, {life:false, economy:false});
  const api = f.service('sessionController');
  const {sessionId} = await api.create({sessionId:'legacy-home', workspaceId:'world', agentPreset:'standard'});
  const old = f.agent(sessionId);
  f.host.workspace.runtime.store.put('companion-home', f.host.workspace.storageId(), {sessionId});
  const identity = {channel:'qq',accountId:'100',conversationType:'private',
    conversationId:'200',speakerId:'qq:200',platformMessageId:'probe-checkpoint'};
  const message = {id:'probe-native-id',role:'user',source:{kind:'user',identity},
    content:[{type:'text',text:'合成收件'}]};
  const inbox = createQQInbox({store:f.host.workspace.runtime.store,storageId:f.host.workspace.storageId(),
    active:()=>true, allowed:()=>true, owner:()=>true,
    probe:submission=>probeQQAdmission(old.ctx,submission,()=>true)});
  const input = inbox.receive({identity,text:'合成收件',at:new Date().toISOString(),record:false,directed:true,replyToSelf:false});
  const batch = inbox.batch([inbox.ready(input,'v1',true)],'合成收件',[]);
  inbox.checkpoint(batch,{sessionId,message});
  assert.equal(await inbox.reconcile(batch),'ready');
  const original = inbox.current(batch.key).submission;
  const routes = createChannelHomes(old.ctx, f.host, {dataDirectory:f.repo, ownerHome:f.home,
    identityAllowed:()=>true,ownerIdentity:()=>true,active:()=>true});
  try {
    assert.equal((await routes.open(identity,original.sessionId)).id,sessionId);
    old.followup(original.message);
    const turn = await f.begin(sessionId,original.message);
    await f.end(turn);
    assert.equal(await inbox.reconcile(batch),'admitted');
    assert.equal(inbox.pendingBatches().length,0);
    const current = await f.home();
    assert.notEqual(current.id,sessionId,'凭证结清后仍停在旧 home');
    assert.equal(current.session.header.agentPreset,'chatpet-companion-life');
    assert.equal(f.host.workspace.sessionStatus(old.session,f.registry),null);
    await assert.rejects(routes.open(identity,original.sessionId),/不能转交其他会话/);
  } finally {routes.stop();}
});

test('C1 普通会话只保留 DSH 正文，账本照记标准预设', async t => {
  const f = await fixture(t,{policy:true, console:true, life:false, economy:false});
  const {sessionId} = await f.service('sessionController').create({sessionId:'ordinary',workspaceId:'world',agentPreset:'standard'});
  const marker = '合成普通对话唯一标记-586';
  const turn=await f.begin(sessionId,{id:'ordinary-input',role:'user',source:{kind:'user'},content:[{type:'text',text:marker}]});
  await f.end(turn);
  await f.service('petTranscripts').save(sessionId);
  const {readdirSync,readFileSync}=await import('node:fs');
  const {join}=await import('node:path');
  const directory=join(f.repo,'.chatpet/data/core/native-sessions');
  for (const name of readdirSync(directory))
    assert.ok(!readFileSync(join(directory,name),'utf8').includes(marker),'普通正文进入会话副本');
  assert.ok(JSON.stringify(f.agent(sessionId).session.snapshotEvents()).includes(marker));
  const stream = await f.middleware('llm/stream',[{sessionId,provider:'synthetic',model:'local'}],async function*(){
    yield {type:'finish',reason:{kind:'completed'}};
  });
  for await (const chunk of stream) assert.equal(chunk.type,'finish');
  const report=await f.settings('usageLedger',{workspaceId:'world'});
  assert.equal(report.value.groups.find(row=>row.preset==='standard')?.calls,1,'普通会话用量漏记');
});

test('C1 定时器不消费已失去资格的旧批处理任务',async t=>{
  const f=await fixture(t,{intervals:true,life:false,economy:false});
  const store=f.host.workspace.runtime.store;
  const pending={sessionId:'owner-b',workspaceId:'world',path:f.repo,turns:100,lastActivity:0,lastAttempt:0};
  store.put('memory-batch',pending.sessionId,pending);
  const settings=f.host.workspace.companionConfiguration();
  const result=await f.host.services.workspace.saveCompanion(f.host.operator.request('synthetic-threshold'),{
    workspaceId:'world',expectedSettings:settings,settings:{...settings,memorySummaryTurns:1},
  });
  assert.ok(result.ok,JSON.stringify(result.error));
  t.mock.timers.tick(2000);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(store.get('memory-batch',pending.sessionId),pending,'旧积压任务进入了消费路径');
});
