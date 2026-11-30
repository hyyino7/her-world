#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs, { copyFileSync, existsSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { mock } from 'node:test';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { content, generateSynthetic, value } from './synthetic-companion.mjs';
import { cordisFixture } from '../../tests/behavior-list/entries-lifecycle.test.mjs';
import { offlineFixture } from '../../tests/migrate/offline-helpers.mjs';
import { read } from '../../tests/migrate/helpers.mjs';

const epoch = Date.parse('2026-01-02T12:00:00Z');
const dining = [2.1, 4.5];
const sofa = { room: 'living', spot: 'sofa' };
const stepId = '合成步骤_817';
const feed = { id: stepId, kind: 'body', activity: '合成投喂', action: 'feed' };
export const roomExpectations = Object.freeze({
  walking: '按原到达时间走到沙发，命令事实只留一份',
  dwelling: '原停留期限结束后仍在沙发，命令事实只留一份',
  sleeping: '保持睡眠和原入睡时间，睡眠事实只留一份',
  'going-to-bed': '按原到达时间抵达床后入睡，睡眠事实只留一份',
  'plan-paused': '经过原期限仍暂停，保留原游标和身体执行号',
  'pending-admission': '主人动作结束后原步骤准入，投喂只生效一次',
  'pending-receipt': '消费原到达回执后续行，后继投喂只生效一次',
  'outcome-unknown': '没有回执时原步骤保持等待核对，投喂零次',
  'garden-pending': '原园艺操作完成，一份结算回执，目标菜畦已耕地',
  'ended-on-furniture': '原活动完成，仍坐在沙发，重试不重新占用活动',
  'wallet-adopted': '钱包保持已采用，原赠送只入账一次',
  'wallet-unadopted': '菜园由身体文件保留，原耕地只生效一次，钱包仍未采用',
  'legacy-body': '只读回旧目录的落点，重试返回原落点事实',
  'both-body-files': '继续用旧目录落点，另一份身体文件保留原落点',
  corrupt: '保留坏档原件，拒绝放行',
});

// Room 阶段共用一个测试时钟。挂载夹具的定时回调由它持有，演练用公开入口推进。
export async function withRoomRuntime(fixture, clock, work, { legacyGarden = false, plan = false } = {}) {
  const cleanups = [];
  const t = {
    mock: { timers: { enable: ({ now }) => clock.timers.enable({ apis: ['Date', 'setTimeout'], now }) } },
    after: cleanup => cleanups.push(cleanup),
  };
  try {
    const runtime = await cordisFixture(t, {
      existing: { ...fixture, registry: { workspaces: [], archived: [] } },
      now: fixture.at,
      legacyGarden,
      order: [...(legacyGarden ? [] : ['economy']), 'body', ...(plan ? ['life'] : [])],
    });
    runtime.model = async () => 'Synthetic reply';
    return await work(runtime, time => clock.timers.setTime(Math.ceil(time)));
  } finally {
    try {
      for (const cleanup of cleanups.reverse()) await cleanup();
    } finally { clock.timers.reset(); }
  }
}

export const requestFor = (state, input) => ({
  input, requestId: `SYNTHETIC_ROOM_817-${state}`,
});
export function roomAction(runtime, fixture, { input, requestId }) {
  return runtime.body.roomAction(runtime.id, input, '主人', {
    requestId, actor: { kind: 'owner', id: fixture.config.ownerActorId, channel: 'room' },
  });
}
export async function readPlan(runtime) {
  const { plan } = await runtime.life.readPlan(runtime.id);
  return plan;
}
export async function executeStep(runtime, requestId) {
  const { revision, plan } = await runtime.life.readPlan(runtime.id);
  return runtime.life.worldCommands.executePlanStep({
    workspaceId: runtime.id, requestId, expectedRevision: revision,
    planId: plan.id, stepId: plan.steps[plan.cursor].id,
  });
}
async function planDraft(runtime, steps) {
  await runtime.enable();
  const { revision } = await runtime.life.readPlan(runtime.id);
  return runtime.life.updatePlan(runtime.id, revision, {
    goal: 'SYNTHETIC_ROOM_PLAN_817', reason: content.profile, steps,
    nextConsiderAt: '2099-01-01T00:00:00Z',
  });
}

async function preparePlan(state, fixture, runtime, setTime) {
  const { id, body, life } = runtime;
  const admission = state === 'pending-admission';
  const unknown = state === 'outcome-unknown';
  if (admission) await body.act(id, 'pet', 'SYNTHETIC_ROOM_TOUCH_817', 'desktop');
  const feeds = read(fixture.homeFile).counts.feed;
  const steps = state === 'plan-paused' ? [{ id: stepId, kind: 'hold', activity: '合成停留', durationMinutes: 1 }]
    : state === 'pending-receipt' ? [{ id: stepId, kind: 'move', activity: '合成到达', ...sofa }, { ...feed, id: '合成后继_817' }]
      : [feed];
  const saved = await planDraft(runtime, steps);
  const operationId = `life:${saved.plan.id}:${stepId}`;
  const requestId = `SYNTHETIC_ROOM_STEP_817-${state}`;
  if (unknown) {
    // 只在合成 Body 检查点制造一次真实写入故障，Plan 的等待记录由公开命令写入。
    const rename = fs.renameSync;
    let temporaryHome;
    const fault = mock.method(fs, 'renameSync', (from, to) => {
      if (to === fixture.homeFile && !temporaryHome) {
        temporaryHome = from;
        throw Error('SYNTHETIC_BODY_COMMIT_817');
      }
      return rename(from, to);
    });
    try {
      const result = await executeStep(runtime, requestId);
      assert.equal(result.ok, false);
      assert.equal(result.error.code, 'OUTCOME_UNKNOWN');
      assert.equal(result.error.operationId, operationId);
      assert.ok(temporaryHome);
    } finally {
      fault.mock.restore();
      if (temporaryHome) rmSync(temporaryHome, { force: true });
    }
  } else {
    await executeStep(runtime, requestId);
  }
  const plan = await readPlan(runtime);
  assert.equal(plan.operationId, operationId);
  assert.equal(plan.cursor, 0);
  const baseline = { operationId, planId: plan.id, feeds, steps: plan.steps };
  if (state === 'plan-paused') {
    const until = Date.parse(plan.execution.until);
    await life.controlPlan(id, plan.revision, 'pause', 'SYNTHETIC_ROOM_PAUSE_817');
    assert.equal((await readPlan(runtime)).status, 'paused');
    return { ...baseline, until };
  }
  if (admission) {
    assert.equal(plan.admissionWait?.operationId, operationId);
    assert.equal(await body.inspectPlanned(id, operationId), undefined);
    const { kind, activity, action } = feed;
    return { ...baseline, input: { operationId, kind, activity, action },
      admissionRequestId: plan.admissionWait.requestId, until: read(fixture.homeFile).reactionUntil };
  }
  if (unknown) {
    assert.equal(plan.status, 'waiting');
    assert.match(plan.replanReason, /SYNTHETIC_BODY_COMMIT_817/);
    assert.equal(await body.inspectPlanned(id, operationId), undefined);
    return baseline;
  }

  assert.equal(plan.execution.status, 'running');
  const arriveAt = read(fixture.homeFile).route.arriveAt;
  setTime(Math.floor(arriveAt) - 1);
  assert.equal((await body.inspectPlanned(id, operationId)).status, 'running');
  setTime(arriveAt + 1);
  const arrival = await body.inspectPlanned(id, operationId);
  assert.equal(arrival.status, 'completed');
  assert.equal((await readPlan(runtime)).cursor, 0);
  const { input } = read(fixture.homeFile).plannedExecutions[operationId];
  const { id: nextStepId, kind, activity, action } = steps[1];
  const nextInput = { operationId: `life:${plan.id}:${nextStepId}`, kind, activity, action };
  return { ...baseline, arriveAt, arrival, input, nextInput };
}

async function prepareBody(state, fixture, runtime, setTime) {
  const { id, body } = runtime;
  const home = () => read(fixture.homeFile);
  await roomAction(runtime, fixture, requestFor(`${state}-start`, { action: 'place', pos: dining }));
  if (state === 'garden-pending' || state === 'wallet-unadopted') {
    const garden = (await body.garden(id, 'state')).garden;
    const input = { type: 'till', plotId: garden.plots[0].id, requestId: `SYNTHETIC_ROOM_GARDEN_817-${state}` };
    assert.equal(garden.plots[0].tilled, false);
    assert.equal((await body.garden(id, 'control', input)).accepted, true);
    setTime(home().route.arriveAt + 1);
    const pending = (await body.garden(id, 'state')).garden.care.task;
    assert.equal(pending.requestId, input.requestId);
    assert.equal(pending.phase, 'working');
    const jobId = pending.id;
    assert.ok(jobId);
    const until = home().dwell.until;
    if (state === 'wallet-unadopted') {
      setTime(until + 1);
      const result = await body.garden(id, 'state');
      assert.equal(result.garden.plots[0].tilled, true);
      assert.equal(result.garden.care.receipts.find(row => row.requestId === input.requestId).status, 'completed');
    }
    return { input, jobId, until };
  }
  if (state === 'ended-on-furniture') {
    const until = Date.now() + 45_000;
    const input = { operationId: 'SYNTHETIC_ROOM_FURNITURE_817', kind: 'room', activity: '合成坐下', ...sofa,
      until: new Date(until).toISOString() };
    await body.startPlanned(id, input);
    setTime(home().route.arriveAt + 1);
    assert.equal((await body.inspectPlanned(id, input.operationId)).status, 'running');
    setTime(until + 1);
    assert.equal((await body.inspectPlanned(id, input.operationId)).status, 'completed');
    assert.equal(home().pose, 'sit');
    return { input, until };
  }

  const sleep = state === 'sleeping' || state === 'going-to-bed';
  const request = requestFor(state, sleep ? { action: 'sleep' } : { action: 'command', ...sofa });
  const { fact } = await roomAction(runtime, fixture, request);
  const arriveAt = home().route.arriveAt;
  if (sleep) assert.equal(home().sleepPending, true);
  const arrived = state === 'sleeping' || state === 'dwelling';
  setTime(arrived ? arriveAt + 1 : (Date.now() + arriveAt) / 2);
  const { home: view } = await body.snapshot(id);
  const target = sleep ? { room: 'her_room', spot: 'bed' } : sofa;
  const destination = view.layout.spots[target.room][target.spot].pos;
  if (arrived) {
    assert.equal(home().route, null);
    assert.equal(home().asleep, sleep);
  } else {
    assert.equal(home().route.arriveAt, arriveAt);
    assert.notDeepEqual(view.her.pos, destination);
  }
  return { request, fact, arriveAt, until: home().dwell?.until, sleepStartedAt: home().sleepStartedAt,
    counts: view.env.counts, destination, ...(arrived ? {} : { midRoutePos: view.her.pos }) };
}

function emptyOutput(out) {
  const path = resolve(out);
  mkdirSync(path, { recursive: true });
  assert.equal(readdirSync(path).length, 0, '合成存档输出目录必须为空');
  return realpathSync(path);
}

function offlineBase(out) {
  // 现有离线夹具在进入异步初始化前同步选择临时目录；绑定写入的是绝对路径。
  const name = process.platform === 'win32' ? 'TEMP' : 'TMPDIR';
  const previous = process.env[name];
  process.env[name] = out;
  try { return offlineFixture({ after() {} }, false); }
  finally {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  }
}

export async function generateSyntheticRoom(out, state) {
  assert.ok(Object.hasOwn(roomExpectations, state), '未知的合成 Room 状态');
  out = emptyOutput(out);
  const legacy = ['legacy-body', 'both-body-files', 'wallet-unadopted'].includes(state);
  const offline = legacy || state === 'corrupt';
  const base = offline ? await offlineBase(out) : await generateSynthetic(out);
  const currentHome = join(base.data, 'behavior/home.json');
  const legacyHome = join(base.data, 'life/home.json');
  const fixture = { ...base, homeFile: currentHome, at: offline ? epoch : Date.now(), state, expected: roomExpectations[state] };
  if (state === 'corrupt') {
    mkdirSync(dirname(currentHome), { recursive: true });
    writeFileSync(currentHome, '{"SYNTHETIC_ROOM_BROKEN_817":');
  } else {
    const plan = ['plan-paused', 'pending-admission', 'pending-receipt', 'outcome-unknown'].includes(state);
    if (state === 'legacy-body' || state === 'both-body-files') {
      await withRoomRuntime(fixture, mock, async runtime => {
        await roomAction(runtime, fixture, requestFor('inactive-file', { action: 'place', pos: [1, 6] }));
      }, { legacyGarden: true });
      mkdirSync(dirname(legacyHome), { recursive: true });
      if (state === 'both-body-files') copyFileSync(currentHome, legacyHome);
      else renameSync(currentHome, legacyHome);
      fixture.homeFile = legacyHome;
    }
    await withRoomRuntime(fixture, mock, async (runtime, setTime) => {
      if (plan) {
        await roomAction(runtime, fixture, requestFor(`${state}-start`, { action: 'place', pos: dining }));
        fixture.oracle = await preparePlan(state, fixture, runtime, setTime);
      } else if (state === 'legacy-body' || state === 'both-body-files') {
        const request = requestFor(state, { action: 'place', pos: dining });
        const { fact } = await roomAction(runtime, fixture, request);
        fixture.oracle = { request, fact, pos: dining };
      } else if (state === 'wallet-adopted') {
        const input = { kind: 'gift', itemId: 'food:improved-meal', quantity: 1 };
        const operationId = 'SYNTHETIC_ROOM_GIFT_817';
        await runtime.ownerAction(input, operationId);
        const [fact] = (await runtime.economy.pendingFacts(runtime.id)).filter(row => row.requestId === operationId);
        assert.ok(fact);
        fixture.oracle = { input, operationId, fact };
      } else {
        fixture.oracle = await prepareBody(state, fixture, runtime, setTime);
      }
      fixture.at = Date.now();
    }, { legacyGarden: legacy, plan });
  }
  writeFileSync(join(fixture.out, 'room-expectation.json'),
    JSON.stringify({ state, expected: fixture.expected, at: fixture.at, oracle: fixture.oracle }, null, 2) + '\n');
  return fixture;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const { values } = parseArgs({ options: { out: { type: 'string' }, state: { type: 'string' } } });
    assert.ok(values.out, '用法：--out <空目录> [--state <状态名>]');
    if (values.state) {
      const fixture = await generateSyntheticRoom(values.out, values.state);
      console.log(JSON.stringify({ state: fixture.state, root: fixture.out }));
    } else {
      const out = emptyOutput(values.out);
      const states = {};
      for (const state of Object.keys(roomExpectations)) {
        const fixture = await generateSyntheticRoom(join(out, state), state);
        states[state] = relative(out, fixture.out);
      }
      writeFileSync(join(out, 'room-fixtures.json'), JSON.stringify(states, null, 2) + '\n');
      console.log(JSON.stringify({ generated: Object.keys(states).length }));
    }
  } catch (error) {
    console.error('合成 Room 存档生成失败：', error.message);
    process.exitCode = 1;
  }
}
