import assert from 'node:assert/strict';
import {talk} from './c4-sessions.mjs';
import {alarm, delivered, diary} from './c4-scenario-life.mjs';
import {runMaterialRoundtrip, runReviewCompactionRoundtrip} from './c4-compaction.mjs';
import {extractDistillRoundtrip} from './c4-data.mjs';

const cases = {'alarm-not-due':alarm, 'delivered-unsettled':delivered, 'diary-before-completion':diary,
  'compaction-material':{run:runMaterialRoundtrip}, 'extract-distill':{run:extractDistillRoundtrip},
  'review-compaction-no-old-replacement':{run:(phase,p,state)=>runReviewCompactionRoundtrip(phase,p,state,false)},
  'review-compaction-old-replacement':{run:(phase,p,state)=>runReviewCompactionRoundtrip(phase,p,state,true)}};
export const scenarioIds = Object.keys(cases);
// Each case keeps one directory across all six cold installs. Roll back both
// before settlement and after the candidate has actually committed a new home.
export const scenarioStages = {baseline:'baseline', candidate:'seed', downgrade:'downgrade',
  settle:'settle', rollback:'rollback', reupgrade:'reupgrade'};

export async function runScenario(id, phase, p, state) {
  const scenario = cases[id];
  if (scenario.run) return scenario.run(phase,p,state);
  const workspace = p.host.workspace;
  const pointer = kind => workspace.runtime.store.get(kind, workspace.storageId())?.sessionId;
  const {resolveCompanionHome} = await p.fromPackage('core/companion-foundation.js');
  const home = () => resolveCompanionHome(p.ctx, p.host);
  if (phase === 'baseline') {
    const old = await home();
    state.oldHome = await talk(p, id + '_baseline', old);
    state.sharedHome = p.presets.includes('chatpet-companion-life');
    const kind = state.sharedHome ? 'companion-life-home' : 'companion-home';
    assert.equal(pointer(kind), state.oldHome, 'BASELINE_POINTER_MISSING');
    return {oldHome:old.id};
  }
  const {agent:old} = await p.ctx.sessionController.resolveAgent(state.oldHome);
  assert.equal(old?.id, state.oldHome, 'LEGACY_AGENT_UNAVAILABLE');
  assert.equal(pointer('companion-home'), state.sharedHome ? undefined : old.id, 'LEGACY_POINTER_CHANGED');
  const ready = () => workspace.sessionStatus(old.session, p.ctx.workspaceRegistry)?.state === 'ready';
  async function retained() {
    assert.equal((await home()).id, old.id, 'HOME_MOVED_BEFORE_SETTLEMENT');
    assert.equal(pointer('companion-life-home'), state.sharedHome ? old.id : undefined, 'NEW_POINTER_COMMITTED_EARLY');
    assert.ok(ready(), 'LEGACY_COMPANION_SCOPE_LOST');
    assert.equal(p.host.native.nativeScopeFor(old.id)?.workspaceId, p.workspace.id, 'LEGACY_NATIVE_SCOPE_LOST');
  }
  async function settledHome() {
    const current = await home();
    if (state.sharedHome) assert.equal(current.id, old.id, 'SHARED_HOME_CHANGED');
    else assert.notEqual(current.id, old.id, 'HOME_DID_NOT_SWITCH');
    assert.equal(p.ctx.agentPresets.presetForSession(current.session), 'chatpet-companion-life', 'NEW_HOME_PRESET_WRONG');
    assert.equal(pointer('companion-life-home'), current.id, 'NEW_POINTER_MISMATCH');
    assert.equal(ready(), state.sharedHome, 'HOME_SCOPE_MISMATCH');
    assert.equal(p.host.native.nativeScopeFor(old.id)?.workspaceId, state.sharedHome ? p.workspace.id : undefined, 'HOME_NATIVE_SCOPE_MISMATCH');
    return current;
  }
  if (phase === 'candidate') {
    assert.equal(pointer('companion-life-home'), state.sharedHome ? old.id : undefined, 'HOME_MOVED_BEFORE_SEED');
    state.receipt = await scenario.seed(p, old);
    if (scenario.holdsHome) {
      await retained();
      await talk(p, id + '_legacy_candidate', old);
      await retained();
    } else {
      state.newHome = await talk(p, id + '_safe_candidate', await settledHome());
    }
  }
  const verify = settled => scenario.inspect(p, old, state.receipt, settled);
  if (phase === 'downgrade' || phase === 'rollback') {
    await verify(phase === 'rollback');
    const legacy = await home();
    assert.equal(legacy.id, old.id, 'DOWNGRADE_OPENED_WRONG_HOME');
    await talk(p, id + '_' + phase, legacy);
    await scenario.onRollback?.(p, phase, state.receipt);
  }
  if (phase === 'settle') {
    await verify(false);
    if (scenario.holdsHome) {
      await retained();
      await scenario.settle(p, old, state.receipt);
      await verify(true);
    }
    const current = await settledHome();
    if (state.newHome) assert.equal(current.id, state.newHome, 'SAFE_POINTER_NOT_REUSED');
    state.newHome = await talk(p, id + '_settled', current);
    state.sessions = p.sessionIds();
  }
  if (phase === 'reupgrade') {
    assert.equal(pointer('companion-life-home'), state.newHome, 'PERSISTED_NEW_POINTER_CHANGED');
    assert.equal(await talk(p, id + '_reupgrade', await settledHome()), state.newHome, 'REUPGRADE_CREATED_ANOTHER_HOME');
    await scenario.afterRestart?.(p, state.receipt);
    assert.deepEqual(new Set(p.sessionIds()), new Set(state.sessions), 'REUPGRADE_CHANGED_SESSIONS');
  }
  const evidence = await verify(['settle','rollback','reupgrade'].includes(phase));
  if (phase === 'settle') state.settledEvidence = evidence;
  if (phase === 'rollback' || phase === 'reupgrade')
    assert.deepEqual(evidence, state.settledEvidence, 'SETTLED_RECEIPT_CHANGED_AFTER_RESTART');
  assert.equal(pointer('companion-home'), state.sharedHome ? undefined : old.id, 'LEGACY_POINTER_CHANGED');
  assert.equal(pointer('companion-life-home'), state.newHome ?? (state.sharedHome ? old.id : undefined), 'COMMITTED_NEW_POINTER_CHANGED');
  return {oldHome:old.id, newHome:state.newHome ?? null, ...evidence};
}
