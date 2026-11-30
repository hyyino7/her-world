import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, readFileSync, rmdirSync} from 'node:fs';
import {join} from 'node:path';
import {HOME_LAYOUT} from '#feiyu-home';
import {fixture, signal, value} from './fixture.mjs';

async function ownerRoom(t) {
  const f = await fixture(t, {room:true, console:true});
  return {
    f,
    act: async (data, requestId) => value(await f.settings('roomAction', {workspaceId:'world', data}, requestId)),
    state: async () => value(await f.settings('roomState', {workspaceId:'world', data:{}})),
  };
}

async function arrive(t, state, room, spot, pos) {
  const label = room + '.' + spot;
  const {her: departing} = await state();
  assert.equal(departing.walking, true, label);
  assert.ok(departing.etaMs > 0, label);
  t.mock.timers.tick(Math.ceil(departing.etaMs) - 1);
  const {her: before} = await state();
  assert.equal(before.walking, true, label);
  assert.ok(before.etaMs > 0, label);
  t.mock.timers.tick(1);
  const {her: landed} = await state();
  assert.equal(landed.walking, false, label);
  assert.deepEqual([landed.room, landed.spot, landed.pos], [room, spot, pos], label);
  return departing.route;
}

test('主人从固定落点走遍登记站位，室内外可经门洞按时往返', async t => {
  const {act, state} = await ownerRoom(t);
  const start = [5.6, 3.8];
  for (const [room, spots] of Object.entries(HOME_LAYOUT.spots)) {
    for (const [spot, definition] of Object.entries(spots)) {
      const {her: placed} = (await act({action:'place', pos:start})).home;
      assert.deepEqual([placed.room, placed.spot, placed.pos], ['living', 'free', start]);
      assert.equal(placed.spotLabel, '你指的地方');
      const {changed} = await act({action:'command', room, spot});
      assert.equal(changed, true, room + '.' + spot);
      await arrive(t, state, room, spot, definition.pos);
    }
  }
  await act({action:'place', pos:start});
  const {path} = HOME_LAYOUT.spots.yard;
  const {water} = HOME_LAYOUT.spots.living;
  for (const [room, spot, pos] of [['yard', 'path', path.pos], ['living', 'water', water.pos]]) {
    await act({action:'command', room, spot});
    const points = await arrive(t, state, room, spot, pos);
    // 外墙 x=0 的门洞为 z=5.8 至 6.7，见模板 world.js。只核对墙面交点。
    const crossings = [];
    for (let i = 1; i < points.length; i++) {
      const [x0, z0] = points[i - 1], [x1, z1] = points[i];
      if ((x0 < 0) !== (x1 < 0)) crossings.push(z0 + (z1 - z0) * (-x0 / (x1 - x0)));
    }
    assert.ok(crossings.length > 0, '路线经过外墙');
    assert.ok(crossings.every(z => z >= 5.8 && z <= 6.7), '路线从门洞通过');
  }
});

test('同种作物改种后拒绝旧采收并保留新一茬', async t => {
  const f = await fixture(t, {seedGarden(garden) {
    garden.seeds.radish = 1;
    Object.assign(garden.plots[0], {
      tilled:true, cropId:'radish', progress:1, moisture:.8, plantedAt:Date.now()-43_200_000,
    });
  }});
  const garden = (operation, input) => f.body.garden('world', operation, input);
  const original = (await garden('state')).garden;
  assert.equal(original.plots[0].mature, true);
  const harvest = {type:'harvest', plotId:0, requestId:'old-harvest'};
  const accepted = await garden('control', harvest);
  assert.equal(accepted.accepted, true);
  assert.equal(accepted.home.her.walking, true);
  assert.equal((await garden('act', {...harvest, requestId:'owner-harvest'})).ok, true);
  assert.equal((await garden('act', {type:'plant', plotId:0, cropId:'radish', requestId:'owner-replant'})).ok, true);
  const replanted = (await garden('state')).garden;
  assert.equal(replanted.plots[0].cropId, original.plots[0].cropId);
  assert.notEqual(replanted.plots[0].plantedAt, original.plots[0].plantedAt);
  assert.equal(replanted.stats.harvests, original.stats.harvests + 1);
  t.mock.timers.tick(Math.ceil(accepted.home.her.etaMs));
  const working = await garden('state');
  assert.equal(working.garden.care.task?.phase, 'working');
  t.mock.timers.setTime(Math.ceil(working.garden.care.task.workUntil) + 1);
  await garden('state');

  const replay = await garden('control', harvest);
  assert.equal(replay.ok, false);
  assert.equal(replay.status, 'failed');
  assert.match(replay.message, /已取消旧任务/);
  assert.equal(replay.garden.plots[0].cropId, 'radish');
  assert.equal(replay.garden.plots[0].plantedAt, replanted.plots[0].plantedAt);
  assert.deepEqual(replay.garden.inventory, replanted.inventory);
  assert.deepEqual(replay.garden.stats, replanted.stats);
});

test('访客留言落盘失败保留原件，恢复后同号重试只写一次', async t => {
  const {f, state} = await ownerRoom(t);
  const id = 'visitor-write-failure';
  const text = '合成访客留言';
  const submit = () => f.service('petRoom').request('world', 'roomAction', {action:'talk', text}, id, signal());
  const before = (await state()).room;
  const homeFile = join(f.repo, '.chatpet/data/life/home.json');
  const original = readFileSync(homeFile);
  // 阻断本次真实检查点的临时文件写入，原文件仍可供 Body 回读。
  const blocked = homeFile + '.' + process.pid + '.' + Date.now() + '.tmp';
  mkdirSync(blocked);
  try {
    await assert.rejects(submit, {code:'EISDIR', path:blocked});
    assert.deepEqual(readFileSync(homeFile), original);
  } finally {
    rmdirSync(blocked);
  }
  assert.deepEqual((await state()).room.notes, before.notes);
  assert.deepEqual(await f.body.pendingFacts('world'), []);
  const committed = await submit();
  assert.equal(committed.fact.result.status, 'completed');
  await f.restart();
  assert.deepEqual((await submit()).fact, committed.fact);
  const result = (await state()).room;
  assert.equal(result.notes.filter(note => note.text === text).length, 1);
  assert.equal(result.counts.talk, (before.counts.talk ?? 0) + 1);
  assert.deepEqual(await f.body.pendingFacts('world'), [committed.fact]);
});
