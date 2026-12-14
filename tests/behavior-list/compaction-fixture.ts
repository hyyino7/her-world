import {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Context} from '@deepseek-ai/cordis';
import type {Agent} from '@deepseek-ai/dsh-agent';
import {createAssistantMessage, createSystemMessage, createUserMessage} from '@deepseek-ai/dsh-llm';
import {Session} from '@deepseek-ai/dsh-session-store';
import {SessionId} from '@deepseek-ai/dsh-session';
import {CompanionCompactionEngine} from '../../src/core/companion-compaction.js';
import {companionPresets} from '../../src/core/companion-presets.js';
import type {createCore} from '../../src/core/index.js';
import {CoreStore, digest} from '../../src/core/storage.js';
import {CompanionPorts} from '../../src/core/tables/companion-ports.js';
import {installMemoryBatch} from '../../src/memory/batch.js';
import {MemoryConnection, type ValidationItem} from '../../src/memory/client.js';
import {createSession,installSessionServices} from '../support/session.js';
import Sessions from '@deepseek-ai/dsh-session-store';

export async function compactionFixture(t: TestContext, life = false, shadowedTokens = 100) {
  const root = mkdtempSync(join(tmpdir(), 'compaction-idle-face-'));
  t.mock.timers.enable({apis: ['Date', 'setInterval'], now: 1_800_000_000_000});
  const store = new CoreStore(root), ctx = new Context();
  await installSessionServices(ctx);
  // The Store registers Session states (request header, tool history); isolate it from the stub `sessions` below.
  await ctx.isolate('sessions').plugin(Sessions);
  const session = createSession('idle-face', [], undefined, ctx.get('sessionData'));
  const selection = {provider: 'fixture', model: 'chat'};
  const binding = {workspaceId: 'repo', path: root, storageId: 'bank', bootId: 'fixture', generation: 1};
  const target = {id: binding.workspaceId, path: root};
  const ready = () => ({state: 'ready', target});
  const connection = new MemoryConnection({dataDir: root, python: '/unused/python'});
  connection.call = async <T>(operation: string, args: Record<string, unknown>) => {
    if (operation === 'summary') return {id: args.material_id ? 'material-memory' : 'checkpoint-memory'} as T;
    assert.equal(operation, 'validate');
    const items = args.items as ValidationItem[] | undefined;
    return (items ? {decisions: Object.fromEntries(items.map(({key}) => [key, 'eligible']))} : {decision: 'eligible'}) as T;
  };
  const memory = {connection, prepare: async () => binding, assertBinding() {}};
  let requestReview!: (id: string, day?: string) => void;
  const host = {native: {memoryFor: () => memory, nativeScopeFor: () => ({...binding, guest: false}),
      registerReviewCompaction: (request: typeof requestReview) => {requestReview = request; return {revoke: async () => {}};},
      companionPorts: new CompanionPorts()},
    workspace: {runtime: {store}, status: ready, sessionStatus: ready, homeScope: () => binding,
      readCompanionHome: () => ({sessionId: session.id}),
      companionConfiguration: () => ({memorySummaryTurns: null, memorySummaryIdleMinutes: 1, memorySummaryMinimumMinutes: 0})}};
  const agent = {id: session.id, session, status: 'idle', ctx, options: selection,
    runMaintenance: async <T>(job: (signal: AbortSignal) => Promise<T>) => job(new AbortController().signal)} as unknown as Agent;
  let modelCalls = 0, stop = async () => {};
  t.after(async () => {await stop(); await ctx.fiber.dispose(); store.close(); rmSync(root, {recursive: true, force: true});});
  await ctx.plugin(scope => {
    scope.provide('petCore', host);
    scope.provide('petWorld', {sessionStatus: ready});
    scope.provide('sessions', {flush: async () => true});
    scope.provide('tokenMeter', {
      measure: () => ({nodes: session.surface.nodes.map(seq => ({seq, tokens: shadowedTokens, heuristicTokens: shadowedTokens}))}),
      estimateMessage: () => 10,
    });
    scope.provide('llm', {async *stream() {
      modelCalls++;
      yield {type: 'block-start', index: 0, blockType: 'text'};
      yield {type: 'block-end', index: 0, block: {type: 'text', text: '我记得合成记录。'}};
      yield {type: 'finish', reason: {kind: 'stop'}};
    }});
  });
  await ctx.plugin(CompanionCompactionEngine, {auto: false});
  const engine = ctx.get('compaction') as CompanionCompactionEngine;
  type TurnEnd = ReturnType<typeof session.append<'turn/end'>>;
  let observe!: (session: Session, event: TurnEnd) => void;
  const batchContext = {agents: {get: () => agent}, sessions: ctx.get('sessions'),
    get: (key: string) => key === 'agentPresets'
      ? {serviceFor: () => engine, composedPreset: () => life ? companionPresets.life.id : companionPresets.face.id} : undefined,
    on(_: string, listener: typeof observe) {observe = listener;}, effect() {}, logger: () => ({warn() {}})};
  if (life) host.native.companionPorts.register('isRunningLifeHome', id => id === session.id);
  stop = installMemoryBatch(batchContext as unknown as Context, host as unknown as ReturnType<typeof createCore>);

  function completeTurn(turn: number) {
    session.append('turn/start', {turn});
    const step = 1;
    if (turn === 1) session.append('system/message', {turn, step, message: createSystemMessage('合成身份')}, {surfaceOp: 'append'});
    const message = createUserMessage({source: {kind: 'user'}, content: [{type: 'text', text: '合成输入 ' + turn}]});
    const input = session.append('user/message', message, {surfaceOp: 'append'});
    store.put('native-user-source', digest([session.id, message.id]), 'fixture-input-' + turn);
    session.append('step/start', {turn, step});
    const reply = session.append('assistant/message', {turn, step, stream: [], message: createAssistantMessage({
      source: selection, content: [{type: 'text', text: '合成回复 ' + turn}],
    })}, {surfaceOp: 'append'});
    session.append('step/end', {turn, step});
    observe(session, session.append('turn/end', {turn, reason: {kind: 'completed'}}));
    return [input.seq, reply.seq];
  }
  async function tick(ms = 1000) {
    t.mock.timers.tick(ms);
    await new Promise<void>(done => setImmediate(done));
  }
  const batch = () => store.require<{turns: number; lastSummary?: {seq: number}; retryAt?: number; failures?: number}>('memory-batch', session.id);
  const material = () => store.get<{state: string}>('companion-compaction-material', session.id);
  return {agent, batch, completeTurn, connection, engine, material, requestReview, modelCalls: () => modelCalls, session, store, tick};
}
