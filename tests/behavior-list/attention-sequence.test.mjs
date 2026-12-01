import test from 'node:test';
import assert from 'node:assert/strict';
import {AsyncLocalStorage} from 'node:async_hooks';
import {mkdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createUserMessage} from '@deepseek-ai/dsh-llm';
import {fixture, ownerPlan, until, value} from './fixture.mjs';

const world = 'world', face = 'owner-b', meal = 'food:improved-meal';
const refusal = {message:'主人在你上次读计划之后又做了安排，你手上的判断已经过时。请先用 life_plan_read 读当前计划和状态，再决定要不要调整。'};
const footer = mood => '合成回复\n<pet-expression>'+JSON.stringify({mood,action:'wave',reason:mood});
const bodyFile = f => join(f.repo,'.chatpet/data/life/home.json');
const getToken = (f, active) => f.host.native.attention.token(active.agent.id,active.turn);
const lastEffect = f => f.host.native.attention.latestOwnerEffect(f.host.workspace.homeScope());
const roomAction = async (f,data,id) => value(await f.settings('roomAction',{workspaceId:world,data},id));
const planRead = (f,active) => f.tool(active,'life_plan_read',{view:'full'});

async function beginLife(f) {
  const home = await f.home();
  const message = createUserMessage({source:{kind:'dsh-world-life'},content:[{type:'text',text:'合成生活唤醒'}]});
  home.steer(message);
  return f.begin(home.id,message);
}

async function keepRecentMoods(f) {
  const settings = f.host.workspace.companionConfiguration();
  value(await f.host.services.workspace.saveCompanion(f.host.operator.request('keep-recent'),{
    workspaceId:world,expectedSettings:settings,settings:{...settings,recentMoodCount:8,recentMoodHours:24},
  }));
}

test('重新绑定与重启继续发顺序号，拒绝的轮次不回收号',async t=>{
  const f = await fixture(t,{policy:true,economy:false});
  await f.enable();
  const first = await f.begin(face), previous = getToken(f,first);
  assert.ok(previous);
  await f.end(first,'blocked');
  assert.equal(f.host.native.attention.current(face),undefined);
  assert.equal(getToken(f,first),previous);
  const oldLife = await beginLife(f), {revision} = await planRead(f,oldLife);
  const oldToken = getToken(f,oldLife);
  assert.equal(oldToken.admittedSeq,previous.admittedSeq+1);
  const secondPath = join(f.root,'second');
  mkdirSync(secondPath);
  const target = await f.registry.create(secondPath);
  const {services,operator} = f.host;
  const prefs = value(await services.preferences.read(operator.request('read-second'),{}));
  const saved = value(await services.preferences.save(operator.request('bind-second'),{
    expectedRevision:prefs.revision,conversation:prefs.conversation,workspace:{id:target.id,path:target.path,title:'第二个合成工作区'},
  }));
  value(await services.workspace.initialize(operator.request('initialize-second'),{expectedPreferencesRevision:saved.revision}));
  const second = f.host.workspace.homeScope();
  assert.notEqual(second.storageId,previous.binding.storageId);
  assert.equal(f.host.native.attention.markOwnerEffect(second),1);
  assert.equal(getToken(f,first),undefined);
  assert.equal(f.host.native.attention.stale(oldToken),true);
  await f.bind(f.repo);
  const rebound = f.host.workspace.homeScope();
  assert.equal(rebound.storageId,previous.binding.storageId);
  assert.notEqual(rebound.generation,previous.binding.generation);
  assert.equal(f.host.native.attention.stale(previous),true);
  assert.equal(lastEffect(f),0);
  const before = await f.life.readPlan(world);
  await assert.rejects(f.tool(oldLife,'life_plan_update',{expectedRevision:revision,
    plan:{goal:'过期安排',reason:'合成决定',steps:[],nextConsiderAt:null}}),{...refusal,
    detail:{code:'STALE_REVISION',message:refusal.message,effect:'none',retry:'refresh'}});
  await assert.rejects(f.tool(oldLife,'plan_next',{after_minutes:10,note:'过期安排'}),refusal);
  await assert.rejects(f.tool(oldLife,'cancel_alarm',{}),refusal);
  assert.deepEqual(await f.life.readPlan(world),before);
  await f.end(oldLife,'blocked');
  assert.equal(f.host.native.attention.current(oldLife.agent.id),undefined);
  assert.equal(f.host.native.attention.markOwnerEffect(rebound),oldToken.admittedSeq+1);
  await f.restart();
  const next = await f.begin(face);
  assert.equal(getToken(f,next).admittedSeq,oldToken.admittedSeq+2);
  assert.equal(lastEffect(f),0);
  await f.end(next);
});

test('晚到的生活轮心情留在经历，不覆盖当面或发表情',async t=>{
  const f = await fixture(t,{policy:true,emotion:true,economy:false});
  await f.enable();await keepRecentMoods(f);
  const emotion = f.service('petEmotion'), expressions = [];
  emotion.registerCatalog('attention-fixture',{actions:[{name:'wave',description:'挥手'}],stickers:[]});
  emotion.onExpression(event=>expressions.push(event));
  const life = await beginLife(f), owner = await f.begin(face);
  assert.ok(getToken(f,life).admittedSeq < getToken(f,owner).admittedSeq);
  await f.end(owner,'completed',footer('开心'));
  const happy = await emotion.read(world);
  await f.end(life,'completed',footer('无聊'));
  assert.deepEqual(await emotion.read(world),happy);
  assert.equal(happy.state.mood,'开心');
  assert.deepEqual((await emotion.experience(world)).moods.map(({mood})=>mood),['开心','无聊']);
  assert.deepEqual(expressions.map(({sessionId,action})=>[sessionId,action]),[[owner.agent.id,'wave']]);
});

test('Console 显式心情优先于更早准入的生活轮',async t=>{
  const f = await fixture(t,{policy:true,emotion:true,console:true,economy:false});
  f.workspace.status = async () => 'ok';
  await f.enable();
  const life = await beginLife(f), emotion = f.service('petEmotion');
  const before = lastEffect(f);
  const {revision,contentHash} = await emotion.read(world);
  value(await f.settings('emotionUpdate',{workspaceId:world,expectedRevision:revision,expectedHash:contentHash,mood:'平静'}));
  const saved = await emotion.read(world);
  assert.equal(lastEffect(f),before);
  await f.end(life,'completed',footer('兴奋'));
  assert.equal(saved.state.mood,'平静');
  assert.deepEqual(await emotion.read(world),saved);
});

test('生活轮改心情后仍可提交同轮计划',async t=>{
  const f = await fixture(t,{policy:true,emotion:true,economy:false});
  await f.enable();
  const life = await beginLife(f), before = await planRead(f,life);
  const {revision,contentHash} = await f.service('petEmotion').read(world);
  const mood = await f.tool(life,'pet_emotion_update',{expected_revision:revision,expected_hash:contentHash,mood:'平静'});
  assert.equal(mood.state.mood,'平静');
  const saved = await f.tool(life,'life_plan_update',{expectedRevision:before.revision,
    plan:{goal:'安静等候',reason:'合成决定',steps:[],nextConsiderAt:null}});
  assert.equal(saved.plan.goal,'安静等候');
  await f.end(life);
});

test('情绪工具保护同轮 footer，其他旧轮仍不能覆盖',async t=>{
  const f = await fixture(t,{policy:true,emotion:true,economy:false});
  await f.enable();
  const life = await beginLife(f), other = await f.begin(face);
  const emotion = f.service('petEmotion'), expressions = [];
  emotion.registerCatalog('attention-fixture',{actions:[{name:'wave',description:'挥手'}],stickers:[]});
  emotion.onExpression(event=>expressions.push(event));
  const {revision,contentHash} = await emotion.read(world);
  await f.tool(life,'pet_emotion_update',{expected_revision:revision,expected_hash:contentHash,mood:'平静'});
  await f.end(life,'completed',footer('开心'));
  const saved = await emotion.read(world);
  assert.equal(saved.state.mood,'开心');
  await f.end(other,'completed',footer('兴奋'));
  assert.deepEqual(await emotion.read(world),saved);
  assert.deepEqual(expressions.map(({sessionId,action})=>[sessionId,action]),[[life.agent.id,'wave']]);
});

test('两个当面轮倒序完成时保留后准入的心情',async t=>{
  const f = await fixture(t,{policy:true,emotion:true,life:false,economy:false});
  const old = await f.begin(face), nextId = await f.create('face-next'), next = await f.begin(nextId);
  assert.ok(getToken(f,old).admittedSeq < getToken(f,next).admittedSeq);
  await f.end(next,'completed',footer('安心'));
  await f.end(old,'completed',footer('担心'));
  assert.equal((await f.service('petEmotion').read(world)).state.mood,'安心');
});

async function interruptedPlan(t,economy=false) {
  const f = await fixture(t,{policy:true,room:true,console:true,economy});
  f.workspace.status = async () => 'ok';
  await f.enable();
  await ownerPlan(f,[{id:'rest',kind:'hold',activity:'等候'}],face);
  await until(async()=> (await f.life.readPlan(world)).plan?.execution?.status==='running','原活动已接纳');
  const life = await beginLife(f), before = await planRead(f,life), operationId = before.plan.operationId;
  const sofa = {action:'command',room:'living',spot:'sofa'};
  assert.equal((await roomAction(f,sofa,'sofa')).changed,true);
  const effect = lastEffect(f);
  await roomAction(f,sofa,'sofa');
  assert.equal(lastEffect(f),effect,'同号重放不领新号');
  await until(async()=> (await f.life.readPlan(world)).plan?.status==='paused','生活收到身体打断回执');
  for (let index=0; index<6; index++) {
    t.mock.timers.tick(60_000);
    await f.body.snapshot(world);
  }
  const saved = JSON.parse(readFileSync(bodyFile(f),'utf8'));
  assert.ok(saved.companionAction?.completedAt,'主人占用已解除');
  assert.equal((await f.life.readPlan(world)).revision,before.revision,'身体回执不增加计划修订号');
  return {f,life,operationId,resume:{expectedRevision:before.revision,action:'resume',reason:'继续原活动'}};
}

test('房间改动后旧计划判断被拒，原身体回执保留',async t=>{
  const {f,life,operationId,resume} = await interruptedPlan(t,true);
  const before = JSON.parse(readFileSync(bodyFile(f),'utf8'));
  assert.equal(before.plannedExecutions[operationId].status,'interrupted');
  assert.ok(before.plannedExecutions[operationId].parkedAt,'身体已保存原活动暂停点');
  await assert.rejects(f.tool(life,'life_activity_control',resume),{...refusal,detail:{code:'STALE_REVISION',message:refusal.message,effect:'none',retry:'refresh'}});
  await assert.rejects(f.tool(life,'life_plan_update',{expectedRevision:resume.expectedRevision,
    plan:{goal:'新计划',reason:'旧判断',steps:[],nextConsiderAt:null}}),refusal);
  assert.equal((await f.life.readPlan(world)).plan.status,'paused');
  const after = JSON.parse(readFileSync(bodyFile(f),'utf8'));
  assert.deepEqual(after.plannedExecutions,before.plannedExecutions);

  const refreshed = await planRead(f,life);
  const resumed = await f.tool(life,'life_activity_control',{...resume,expectedRevision:refreshed.revision});
  assert.equal(resumed.plan.operationId,operationId);
  await f.ownerAction({kind:'gift',itemId:meal},'give-meal');
  assert.equal((await f.ownerAction({kind:'feed',itemId:meal},'feed-once')).execution.status,'completed');
  const beforeFeedRefusal = JSON.parse(readFileSync(bodyFile(f),'utf8'));
  assert.ok(beforeFeedRefusal.interactionReturn);
  assert.equal(beforeFeedRefusal.interactionReturn,operationId);
  await assert.rejects(f.tool(life,'life_plan_update',{expectedRevision:resumed.revision,
    plan:{goal:'新计划',reason:'旧判断',steps:[],nextConsiderAt:null}}),refusal);
  const afterFeedRefusal = JSON.parse(readFileSync(bodyFile(f),'utf8'));
  assert.equal(afterFeedRefusal.interactionReturn,beforeFeedRefusal.interactionReturn);
  await f.end(life);
});

test('生活重读计划后可在同一轮恢复原活动',async t=>{
  const {f,life,operationId,resume} = await interruptedPlan(t);
  const token = getToken(f,life);
  await assert.rejects(f.tool(life,'life_activity_control',resume),refusal);
  const refreshed = await planRead(f,life);
  assert.equal(getToken(f,life),token);
  const control = await f.tool(life,'life_activity_control',{...resume,expectedRevision:refreshed.revision});
  assert.equal(control.plan.status,'active');
  assert.equal(control.plan.operationId,operationId);
  assert.equal((await f.body.inspectPlanned(world,operationId)).status,'running');
  await f.end(life);
});

for (const action of ['replace','pause','resume','cancel']) {
  test(`Body 已生效后主人另有安排，计划照常${{replace:'替换',pause:'暂停',resume:'恢复',cancel:'取消'}[action]}`,async t=>{
    const f = await fixture(t,{policy:true,economy:false});
    await f.enable();
    await ownerPlan(f,[{id:'rest',kind:'hold',activity:'等候'}],face);
    await until(async()=> (await f.life.readPlan(world)).plan?.execution?.status==='running','原活动已接纳');
    if (action==='resume') {
      const {revision} = await f.life.readPlan(world);
      await f.life.controlPlan(world,revision,'pause','先暂停原活动');
    }
    const life = await beginLife(f), {plan,revision} = await planRead(f,life), before = lastEffect(f);
    const method = {replace:'cancelPlanned',pause:'pausePlanned',resume:'resumePlanned',cancel:'cancelPlanned'}[action];
    const bodyWrite = f.body[method].bind(f.body);
    t.mock.method(f.body,method,async (...args)=>{
      const receipt = await bodyWrite(...args);
      assert.equal(receipt.status,{replace:'cancelled',pause:'paused',resume:'running',cancel:'cancelled'}[action]);
      f.host.native.attention.markOwnerEffect(f.host.workspace.homeScope());
      return receipt;
    });
    const saved = action==='replace'
      ? await f.tool(life,'life_plan_update',{expectedRevision:revision,plan:{goal:'安静等候',reason:'合成决定',steps:[],nextConsiderAt:null}})
      : await f.tool(life,'life_activity_control',{expectedRevision:revision,action,reason:'合成决定'});
    assert.ok(lastEffect(f)>before);
    assert.equal(saved.revision,revision+1);
    if (action==='replace') {
      assert.equal(saved.plan.goal,'安静等候');
      assert.equal((await f.body.inspectPlanned(world,plan.operationId)).status,'cancelled');
    } else {
      assert.equal(saved.plan.operationId,plan.operationId);
      assert.equal(saved.plan.status,{pause:'paused',resume:'active',cancel:'cancelled'}[action]);
      assert.deepEqual(saved.plan.execution,await f.body.inspectPlanned(world,plan.operationId));
    }
    await f.end(life);
  });
}

test('Body 已交付片段或推进书签后主人另有安排，阅读照常结算',async t=>{
  const f = await fixture(t,{policy:true});
  await f.enable();
  const text = '合成读物正文。';
  const imported = await f.ownerAction({kind:'importReading',title:'合成书',content:text,source:{name:'fixture.txt'}},'import-book');
  const itemId = imported.catalog.find(row=>row.name==='合成书').id;
  await f.ownerAction({kind:'gift',itemId},'gift-book');
  await ownerPlan(f,[{id:'read',kind:'read',activity:'阅读合成书',reading:{itemId,segment:0}}],face);
  await until(async()=> (await f.life.readPlan(world)).plan?.execution?.status==='running','阅读已接纳');
  const life = await beginLife(f), {plan,revision} = await planRead(f,life);
  for (const method of ['readPlannedSegment','confirmPlannedReading']) {
    const bodyWrite = f.body[method].bind(f.body);
    t.mock.method(f.body,method,async (...args)=>{
      const result = await bodyWrite(...args);
      f.host.native.attention.markOwnerEffect(f.host.workspace.homeScope());
      return result;
    });
  }
  const args = {operationId:plan.operationId,expectedRevision:revision}, before = lastEffect(f);
  const offer = await f.tool(life,'life_read_segment',args);
  assert.equal(offer.text,text);
  assert.ok(lastEffect(f)>before);
  assert.deepEqual((await f.economy.snapshot(world)).bookmarks,[]);
  const afterOffer = lastEffect(f);
  const confirm = {...args,receiptToken:offer.receiptToken};
  await assert.rejects(f.tool(life,'life_read_confirm',confirm),refusal);
  assert.deepEqual((await f.economy.snapshot(world)).bookmarks,[]);
  await planRead(f,life);
  const saved = await f.tool(life,'life_read_confirm',confirm);
  assert.ok(lastEffect(f)>afterOffer);
  assert.equal(saved.execution.status,'completed');
  assert.equal(saved.plan.cursor,1);
  const {bookmarks} = await f.economy.snapshot(world);
  assert.equal(bookmarks.length,1);
  assert.equal(bookmarks[0].offset,offer.endOffset);
  await f.end(life);
});

test('当面设置的闹钟拦住较早生活轮的两种闹钟修改',async t=>{
  const f = await fixture(t,{policy:true,economy:false});
  await f.enable();
  const life = await beginLife(f);
  await planRead(f,life);
  const owner = await f.begin(face);
  await f.tool(owner,'plan_next',{after_minutes:30,note:'主人安排'});
  const alarm = await f.tool(owner,'check_alarm',{});
  assert.match(alarm,/主人安排/);
  await assert.rejects(f.tool(life,'plan_next',{after_minutes:10,note:'较早判断'}),refusal);
  await assert.rejects(f.tool(life,'cancel_alarm',{}),refusal);
  assert.equal(await f.tool(owner,'check_alarm',{}),alarm);
  await f.end(owner);
  await f.end(life);
});

async function queuedAlarmChange(t, beginOlder, tool = 'plan_next', args = {after_minutes:30,note:'过期轮次的闹钟'}) {
  const f = await fixture(t,{policy:true,economy:false});
  await f.enable();
  const older = await beginOlder(f);
  const before = await planRead(f,older);
  const owner = await f.begin(await f.create('newer-alarm-owner'));
  const previousEffect = lastEffect(f);
  const gate = Promise.withResolvers();
  const blocked = f.life.enqueue(async () => gate.promise);
  // Life's background ticks share this queue. Watch only the two tool calls.
  const submitting = new AsyncLocalStorage();
  const queued = new Set();
  const enqueue = f.life.enqueue;
  const queue = t.mock.method(f.life,'enqueue',function (...args) {
    const active = submitting.getStore();
    if (active) queued.add(active);
    return enqueue.apply(this,args);
  });
  const submit = (active, name, input) => submitting.run(active,() => f.tool(active,name,input))
    .then(() => ({}), error => ({error}));
  let first, second;
  try {
    first = submit(owner,'plan_next',{after_minutes:30,note:'主人队列先设的闹钟'});
    await until(() => queued.has(owner),'主人闹钟已排队');
    second = submit(older,tool,args);
    await until(() => queued.has(older),'旧轮闹钟已排队');
    assert.equal(lastEffect(f),previousEffect,'主人安排尚未生效');
  } finally {
    queue.mock.restore();
    gate.resolve();
    await blocked;
  }
  assert.ifError((await first).error);
  assert.equal((await second).error?.message,refusal.message);
  assert.ok(lastEffect(f)>previousEffect);
  assert.equal((await f.life.readPlan(world)).revision,before.revision+1);
  assert.match(await f.tool(owner,'check_alarm',{}),/主人队列先设的闹钟/);
  await f.end(owner);
  await f.end(older);
}

test('当面的 plan_next 排队期间主人另设闹钟时拒绝旧写入',async t=>{
  await queuedAlarmChange(t,f => f.begin(face));
});

test('生活 home 的 plan_next 排队期间主人另设闹钟时拒绝旧写入',async t=>{
  await queuedAlarmChange(t,beginLife);
});

test('生活 home 的 cancel_alarm 排队期间主人另设闹钟时保留新闹钟',async t=>{
  await queuedAlarmChange(t,beginLife,'cancel_alarm',{});
});

test('聊天摸摸与库存投喂后按同一操作号种地且只结算一次',async t=>{
  const seed = 'seed:radish';
  const f = await fixture(t,{policy:true,seedGarden(garden){garden.plots[0].tilled=true;}});
  await f.enable();
  await f.ownerAction({kind:'gift',itemId:seed},'give-seed');
  await f.ownerAction({kind:'gift',itemId:meal},'give-meal');
  await ownerPlan(f,[{id:'plant',kind:'garden',activity:'种萝卜',garden:{type:'plant',plotId:0,cropId:'radish'}},
    {id:'stay',kind:'hold',activity:'留在花园'}],face);
  await until(async()=> (await f.life.readPlan(world)).plan?.execution?.status==='running','园艺活动被接纳');
  const life = await beginLife(f);
  const {plan,revision} = await planRead(f,life), operationId = plan.operationId;
  const before = lastEffect(f);
  const owner = await f.begin(face);
  await f.body.act(world,'pet','pet-once');
  assert.equal(lastEffect(f),before);
  const kept = await f.tool(life,'life_plan_keep',{expectedRevision:revision,reason:'继续种萝卜',nextConsiderAt:null});
  assert.equal(kept.plan.operationId,operationId);
  const fed = await f.ownerAction({kind:'feed',itemId:meal},'feed-once');
  assert.equal(fed.execution.status,'completed');
  assert.ok(lastEffect(f)>before);
  const paused = JSON.parse(readFileSync(bodyFile(f),'utf8'));
  assert.equal(paused.interactionReturn,operationId);
  await f.end(owner);
  await f.end(life);
  t.mock.timers.tick(13_000);
  await f.body.snapshot(world);
  assert.equal((await f.body.inspectPlanned(world,operationId)).status,'running');
  for (let index=0; index<6 && (await f.life.readPlan(world)).plan.cursor===0; index++) {
    t.mock.timers.tick(60_000);
    await f.body.snapshot(world);
  }
  await until(async()=> (await f.life.readPlan(world)).plan.cursor===1,'同一园艺活动已结算');
  assert.equal((await f.body.inspectPlanned(world,operationId)).status,'completed');
  assert.equal((await f.body.garden(world,'state')).garden.plots[0].cropId,'radish');
  const {inventory,ledger} = await f.economy.snapshot(world);
  assert.equal(inventory.find(item=>item.itemId===seed).quantity,0);
  assert.equal(ledger.filter(row=>row.itemDeltas[seed]===-1).length,1);
  assert.equal(ledger.filter(row=>row.kind==='use-consume').length,1);
});

for (const planned of [false,true]) {
  test(planned ? '新请求直接去菜园打断原计划，纯重放保持生效号'
    : '新请求直接去菜园撤掉延后，纯重放保持生效号',async t=>{
    const f = await fixture(t,{policy:true,economy:false});
    await f.enable();
    let operationId;
    if (planned) {
      await ownerPlan(f,[{id:'rest',kind:'hold',activity:'等候'}],face);
      await until(async()=> (await f.life.readPlan(world)).plan?.execution?.status==='running','原活动已接纳');
      operationId = (await f.life.readPlan(world)).plan.operationId;
    } else {
      await f.body.act(world,'sleep','garden-defer-sleep');
    }
    const life = await beginLife(f);
    await planRead(f,life);
    const before = lastEffect(f);
    const deferred = await f.body.garden(world,'control',{type:'careNow',decision:'defer',requestId:'later'});
    assert.equal(deferred.accepted,true);
    const job = deferred.garden.care.queue.find(row=>row.requestId==='later');
    assert.ok(job?.deferUntilIdle);
    if (planned) assert.equal(job.deferOperationId,operationId);
    assert.equal(lastEffect(f),before);
    const force = {type:'careNow',decision:'force',requestId:'go-now'};
    const started = await f.body.garden(world,'control',force);
    assert.equal(started.accepted,true);
    assert.equal(started.reused,true);
    const resumed = [started.garden.care.task,...started.garden.care.queue].find(row=>row?.id===job.id);
    assert.ok(resumed);
    assert.equal(resumed.deferUntilIdle,undefined);
    if (planned) assert.equal((await f.body.inspectPlanned(world,operationId)).status,'interrupted');
    const effect = lastEffect(f);
    assert.ok(effect>before);
    assert.equal(f.host.native.attention.stale(getToken(f,life)),true);
    assert.equal((await f.body.garden(world,'control',force)).accepted,true);
    assert.equal(lastEffect(f),effect);
    await f.end(life);
  });
}

test('顺序号写入失败时保留对话并让无凭证的生活写入继续',async t=>{
  const f = await fixture(t,{policy:true,room:true,console:true,economy:false});
  f.workspace.status = async () => 'ok';
  await f.enable();
  const store = f.host.workspace.runtime.store, put = store.put.bind(store);
  let fail = true;
  t.mock.method(store,'put',(kind,key,data)=>{
    if (fail && kind==='companion-attention') {fail=false;throw Error('合成顺序号写入故障');}
    return put(kind,key,data);
  });
  const life = await beginLife(f), before = await planRead(f,life);
  assert.equal(fail,false);
  assert.equal(getToken(f,life),undefined);
  assert.ok(f.warnings.some(row=>row.includes('Companion attention sequence unavailable')));
  await roomAction(f,{action:'command',room:'living',spot:'sofa'},'owner-effect');
  assert.ok(lastEffect(f)>0);
  const saved = await f.tool(life,'life_plan_update',{expectedRevision:before.revision,
    plan:{goal:'安静等候',reason:'合成决定',steps:[],nextConsiderAt:null}});
  assert.equal(saved.plan.goal,'安静等候');
  await f.end(life);
  assert.ok(store.all('source').some(source=>source.origin==='model_interpretation' && source.text==='Synthetic model response'));
});
