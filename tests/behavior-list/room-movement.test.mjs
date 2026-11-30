import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {HOME_LAYOUT, positionOnRoute, roomAtPoint} from '#feiyu-home';
import {cordisFixture, eventually, submitPlan} from './entries-lifecycle.test.mjs';
import {fixture} from './fixture.mjs';

const destination = {room:'bathroom', spot:'sink'};
const targetPosition = HOME_LAYOUT.spots[destination.room][destination.spot].pos;

async function startMove(t) {
  const f = await cordisFixture(t, {now:new Date(2026, 10, 15, 12)});
  const steps = [
    {id:'move', kind:'move', activity:'穿过走廊去洗手台', ...destination},
    {id:'water', kind:'body', activity:'喝水', action:'water'},
    {id:'wait', kind:'hold', activity:'原地休息'},
  ];
  const before = await f.body.snapshot(f.id);
  let submission;
  f.model = async call => {
    if (!submission && call.messages.some(message => message.source.kind === 'dsh-world-life')) {
      submission = await submitPlan(call, steps);
    }
    return '合成生活计划';
  };
  await f.enable();
  const {plan, her} = await eventually(async () => {
    const {plan} = await f.life.readPlan(f.id);
    const {home, planned} = await f.body.snapshot(f.id);
    return plan?.cursor === 0 && plan.operationId &&
      planned?.operationId === plan.operationId && planned.phase === 'moving' && {plan, her:home.her};
  }, '原生计划提交后开始移动');
  const homeId = await eventually(() => f.life.homeSessionId(), '自主生活会话已打开');
  await (await f.agent(homeId)).whenIdle();
  assert.equal(plan.id, submission.plan.id);
  const events = f.saved(homeId).events;
  assert.ok(events.some(event => event.type === 'user/message' && event.data.source.kind === 'dsh-world-life'));
  assert.ok(events.some(event => event.type === 'tool/call' && event.data.name === 'life_plan_update'));

  const route = {points:her.route, departAt:Date.now(), arriveAt:Date.now()+her.etaMs, speed:her.speed};
  assert.ok(route.points.length >= 2 && her.etaMs > 0);
  assert.deepEqual(route.points[0], before.home.her.pos);
  assert.deepEqual(route.points.at(-1), targetPosition);
  return {f, plan, route, waterBefore:before.home.env.counts.water};
}

test('原生移动计划跨三个房间并按原绝对时间恢复，到达后只喝一次水', async t => {
  const {f, plan, route, waterBefore} = await startMove(t);
  const {operationId} = plan;
  const duration = route.arriveAt-route.departAt;
  const rooms = new Set(Array.from({length:65}, (_, i) =>
    roomAtPoint(positionOnRoute(route, route.departAt+duration*i/64))?.id).filter(Boolean));
  for (const room of ['living', 'corridor', destination.room]) assert.ok(rooms.has(room), room);

  const shutdownAt = Math.floor(duration/4);
  t.mock.timers.tick(shutdownAt);
  const before = await f.body.snapshot(f.id);
  assert.equal(before.planned.phase, 'moving');
  await f.restart(() => t.mock.timers.tick(Math.floor(duration/2)-shutdownAt));
  const resumed = await f.body.snapshot(f.id);
  const expectedPosition = positionOnRoute(route, Date.now()).map(point => Math.round(point*1000)/1000);
  assert.notDeepEqual(resumed.home.her.pos, before.home.her.pos, '卸载期间经过的时间也推进移动');
  assert.deepEqual(resumed.home.her.pos, expectedPosition);
  assert.equal(Date.now()+resumed.home.her.etaMs, route.arriveAt);
  assert.deepEqual([resumed.planned.operationId, resumed.planned.phase], [operationId, 'moving']);

  const arriveAt = Math.ceil(route.arriveAt);
  t.mock.timers.tick(arriveAt-Date.now()-1);
  const inTransit = await f.body.inspectPlanned(f.id, operationId);
  assert.deepEqual([inTransit.status, inTransit.phase, inTransit.completion], ['running', 'moving', 'arrival']);
  assert.equal((await f.life.readPlan(f.id)).plan.cursor, 0);
  assert.equal((await f.body.snapshot(f.id)).home.env.counts.water, waterBefore);
  t.mock.timers.tick(1);
  const arrived = await f.body.snapshot(f.id);
  assert.deepEqual(arrived.home.her.pos, targetPosition);
  const receipt = await f.body.inspectPlanned(f.id, operationId);
  assert.deepEqual([receipt.operationId, receipt.status, receipt.phase, receipt.completion],
    [operationId, 'completed', 'completed', 'arrival']);

  const waiting = await eventually(async () => {
    const {plan:current} = await f.life.readPlan(f.id);
    return current?.cursor === 2 && current.operationId && current;
  }, '实际到达后自动续行喝水与休息');
  assert.equal(waiting.id, plan.id);
  assert.equal((await f.body.snapshot(f.id)).home.env.counts.water, waterBefore+1);
  await f.restart();
  const restored = await f.life.readPlan(f.id);
  assert.deepEqual([restored.plan.cursor, restored.plan.operationId], [2, waiting.operationId]);
  assert.deepEqual(await f.body.inspectPlanned(f.id, operationId), receipt);
  assert.equal((await f.body.snapshot(f.id)).home.env.counts.water, waterBefore+1);
  assert.equal(f.calls.filter(call => call.messages.some(message => message.source.kind === 'dsh-world-life')).length, 1);
});

test('原生移动计划在重启后拒绝同一目的地的错属到达回执', async t => {
  const {f, plan, route, waterBefore} = await startMove(t);
  const {operationId} = plan;
  t.mock.timers.tick(Math.floor((route.arriveAt-route.departAt)/2));
  await f.restart(() => {
    // 只在停写的合成档上制造错属路线，保留实际终点和原绝对时间。
    const file = join(f.directory, 'home.json');
    const home = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(home.route.target.plannedOperationId, operationId);
    home.route.target.plannedOperationId = 'synthetic-foreign-move';
    writeFileSync(file, JSON.stringify(home));
    t.mock.timers.tick(Math.ceil(route.arriveAt)-Date.now());
  });

  const arrived = await f.body.snapshot(f.id);
  assert.deepEqual(arrived.home.her.pos, targetPosition);
  assert.equal(arrived.home.her.route.length, 0);
  const receipt = await f.body.inspectPlanned(f.id, operationId);
  assert.deepEqual([receipt.operationId, receipt.status], [operationId, 'interrupted']);
  const paused = await eventually(async () => {
    const {plan:current} = await f.life.readPlan(f.id);
    return current?.status === 'paused' && current;
  }, '错属到达后原计划转为暂停');
  assert.deepEqual([paused.id, paused.operationId, paused.cursor], [plan.id, operationId, 0]);
  assert.equal((await f.body.snapshot(f.id)).home.env.counts.water, waterBefore);
});

test('挂载的 Body 在途中叫醒并重启后保留停止时的朝向', async t => {
  const f = await fixture(t, {life:false});
  const readHer = async () => (await f.body.snapshot('world')).home.her;
  const sleep = await f.body.act('world', 'sleep', 'room0-a-sleep');
  assert.ok(sleep.home.her.etaMs > 0);
  t.mock.timers.tick(Math.floor(sleep.home.her.etaMs/2));
  const moving = await readHer();
  assert.ok(moving.walking && !moving.asleep);
  assert.notEqual(moving.facing, HOME_LAYOUT.spots.her_room.bed.facing);
  const wake = await f.body.act('world', 'wake', 'room0-a-wake');
  assert.equal(wake.home.her.facing, moving.facing);
  await f.restart();
  const reopened = await readHer();
  assert.equal(reopened.spot, 'free');
  assert.equal(reopened.facing, moving.facing);
});
