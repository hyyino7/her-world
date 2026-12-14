import assert from 'node:assert/strict';
import {companionPresets} from '../../src/core/companion-presets.js';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test, {type TestContext} from 'node:test';
import type {Agent} from '@deepseek-ai/dsh-agent';
import type {Context} from '@deepseek-ai/cordis';
import {createUserMessage} from '@deepseek-ai/dsh-llm';
import {createSession} from '../support/session.js';
import {SessionId} from '@deepseek-ai/dsh-session';
import type {PetCoreHost} from '../../src/core/index.js';
import {CoreRecords} from '../../src/core/records.js';
import type {CoreRuntime} from '../../src/core/runtime.js';
import type {CoreWorkspace, HomeBinding} from '../../src/core/workspace.js';
import {apply} from '../../src/core/native/agent.js';
import {CoreNative} from '../../src/core/native/conversation.js';
import {measureSwitches} from '../../src/core/native/measure.js';
import {WorldRecall} from '../../src/core/native/recall.js';
import {ENVIRONMENT_CONTEXT, registerWorldPrompt} from '../../src/core/native/prompt.js';
import {createLifeSourceAdapter, registerLifeToolPolicy} from '../../src/living/plan/tool-policy.js';
import {roomHistoryTools} from '../../src/room/plugin.js';
import {emptyHomeState, homeView} from '#feiyu-home';

function marked(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'measure-core-'));
  t.after(() => rmSync(home, {recursive: true, force: true}));
  const env = {DSH_HOME: home, CHATPET_MEASURE_RUN: 'fixture'};
  const write = (run: string) => writeFileSync(join(home, 'measure-run.json'), JSON.stringify({run}));
  return {env, write};
}

test('only an explicit nonempty selection in the marked run can disable rewrites', t => {
  const {env, write} = marked(t);
  const warnings: unknown[][] = [];
  const read = (off?: string) => measureSwitches({...env, CHATPET_MEASURE_OFF: off}, (...args) => warnings.push(args));
  assert.deepEqual([...read()], []);
  assert.deepEqual([...read('')], []);
  assert.equal(warnings.length, 0);
  assert.deepEqual([...read('slim')], []);
  write('different');
  assert.deepEqual([...read('slim')], []);
  assert.equal(warnings.length, 2);
  write('fixture');
  assert.throws(() => read('slim,typo'), /unknown/);
  const switches = read('retire, slim');
  assert.deepEqual([...switches], ['retire', 'slim']);
  assert.equal('add' in switches, false);
  assert.equal(warnings.length, 3);
});

test('opening retains eligible same-bank nodes and withdraws other bindings and unavailable evidence', async () => {
  const session = createSession('recall');
  const recall = new WorldRecall();
  session.append('turn/start', {turn:1});
  session.append('step/start', {turn:1,step:1});
  const insert = (bank: string, text: string) => session.append('user/message', recall.prepare(session, bank, text,
    {sources:[{id:text,revision:'1'}],memories:[]}), {surfaceOp:'append'}).seq;
  const visible = () => session.surface.nodes.filter(seq => session.eventAt(seq)?.type === 'user/message');
  const first = insert('one', 'first'), second = insert('one', 'second'), foreign = insert('two', 'other binding');
  await recall.request(session, 1, 1, 'one', async items => Object.fromEntries(items.map(item => [item.key,'eligible'])), () => true);
  assert.deepEqual(visible(), [first, second]);
  assert.ok(!visible().includes(foreign));
  await recall.request(session, 1, 1, 'one', async () => ({[String(first)]:'ineligible',[String(second)]:'unknown'}), () => true);
  assert.deepEqual(visible(), []);
});

async function runHistory(t: TestContext, off: string, upstreamSeries = false) {
  const {env, write} = marked(t);
  write('fixture');
  const id = SessionId('home');
  const session = createSession(id, [], {isSeeded:false, createdAt:0, agentPreset:companionPresets.life.id});
  const native = Object.assign(new CoreNative({} as CoreRuntime), {
    measureOff: measureSwitches({...env, CHATPET_MEASURE_OFF: off}, () => {}),
    tools: () => [], observeInputs: () => [], begin: async () => {}, finish() {}, finishTurn: async () => {},
  });
  const events = new Map<string, Function[]>();
  let masked = false;
  const status = {state: 'ready', target: {id: 'world', path: env.DSH_HOME}};
  const binding: HomeBinding = {workspaceId: status.target.id, path: status.target.path, storageId: 'bank', bootId: 'fixture', generation: 0};
  mkdirSync(join(binding.path, '.chatpet', 'diary'), {recursive: true});
  const workspace = {currentPreset: () => session.header.agentPreset, status: () => status, storageId: () => binding.storageId,
    homeScope: () => binding, companionSettings: () => ({memoryIdleRefreshHours:24}), runtime: {
      config: {dataDir: join(binding.path, 'core')}, identity: () => ({displayName:'Fixture'}),
    }} as unknown as CoreWorkspace;
  const records = new CoreRecords(workspace, native);
  const host = {native, workspace, records} as unknown as PetCoreHost;
  const tools = {getAll: () => [{name: 'bash'}], register() {}, include: () => () => {}, guard: () => () => {},
    restrict() { masked = true; return () => { masked = false; }; }};
  const ctx = {on(name: string, fn: Function) {
    events.set(name, [...events.get(name) ?? [], fn]); return () => {};
  }, effect: (fn: Function) => fn(), emit() {}, tools, agents: new Map(), logger: () => ({warn() {}}),
  get: (name: string) => name === 'tokenMeter' ? {estimateMessage: () => 10} : undefined} as unknown as Context;
  const agent = {id: session.id, session, ctx: {tools}, status: 'idle', inbox: {nextTurn: [], nextStep: []},
    runMaintenance: (fn: Function) => fn(new AbortController().signal)} as unknown as Agent;
  (ctx.agents as unknown as Map<string, Agent>).set(agent.id, agent);
  for (const tool of roomHistoryTools) native.toolTable.register(tool);
  registerLifeToolPolicy(ctx, native.toolTable);
  const adapter = createLifeSourceAdapter(ctx, host, () => true);
  native.sourceTable.register(adapter);
  const stop = apply(ctx, host, {sessionStatus: () => status} as any);
  t.after(async () => { await stop(); await records.close(); });
  const hook = (name: string) => events.get(name)!.at(-1)!;
  let decision;
  for (let turn = 1; turn <= 3; turn++) {
    const message = createUserMessage({source: {kind: 'dsh-world-life'}, content: [{type: 'text', text: 'SYNTHETIC_life'}]});
    session.append('turn/start', {turn});
    session.append('user/message', message, {surfaceOp: 'append'});
    session.append('step/start', {turn, step: 1});
    const step = {agent, turn, step: 1, messages: [message], signal: new AbortController().signal};
    decision = await hook('agent/pre-step')(step, async () => ({kind: 'enter', messages: [], startsRequestSeries: upstreamSeries}));
    for (const message of decision.messages) session.append('user/message', message, {surfaceOp:'append'});
    if (turn === 3) {
      for (const name of [ENVIRONMENT_CONTEXT, 'chatpet.identity']) {
        session.append('user/message', createUserMessage({source: {kind: 'runtime-context', form: 'snapshot',
          sections: [{name, text: 'SYNTHETIC_old'}]}, content: [{type: 'text', text: 'SYNTHETIC_old'}]}), {surfaceOp: 'append'});
      }
    }
    await hook('agent/request')(step, async () => ({}));
    if (turn === 1) {
      const callId = 'synthetic-call' as any;
      session.append('tool/call', {turn, step: 1, callId, name: 'room_state', arguments: '{}'});
      session.append('tool/result', {turn, step: 1, message: {role: 'tool', id: 'result' as any, toolCallId: callId,
        source: {kind: 'tool', callId}, content: [{type: 'text', text: JSON.stringify(homeView(emptyHomeState(1000), 1000))}]}}, {surfaceOp: 'append'});
    }
    if (turn === 3) break;
    const event = session.append('turn/end', {turn, reason: {kind: 'completed'}});
    await hook('session/event')(session, event);
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(records.forWorkspace(binding.workspaceId).ready, true);
  const visible = session.surface.nodes.map(seq => session.eventAt(seq));
  const allowed = adapter.branches.life!.toolPolicy!.allows!({name: 'bash'} as any, {} as any, {} as any);
  return {series: decision.startsRequestSeries, masked, allowed, projections: session.snapshotEvents().filter(e => String(e.type) === 'compaction/prune').length,
    overview: visible.some(e => e?.type === 'tool/result' && JSON.parse((e.data.message.content[0] as any).text).view === 'overview'),
    dynamic: visible.some(e => e?.type === 'user/message' && e.data.source.kind === 'runtime-context' && e.data.source.form === 'snapshot' && e.data.source.sections[0].name === ENVIRONMENT_CONTEXT)};
}

test('native hooks isolate slim landing, snapshot retirement, Life mask and the first-step series flag', async t => {
  const baseline = {series: true, masked: true, allowed: false, projections: 1, overview: true, dynamic: false};
  for (const [off, change] of Object.entries({'': {}, slim: {projections: 0, overview: false}, retire: {dynamic: true},
    lifeTools: {masked: false}, series: {series: false}})) {
    assert.deepEqual(await runHistory(t, off), {...baseline, ...change}, off);
  }
  assert.deepEqual(await runHistory(t, 'series', true), baseline, 'preserve the upstream series flag');
});

test('a changed fixed prompt preserves the decision from the native loop when series is disabled', async t => {
  const {env, write} = marked(t);
  write('fixture');
  for (const off of ['', 'series']) {
    const flags = measureSwitches({...env, CHATPET_MEASURE_OFF: off}, () => {});
    const hooks = new Map<string, Function>();
    const ctx = {
      get: () => ({native: {measureOff: flags}, workspace: {currentPreset: () => companionPresets.face.id}}),
      effect() {},
      on(name: string, listener: Function) { hooks.set(name, listener); return () => {}; },
    } as unknown as Context;
    const agent = {ctx: {systemPrompt: {section: () => () => {}, assemble: () => ({})}}} as unknown as Agent;
    const dispose = registerWorldPrompt(ctx, 'synthetic.section', 1, () => 'SYNTHETIC_fixed');
    try {
      await hooks.get('system-prompt/assemble')!({}, {agent}, async () => ({}));
      for (const upstream of [false, true]) {
        const decision = await hooks.get('agent/pre-step')!({agent}, async () => ({kind: 'enter', startsRequestSeries: upstream}));
        assert.equal(decision.startsRequestSeries, off === 'series' ? upstream : true);
      }
    } finally { dispose(); }
  }
});
