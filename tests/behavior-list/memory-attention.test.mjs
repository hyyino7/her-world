import test from 'node:test';
import assert from 'node:assert/strict';
import {createUserMessage} from '@deepseek-ai/dsh-llm';
import {appendUsage, usageDay} from '../../dist/src/core/usage/ledger.js';
import {fixture, ownerPlan, until} from './fixture.mjs';
import {prepareMemory} from './policy-evidence.mjs';

const owner = text => createUserMessage({source:{kind:'user'},content:[{type:'text',text}]});
const opening = messages => messages.filter(message => message.source.form === 'opening');
const hint = messages => messages.filter(message => message.source.kind === 'chatpet-hint');
const text = message => message?.content[0].text ?? '';
const dayMs = 86_400_000;

test('MA-B1 开场附最近自写记忆和原话，第二轮只追加提醒', async t => {
  const f = await fixture(t, {memory:true, life:false, economy:false});
  const seed = await f.begin('owner-b', owner('合成旧原话，我明天去见同事。'));
  await prepareMemory(f, 'owner-b');
  const saved = await f.tool(seed, 'pet_memory_remember', {kind:'事实', subject:'主人', mode:'本人说',
    content:'主人明天去见同事。', evidence_quotes:['我明天去见同事。']});
  assert.ok(saved.memoryId, JSON.stringify(saved));
  await f.end(seed, 'completed', '合成旧回复');
  const id = await f.create('opening-face');
  const first = await f.begin(id, owner('合成新问题'));
  const [block] = opening(first.injections);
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

test('MA-B3 MA-B4 MA-B7 复用重启前的开场，久别取本次输入之前的主人原话', async t => {
  const f = await fixture(t, {life:false, economy:false});
  const id = 'owner-b', then = Date.now();
  const first = await f.begin(id, owner('合成上次原话'));
  assert.equal(opening(first.injections).length, 1);
  await f.end(first);
  await f.service('sessions').flush(f.agent(id).session);
  appendUsage(f.repo, {started_at:then, ended_at:then, day:usageDay(then), session_id:id,
    entry:'dsh',preset:'companion',purpose:null,provider:'fixture',model:'fixture',requested_effort:null,outcome:'stop',
    input_miss:null,output:null,cache_read:null,cache_write:null,reasoning:null});
  await f.restart();
  const session = f.agent(id).session;
  assert.ok(session.snapshotEvents().some(event => event.data?.source?.form === 'opening'));
  t.mock.timers.tick(dayMs);
  const second = await f.begin(id, owner('合成暂未久别的输入'));
  assert.equal(opening(second.injections).length, 0);
  await f.end(second);
  t.mock.timers.tick(dayMs * 2);
  const third = await f.begin(id, owner('合成本次输入'));
  assert.match(text(opening(third.injections)[0]), /上次和主人说话是2 天前。/);
  await f.end(third);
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
