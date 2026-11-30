import assert from 'node:assert/strict';
import {
  HOME_LAYOUT, advanceHomeState, applyHomeAction, buildRoute, currentFacing, currentPosition,
  emptyHomeState, homeView, polylineLength, positionOnRoute,
} from '../../vendor/feiyu-room-template/home-state.js';
import { distance, samePoint } from './geometry.mjs';

const startTime = Date.UTC(2026, 10, 30, 10);
const env = { goalPolicy: 'planned', autonomy: false, passive: false };

export function sleepRoute(points) {
  const initial = { ...emptyHomeState(startTime), room: 'living', spot: 'sofa' };
  const requested = applyHomeAction(initial, { action: 'sleep', at: startTime }).state;
  const state = advanceHomeState(requested, startTime, env).state;
  assert.equal(state.route?.target.effect, 'sleep');
  const original = buildRoute(points[0], HOME_LAYOUT.spots.living.sofa, state.route.target, startTime, state.route.speed);
  assert.ok(original);
  state.route = {
    ...original, points,
    arriveAt: original.departAt + polylineLength(points) / original.speed * 1000,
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
  const at = saved.route.arriveAt - 1;
  const midway = advanceHomeState(restored, at, env).state;
  assert.equal(midway.asleep, false);
  assert.equal(midway.sleepPending, true);
  assert.deepEqual(midway.route, saved.route);
  assert.ok(samePoint(currentPosition(midway, at), positionOnRoute(saved.route, at)));
  assert.ok(!samePoint(currentPosition(midway, at), points.at(-1)));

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
    const pos = positionOnRoute(saved.route, at);
    const restored = JSON.parse(JSON.stringify(saved));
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
