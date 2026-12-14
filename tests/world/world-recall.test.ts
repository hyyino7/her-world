import assert from 'node:assert/strict';
import test from 'node:test';
import {createSession} from '../support/session.js';
import {SessionId} from '@deepseek-ai/dsh-session';
import {WorldRecall, dayMs} from '../../src/core/native/recall.js';

test('开场只在新段、压缩后或上次模型请求超过一天时追加，重启后沿用原块', () => {
  const recall = new WorldRecall(), session = createSession('opening');
  const now = 1_800_000_000_000;
  const refresh = (last?: number) => recall.refresh(session, 'bank', last, dayMs, now);
  const append = () => session.append('user/message', recall.prepare(session, 'bank', '【开场】', {sources:[], memories:[]}), {surfaceOp:'append'});
  assert.equal(refresh(), true);
  const first = append();
  assert.equal(refresh(now - dayMs), false);
  assert.equal(refresh(now - dayMs - 1), true);
  assert.equal(new WorldRecall().refresh(session, 'bank', now, dayMs, now), false);
  recall.compacted(session);
  assert.equal(refresh(), true);
  const second = append();
  assert.deepEqual(session.surface.nodes, [first.seq, second.seq]);
  assert.equal(refresh(), false);
});

test('备用开场依赖随消息落盘，重启后也只撤下失效的块', async () => {
  const session = createSession('opening'), recall = new WorldRecall();
  const append = (id: string) => session.append('user/message', recall.prepare(session, 'bank', id,
    {sources:[{id, revision:'1'}], memories:[]}), {surfaceOp:'append'});
  const stale = append('撤回原话'), eligible = append('保留原话');
  session.append('turn/start', {turn:1});
  session.append('step/start', {turn:1, step:1});
  const rebooted = new WorldRecall();
  await rebooted.request(session, 1, 1, 'bank', async items => {
    assert.deepEqual(items.map(item => item.sources[0].id), ['撤回原话', '保留原话']);
    return {[String(stale.seq)]:'ineligible', [String(eligible.seq)]:'eligible'};
  }, () => true);
  assert.ok(!session.surface.nodes.includes(stale.seq));
  assert.ok(session.surface.nodes.includes(eligible.seq));
  assert.ok(session.snapshotEvents().some(event => event.sourceEventSeqs?.includes(stale.seq)));
  assert.equal(rebooted.refresh(session, 'bank', 1, dayMs, 2), false);
});
