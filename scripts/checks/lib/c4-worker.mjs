import assert from 'node:assert/strict';
import {join, dirname} from 'node:path';
import {realpathSync} from 'node:fs';
import {probePort} from '../../measure/lib/confinement.mjs';
import {open} from './c4-profile.mjs';
import {read, save} from './c4-packages.mjs';
import {entries, checkMissing, discover, rawLog, talk} from './c4-sessions.mjs';
import {diskHome, paused, resumeWrite, seed, dataChecks, storageManifest} from './c4-data.mjs';
import {runScenario, scenarioStages} from './c4-scenarios.mjs';
import {FixtureUnavailable, reply, verifyFiles} from './c4-fixture.mjs';

assert.ok(process.versions.electron && process.env.ELECTRON_RUN_AS_NODE === '1');
const dir = dirname(realpathSync(process.cwd()));
assert.equal(process.env.HOME, join(dir, 'home'));
const state = read(join(dir, 'state.json')), input = read(join(dir, 'input.json')), {phase} = input;
const report = {checks:[]}, output = join(dir, 'phase.json');
function record(item, status, reason, evidence) {
  report.checks.push({item, status, reason, evidence});
  save(output, report);
}
async function check(name, fn, success = 'OK') {
  try { const evidence = await fn(); record(name, '通过', success, evidence); }
  catch (error) {
    const detail = String(error.message ?? error.code);
    if (input.scenario && error instanceof FixtureUnavailable) {
      report.unavailable = detail;
      record(name, '未适用', detail);
      return;
    }
    const reason = detail.match(/^(?:timeout: )?([A-Z][A-Z0-9_]+)(?:\n|$)/)?.[1] ?? 'CHECK_FAILED';
    record(name, '失败', reason, detail);
    throw error;
  }
}
const pending = (key, reason) => record(key, '待候选版', reason);
const cleanup = new AsyncDisposableStack();
let p;
async function ordinary(create) {
  const {ctx, workspace} = p;
  if (create) state.standard = (await ctx.sessionController.create({workspaceId:workspace.id, agentPreset:'standard'})).sessionId;
  const {agent} = await ctx.sessionController.resolveAgent(state.standard);
  assert.equal(ctx.agentPresets.presetForSession(agent.session), 'standard');
  await talk(p, phase + (create ? '_before' : '_ordinary'), agent);
  if (!create) {
    assert.ok(!ctx.get('petCore'));
    assert.ok(agent.session.snapshotEvents().some(e => e.type === 'assistant/message' &&
      e.data.message.content.some(block => block.text === reply + '_standard-control_before')));
  }
}
async function exercise() {
  const {ctx} = p;
  if (input.scenario) {
    const stage = scenarioStages[phase];
    await check(input.scenario + '.' + stage, () => runScenario(input.scenario, phase, p, state),
      'VERIFIED_' + input.scenario.toUpperCase().replaceAll('-', '_') + '_' + stage.toUpperCase());
    return;
  }
  if (phase === 'hot-uninstall' || phase === 'cold-uninstall') {
    if (phase === 'hot-uninstall') {
      // A fresh host lets us exercise cold resolution of the recorded preset
      // sessions immediately after removing the loaded plugin from a live host.
      await check('before-removal', async () => {
        const {agent} = await ctx.sessionController.resolveAgent(state.standard);
        await talk(p, 'before_removal', agent);
      });
      await check('remove-bundle-rows', p.unload);
    } else assert.ok(!ctx.get('petCore'));
    await check('ordinary', () => ordinary(false));
    await check('exports', () => verifyFiles(join(p.root, '.chatpet')));
    if (!state.newSessions.length) pending('missing-presets', 'CANDIDATE_PRESETS_ABSENT');
    await checkMissing(p, state.newSessions, check);
    return;
  }
  if (phase === 'standard-control') {
    await check('ordinary-control', () => ordinary(true));
    return;
  }
  if (phase === 'mirror-restart') {
    await check('restart-mirror', () => paused(p, state.old.home, state.old.home));
    return;
  }
  if (phase === 'downgrade') {
    await check('paused-mirror', () => paused(p, state.old.home, state.candidateDisk));
    if (state.newSessions.length) await check('split-mirror', () => assert.notEqual(state.old.home, state.candidateDisk));
    else pending('split-mirror', 'CANDIDATE_PRESETS_ABSENT');
    await checkMissing(p, state.newSessions, check);
    if (!state.newSessions.length) pending('missing-presets', 'CANDIDATE_PRESETS_ABSENT');
  }
  const expected = phase === 'downgrade' ? state.old : phase === 'reupgrade' ? state.upgraded : undefined;
  const ids = await entries(p, phase, expected, check);
  if (phase === 'baseline' || phase === 'candidate') {
    await check('compact', async () => {
      const agent = ctx.agents.get(ids.home);
      await talk(p, phase + '_before_compact', agent);
      const count = p.streams.length, engine = ctx.agentPresets.serviceFor(agent, 'compaction');
      const checkpoint = await engine.compactNow(agent, AbortSignal.timeout(60000));
      assert.ok(checkpoint?.shadowedSeqs.length && p.streams.slice(count).some(s => s.purpose === 'compaction'));
      assert.ok(await ctx.sessions.flush(agent.session));
      const {events} = await rawLog(p, agent.id);
      const summary = events.findLast(e => e.type === 'compaction/summary');
      assert.ok(summary && checkpoint.shadowedSeqs.every(seq => events.some(e => e.seq === seq)));
      (state.compactions ??= {})[phase] = summary.seq;
      return {session:agent.id, seq:summary.seq};
    });
  } else {
    await check('prior-compaction', async () => {
      const seq = state.compactions[phase === 'downgrade' ? 'baseline' : 'candidate'];
      const {events} = await rawLog(p, ids.home);
      assert.ok(events.some(e => e.seq === seq && e.type === 'compaction/summary'));
    });
  }
  if (phase === 'baseline') {
    state.old = ids;
    state.baselinePresets = p.presets;
    await check('seed-baseline', () => seed(p, state));
    state.baselineList = p.sessionIds();
    await check('baseline-paused', () => paused(p, ids.home, ids.home));
  } else if (phase === 'candidate') {
    state.upgraded = ids;
    await check('storage-versions', () => assert.deepEqual(storageManifest(p), state.manifest));
    await check('list-difference', async () => {
      state.newSessions = await discover(p, state, ids);
      assert.ok(state.newSessions.length || /^0\.[0-9]\./.test(input.version), 'expected-companion-presets');
      return {before:state.baselineList, after:p.sessionIds(), sessions:state.newSessions};
    });
    if (!state.newSessions.length) pending('new-pointers', 'CANDIDATE_PRESETS_ABSENT');
    await check('candidate-paused', () => paused(p, ids.home, ids.home));
    state.candidateDisk = diskHome(p);
  } else if (phase === 'downgrade') {
    await check('paused-after-open', () => paused(p, state.old.home, state.candidateDisk));
    await dataChecks(p, state, check);
    await check('resumed-write', () => resumeWrite(p, ids.home));
  } else {
    assert.equal(phase, 'reupgrade');
    await check('reused-pointers', () => {
      assert.deepEqual(new Set(p.sessionIds()), new Set(state.baselineList.concat(state.newSessions.map(s => s.id))));
      return ids;
    });
    if (!state.newSessions.length) pending('companion-pointer-reuse', 'CANDIDATE_PRESETS_ABSENT');
  }
  report.ids = ids;
}
try {
  await check('confinement', async () => {
    const probe = await probePort(input.probe);
    assert.ok(probe.denied, 'unconfined-port-' + probe.code);
    return probe.code;
  });
  await check('host-profile', async () => {
    p = await open(input, state, cleanup);
    report.host = p.version;
    return {version:p.version, presets:p.presets};
  });
  await exercise();
  assert.deepEqual(p.trace.blocked, []);
  save(join(dir,'state.json'), state);
} catch (error) {
  record('phase', '失败', 'HOST_PHASE_FAILED', String(error.message ?? error.code));
  process.exitCode = 1;
} finally {
  try { await cleanup.disposeAsync(); }
  catch (error) { record('dispose','失败','DISPOSE_FAILED',String(error)); process.exitCode = 1; }
  report.completed = !process.exitCode;
  save(output, report);
}
