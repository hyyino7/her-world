import test from 'node:test';
import assert from 'node:assert/strict';
import {createSession} from '../../dist/tests/support/session.js';
import {SessionId} from '@deepseek-ai/dsh-session';
import {WorldRecall} from '../../dist/src/core/native/recall.js';
import {createUserMessage} from '@deepseek-ai/dsh-llm';
import {appendUsage, usageDay} from '../../dist/src/core/usage/ledger.js';
import {compactionFixture} from '../../dist/tests/behavior-list/compaction-fixture.js';
import {fixture, ownerPlan, until} from './fixture.mjs';
import {prepareMemory} from './policy-evidence.mjs';

const owner = text => createUserMessage({source:{kind:'user'},content:[{type:'text',text}]});
const opening = messages => messages.filter(message => message.source.form === 'opening');
const hint = messages => messages.filter(message => message.source.kind === 'chatpet-hint');
const text = message => message?.content[0].text ?? '';
const dayMs = 86_400_000;

for (const [id, day, tokens] of [['MA-A1','2026-11-15',100], ['MA-A2','2026-11-15',1], ['MA-A3',undefined,100]]) {
  test(id + ' 回顾整理使用原生压缩并结清一次', async t => {
    const {session, store, completeTurn, requestReview, modelCalls, batch, tick} = await compactionFixture(t, true, tokens);
    for (let turn = 1; turn <= 5; turn++) completeTurn(turn);
    requestReview(session.id, day);
    await tick();
    const summaries = session.snapshotEvents().filter(event => event.type === 'compaction/summary');
    assert.deepEqual(summaries.flatMap(event => event.data.summary), id === 'MA-A2' ? [] : [{type:'text',text:
      day ? day + ' 的回顾已经做完，之前的生活经过不再留在这里，那天的事和感受已经写进日记，想回看时可以用翻看工具找。'
        : '我记得合成记录。'}]);
    assert.equal(modelCalls(), day ? 0 : 1);
    assert.equal(store.get('review-compaction-request', session.id), undefined);
    if (day) assert.equal(batch().lastSummary?.reason, 'review_reset');
    await tick(2000);
    assert.equal(session.snapshotEvents().filter(event => event.type === 'compaction/start').length, 1);
  });
}

test('MA-B1 开场附最近自写记忆和原话，第二轮只追加提醒', async t => {
  const f = await fixture(t, {memory:true, life:false, economy:false});
  const seed = await f.begin('owner-b', owner('合成旧原话，我明天去见同事。'));
  await prepareMemory(f, 'owner-b');
  const saved = await f.tool(seed, 'pet_memory_remember', {kind:'事实', subject:'主人', mode:'本人说',
    content:'主人明天去见同事。', evidence_quotes:['我明天去见同事。']});
  assert.ok(saved.memoryId, JSON.stringify(saved));
  const directory = '我和主人提到的工作伙伴';
  const card = await f.tool(seed, 'pet_memory_remember', {kind:'人物', subject:'同事',
    content:directory, evidence_quotes:['我明天去见同事。']});
  assert.ok(card.memoryId, JSON.stringify(card));
  const takeover = owner('合成补充，我还要带纸灯。');
  await f.emit('agent/inbox/inserted', {agent:seed.agent, message:takeover});
  await f.step(seed, [takeover]);
  await f.end(seed, 'completed', '合成旧回复');
  const one = await f.service('petMemory').connection.call('opening', {notes:1, turns:1});
  assert.equal(one.people.length, 1);
  assert.deepEqual(Object.keys(one.people[0]).sort(), ['dependencies','directory','name']);
  assert.equal(one.people[0].name, '同事');
  assert.equal(one.people[0].directory, directory);
  assert.deepEqual(one.dialogue.map(row => row.text), ['合成旧原话，我明天去见同事。', '合成补充，我还要带纸灯。', '合成旧回复']);
  const id = await f.create('opening-face');
  const first = await f.begin(id, owner('合成新问题'));
  const [block] = opening(first.injections);
  assert.deepEqual(text(block).split('\n').slice(1, 3), ['人物：', `- 同事：${directory}`]);
  assert.ok(!text(block).includes(card.memoryId));
  assert.equal(await f.tool(first, 'pet_memory_people', {name:'同事'}), `同事｜目录：${directory}｜id=${card.memoryId} version=${card.revision}`);
  assert.match(text(block), /我最近记下的：[\s\S]+主人明天去见同事。/);
  assert.match(text(block), /主人（当面）：合成旧原话，我明天去见同事。/);
  assert.match(text(block), /Fixture（当面）：合成旧回复/);
  assert.doesNotMatch(text(block), /合成新问题/);
  assert.equal(hint(first.injections).length, 1);
  await f.end(first);
  const second = await f.begin(id, owner('合成下一问'));
  assert.equal(opening(second.injections).length, 0);
  assert.equal(hint(second.injections).length, 1);
  assert.ok(f.agent(id).session.snapshotEvents().some(event => event.data?.id === block.id));
  await f.end(second);
});

test('MA-B2 伙伴会话压缩结束后追加开场，区间外的旧块仍可见', async t => {
  const f = await fixture(t, {life:false, economy:false});
  const id = 'owner-b', first = await f.begin(id);
  const [before] = opening(first.injections);
  await f.end(first);
  const session = f.agent(id).session;
  await f.emit('session/event', session, session.append('compaction/end', {compactionId:'synthetic'}));
  const after = await f.begin(id);
  assert.equal(opening(after.injections).length, 1);
  assert.notEqual(opening(after.injections)[0].id, before.id);
  assert.ok(session.surface.nodes.some(seq => session.eventAt(seq).data?.id === before.id));
  await f.end(after);
});

test('MA-B5 撤回 Bank 原话后冷读开场只遮住依赖失效的块', async t => {
  const f = await fixture(t, {memory:true, life:false, economy:false});
  const original = '合成撤回开场原话 CZ122';
  await f.end(await f.begin('owner-b', owner(original)));
  const other = await f.begin(await f.create('withdrawal-opening'));
  const [before] = opening(other.injections);
  assert.match(text(before), /CZ122/);
  await f.end(other);
  const bank = f.service('petMemory').connection;
  const {records} = await bank.call('recall', {query:'CZ122'});
  const observation = records.find(row => row.conversation?.some(line => line.text === original));
  assert.ok(observation?.memory.id);
  const removal = await f.begin('owner-b', owner('请撤回那句合成原话。'));
  await f.tool(removal, 'pet_memory_forget', {memory_id:observation.memory.id, expected_version:observation.memory.version});
  await f.end(removal);
  await f.restart();
  await prepareMemory(f, 'owner-b');
  const session = createSession('persisted-opening');
  const append = message => session.append('user/message', message, {surfaceOp:'append'}).seq;
  const stale = append(before);
  const recall = new WorldRecall();
  const surviving = append(recall.prepare(session, before.source.bank, '【开场】', {sources:[],memories:[]}));
  session.append('turn/start', {turn:1});
  session.append('step/start', {turn:1,step:1});
  const memory = f.service('petMemory');
  await recall.request(session, 1, 1, before.source.bank,
    items => memory.connection.validateEach(items, before.source.bank), () => true);
  assert.ok(session.snapshotEvents().find(row => row.sourceEventSeqs?.includes(stale)));
  assert.ok(!session.surface.nodes.includes(stale));
  assert.ok(session.surface.nodes.includes(surviving));
});

async function recordedOpening(t) {
  const f = await fixture(t, {life:false, economy:false});
  const id = 'owner-b', then = Date.now();
  const first = await f.begin(id, owner('合成上次原话'));
  assert.equal(opening(first.injections).length, 1);
  await f.end(first);
  await f.service('sessions').flush(f.agent(id).session);
  appendUsage(f.repo, {started_at:then, ended_at:then, day:usageDay(then), session_id:id,
    entry:'dsh',preset:'companion',purpose:null,provider:'fixture',model:'fixture',requested_effort:null,outcome:'stop',
    input_miss:null,output:null,cache_read:null,cache_write:null,reasoning:null});
  return {f, id};
}

test('MA-B3 上次模型请求超过一天才刷新开场', async t => {
  const {f, id} = await recordedOpening(t);
  t.mock.timers.tick(dayMs);
  const second = await f.begin(id, owner('合成暂未久别的输入'));
  assert.equal(opening(second.injections).length, 0);
  await f.end(second);
  t.mock.timers.tick(1);
  const third = await f.begin(id, owner('合成本次输入'));
  assert.equal(opening(third.injections).length, 1);
  await f.end(third);
});

test('MA-B4 重启后续聊复用仍可见的开场', async t => {
  const {f, id} = await recordedOpening(t);
  await f.restart();
  const session = f.agent(id).session;
  assert.ok(session.snapshotEvents().some(event => event.data?.source?.form === 'opening'));
  const second = await f.begin(id, owner('合成重启后输入'));
  assert.equal(opening(second.injections).length, 0);
  await f.end(second);
});

test('MA-B7 久别取本次输入之前的主人原话', async t => {
  const {f, id} = await recordedOpening(t);
  t.mock.timers.tick(dayMs * 2);
  const next = await f.begin(id, owner('合成本次输入'));
  assert.match(text(opening(next.injections)[0]), /上次和主人说话是2 天前。/);
  await f.end(next);
});

test('MA-B6 别处原话只报条数和说话人，按场合翻过后清零', async t => {
  const f = await fixture(t, {memory:true, life:false, economy:false});
  const left = 'owner-b', right = await f.create('activity-face');
  const section = active => active.contexts.find(row => row.name === 'chatpet.other-activity')?.text ?? '';
  const first = await f.begin(left);
  assert.equal(section(first), '');
  await f.end(first);
  t.mock.timers.tick(1000);
  await f.end(await f.begin(right, owner('合成的别处原话')), 'completed', '合成的别处回复');
  const second = await f.begin(left);
  assert.match(section(second), /当面 有 2 条我在这边没看到，最后是Fixture（刚刚）/);
  assert.doesNotMatch(section(second), /合成的别处/);
  assert.match(await f.tool(second, 'pet_memory_browse', {what:'原话', occasion:'当面'}), /合成的别处原话/);
  await f.step(second);
  assert.equal(section(second), '');
  t.mock.timers.tick(1000);
  await f.end(await f.begin(right, owner('翻过之后的合成原话')), 'completed', '翻过之后的合成回复');
  await f.step(second);
  assert.match(section(second), /当面 有 2 条我在这边没看到/);
  await f.end(second);
});

test('MA-B9 动静和上次主人发言只逐条读取会话末尾', async t => {
  const f = await fixture(t, {life:false, economy:false});
  const native = f.host.native, reader = 'owner-b', other = await f.create('bounded-dialogue');
  const scope = native.nativeScopeFor(reader);
  assert.ok(scope);
  const store = f.host.workspace.runtime.store, now = Date.now();
  const ids = [];
  const put = (id, at, origin = 'owner_statement', locator = `dsh:${other}:${id}`) => {
    ids.push(id);
    store.put('source', id, {sourceId:id, origin, actorId:'fixture', recordedAt:new Date(at).toISOString(),
      occasion:'当面', locator, rootSourceIds:[], text:id});
  };
  store.transaction(() => {
    for (let i = 0; i < 1000; i++) put(`old-${i}`, now - 2000 + i);
    store.put('native-session-sources', other, ids);
  });
  const reads = [], get = store.get.bind(store);
  t.mock.method(store, 'get', (kind, id) => {
    if (kind === 'source') reads.push(id);
    return get(kind, id);
  });
  assert.equal(native.activityContext(reader, scope, 'UTC'), '');
  assert.deepEqual(reads.splice(0), ['old-999']);

  put('recent-owner', now);
  put('recent-reply', now, 'model_interpretation');
  put('late-attached-fact', now - 5000, 'virtual_action', 'companion-fact:body:fixture');
  store.put('native-session-sources', other, ids);
  assert.match(native.activityContext(reader, scope, 'UTC'), /当面 有 2 条我在这边没看到，最后是Fixture（刚刚）/);
  assert.deepEqual(reads.splice(0), ['late-attached-fact', 'recent-reply', 'recent-owner', 'old-999']);

  t.mock.timers.tick(1);
  put('current-owner', Date.now());
  store.put('native-session-sources', other, ids);
  assert.equal(native.lastOwnerDialogue(scope, ['current-owner']), now);
  assert.deepEqual(reads, ['current-owner', 'late-attached-fact', 'recent-reply', 'recent-owner']);
});

test('MA-B8 生活开场没有每轮提醒，主人输入前的提醒不会成为原话', async t => {
  const f = await fixture(t, {policy:true, economy:false});
  await f.enable();
  const home = await f.home();
  const greeting = () => home.inbox.nextStep.find(message => message.source.purpose === 'first');
  await until(greeting, '等待生活问候进入 home');
  const autonomous = await f.begin(home.id, greeting());
  assert.equal(hint(autonomous.injections).length, 0);
  await f.end(autonomous);
  const front = await f.begin('owner-b', owner('合成的主人输入'));
  const [reminder] = hint(front.injections);
  assert.equal(text(reminder), '开场里没有的，就用回想和翻看工具去更早的记忆里找。');
  assert.ok(f.agent('owner-b').session.snapshotEvents().find(event => event.data?.id === reminder.id));
  const cited = f.host.workspace.runtime.store.all('source').find(row => row.text === text(reminder));
  assert.equal(cited, undefined);
  await f.end(front);
});

test('MA-C1 从 Bank 按日期翻日记，从新到旧每页一篇', async t => {
  const f = await fixture(t, {memory:true, life:false, economy:false});
  const records = f.host.records.forWorkspace('world');
  assert.ok(await records.awaitWriteReady());
  for (const [day, body] of [['2026-11-13','第一天的合成日记。'], ['2026-11-14','第二天的合成日记。']]) {
    const result = await records.write({record:'diary', key:day, bytes:Buffer.from(body),
      requestId:'ma-c1-' + day, openDays:[day], source:'owner'});
    assert.equal(result.status, 'written');
  }
  const turn = await f.begin('owner-b', owner('请翻看合成日记。'));
  const browse = options => f.tool(turn, 'pet_memory_browse', {what:'日记', ...options});
  const range = {from:'2026-11-13', to:'2026-11-14'};
  const newest = await browse(range);
  assert.match(newest, /2026-11-14 的日记\n第二天的合成日记。/);
  assert.doesNotMatch(newest, /第一天/);
  const cursor = newest.match(/cursor=([\w-]+)/)?.[1];
  assert.ok(cursor);
  const oldest = await browse({...range, cursor});
  assert.match(oldest, /2026-11-13 的日记\n第一天的合成日记。\n（已到末尾）/);
  assert.match(await browse({day:'2026-11-13'}), /第一天的合成日记。/);
  await assert.rejects(browse({day:'2026-02-31'}), /有效的日期/);
  await f.end(turn);
});

test('MA-C2 回想、翻看和人物工具零命中都有定稿提示', async t => {
  const f = await fixture(t, {memory:true, life:false, economy:false});
  const turn = await f.begin('owner-b', owner('Quartz seed.'));
  const prompt = '没找到。可以换个说法，或者按人、按日期用 pet_memory_browse 翻原话和日记；没找到不代表没发生过。';
  assert.equal(await f.tool(turn, 'pet_memory_recall', {query:'998198917'}), prompt);
  assert.equal(await f.tool(turn, 'pet_memory_browse', {what:'原话', day:'1999-01-01'}), prompt);
  assert.equal(await f.tool(turn, 'pet_memory_people', {name:'毫无对应的人名'}), prompt);
  await f.end(turn);
});

test('MA-D1 当面进行中和结束五分钟内保留生活闹钟，随后只投一次', async t => {
  const f = await fixture(t, {policy:true, economy:false});
  await f.enable();
  const home = await f.home();
  const greeting = () => home.inbox.nextStep.find(message => message.source.purpose === 'first');
  await until(greeting, '等待生活问候进入 home');
  await ownerPlan(f, [], home.id, greeting());
  const face = await f.begin('owner-b', owner('现在当面聊。'));
  await f.tool(face, 'plan_next', {after_minutes:1, note:'合成的当面等待闹钟'});
  const sent = () => f.sent.filter(message => text(message).includes('合成的当面等待闹钟'));
  const runtime = f.life.runtime;
  t.mock.timers.tick(60_001);
  await runtime.deliver();
  assert.equal(sent().length, 0);
  await f.end(face);
  t.mock.timers.tick(299_999);
  await runtime.deliver();
  assert.equal(sent().length, 0);
  t.mock.timers.tick(1);
  await runtime.deliver();
  assert.equal(sent().length, 1);
  await runtime.deliver();
  assert.equal(sent().length, 1);
  assert.equal(f.cancellations.length, 0);
});

const appointmentNote = '主人说在约定时间一起看合成蓝花。';
async function saveAppointment(f, details) {
  const turn = await f.begin('owner-b', owner(appointmentNote));
  const saved = await f.tool(turn, 'pet_memory_remember', {
    kind:'约定', content:'一起看合成蓝花', status:'约定中', evidence_quotes:[appointmentNote], ...details,
  });
  assert.ok(saved.memoryId, JSON.stringify(saved));
  await f.end(turn);
  return saved;
}
async function startLife(f) {
  await f.enable();
  const home = await f.home();
  const greeting = () => home.inbox.nextStep.find(message => message.source.purpose === 'first' || message.source.purpose === 'return');
  await until(greeting, '等待 Life 问候');
  await ownerPlan(f, [], home.id, greeting());
  return home;
}
async function reopenLife(f) {
  await f.restart();
  await f.life.control('world', true);
  await until(() => f.life.runtime, '等待生活恢复');
  await f.life.runtime.settled();
  return f.home();
}
const reminders = f => f.sent.filter(message => text(message).startsWith('约定到点了：'));

test('MA-D2 约定经原生消息确认后，重启和同一时刻的正文改写都只提醒一次', async t => {
  const f = await fixture(t, {memory:true, policy:true, economy:false});
  await startLife(f);
  const when = new Date(Date.now()+60_000).toISOString();
  const saved = await saveAppointment(f, {when});
  assert.equal(reminders(f).length, 0);
  t.mock.timers.tick(300_001);
  const home = await reopenLife(f);
  await until(() => reminders(f).length === 1, '到点的约定进入原生 home');
  assert.match(text(reminders(f)[0]), /^约定到点了：一起看合成蓝花（约在 .+）。$/);
  assert.equal(f.host.workspace.runtime.store.all('appointment-reminder').length, 0);
  await f.end(await f.begin(home.id, reminders(f)[0]));
  await f.service('sessions').flush(home.session);
  assert.equal(f.host.workspace.runtime.store.all('appointment-reminder')[0]?.state, 'delivered');
  await reopenLife(f);
  assert.equal(reminders(f).length, 1);
  const revised = await saveAppointment(f, {memory_id:saved.memoryId, expected_version:saved.revision,
    status:'已改期', when:when.replace('Z','+00:00'), content:'和主人一同看合成蓝花'});
  t.mock.timers.tick(300_001);
  await reopenLife(f);
  assert.equal(reminders(f).length, 1);
  const rescheduled = new Date(Date.now()+60_000).toISOString();
  await saveAppointment(f, {memory_id:revised.memoryId, expected_version:revised.revision,
    status:'已改期', when:rescheduled, content:'改天和主人一同看合成蓝花'});
  t.mock.timers.tick(300_001);
  await reopenLife(f);
  await until(() => reminders(f).length === 2, '改到新时刻的约定可再次提醒');
  assert.match(text(reminders(f)[1]), /改天和主人一同看合成蓝花/);
});

test('MA-D3 生活暂停时错过的约定在下一次开场实际请求后记一次', async t => {
  const f = await fixture(t, {memory:true, policy:true, life:false, economy:false});
  const when = new Date(Date.now()+1000).toISOString();
  await saveAppointment(f, {when});
  t.mock.timers.tick(dayMs+1001);
  const id = await f.create('missed-face');
  const turn = await f.begin(id, owner('隔天的新会话。'));
  assert.match(text(opening(turn.injections)[0]), /错过的约定：\n- 一起看合成蓝花（约在 .+）/);
  assert.equal(f.host.workspace.runtime.store.all('appointment-reminder').length, 0);
  await f.end(turn);
  assert.equal(f.host.workspace.runtime.store.all('appointment-reminder')[0]?.state, 'missed');
  await f.restart();
  const next = await f.begin(await f.create('after-missed-face'), owner('另一处新会话。'));
  assert.doesNotMatch(text(opening(next.injections)[0]), /错过的约定/);
  await f.end(next);
  assert.equal(f.host.workspace.runtime.store.all('appointment-reminder').length, 1);
});

test('MA-D4 已取消的约定不会投进生活', async t => {
  const f = await fixture(t, {memory:true, policy:true, economy:false});
  await startLife(f);
  const when = new Date(Date.now()+60_000).toISOString();
  const saved = await saveAppointment(f, {when});
  await saveAppointment(f, {memory_id:saved.memoryId, expected_version:saved.revision, status:'已取消'});
  t.mock.timers.tick(300_001);
  await reopenLife(f);
  assert.deepEqual((await f.host.native.dueAppointments()).timely, []);
  await f.life.runtime.deliver();
  assert.equal(reminders(f).length, 0);
});
