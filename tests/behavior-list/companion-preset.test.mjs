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
  const f = await fixture(t, {economy:false,openHome:false});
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
    const switched = await f.home();
    assert.notEqual(switched.id,sessionId,'原日志已确认时应能安全交接');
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
  await f.service('sessionController').create({workspaceId:'world',sessionId:'ordinary',agentPreset:'standard'});
  const pending={sessionId:'ordinary',workspaceId:'world',path:f.repo,turns:100,lastActivity:0,lastAttempt:0};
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

test('C1 Desktop 显式打开旧会话被拒，新建和重启只复用当面指针',async t=>{
  const f=await fixture(t,{desktop:true,life:false,economy:false});
  const {sessionId}=await f.service('sessionController').create({workspaceId:'world',sessionId:'old-desktop',agentPreset:'standard'});
  const store=f.host.workspace.runtime.store,key=f.host.workspace.storageId();
  store.put('desktop-session',key,sessionId);
  const chat=()=>f.service('petDesktop').chat;
  await assert.rejects(chat().run('open',{sessionId}),/当面/);
  const opened=await chat().run('open',{});
  assert.notEqual(opened.sessionId,sessionId);
  assert.equal(f.agent(opened.sessionId).session.header.agentPreset,'chatpet-companion-face');
  assert.equal(store.get('desktop-session',key),sessionId);
  await f.restart();
  assert.equal((await chat().run('open',{})).sessionId,opened.sessionId);
});

test('C1 未提交的生活会话不能使用 home 权限，空白 home 切走后重建',async t=>{
  const f=await fixture(t,{life:false,economy:false});
  const home=await f.home();
  const {sessionId}=await f.service('sessionController').create({workspaceId:'world',sessionId:'other-life',agentPreset:'chatpet-companion-life'});
  assert.equal(f.host.workspace.sessionStatus(f.agent(sessionId).session,f.registry),null);
  home.session.append('agent-preset/selected',{agentPreset:'standard'});
  assert.equal(f.host.workspace.sessionStatus(home.session,f.registry),null);
  const fresh=await f.home();
  assert.notEqual(fresh.id,home.id);
  assert.equal(fresh.session.header.agentPreset,'chatpet-companion-life');
});

test('C1 手动新建生活会话仍被拒绝并给出正确提示',async t=>{
  const f=await fixture(t,{policy:true,life:false,economy:false});
  const home=await f.home();
  const api=f.service('sessionController');
  const agentPreset='chatpet-companion-life';
  const manual=await api.create({workspaceId:'world',sessionId:'manual-life',agentPreset});
  await assert.rejects(f.begin(manual.sessionId),{
    message:'「生活」只有一个，由她的家、Life、QQ 和微信共用，不能手动新开。日常聊天请新开「当面」，或者去 Room、桌宠找我。',
  });

  const outside=await f.registry.create(f.root);
  const external=await api.create({workspaceId:outside.id,sessionId:'outside-life',agentPreset});
  await assert.rejects(f.begin(external.sessionId),{message:'这是伙伴预设，请在伙伴工作区使用，或切回标准预设'});

  const turn=await f.begin(home.id);
  assert.match(JSON.stringify(turn.prompt.sections),/你是Fixture，主人的伙伴。请用中文、以第一人称思考和写记忆/);
  await f.end(turn);
});

test('C1 旧生活记录无法读取时保留原 home，记录恢复后在安全点换家',async t=>{
  const {symlinkSync,unlinkSync,writeFileSync}=await import('node:fs');
  const {join}=await import('node:path');
  const f=await fixture(t,{channels:true,openHome:false});
  const {sessionId}=await f.service('sessionController').create({workspaceId:'world',sessionId:'original-home'});
  f.host.workspace.runtime.store.put('companion-home',f.host.workspace.storageId(),{sessionId});
  const path=join(f.repo,'.chatpet/data/life/life.json');
  symlinkSync(join(f.root,'missing-state'),path);
  assert.equal((await f.home()).id,sessionId,'状态不可判定时换掉了原 home');
  unlinkSync(path);
  writeFileSync(path,JSON.stringify({version:1,homeSessionId:sessionId}));
  assert.notEqual((await f.home()).id,sessionId);
});

test('C1 空白生活 home 选当面后立即交还 home 专用权限',async t=>{
  const {isCompanionHome}=await import('../../dist/src/core/companion-foundation.js');
  const f=await fixture(t,{life:false});
  const old=await f.home();
  old.session.append('agent-preset/selected',{agentPreset:'chatpet-companion-face'});
  assert.equal(f.host.workspace.sessionStatus(old.session,f.registry)?.state,'ready');
  assert.equal(isCompanionHome(old.ctx,f.host,old.id),false,'当面仍持有 home 权限');
  assert.notEqual((await f.home()).id,old.id);
});

test('C1 当面轮只观察一次、只改一次情绪，旧积压不能带入普通新正文',async t=>{
  const {prepareMemory,footer}=await import('./policy-evidence.mjs');
  const f=await fixture(t,{policy:true,memory:true,emotion:true,life:false,economy:false,intervals:true});
  const face=await f.create('evidence-face');
  await prepareMemory(f,face);
  const emotion=f.service('petEmotion'), before=await emotion.read('world');
  const input=(id,text)=>({id,role:'user',source:{kind:'user'},content:[{type:'text',text}]});
  const positive='合成伙伴记住的黄灯', marker='合成普通会话独有灯塔821';
  await f.end(await f.begin(face,input('face-line',positive)),'completed',footer('当面记录'));
  const store=f.host.workspace.runtime.store;
  assert.equal(store.all('source').filter(s=>s.locator==='dsh:'+face+':face-line').length,1);
  assert.equal((await emotion.read('world')).revision,before.revision+1);
  const {sessionId}=await f.service('sessionController').create({workspaceId:'world',sessionId:'former-standard'});
  const old={sessionId,workspaceId:'world',path:f.repo,turns:9,lastActivity:0,lastAttempt:0};
  store.put('memory-batch',sessionId,old);
  const settings=f.host.workspace.companionConfiguration();
  const save=await f.host.services.workspace.saveCompanion(f.host.operator.request('low-threshold'),{
    workspaceId:'world',expectedSettings:settings,settings:{...settings,memorySummaryTurns:2}});
  assert.ok(save.ok);
  await f.end(await f.begin(sessionId,input('ordinary-line',marker)),'completed',footer('普通记录'));
  t.mock.timers.tick(2000);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(store.get('memory-batch',sessionId),old);
  assert.equal((await emotion.read('world')).revision,before.revision+1);
  const memory=f.host.native.memory;
  const page=await memory.dialogueForDay('world',f.workspace.sessionIds,{day:'2026-11-15',timeZone:'UTC'});
  assert.ok(page.items.some(line=>line.text===positive),'伙伴原话必须可查');
  assert.ok(!page.items.some(line=>line.text.includes(marker)));
  const result=await memory.findForOwner('world',marker);
  assert.ok(!result.items.some(item=>item.excerpt.includes(marker)));
  assert.ok(!f.agent(sessionId).session.snapshotEvents().some(e=>e.type==='compaction/summary'));
});

test('C1 在途生活投递在旧 home 按原消息确认，安全换家只记一次送达',async t=>{
  const {createLifeStore}=await import('#dsh-world/life/lifeStore');
  const {join}=await import('node:path');
  const f=await fixture(t,{channels:true,openHome:false,economy:false});
  const {sessionId}=await f.service('sessionController').create({workspaceId:'world',sessionId:'legacy-life'});
  f.host.workspace.runtime.store.put('companion-home',f.host.workspace.storageId(),{sessionId});
  const raw=createLifeStore(join(f.repo,'.chatpet/data/life'),'UTC'), at=new Date().toISOString();
  const original={id:'old-life-message',role:'user',source:{kind:'dsh-world-life',purpose:'alarm'},content:[{type:'text',text:'合成旧生活投递'}]};
  raw.update(state=>{state.homeSessionId=sessionId;state.delivering={sessionId,messageId:original.id,sentAt:at,scheduledAt:at,
    source:'plan',what:'合成闹钟',job:{alarm:{at,note:'合成',source:'plan',setAt:at}}};});
  f.agent(sessionId).session.append('user/message',original);
  await f.service('sessions').flush(f.agent(sessionId).session);
  assert.equal((await f.home()).id,sessionId);
  await f.enable();
  const {until}=await import('./fixture.mjs');
  await until(()=>!raw.read().delivering,'原始生活投递应被核销');
  assert.equal(raw.wakes().filter(row=>row.scheduledAt===at && row.source==='plan').length,1);
  const switched = () => f.host.workspace.readCompanionHome(f.host.workspace.homeScope(),false)?.sessionId;
  await until(()=>switched() && f.agent(switched()).inbox.nextTurn.concat(f.agent(switched()).inbox.nextStep)
    .some(message=>message.source.kind==='dsh-world-life'),'Life 的下一次自主唤醒应进入新家');
  assert.notEqual(switched(),sessionId);
  assert.notEqual((await f.home()).id,sessionId);
  assert.equal(f.host.workspace.sessionStatus(f.agent(sessionId).session,f.registry),null);
  assert.equal(raw.wakes().filter(row=>row.scheduledAt===at && row.source==='plan').length,1);
});

test('C1 启动时未准入的旧闹钟和回顾在旧 home 补投结清，下一次生活唤醒换家', async t => {
  const {until} = await import('./fixture.mjs');
  const {createLifeStore} = await import('#dsh-world/life/lifeStore');
  const {join} = await import('node:path');
  for (const source of ['plan','review']) await t.test(source, async sub => {
    const f = await fixture(sub,{channels:true,openHome:false,economy:false,timeouts:true});
    await f.service('petChannels').refresh();
    const {sessionId} = await f.service('sessionController').create({workspaceId:'world',sessionId:'legacy-life'});
    f.host.workspace.runtime.store.put('companion-home',f.host.workspace.storageId(),{sessionId});
    const pointer = () => f.host.workspace.readCompanionHome(f.host.workspace.homeScope(),false)?.sessionId;
    const store = createLifeStore(join(f.repo,'.chatpet/data/life'),f.life.timeZone);
    const at = new Date(2026,10,14,23).toISOString(), day = '2026-11-14';
    const nextAt = new Date(Date.now()+120_000).toISOString();
    const alarm = {source:'plan',at,setAt:at,note:'旧闹钟'}, review = {day,at};
    const nextNote = '下一次生活唤醒';
    const messageId = 'never-admitted';
    const job = source === 'plan' ? {alarm} : {review};
    if (source === 'review') {
      const {preferences} = await f.life.snapshot('world');
      await f.life.settings('world',preferences,{...preferences,review:'23:00'});
    }
    store.update(state => {
      state.homeSessionId = sessionId;
      state.delivering = {sessionId,messageId,sentAt:at,scheduledAt:at,what:source,source,job};
      if (source === 'plan') state.delivering.planRevision = 0;
      else {
        state.reviewWake = {sessionId,messageId,day};
        state.pendingReviews = [{...review,attempts:0}];
        state.alarm = {...alarm,at:nextAt,note:nextNote};
      }
    });
    const wakes = () => store.wakes().filter(row => row.source === source && row.scheduledAt === at);
    await f.life.control('world',true);
    assert.equal(store.read().delivering,undefined);
    assert.deepEqual(source === 'plan' ? store.read().alarm : store.read().review,source === 'plan' ? alarm : review);
    sub.mock.timers.tick(60_000);
    await until(() => store.read().delivering,'原任务应由 Life 定时器补投');
    const receipt = store.read().delivering;
    assert.equal(receipt.sessionId,sessionId,'补投应进入旧 home');
    assert.equal(pointer(),undefined);
    assert.equal(receipt.source,source);
    assert.equal(receipt.scheduledAt,at);
    if (source === 'plan') assert.deepEqual(receipt.job.alarm,alarm);
    else assert.equal(receipt.job.review.day,day);
    assert.equal(wakes().length,0);
    const old = f.agent(sessionId);
    const [message] = old.inbox.nextStep;
    assert.equal(message?.id,receipt.messageId);
    const turn = await f.begin(sessionId,message);
    if (source === 'review') {
      await f.tool(turn,'write',{file_path:join(f.repo,'.chatpet/diary',day+'.md'),content:'合成回顾日记'});
    } else {
      const {revision} = await f.life.readPlan('world');
      await f.tool(turn,'life_plan_update',{expectedRevision:revision,
        plan:{goal:'继续生活',reason:nextNote,steps:[],nextConsiderAt:nextAt}});
    }
    await f.end(turn);
    const settled = store.read();
    assert.ok(!settled.delivering && !settled.planningWake && !settled.reviewWake);
    assert.ok(!settled.pendingReviews?.length);
    assert.equal(pointer(),undefined,'结清时仍应保留旧 home');
    sub.mock.timers.tick(60_000);
    await until(() => store.read().delivering,'下一次到期应由 Life 自主唤醒');
    const next = store.read().delivering;
    assert.notEqual(pointer(),sessionId);
    assert.equal(next.sessionId,pointer());
    const home = f.agent(next.sessionId);
    assert.equal(home.session.header.agentPreset,'chatpet-companion-life');
    assert.equal(next.job.alarm.note,nextNote);
    assert.ok(home.inbox.nextStep.some(input => input.id === next.messageId));
    const admissions = f.agents().flatMap(agent => agent.session.snapshotEvents()
      .filter(e => e.type === 'user/message' && e.data.source.kind === 'dsh-world-life')
      .map(e => [agent.id,e.data.id]));
    assert.deepEqual(admissions,[[sessionId,message.id]]);
    assert.equal(wakes().length,1);
  });
});

test('C1 生活运行时当面可以设、查、取消同一个闹钟',async t=>{
  const f=await fixture(t,{policy:true,economy:false});
  await f.enable();
  const turn=await f.begin(await f.create('alarm-face'));
  const alarms=['plan_next','check_alarm','cancel_alarm'];
  assert.ok(alarms.every(name=>f.schemas(turn).includes(name)));
  const at=new Date(Date.now()+86400000).toISOString();
  await f.tool(turn,'plan_next',{at,note:'合成当面提醒'});
  assert.match(JSON.stringify(await f.tool(turn,'check_alarm',{})),/合成当面提醒/);
  await f.tool(turn,'cancel_alarm',{});
  assert.ok(!JSON.stringify(await f.tool(turn,'check_alarm',{})).includes('合成当面提醒'));
  await f.end(turn);
});

test('C1 旧 home 等待渠道与生活都能确认，微信重试空记录允许换家', async t => {
  const f=await fixture(t,{channels:true,openHome:false});
  await f.service('petChannels').refresh();
  const {sessionId}=await f.service('sessionController').create({workspaceId:'world',sessionId:'wechat-old'});
  const store=f.host.workspace.runtime.store;
  store.put('companion-home',f.host.workspace.storageId(),{sessionId});
  store.put('channel-received','wx',{state:'started'});
  assert.equal((await f.home()).id,sessionId,'旧微信收件缺少归属时须保留');
  store.put('channel-received','wx',{state:'started',storageId:f.host.workspace.storageId(),owner:true});
  assert.equal((await f.home()).id,sessionId);
  store.put('channel-received','wx',null);
  assert.notEqual((await f.home()).id,sessionId);
});

test('C1 旧 home 在缺少任一交接端口或端口失效时保留', async t => {
  const f=await fixture(t,{openHome:false});
  const {sessionId}=await f.service('sessionController').create({workspaceId:'world',sessionId:'no-channel'});
  f.host.workspace.runtime.store.put('companion-home',f.host.workspace.storageId(),{sessionId});
  assert.equal((await f.home()).id,sessionId);
  for (const check of [()=>undefined,()=>{throw Error('合成故障');}]) {
    const port=f.host.native.companionPorts.register('ownerReceiptsBusy',check);
    try {assert.equal((await f.home()).id,sessionId);} finally {await port.revoke();}
  }
});

test('C1 渠道单独运行时保留旧 home', async t => {
  const f=await fixture(t,{channels:true,life:false,openHome:false});
  await f.service('petChannels').refresh();
  const {sessionId}=await f.service('sessionController').create({workspaceId:'world',sessionId:'no-life'});
  f.host.workspace.runtime.store.put('companion-home',f.host.workspace.storageId(),{sessionId});
  assert.equal((await f.home()).id,sessionId);
});

test('C1 运行中的 home 切到当面后撤销生活段、唤醒、主人收件和上游世界工具', async t => {
  const f = await fixture(t,{economy:false});
  const home = await f.home(), other = f.agent(await f.create('another-face'));
  const identity={channel:'qq',accountId:'100',conversationType:'private',conversationId:'200',speakerId:'qq:200'};
  const routes = createChannelHomes(home.ctx,f.host,{dataDirectory:f.repo,ownerHome:f.home,
    identityAllowed:()=>true,ownerIdentity:()=>true,active:()=>true});
  try {
    await f.enable();
    await routes.open(identity);
    const message={id:'life-input',role:'user',source:{kind:'dsh-world-life'},content:[]};
    const admission=()=>f.host.native.sourceTable.admit({sessionId:home.id,message}).kind;
    const prompt=()=>home.ctx.systemPrompt.assemble({agent:home});
    assert.match(await prompt(),/当前的自主规划投递会话/);
    assert.equal(admission(),'accepted');
    assert.ok(routes.allowsReply(home.id,identity));
    home.session.append('agent-preset/selected',{agentPreset:'chatpet-companion-face'});
    await f.emit('agent/created',{agent:other});
    assert.deepEqual({
      lifePrompt:(await prompt()).includes('当前的自主规划投递会话'), lifeInput:admission(),
      ownerRoute:routes.allowsReply(home.id,identity),
      alarmDefinitions:other.ctx.tools.definitions().filter(tool=>tool.name==='plan_next').length,
    },{lifePrompt:false,lifeInput:'rejected',ownerRoute:false,alarmDefinitions:1});
  } finally {routes.stop();}
});

test('C1 当面文件工具保护已合上的日记，今天和待补写日期按原规则开放', async t => {
  const {writeFileSync,readFileSync}=await import('node:fs');
  const {join}=await import('node:path');
  const {createLifeStore}=await import('#dsh-world/life/lifeStore');
  const f=await fixture(t,{policy:true,economy:false});
  await f.enable();
  const turn=await f.begin(await f.create('diary-face'));
  const path=day=>'.chatpet/diary/'+day+'.md';
  const closed=path('2026-11-10'), missing=path('2026-11-11');
  writeFileSync(join(f.repo,closed),'合成原页');
  const raw=createLifeStore(join(f.repo,'.chatpet/data/life'),'UTC');
  raw.update(state=>{state.pendingReviews=[{day:'2026-11-11',at:new Date().toISOString(),attempts:0}];});
  for (const name of ['write','edit']) {
    await assert.rejects(f.tool(turn,name,{file_path:closed,content:'合成改写'}),/日记已经合上/);
    assert.equal(readFileSync(join(f.repo,closed),'utf8'),'合成原页');
  }
  for (const file_path of [path('2026-11-15'),missing]) {
    await f.tool(turn,'write',{file_path,content:'合成新页'});
    assert.equal(readFileSync(join(f.repo,file_path),'utf8'),'合成新页');
  }
  await assert.rejects(f.tool(turn,'write',{file_path:missing,content:'重复补写'}),/日记已经合上/);
  await f.end(turn);
});

test('C1 渠道补复制按冷日志的当前预设排除切成标准的 guest', async t => {
  const {mkdirSync,existsSync}=await import('node:fs'),{join}=await import('node:path');
  const {createHash}=await import('node:crypto');
  const f=await fixture(t,{life:false,economy:false});
  const hash='a'.repeat(64), prefix='chatpet-guest-'+hash+'-';
  const directory=join(f.repo,'.chatpet/data/channels/conversations',hash);
  mkdirSync(directory,{recursive:true});
  const ws=await f.registry.create(directory), logs=f.service('petTranscripts');
  const sessions=f.service('sessions');
  const ids=[];
  for (const suffix of ['guest','ordinary']) {
    const {sessionId}=await f.service('sessionController').create({workspaceId:ws.id,sessionId:prefix+suffix,agentPreset:'chatpet-channel-guest'});
    const session=f.agent(sessionId).session;
    if (suffix==='ordinary') session.append('agent-preset/selected',{agentPreset:'standard'});
    session.append('user/message',{role:'user',content:[{type:'text',text:suffix}]});
    await sessions.flush(session);
    ids.push(sessionId);
  }
  const get=sessions.get;
  t.mock.method(sessions,'get',id=>ids.includes(id)?undefined:get(id));
  await logs.registerChannelWorkspace(ws.id,directory,prefix);
  await logs.flush();
  const copied=id=>existsSync(join(f.repo,'.chatpet/data/core/native-sessions',createHash('sha256').update(id).digest('hex')+'.json'));
  assert.deepEqual(ids.map(copied),[true,false]);
});

test('C1 旧 home 排队的合法尾段在同一绑定换家后只复制到准入位置', async t => {
  const {existsSync,readFileSync}=await import('node:fs'),{join}=await import('node:path');
  const {createHash}=await import('node:crypto');
  const f=await fixture(t,{channels:true,economy:false,openHome:false});
  await f.service('petChannels').refresh();
  const logs=f.service('petTranscripts'), sessions=f.service('sessions');
  await logs.restore(); await logs.flush();
  const {sessionId}=await f.service('sessionController').create({workspaceId:'world',sessionId:'tail-legacy'});
  f.host.workspace.runtime.store.put('companion-home',f.host.workspace.storageId(),{sessionId});
  const session=f.agent(sessionId).session;
  const append=text=>session.append('user/message',{role:'user',content:[{type:'text',text}]});
  const legal=append('交接前的合法尾段');
  await f.emit('session/event',session,legal);
  const started=Promise.withResolvers(), release=Promise.withResolvers(), original=sessions.flush;
  t.mock.method(sessions,'flush',async current=>{
    if(current===session){started.resolve();await release.promise;}
    return original(current);
  });
  const flushing=logs.flush();
  try {
    await started.promise;
    const {ensureCompanionHomeSession}=await import('../../dist/src/core/companion-foundation.js');
    assert.notEqual(await ensureCompanionHomeSession(f.agent(sessionId).ctx,f.host,f.host.workspace.homeScope()),sessionId);
    await f.emit('session/event',session,append('交接后的普通正文'));
  } finally {release.resolve();await flushing;}
  const file=join(f.repo,'.chatpet/data/core/native-sessions',createHash('sha256').update(sessionId).digest('hex')+'.json');
  assert.ok(existsSync(file),'交接前的尾段丢失');
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')).events,[legal]);
});
