import {companionRecordPaths} from '../../dist/src/core/record-paths.js';
import {companionPresets} from '../../dist/src/core/companion-presets.js';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createLifeStore} from '../../dist/src/world/life/lifeStore.js';
import {formatLocalTime} from '#dsh-world/timeContext';
import {readCompanionWriting} from '../../dist/src/memory/records/companion-writing.js';
import {call, say} from '../checks/lib/native-conversation-scenarios.mjs';

export async function checkLifeReview({ctx, host, workspace, root, life, until, setProgram}) {
  const {id: workspaceId} = workspace;
  const shop = 'The lighthouse has a cherry-red door.';
  const privateText = 'Unenrolled chat about a melon.';
  const self = 'I draw lighthouses in my notebook.';
  const initialSelf = 'Before the review, I sketched the harbor.';
  const day = formatLocalTime(new Date(), life.timeZone).slice(0,10);
  const {lifeDirectory,directory}=companionRecordPaths(root);
  const scope = () => ({id: workspaceId, directory, sessionIds: workspace.sessionIds, isHome: id => life.isHome(id), timeZone: life.timeZone});
  const textOf = options => options.messages.flatMap(m => m.content.filter(b => b.type==='text').map(b => b.text)).join('\n');
  async function talk(input, {sessionId: existing, agentPreset = companionPresets.face.id} = {}) {
    const sessionId = existing ?? (await ctx.sessionController.create({workspaceId, agentPreset})).sessionId;
    const {agent} = await ctx.sessionController.resolveAgent(sessionId);
    const id = randomUUID();
    agent.followup({id, role:'user', source:{kind:'user'}, content:[{type:'text', text:input}]});
    await agent.whenIdle();
    const last = agent.session.snapshotEvents().filter(e => e.type === 'turn/end').at(-1);
    assert.equal(last?.data.reason.kind, 'completed', JSON.stringify(last?.data));
    return sessionId;
  }
  let remembered = false;
  setProgram(async function*() {
    if (!remembered) { remembered = true; yield* call('pet_memory_remember', {content: shop, evidence_quotes:[shop]}); }
    else yield* say('I noted the lighthouse.');
  });
  await talk(shop);
  setProgram(async function*() { yield* say('Fixture response.'); });
  host.native.setMemoryEnabledForNewSessions(false);
  await talk(privateText, {agentPreset: 'standard'});
  host.native.setMemoryEnabledForNewSessions(true);
  const settings=await life.snapshot(workspaceId);
  if(!settings.preferences.review)await life.settings(workspaceId,settings.preferences,{...settings.preferences,review:'23:00'});
  await life.control(workspaceId, true);
  const homeId = (await life.snapshot(workspaceId)).life.homeSessionId;
  await until(() => ctx.agents.get(homeId)?.status === 'idle' && ctx.agents.get(homeId).session.snapshotEvents().some(e=>e.type==='turn/end'), 'review home ready');
  await life.control(workspaceId, false);
  // Use the original pending job and original delivery, selecting the local
  // day containing this fixture's chats without waiting for the evening.
  const store = createLifeStore(lifeDirectory, life.timeZone), state = store.read();
  delete state.greeting;
  state.review.day = day;
  state.alarm = {at: new Date(Date.now()+3*86400000).toISOString(), note:'fixture', source:'plan', setAt:new Date().toISOString()};
  store.write(state);
  const records=host.records.forWorkspace(workspaceId), selfKey={record:'self',key:'self'};
  const initial = await records.write({...selfKey,bytes:Buffer.from(initialSelf),source:'console',requestId:'native-review-self',
    expected:(await records.read(selfKey))?.version ?? '0'});
  assert.equal(initial.status,'written');
  assert.equal(initial.exported,true);
  let step = 0, reviewPage;
  setProgram(async function*(options) {
    if (step++ === 0) {
      assert.ok(textOf(options).includes('先用 pet_memory_browse 读 '+day), '回顾从当前可核对的原话开始');
      yield* call('pet_memory_browse', {day});
      return;
    }
    const last = options.messages.filter(m=>m.role==='tool').at(-1);
    if(step===6) {
      assert.ok(last?.isError, 'Review cannot write outside its original file scope');
      yield* say('Review complete.');
      return;
    }
    assert.ok(last && !last.isError, JSON.stringify(last));
    if (step===2) {
      reviewPage = last.content.filter(b=>b.type==='text').map(b=>b.text).join('').split('\n');
      assert.ok(reviewPage.some(row=>row.endsWith('主人：'+shop)));
      assert.ok(!reviewPage.some(row=>row.includes(privateText) || row.includes('主人：【我的时间】')));
      const version=textOf(options).match(/<我是谁\.md version="([^"]+)">/)?.[1];
      assert.equal(version,initial.entry.version);
      yield* call('pet_self_write', {expected_version:version, text:self});
    } else if (step===3) {
      assert.match(JSON.stringify(last),/已保存/);
      yield* call('pet_diary_write', {day, text:'Today I noticed the lighthouse.'});
    } else if(step===4) {
      assert.match(JSON.stringify(last),/已保存/);
      yield* call('read', {file_path:join(directory,'self.md')});
    } else if(step===5) {
      assert.ok(JSON.stringify(last).includes(self), 'Native review can read its own writing');
      yield* call('write', {file_path:join(root,'outside-review-scope.md'),content:'Must be denied.'});
    } else yield* say('Review complete.');
  });
  await life.control(workspaceId, true);
  await life.runtime.deliver();
  await until(() => step>=6 && ctx.agents.get(homeId)?.status==='idle', 'native review with dialogue and writing');
  assert.ok(reviewPage?.some(line => line.startsWith('#')));
  assert.equal(existsSync(join(root,'outside-review-scope.md')),false);
  assert.equal(readFileSync(join(directory,'self.md'),'utf8').trim(), self);
  assert.ok(await readCompanionWriting(host,scope(),'diary/'+day+'.md'));
  assert.equal((await readCompanionWriting(host,scope(),'self.md'))?.trim(), self);
  const snapshotName = 'self.history/'+day+'.md', snapshot = join(directory,snapshotName);
  assert.equal((await readCompanionWriting(host,scope(),snapshotName))?.trim(), initialSelf);
  let replayed=false;
  setProgram(async function*(options) {
    assert.ok(textOf(options).includes(snapshot), 'Retried review references the same snapshot path');
    replayed=true;
    yield* say('The original diary is already on file.');
  });
  store.update(state=>{state.pendingReviews=[{day,at:new Date().toISOString(),retryAt:new Date().toISOString(),attempts:1}];});
  await life.runtime.deliver();
  await until(() => replayed && ctx.agents.get(homeId)?.status==='idle', 'native retry of the same review');
  assert.equal((await readCompanionWriting(host,scope(),snapshotName))?.trim(), initialSelf);
  // A direct owner request in the native home is distinct from an autonomous
  // review. Exercise both Core's ordinary permissions and World's diary guard.
  const priorDay=formatLocalTime(new Date(Date.now()-86400000),life.timeZone).slice(0,10);
  const backfillFile=join(directory,'diary',priorDay+'.md');
  assert.equal(existsSync(backfillFile),false);
  store.update(state=>{state.pendingReviews=[{day:priorDay,at:new Date(Date.now()-86400000).toISOString(),attempts:0}];});
  let backfillStep=0;
  setProgram(async function*(options) {
    const last=options.messages.filter(message=>message.role==='tool').at(-1);
    if(backfillStep++===0)yield* call('pet_diary_write',{day:priorDay,text:'Backfilled on '+day+'. I noticed the red lighthouse yesterday.'});
    else if(backfillStep===2) {
      assert.match(JSON.stringify(last),/已保存/);
      yield* call('pet_diary_write',{day:priorDay,text:'Must not replace the historical record.'});
    } else {
      assert.match(JSON.stringify(last),/已经合上/,'An existing historical diary remains protected');
      yield* say('The missing diary was backfilled; its original contents remain.');
    }
  });
  await talk('Please backfill the missing diary for '+priorDay+'.', {sessionId: homeId});
  assert.equal(backfillStep,3);
  assert.match(readFileSync(backfillFile,'utf8'),/I noticed the red lighthouse yesterday/);
  assert.ok(!store.read().pendingReviews?.some(item=>item.day===priorDay),'Owner backfill acknowledges its original pending date');
  setProgram(async function*(options) {
    assert.match(textOf(options),new RegExp('<我是谁\\.md version="[^"]+">\\n' + self.replaceAll('.','\\.')));
    yield* say('I have my notebook.');
  });
  const other = await talk('Which hobby is part of your self-description?');
  await talk('Continue our conversation.', {sessionId: other});
  assert.equal(ctx.agents.get(other).session.surface.nodes.filter(seq=>{const e=ctx.agents.get(other).session.eventAt(seq);return e.type==='user/message' && e.data.source.kind==='chatpet-recall';}).length, 1, 'Warm continuation reuses the original recall block');
  const rows = await host.native.memory.connection.call('recall', {query:'lighthouse', limit:16});
  const fact = rows.records.find(r=>r.memory.content===shop && !r.memory.metadata?.pet_context);
  assert.ok(fact, 'Native remember produced a fact with evidence');
  const revision = 'The lighthouse now has a blue door.';
  setProgram(async function*() {yield* say('I heard the correction.');});
  const correction = await talk(revision);
  const inputId = host.workspace.runtime.store.get('native-session-sources',correction)
    .find(id => host.workspace.runtime.store.get('source',id)?.text===revision);
  const corrected = await host.native.memory.connection.call('correct', {memory_id:fact.memory.id, expected_version:fact.memory.version,
    content: revision, sources:[{id:inputId,revision:'1'}], evidence_quotes:[revision]});
  const detail = await host.native.memory.connection.call('read', {memory_id:fact.memory.id});
  assert.equal(detail.memory.content, revision);
  assert.deepEqual(detail.evidence_quotes.map(quote => quote.text), [revision]);
  const revised = await host.native.memory.dialogueForDay(workspaceId, workspace.sessionIds, {day,timeZone:life.timeZone});
  assert.ok(revised.items.some(row=>row.text===shop) && revised.items.some(row=>row.text===revision), '纠正记忆保留两句独立原话');
  assert.equal((await readCompanionWriting(host,scope(),'self.md'))?.trim(),self);
  assert.equal((await readCompanionWriting(host,scope(),'diary/'+day+'.md'))?.trim(),'Today I noticed the lighthouse.');
  assert.equal((await readCompanionWriting(host,scope(),snapshotName))?.trim(),initialSelf);
  const exports = [join(directory,'self.md'),join(directory,'diary',day+'.md'),snapshot];
  const beforeWithdrawal = exports.map(file=>readFileSync(file));
  await host.native.memory.connection.call('withdraw', {memory_id:fact.memory.id, expected_version:corrected.version});
  assert.deepEqual(exports.map(file=>readFileSync(file)),beforeWithdrawal);
  const withdrawn = await host.native.memory.dialogueForDay(workspaceId,workspace.sessionIds,{day,timeZone:life.timeZone});
  assert.ok(withdrawn.items.some(row=>row.text===shop) && withdrawn.items.some(row=>row.text===revision), '撤回单条记忆后两句独立原话仍能读取');
  await assert.rejects(host.native.memory.connection.call('read', {memory_id:fact.memory.id}), {status:409});
  setProgram(async function*(options) {
    assert.ok(textOf(options).includes(self), 'Bank withdrawal preserves independent original self-description');
    yield* say('I can continue.');
  });
  await talk('Hello again.', {sessionId: other});
  await talk('Hello from a fresh chat.');
  assert.equal(existsSync(join(directory,'conversations',day+'.jsonl')),false);
  await life.control(workspaceId, false);
  console.log(JSON.stringify({ok:true, review:'native', dialogueLines:reviewPage.filter(line=>line.startsWith('#')).length, privateExcluded:true,
    ordinarySelf:true, nativeReadWrite:true, ownerBackfill:true, historicalOverwriteDenied:true, outsideScopeDenied:true, withdrawalPreservedOriginalWriting:true, paidCalls:0}));
}
