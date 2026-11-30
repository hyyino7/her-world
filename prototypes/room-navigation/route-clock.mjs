import assert from 'node:assert/strict';
import {
  HOME_LAYOUT, advanceHomeState, applyHomeAction, buildRoute, currentFacing, currentPosition,
  emptyHomeState, homeView, positionOnRoute,
} from '../../vendor/feiyu-room-template/home-state.js';
import { distance, length, samePoint } from './geometry.mjs';

const startTime = Date.UTC(2026, 10, 30, 10);
const env = { goalPolicy: 'planned', autonomy: false, passive: false };

function expectedPosition(points, { departAt, speed }, at) {
  const traveled = (at - departAt) / 1000 * speed;
  let previousLength = 0;
  for (const [index, end] of points.slice(1).entries()) {
    const start = points[index];
    const segmentLength = distance(start, end);
    const endLength = previousLength + segmentLength;
    if (endLength > traveled) {
      const fraction = (traveled - previousLength) / segmentLength;
      return start.map((value, axis) => value + (end[axis] - value) * fraction);
    }
    previousLength = endLength;
  }
  return points.at(-1);
}

export function sleepRoute(points) {
  const initial = { ...emptyHomeState(startTime), room: 'living', spot: 'sofa' };
  const requested = applyHomeAction(initial, { action: 'sleep', at: startTime }).state;
  const state = advanceHomeState(requested, startTime, env).state;
  assert.equal(state.route?.target.effect, 'sleep');
  const original = buildRoute(points[0], HOME_LAYOUT.spots.living.sofa, state.route.target, startTime, state.route.speed);
  assert.ok(original);
  assert.equal(original.departAt, startTime);
  state.route = {
    ...original, points,
    arriveAt: startTime + length(points) / original.speed * 1000,
  };
  return state;
}

export function checkRestart(points) {
  const saved = sleepRoute(points);
  const restored = JSON.parse(JSON.stringify(saved));
  const [start, next] = points;
  const halfFirstSegment = saved.route.departAt + distance(start, next) / saved.route.speed * 500;
  const expected = start.map((value, axis) => (value + next[axis]) / 2);
  assert.ok(distance(positionOnRoute(restored.route, halfFirstSegment), expected) < 1e-6);
  const { departAt, arriveAt } = saved.route;
  let midway = restored;
  for (const at of [(departAt + arriveAt) / 2, arriveAt - 1]) {
    const expected = expectedPosition(points, saved.route, at);
    assert.ok(samePoint(positionOnRoute(restored.route, at), expected), '读档后位置符合路径弧长');
    midway = advanceHomeState(midway, at, env).state;
    assert.equal(midway.asleep, false);
    assert.equal(midway.sleepPending, true);
    assert.deepEqual(midway.route, saved.route);
    const actual = currentPosition(midway, at);
    assert.ok(samePoint(actual, expected), '重启推进后位置符合路径弧长');
    assert.ok(!samePoint(actual, points.at(-1)));
  }
  assert.ok(samePoint(positionOnRoute(restored.route, arriveAt), points.at(-1)), '路线时钟在期限抵达终点');

  const arrived = advanceHomeState(midway, saved.route.arriveAt + 1200, env).state;
  assert.equal(arrived.arrivedAt, saved.route.arriveAt);
  assert.equal(arrived.route, null);
  assert.equal(arrived.sleepPending, false);
  assert.equal(arrived.asleep, true);
  assert.equal(arrived.sleepStartedAt, saved.route.arriveAt);
  assert.deepEqual(currentPosition(arrived, saved.route.arriveAt), points.at(-1));
}

export function checkWake(points) {
  const saved = sleepRoute(points);
  const { departAt, arriveAt } = saved.route;
  for (const ratio of [0.1, 0.35, 0.6, 0.9]) {
    const at = departAt + (arriveAt - departAt) * ratio;
    const pos = expectedPosition(points, saved.route, at);
    const restored = JSON.parse(JSON.stringify(saved));
    assert.ok(samePoint(positionOnRoute(restored.route, at), pos), '叫醒前位置符合路径弧长');
    // The legacy reader normalizes height before either the view or wake uses it.
    const before = homeView(restored, at).her;
    const state = applyHomeAction(restored, { action: 'wake', at }).state;
    assert.equal(state.route, null);
    assert.equal(state.dwell, null);
    assert.equal(state.asleep, false);
    assert.equal(state.sleepPending, false);
    assert.equal(state.walking, false);
    assert.equal(homeView(state, at).her.elev, before.elev);
    assert.equal(state.facing, currentFacing(saved, at));
    assert.equal(state.spot, 'free');
    assert.ok(samePoint(state.freePos, pos));
    const resumed = advanceHomeState(JSON.parse(JSON.stringify(state)), arriveAt + 12_000, env).state;
    assert.equal(resumed.asleep, false);
    assert.equal(resumed.route, null);
    assert.ok(samePoint(currentPosition(resumed, arriveAt + 12_000), pos));
  }
}
