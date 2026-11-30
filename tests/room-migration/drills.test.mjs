import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { inspectEconomyAdoption } from '../../dist/src/living/economy/adoption.js';
import { value } from '../../scripts/fixtures/synthetic-companion.mjs';
import {
  executeStep, generateSyntheticRoom, readPlan, roomAction, roomExpectations, withRoomRuntime,
} from '../../scripts/fixtures/synthetic-room.mjs';
import { createOfflineBackup, restoreOfflineBackup } from '../../scripts/lib/offline-backup.mjs';
import { planFor, read } from '../migrate/helpers.mjs';
import { runRoomMigration } from './harness.mjs';

const requiredStates = [
  'walking', 'dwelling', 'sleeping', 'going-to-bed', 'plan-paused', 'pending-admission',
  'pending-receipt', 'outcome-unknown', 'garden-pending', 'ended-on-furniture', 'wallet-adopted',
  'wallet-unadopted', 'legacy-body', 'both-body-files', 'corrupt',
];

function workspace(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'room-migration-drill-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function factFields({ version, id, requestId, domain, type, occurredAt, actor, result, operationId }) {
  return { version, id, requestId, domain, type, occurredAt, actor, result, operationId };
}

async function assertFact(runtime, fixture) {
  const { request, fact } = fixture.oracle;
  const { fact: replay } = await roomAction(runtime, fixture, request);
  assert.equal(replay.requestId, request.requestId);
  assert.equal(replay.result.status, 'completed');
  assert.deepEqual(factFields(replay), factFields(fact));
  const facts = await runtime.body.readFacts(runtime.id, [fact.id]);
  assert.equal(facts.length, 1);
  assert.deepEqual(factFields(facts[0]), factFields(fact));
  const home = read(fixture.homeFile);
  assert.equal(Object.values(home.interactionReceipts).filter(row => row.fact.requestId === request.requestId).length, 1);
  return home;
}

async function assertPlan(runtime, fixture, setTime) {
  const { body, id } = runtime;
  const { state, oracle } = fixture;
  const { operationId, planId, feeds, until, input, nextInput } = oracle;
  const before = await readPlan(runtime);
  assert.equal(before.id, planId);
  assert.equal(before.operationId, operationId);
  assert.equal(before.cursor, 0);
  assert.deepEqual(before.steps, oracle.steps);
  if (state === 'plan-paused') {
    setTime(until + 1);
    const paused = await readPlan(runtime);
    assert.deepEqual([paused.id, paused.operationId, paused.cursor, paused.status], [planId, operationId, 0, 'paused']);
    assert.equal((await body.inspectPlanned(id, operationId)).status, 'paused');
    assert.equal(read(fixture.homeFile).counts.feed, feeds);
    return;
  }
  if (state === 'outcome-unknown') {
    assert.equal(before.status, 'waiting');
    for (let attempt = 1; attempt <= 2; attempt++) {
      const result = await executeStep(runtime, 'room-drill-reconcile-' + attempt);
      assert.equal(result.ok, false);
      assert.equal(result.error.code, 'OUTCOME_UNKNOWN');
      assert.equal(result.error.operationId, operationId);
      assert.equal(await body.inspectPlanned(id, operationId), undefined);
    }
    const after = await readPlan(runtime);
    assert.deepEqual([after.id, after.operationId, after.cursor, after.status], [planId, operationId, 0, 'waiting']);
    assert.equal(read(fixture.homeFile).counts.feed, feeds);
    return;
  }

  if (state === 'pending-admission') {
    assert.equal(before.admissionWait.operationId, operationId);
    setTime(Math.ceil(until) - 1);
    const deferred = value(await executeStep(runtime, 'room-drill-before-admission'));
    assert.deepEqual([deferred.operationId, deferred.execution], [operationId, null]);
    const waiting = await readPlan(runtime);
    assert.deepEqual([waiting.id, waiting.operationId, waiting.cursor, waiting.status],
      [planId, operationId, 0, 'active']);
    assert.deepEqual([waiting.admissionWait.kind, waiting.admissionWait.operationId, waiting.admissionWait.requestId],
      ['owner-activity', operationId, oracle.admissionRequestId]);
    assert.equal(await body.inspectPlanned(id, operationId), undefined);
    assert.equal((await body.snapshot(id)).home.env.counts.feed, feeds);
    setTime(Math.ceil(until) + 1);
  } else {
    const arrival = await body.inspectPlanned(id, operationId);
    assert.deepEqual([arrival.operationId, arrival.status, arrival.completion], [operationId, 'completed', 'arrival']);
    assert.deepEqual(arrival, oracle.arrival);
    const home = read(fixture.homeFile);
    assert.deepEqual([home.room, home.spot, home.route], ['living', 'sofa', null]);
  }

  value(await executeStep(runtime, 'room-drill-recover'));
  if (nextInput) value(await executeStep(runtime, 'room-drill-next'));
  const after = await readPlan(runtime);
  assert.equal(after.id, planId);
  assert.equal(after.cursor, nextInput ? 2 : 1);
  assert.equal(after.admissionWait, undefined);
  assert.equal(read(fixture.homeFile).counts.feed, feeds + 1);
  for (const original of [input, ...(nextInput ? [nextInput] : [])]) {
    const recorded = read(fixture.homeFile).plannedExecutions[original.operationId];
    assert.deepEqual(recorded.input, original);
    const replay = await body.startPlanned(id, original);
    assert.equal(replay.operationId, original.operationId);
    assert.equal(replay.status, 'completed');
  }
  assert.equal(read(fixture.homeFile).counts.feed, feeds + 1);
}

async function assertGarden(runtime, fixture, setTime) {
  const { input, jobId, until } = fixture.oracle;
  setTime(Math.max(Date.now(), Math.ceil(until) + 1));
  const check = ({ garden }) => {
    const receipts = garden.care.receipts.filter(row => row.requestId === input.requestId);
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].jobId, jobId);
    assert.equal(receipts[0].status, 'completed');
    assert.equal(garden.care.task, null);
    assert.equal(garden.plots.find(plot => plot.id === input.plotId).tilled, true);
    assert.equal(garden.log.filter(row => row.text === receipts[0].message).length, 1);
  };
  check(await runtime.body.garden(runtime.id, 'state'));
  check(await runtime.body.garden(runtime.id, 'control', input));
  if (fixture.state === 'wallet-unadopted') {
    assert.ok(existsSync(join(dirname(fixture.homeFile), 'garden.json')));
    const adoption = inspectEconomyAdoption(fixture.repo, {
      storageId: fixture.storageId, companionId: fixture.config.companionId,
    });
    assert.deepEqual(adoption, { adoption: false, storage: false, database: false });
  }
}

async function settleFixture(t, fixture) {
  const { state, oracle } = fixture;
  const plan = Boolean(oracle.planId);
  const legacyGarden = ['legacy-body', 'both-body-files', 'wallet-unadopted'].includes(state);
  await withRoomRuntime(fixture, t.mock, async (runtime, setTime) => {
    if (plan) return assertPlan(runtime, fixture, setTime);
    if (state === 'garden-pending' || state === 'wallet-unadopted') return assertGarden(runtime, fixture, setTime);
    if (state === 'wallet-adopted') {
      const adoption = inspectEconomyAdoption(fixture.repo, {
        storageId: fixture.storageId, companionId: fixture.config.companionId,
      });
      assert.equal(adoption.database, true);
      assert.equal(adoption.adoption, true);
      const wallet = await runtime.ownerAction(oracle.input, oracle.operationId);
      assert.equal(wallet.inventory.find(row => row.itemId === oracle.input.itemId).quantity, 3);
      assert.equal(wallet.ledger.filter(row => row.requestId === oracle.operationId).length, 1);
      const facts = (await runtime.economy.pendingFacts(runtime.id)).filter(row => row.requestId === oracle.operationId);
      assert.deepEqual(facts.map(row => [row.id, row.type, row.operationId]),
        [[oracle.fact.id, 'item-gift', oracle.operationId]]);
      assert.deepEqual(factFields(facts[0]), factFields(oracle.fact));
      return;
    }
    if (state === 'ended-on-furniture') {
      const replay = await runtime.body.startPlanned(runtime.id, oracle.input);
      assert.equal(replay.operationId, oracle.input.operationId);
      assert.equal(replay.status, 'completed');
      const home = read(fixture.homeFile);
      assert.deepEqual([home.room, home.spot, home.pose, home.route, home.dwell], ['living', 'sofa', 'sit', null, null]);
      return;
    }
    if (state === 'legacy-body' || state === 'both-body-files') {
      const { home } = await runtime.body.snapshot(runtime.id);
      assert.deepEqual(home.her.pos, oracle.pos);
      await assertFact(runtime, fixture);
      const current = join(fixture.data, 'behavior/home.json');
      assert.equal(existsSync(current), state === 'both-body-files');
      if (existsSync(current)) assert.deepEqual(read(current).freePos, [1, 6]);
      return;
    }

    const walking = state === 'walking' || state === 'going-to-bed';
    const dwelling = state === 'dwelling';
    if (walking) {
      const inFlight = read(fixture.homeFile);
      assert.equal(inFlight.route.arriveAt, oracle.arriveAt);
      if (state === 'going-to-bed') assert.equal(inFlight.sleepPending, true);
      const { home: reopened } = await runtime.body.snapshot(runtime.id);
      assert.equal(reopened.now, fixture.at);
      assert.deepEqual(reopened.her.pos, oracle.midRoutePos);
    }
    if (dwelling) assert.equal(read(fixture.homeFile).dwell.until, oracle.until);
    const deadline = dwelling ? oracle.until : oracle.arriveAt;
    if (walking || dwelling) {
      setTime(Math.ceil(deadline) - 1);
      const { home: before } = await runtime.body.snapshot(runtime.id);
      assert.ok(before.now < deadline);
      assert.deepEqual(before.env.counts, oracle.counts);
      if (walking) {
        assert.equal(before.her.walking, true);
        assert.ok(before.her.route.length > 0);
        assert.equal(before.her.etaMs, oracle.arriveAt - before.now);
        assert.equal(before.her.asleep, false);
      } else {
        assert.equal(before.her.busy, true);
      }
    }
    setTime(Math.max(Date.now(), Math.ceil(deadline) + 1));
    const { home: after } = await runtime.body.snapshot(runtime.id);
    assert.deepEqual([after.her.walking, after.her.route, after.her.etaMs], [false, [], 0]);
    assert.deepEqual(after.her.pos, oracle.destination);
    if (dwelling) assert.equal(after.her.busy, false);
    const home = await assertFact(runtime, fixture);
    const asleep = state === 'sleeping' || state === 'going-to-bed';
    assert.deepEqual([home.room, home.spot, home.asleep, home.route],
      asleep ? ['her_room', 'bed', true, null] : ['living', 'sofa', false, null]);
    if (state === 'dwelling') assert.equal(home.dwell, null);
    if (state === 'sleeping') assert.equal(home.sleepStartedAt, oracle.sleepStartedAt);
    if (state === 'going-to-bed') assert.equal(home.sleepStartedAt, oracle.arriveAt);
  }, { legacyGarden, plan });
}

test('Room 合成存档通过迁移骨架后按原操作续行与重试', {timeout:120_000}, async t => {
  const root = workspace(t);
  assert.deepEqual(Object.keys(roomExpectations).sort(), [...requiredStates].sort());
  for (const state of requiredStates) {
    await t.test(state, async () => {
      const fixture = await generateSyntheticRoom(join(root, state), state);
      const completionFile = join(fixture.out, 'migration-completion.json');
      if (state === 'corrupt') {
        const original = readFileSync(fixture.homeFile);
        assert.throws(() => runRoomMigration({ ...fixture, completionFile }), /迁移未放行/);
        assert.deepEqual(readFileSync(fixture.homeFile), original);
        assert.equal(existsSync(completionFile), false);
        return;
      }
      if (state === 'outcome-unknown') {
        assert.equal(readdirSync(dirname(fixture.homeFile)).some(name => /^home\.json\..+\.tmp$/.test(name)), false);
      }
      assert.equal(runRoomMigration({ ...fixture, completionFile }).released, true);
      await settleFixture(t, fixture);
    });
  }
});

test('Room 离线恢复后读回备份时刻的原回执并只结算一次', {timeout:120_000}, async t => {
  const root = workspace(t);
  const fixture = await generateSyntheticRoom(join(root, 'fixture'), 'pending-receipt');
  const { planId, operationId, feeds, nextInput } = fixture.oracle;
  const backedUpArrival = read(fixture.homeFile).plannedExecutions[operationId];
  assert.equal(backedUpArrival.status, 'completed');
  const plan = planFor(fixture);
  const backup = join(root, 'backup');
  // 此目录只有关闭后的合成服务。恢复器自己的绑定及停写检查照常执行。
  const options = { probe() {} };
  createOfflineBackup(plan, backup, options);
  await settleFixture(t, fixture);
  assert.equal(read(join(fixture.data, 'life/life.json')).currentPlan.cursor, 2);
  restoreOfflineBackup(plan, backup, join(root, 'before-restore'), options);
  const restored = read(join(fixture.data, 'life/life.json')).currentPlan;
  assert.deepEqual([restored.id, restored.operationId, restored.cursor], [planId, operationId, 0]);
  const restoredBody = read(fixture.homeFile);
  assert.deepEqual(restoredBody.plannedExecutions[operationId], backedUpArrival);
  assert.equal(restoredBody.counts.feed, feeds);
  assert.equal(Object.hasOwn(restoredBody.plannedExecutions, nextInput.operationId), false);
  await settleFixture(t, fixture);
});
// 双恢复互斥和恢复后的单次结算参见 ../migrate/concurrency.test.mjs 与 ../migrate/settlement.test.mjs。

test('Room 迁移在两次写入间崩溃可续做且完成后才放行', {timeout:120_000}, async t => {
  const root = workspace(t);
  const fixture = await generateSyntheticRoom(join(root, 'fixture'), 'legacy-body');
  const completionFile = join(root, 'completion.json');
  const bodyTarget = join(root, 'body-target'), planTarget = join(root, 'plan-target');
  let crash = true;
  const steps = {
    'body-references': {
      reached: () => existsSync(bodyTarget) && readFileSync(bodyTarget, 'utf8') === 'body\n',
      apply: () => writeFileSync(bodyTarget, 'body\n', { flag: 'wx' }),
    },
    'plan-references': {
      reached: () => existsSync(planTarget) && readFileSync(planTarget, 'utf8') === 'plan\n',
      apply() {
        assert.equal(existsSync(completionFile), false);
        if (crash) throw Error('合成中断');
        writeFileSync(planTarget, 'plan\n', { flag: 'wx' });
      },
    },
  };
  const run = () => runRoomMigration({ ...fixture, completionFile }, steps);
  assert.throws(run, /合成中断/);
  assert.ok(existsSync(bodyTarget));
  assert.equal(existsSync(planTarget), false);
  assert.equal(existsSync(completionFile), false);
  crash = false;
  assert.deepEqual(run(), {
    applied: ['plan-references', 'completion'], skipped: ['default-layout', 'body-references'], released: true,
  });
  assert.deepEqual(read(completionFile).completed, ['default-layout', 'body-references', 'plan-references']);
});
