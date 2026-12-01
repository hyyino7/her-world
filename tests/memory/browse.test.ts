import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { evidenceOccasions, type EvidenceSource } from '../../src/contracts/common.js';
import { createCore } from '../../src/core/index.js';
import { digest } from '../../src/core/storage.js';
import { browseMemory, type MemoryBrowseQuery, type WrittenEpisode } from '../../src/memory/browse.js';
import type { Decision, ValidationItem } from '../../src/memory/client.js';

function fixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pet-browse-')));
  const host = createCore({dataDir: root, companionId: 'fixture-fish', scopeId: 'owner',
    ownerActorId: 'owner', displayName: 'Fish', character: 'Fixture'});
  t.after(async () => { await host.close(); rmSync(root, {recursive: true, force: true}); });
  const runtime = host.workspace.runtime, store = runtime.store;
  const state = {sessions: ['room-session', 'dsh-session'], written: [] as WrittenEpisode[], decisions: new Map<string, Decision>(),
    afterFirstCheck: undefined as (() => void) | undefined};
  function add(id: string, sessionId: string, text: string, extra: Partial<EvidenceSource> = {}, bank = 'bank') {
    store.put('memory-session', sessionId, {workspaceId: bank});
    store.put('native-session-sources', sessionId, [...(store.get<string[]>('native-session-sources', sessionId) ?? []), id]);
    store.put('memory-source-work', id, {sourceId: id, workspaceId: bank, state: 'acknowledged'});
    store.put('memory-ack', id, {observationId: id});
    store.put('source', id, {text, sourceId: id, origin: 'owner_statement', actorId: 'owner',
      rootSourceIds: [], recordedAt: '2026-11-29T19:30:00Z', ...extra} satisfies EvidenceSource);
  }
  const browse = (input: MemoryBrowseQuery) => browseMemory(runtime, 'bank', input, 'Asia/Ho_Chi_Minh', {
    sessions: () => state.sessions,
    capture: async ids => assert.deepEqual(ids, []),
    validate: async (items: readonly ValidationItem[]) => {
      const decisions = Object.fromEntries(items.map(({key}) => [key, state.decisions.get(key) ?? 'eligible']));
      if (items.length && state.afterFirstCheck) {
        const after = state.afterFirstCheck;
        state.afterFirstCheck = undefined;
        after();
      }
      return decisions;
    },
    episodes: async () => state.written,
  });
  return {add, browse, state};
}

test('翻看以生活时区归日，按场合和说话人筛选，旧场合保持未知', async t => {
  const f = fixture(t);
  const {room, face, tv, envelope} = evidenceOccasions;
  f.add('owner-a', 'room-session', '灯塔', {occasion: room});
  f.add('reply-a', 'room-session', '我听见灯塔', {origin: 'model_interpretation', occasion: room});
  f.add('owner-b', 'dsh-session', '书房', {occasion: face});
  f.add('owner-old', 'dsh-session', '旧对话');
  f.add('reply-tv', 'room-session', '电视回复', {origin: 'model_interpretation', occasion: tv});
  f.add('reply-life-fact', 'dsh-session', '信封回复', {origin: 'model_interpretation', occasion: envelope});
  f.add('foreign', 'old-workspace', '别处原话', {}, 'another-bank');
  const result = await f.browse({day: '2026-11-30', speaker: '主人', occasion: 'Room'});
  const ref = digest('owner-a').slice(7, 15);
  assert.equal(result, `#${ref} [2026-11-30 02:30 Room] 主人：灯塔\n（已到末尾）`);
  const all = await f.browse({day: '2026-11-30'});
  assert.match(all, /\[2026-11-30 02:30 场合未知\] 主人：旧对话/);
  assert.match(all, /Room\] 我：我听见灯塔/);
  assert.doesNotMatch(all, /别处原话|电视回复|信封回复/);
  assert.match(await f.browse({day: '2026-11-29'}), /没找到不代表没发生过/);
});

test('单行超长单独分页，游标前进，逐页复核屏蔽暂不可用的行', async t => {
  const f = fixture(t);
  f.add('01', 'room-session', '长'.repeat(4002));
  f.add('02', 'room-session', '撤回');
  f.add('03', 'room-session', '留下');
  const first = await f.browse({});
  const cursor = first.match(/cursor=([^）]+)/)?.[1];
  assert.ok(cursor);
  assert.equal((first.match(/长/g) ?? []).length, 4001);
  assert.match(first, /本行较长，已截断显示/);
  f.state.afterFirstCheck = () => f.state.decisions.set('02', 'unknown');
  const next = await f.browse({cursor});
  assert.match(next, /留下/);
  assert.match(next, /部分内容暂时无法校验，没有列出/);
  assert.doesNotMatch(next, /撤回|本行较长/);
  await assert.rejects(f.browse({cursor, occasion: 'Room'}), /游标/);
});

test('情节按引文时段翻看并复核记忆版本', async t => {
  const f = fixture(t);
  f.state.written.push({id: 'episode-one', text: '我去了灯塔', time: {from: '2026-11-29T20:00:00Z',
    to: '2026-11-29T21:00:00Z', occasion: 'Room'}, dependencies: {sources: [{id: 'derived', revision: '1'}],
    memories: [{id: 'episode-one', revision: '1'}]}});
  assert.match(await f.browse({what: '情节', day: '2026-11-30'}), /\[2026-11-30 Room\] 我写的情节：我去了灯塔（id=episode-one）/);
  f.state.decisions.set('episode-one', 'ineligible');
  assert.equal(await f.browse({what: '情节', day: '2026-11-30'}),
    '没找到。可以换个说法，或者按人、按日期用 pet_memory_browse 翻原话和日记；没找到不代表没发生过。');
});
