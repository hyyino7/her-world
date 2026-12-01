import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {companionRecordPaths} from '../../dist/src/core/record-paths.js';
import {createLifeStore} from '../../dist/src/world/life/lifeStore.js';
import {diaryRequestPrefix} from '../../dist/src/memory/records/store.js';
import {formatLocalTime} from '#dsh-world/timeContext';
import {fixture,ownerPlan,until,value} from './fixture.mjs';
import {prepareMemory} from './policy-evidence.mjs';

const date = '2026-11-15';
const beforeEvening = new Date(2026,10,15,22,59).toISOString();
const requestKind = 'review-compaction-request';
const setup = (t, options={}) => fixture(t,{policy:true,economy:false,now:beforeEvening,...options});
const raw = (f, root=f.repo) => createLifeStore(companionRecordPaths(root).lifeDirectory,f.life.timeZone);
const reviews = agent => agent.inbox.nextStep.filter(row=>row.source?.purpose==='review');
const sent = f => f.sent.filter(row=>row.source?.purpose==='review');
const diary = (f, day=date, root=f.repo) => join(companionRecordPaths(root).diaryDir,`${day}.md`);

async function queuedReview(f) {
  assert.ok(await f.host.records.forWorkspace('world').awaitWriteReady());
  const home = await f.home();
  await until(()=>reviews(home)[0],'回顾到达原生 home');
  return {home,message:reviews(home)[0]};
}

async function startReview(f,t,{time='23:00',compactAfterReview=false}={}) {
  assert.ok(await f.host.records.forWorkspace('world').awaitWriteReady());
  await f.enable();
  const home = await f.home();
  const greeting = () => home.inbox.nextStep.find(message => message.source?.purpose === 'first');
  await until(greeting, '新家的第一句话到达原生 home');
  await ownerPlan(f,[],home.id,greeting());
  const {preferences} = await f.life.snapshot('world');
  await f.life.settings('world',preferences,{...preferences,review:time,compactAfterReview});
  t.mock.timers.tick(61_000);
  await f.restart();
  const review = await queuedReview(f);
  assert.equal(review.message.source.reviewDay,date);
  return review;
}

async function writeDiary(f, review, content) {
  const turn = await f.begin(review.home.id,review.message);
  const date = review.message.source.reviewDay;
  const result = await f.tool(turn,'pet_diary_write',{day:date,text:content});
  assert.match(result,/已保存/);
  assert.equal((await f.host.records.forWorkspace('world').read({record:'diary',key:date})).text,content);
  assert.equal(readFileSync(diary(f,date),'utf8'),content);
  return turn;
}

test('回顾日记写好后轮次中断，重启只结清原日期',async t=>{
  const f=await setup(t), review=await startReview(f,t);
  await writeDiary(f,review,'Diary with a native write receipt.');
  assert.ok(await f.service('sessions').flush(review.home.session));
  assert.equal(raw(f).read().reviewWake?.messageId,review.message.id);

  await f.restart();
  await until(()=>raw(f).read().reviewWake===undefined,'启动结清已写日记');
  assert.deepEqual(raw(f).read().pendingReviews,[]);
  assert.equal(readFileSync(diary(f),'utf8'),'Diary with a native write receipt.');
  assert.equal(raw(f).wakes().filter(row=>row.source==='review').length,1);
  assert.deepEqual(sent(f).map(row=>row.id),[review.message.id]);
});

test('TS-23 回顾入库后缺导出和工具回执，重启只补导出并结清原消息',async t=>{
  const f=await setup(t,{memory:true}), review=await startReview(f,t), day=review.message.source.reviewDay;
  const active=await f.begin(review.home.id,review.message);
  const records=f.host.records.forWorkspace('world');
  const key={record:'diary',key:day}, bytes=Buffer.from('入库之后没有接到回执。');
  const requestId=diaryRequestPrefix(f.host.workspace.storageId(),review.home.id,active.turn)+'"lost-receipt"]';
  const saved=await records.writeBank({...key,bytes,requestId,openDays:[day],source:'review'},false);
  assert.equal(saved.status,'written');
  assert.equal(existsSync(diary(f,day)),false);
  assert.ok(await f.service('sessions').flush(review.home.session));
  assert.equal(raw(f).read().reviewWake?.messageId,review.message.id);
  records.reconcile=async()=>{};
  await f.coldRestart();
  await until(()=>raw(f).read().reviewWake===undefined,'记录索引就绪后结清原回顾',1200);
  const reopened=f.host.records.forWorkspace('world');
  assert.deepEqual(readFileSync(diary(f,day)),bytes);
  assert.equal((await reopened.read(key)).version,'1');
  assert.deepEqual(raw(f).read().pendingReviews,[]);
  assert.deepEqual(sent(f).map(message=>message.id),[review.message.id]);
});

test('原生回顾输入未刷盘，重启保护已落盘日记且最多补投一次',async t=>{
  const f=await setup(t), review=await startReview(f,t);
  f.flushAllowed=false;
  await writeDiary(f,review,'Disk was ahead of the native log.');
  assert.ok(!JSON.parse(readFileSync(f.logFile(review.home.id),'utf8')).some(row=>row.data?.id===review.message.id));

  // The fixture closes plugins gracefully. Keep only the last durable host
  // log through that close to reproduce power loss before the native flush.
  f.service('sessions').flush=async()=>true;
  await f.restart(()=>{f.flushAllowed=true;});
  await f.life.control('world',true);
  assert.ok(raw(f).read().pendingReviews.some(row=>row.day===date));
  assert.deepEqual(sent(f).map(row=>row.id),[review.message.id]);

  t.mock.timers.tick(86_400_000);
  await f.restart();
  const retry=await queuedReview(f);
  assert.equal(retry.home.id,review.home.id);
  assert.equal(retry.message.source.reviewDay,date);
  assert.notEqual(retry.message.id,review.message.id);
  const turn=await f.begin(retry.home.id,retry.message);
  assert.match(await f.tool(turn,'pet_diary_write',{day:date,text:'Must never replace the first diary.'}), /已经合上/);
  await f.end(turn);
  await f.restart();
  await f.life.control('world',true);
  assert.equal(readFileSync(diary(f),'utf8'),'Disk was ahead of the native log.');
  assert.ok(!raw(f).read().pendingReviews.some(row=>row.day===date));
  assert.deepEqual(sent(f).filter(row=>row.source.reviewDay===date).map(row=>row.id),[review.message.id,retry.message.id]);
});

test('凌晨回顾重启后只认前一天，启动补待办不会新增当天日期',async t=>{
  const f=await setup(t,{now:new Date(2026,10,16,0,4).toISOString()});
  const review=await startReview(f,t,{time:'00:05'});
  await f.end(await writeDiary(f,review,'Diary for the previous day.'));
  assert.ok(await f.service('sessions').flush(review.home.session));
  assert.deepEqual(raw(f).read().pendingReviews,[]);
  const [wake]=raw(f).wakes().filter(row=>row.source==='review');
  assert.equal(formatLocalTime(new Date(wake.scheduledAt),f.life.timeZone).slice(0,16),'2026-11-16T00:05');

  await f.restart();
  await f.life.control('world',true);
  assert.deepEqual((await f.life.snapshot('world')).life.pendingReviews,[], '凌晨回顾不能凭空留下当天待办');
  assert.equal(readFileSync(diary(f),'utf8'),'Diary for the previous day.');
  assert.equal(existsSync(diary(f,'2026-11-16')),false);
  assert.equal(sent(f).length,1);
});

test('换绑再换回后原回顾日期只在原工作区的 home 续做',async t=>{
  const f=await setup(t), review=await startReview(f,t);
  await f.end(await f.begin(review.home.id,review.message),'aborted');
  assert.ok(raw(f).read().pendingReviews.some(row=>row.day===date));
  const other=join(f.root,'workspace-b');
  mkdirSync(other);
  const otherWorkspace=await f.registry.create(other);
  const op=label=>f.host.operator.request(`C6-4-${label}`);
  const before=value(await f.host.services.preferences.read(op('read'),{}));
  const bound=value(await f.host.services.preferences.save(op('bind'),{expectedRevision:before.revision,
    workspace:{id:otherWorkspace.id,path:other,title:'Workspace B'},conversation:before.conversation}));
  value(await f.host.services.workspace.initialize(op('init'),{expectedPreferencesRevision:bound.revision}));
  const otherHome=await f.home();
  assert.notEqual(otherHome.id,review.home.id);
  assert.equal(otherHome.session.header.cwd,other);
  assert.equal(f.host.native.acceptsInput(otherHome.id,review.message),false);
  assert.equal(raw(f,other).read().pendingReviews?.some(row=>row.day===date) ?? false,false);

  await f.bind(f.repo);
  assert.equal((await f.home()).id,review.home.id);
  t.mock.timers.tick(86_400_000);
  await f.restart();
  const retry=await queuedReview(f);
  assert.equal(retry.home.id,review.home.id);
  assert.equal(retry.message.source.reviewDay,date);
  await f.end(await writeDiary(f,retry,'Diary completed back in workspace A.'));
  assert.equal(readFileSync(diary(f),'utf8'),'Diary completed back in workspace A.');
  assert.equal(existsSync(diary(f,date,other)),false);
  assert.equal(raw(f,other).wakes().some(row=>row.source==='review'),false);
});

async function nativeCompaction(f,agent,compactionId) {
  const shadowedSeqs=[], shadowedRange={start:0,end:0};
  const start=agent.session.append('compaction/start',{compactionId});
  const summary=[{type:'text',text:'Synthetic compacted review context.'}];
  const event=agent.session.append('compaction/summary',{compactionId,summary,shadowedSeqs,shadowedRange});
  const replace=agent.session.append('user/message',{source:{kind:'compact-checkpoint',compactionId},content:summary});
  Object.assign(replace,{surfaceOp:{op:'replace',startSeq:0,endSeq:0},sourceEventSeqs:[start.seq,event.seq]});
  agent.session.append('compaction/end',{compactionId});
  assert.ok(await f.service('sessions').flush(agent.session));
  return {summarySeq:event.seq,summary};
}

test('回顾后的整理请求重启只结清一次，并认可已完成的原生替换',async t=>{
  for (const alreadyCommitted of [false,true]) await t.test(alreadyCommitted?'宿主已压缩':'重启后续做',async sub=>{
    let f, attempts=0;
    f=await setup(sub,{memory:true,intervals:true,async compactNow(agent){
      attempts++;
      return nativeCompaction(f,agent,'candidate-'+attempts);
    }});
    const config=f.host.workspace.companionConfiguration();
    value(await f.host.services.workspace.saveCompanion(f.host.operator.request('C6-5-hold'),{
      workspaceId:'world',expectedSettings:config,
      settings:{...config,memorySummaryTurns:null,memorySummaryIdleMinutes:null,memorySummaryMinimumMinutes:0},
    }));
    const review=await startReview(f,sub,{compactAfterReview:true}), id=review.home.id;
    await prepareMemory(f,id);
    await f.end(await writeDiary(f,review,'This review requests an early compaction.'));
    const request=()=>f.host.workspace.runtime.store.get(requestKind,id);
    const original=request();
    assert.equal(original?.afterSeq,review.home.session.seq-1);
    assert.equal(original?.sessionId,id);
    assert.equal(original?.day,date);
    if (alreadyCommitted) await nativeCompaction(f,review.home,'before-restart');
    else assert.ok(await f.service('sessions').flush(review.home.session));

    await f.restart();
    await f.life.control('world',true);
    const home=await f.home();
    assert.equal(home.id,id);
    await until(()=>f.host.native.companionPorts.get('isRunningLifeHome')?.(id),'原 home 的生活线已启动');
    assert.deepEqual(request(),alreadyCommitted?undefined:original);
    const prepare = alreadyCommitted ? undefined : sub.mock.method(f.service('petMemory'),'prepare');
    sub.mock.timers.tick(1000);
    if (prepare) {
      // 扫描会启动真实的 Python 子进程，先等本次 Memory 准备完成。
      const preparation = prepare.mock.calls[0]?.result;
      assert.ok(preparation,'空闲 home 的整理扫描应启动 Memory 准备');
      await preparation;
    }
    await until(()=>!request(),'Memory 结清原 home 的回顾整理请求');
    await f.restart();
    sub.mock.timers.tick(2000);
    assert.equal(request(),undefined);
    assert.equal(attempts,alreadyCommitted?0:1);
    const log=JSON.parse(readFileSync(f.logFile(id),'utf8'));
    const tx=alreadyCommitted?'before-restart':'candidate-1';
    assert.deepEqual(log.filter(row=>row.seq>original.afterSeq&&row.surfaceOp?.op==='replace')
      .map(row=>row.data.source.compactionId),[tx]);
    assert.deepEqual(log.filter(row=>row.seq>original.afterSeq&&row.type==='compaction/end').map(row=>row.data.compactionId),[tx]);
  });
});

test('同日回顾重投沿用第一次的自述路径和内容',async t=>{
  const f=await setup(t);
  const {selfFile,directory}=companionRecordPaths(f.repo);
  const snapshot=join(directory,'self.history',`${date}.md`);
  writeFileSync(selfFile,'Original self before the first review.');
  const review=await startReview(f,t);
  assert.ok(review.message.content[0].text.includes(snapshot));
  await f.end(await f.begin(review.home.id,review.message));
  assert.ok(raw(f).read().pendingReviews[0].retryAt);
  writeFileSync(selfFile,'Self changed before retry.');
  t.mock.timers.tick(60_000);
  await f.restart();
  const retry=await queuedReview(f);
  assert.equal(retry.message.source.reviewDay,date);
  assert.ok(retry.message.content[0].text.includes(snapshot));
  await f.end(await writeDiary(f,retry,'Same day after retry.'));
  assert.equal(sent(f).length,2);
  assert.equal(readFileSync(snapshot,'utf8'),'Original self before the first review.');
});

test('回顾整理请求写入失败后仍结清日记并按时响铃',async t=>{
  const f=await setup(t,{memory:true});
  const review=await startReview(f,t,{compactAfterReview:true});
  const turn=await writeDiary(f,review,'The diary is independent of the compaction request.');
  const store=f.host.workspace.runtime.store;
  const failure=new Error('Synthetic compaction request write failure');
  const put=store.put.bind(store);
  t.mock.method(store,'put',(kind,...args)=>{
    if(kind===requestKind) throw failure;
    return put(kind,...args);
  });
  raw(f).update(state=>{
    state.alarm={at:new Date(Date.now()+100).toISOString(),setAt:new Date().toISOString(),note:'Existing plan',source:'plan'};
  });

  await f.end(turn);
  assert.equal(raw(f).read().reviewWake,undefined);
  assert.deepEqual(raw(f).read().pendingReviews,[]);
  assert.equal(readFileSync(diary(f),'utf8'),'The diary is independent of the compaction request.');
  assert.equal(store.get(requestKind,review.home.id),undefined);
  assert.equal(f.host.native.memory.lastError,failure.message);
  assert.ok(f.warnings.some(row=>row.includes(failure)));
  t.mock.timers.tick(99);
  assert.ok(!f.sent.some(message=>message.content[0].text.includes('Existing plan')));
  t.mock.timers.tick(1);
  await until(()=>f.sent.some(message=>message.content[0].text.includes('Existing plan')),'整理请求失败后 Life 闹钟仍能触发');
});

test('TS-27 回顾提交后丢失 Bank 回执，在原消息内核对并结清', async t => {
  for (const loseRead of [false,true]) await t.test(loseRead ? '首次重读也失败' : '重读成功', async t => {
    const f = await setup(t,{memory:true}), review = await startReview(f,t);
    const active = await f.begin(review.home.id,review.message), day = review.message.source.reviewDay;
    const records = f.host.records.forWorkspace('world'), bank = records.bank;
    const content = '合成日记已经入库。';
    let committed = false;
    records.bank = async (op,args,validate) => {
      const result = await bank(op,args,validate);
      if (op === 'record_write' && !committed) {
        assert.equal(result.status,'written');
        committed = true;
        throw Error('synthetic lost write response');
      }
      if (committed && loseRead && op === 'record_read' && args.record === 'diary')
        throw Error('synthetic lost read response');
      return result;
    };
    try {
      assert.equal(await f.tool(active,'pet_diary_write',{day,text:content}),
        '这次写入结果未知，先读一下当前版本再决定。');
      assert.ok(committed);
      if (loseRead) {
        assert.equal(records.diaryStatus(day),null);
        assert.match(await f.tool(active,'pet_diary_write',{day,text:'不会覆盖已入库的内容'}),/已经有日记/);
      }
    } finally {
      records.bank = bank;
    }
    await f.end(active);
    assert.equal(raw(f).read().reviewWake,undefined);
    assert.deepEqual(raw(f).read().pendingReviews,[]);
    assert.deepEqual(sent(f).map(row => row.id),[review.message.id]);
    assert.equal((await records.read({record:'diary',key:day})).text,content);
  });
});
