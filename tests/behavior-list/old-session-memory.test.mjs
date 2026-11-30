import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {Context} from '@deepseek-ai/cordis';
import LlmRuntime, {LlmAdapter, createSystemMessage, createUserMessage} from '@deepseek-ai/dsh-llm';
import {Session, SESSION_FORMAT_VERSION} from '@deepseek-ai/dsh-session';
import {renderPrompt, renderContextSections, joinContextSections} from '@deepseek-ai/dsh-system-prompt';
import {companionPresets} from '../../dist/src/core/companion-presets.js';
import {fixture, signal} from './fixture.mjs';
import {footer, prepareMemory} from './policy-evidence.mjs';

const oldId = 'old-standard';
const cat = '我的猫叫合成橘子47';
const trip = '下周三去合成青岛88出差';
const catQuestion = '我的猫叫什么来着';
const vagueQuestion = '还记得我们之前聊过什么吗';
const owner = text => createUserMessage({source:{kind:'user'}, content:[{type:'text', text}]});
const messageText = message => message.content.filter(part => part.type === 'text').map(part => part.text).join('\n');
const recalled = messages => messages.filter(m => m.role === 'user' && m.source.kind === 'chatpet-recall');
const hasOriginal = (records, text) => records.some(record => record.conversation?.some(line =>
  line.role === 'user' && line.attribution.sessionId === oldId && line.text === text));

async function legacyFixture(t) {
  const f = await fixture(t, {memory:true, policy:true, life:false, economy:false, openHome:false, intervals:true});
  await f.service('sessionController').create({workspaceId:'world', sessionId:oldId, agentPreset:'standard'});
  const files = f.host.workspace;
  const status = files.sessionStatus.bind(files);
  // v0.9.0 的绑定区内标准主人会话有伙伴资格。只放开这个旧 ID 的预设判断，
  // 保留真实标准预设、目录/成员检查、未归档状态和完整的生产写入路径。
  const eligibility = t.mock.method(files, 'sessionStatus', (session, registry, preset) =>
    status(session, registry, session.id === oldId ? companionPresets.face.id : preset));
  const session = f.agent(oldId).session;
  assert.equal(files.currentPreset(session), 'standard');
  assert.equal(files.sessionStatus(session, f.registry)?.state, 'ready');
  await prepareMemory(f, oldId); // 将 Python/回环环境错误直接交给测试运行器。
  async function upgrade() {
    assert.equal(await f.service('sessions').flush(session), true);
    eligibility.mock.restore();
    await f.restart();
    const restored = f.agent(oldId).session;
    assert.equal(f.host.workspace.currentPreset(restored), 'standard');
    assert.equal(f.host.workspace.sessionStatus(restored, f.registry), null);
    assert.ok(f.workspace.sessionIds.includes(oldId) && !f.registry.archivedSessionIds.includes(oldId));
  }
  return {f, upgrade};
}

async function sayInOld(f, text) {
  const input = owner(text);
  await f.end(await f.begin(oldId, input), 'completed', footer('合成回复'));
  return input;
}

function sourceFor(f, input, sessionId = oldId) {
  return f.host.workspace.runtime.store.all('source').find(row => row.locator === `dsh:${sessionId}:${input.id}`);
}

function workFor(f, input) {
  const source = sourceFor(f, input);
  assert.ok(source, '旧会话的主人原话没有生成 Core 来源');
  return f.host.workspace.runtime.store.get('memory-source-work', source.sourceId);
}

async function bankFact(f, text) {
  const memory = f.service('petMemory');
  const page = await memory.findForOwner('world', text);
  const item = page.items.find(row => row.excerpt.includes(text));
  assert.ok(item, '记忆库定点检索未找到旧原话：' + text);
  const detail = await memory.readForOwner('world', item.id);
  assert.ok(detail.dialogue.some(line => line.role === 'user' && line.text === text),
    '记忆库按 ID 读取缺少主人的完整原话：' + text);
  return item.id;
}

// fixture.begin 的 prompt 只有系统提示，fixture 的简化 session 也不会应用 replace。
// 在全新的当面会话上按 DSH 首步顺序驱动同一组中间件，用原生 Session 和 LLM
// 运行时投影请求，在本地脚本适配器的 stream(options) 入口取证。
async function firstFaceRequest(t, f, query, requestSignal = signal()) {
  const id = await f.create('new-face');
  const agent = f.agent(id);
  const session = agent.session = Session.create(id, undefined, {
    ...agent.session.header, version:SESSION_FORMAT_VERSION, createdAt:Date.now(), isSeeded:false,
  });
  assert.equal(f.host.workspace.currentPreset(session), companionPresets.face.id);
  assert.deepEqual(session.deriveMessages(), []);
  const question = owner(query);
  const turn = 1, step = 1, payload = {agent, turn, step, signal:requestSignal};
  const memory = f.service('petMemory');
  const calls = t.mock.method(memory.connection, 'call');
  const model = new Context();
  t.after(() => model.fiber.dispose());
  await model.plugin(LlmRuntime);
  const llm = model.get('llm');
  let received, sourceId;
  const store = f.host.workspace.runtime.store;
  class Capture extends LlmAdapter {
    async *stream(options) {
      received = options.messages;
      sourceId = sourceFor(f, question, id).sourceId;
      const work = store.require('memory-source-work', sourceId);
      const ack = store.require('memory-ack', sourceId);
      assert.equal(work.state, 'acknowledged', '本轮问题应在模型入口前采集');
      assert.ok(ack.observationId && ack.observationId === work.observationId);
      yield {type:'finish', reason:{kind:'stop'}};
    }
  }
  llm.registerAdapter(['local-fixture'], new Capture());
  agent.status = 'running';
  await f.emit('agent/inbox/inserted', {agent, message:question});
  await f.emit('session/event', session, session.append('turn/start', {turn}));
  const decision = await f.middleware('agent/pre-step', [{...payload, messages:[question]}],
    () => ({kind:'enter', messages:[question]}));
  if (decision.kind === 'reject') return {kind:decision.kind, received};
  assert.equal(decision.kind, 'enter', '新当面会话首步未准入');
  const toolSet = await agent.ctx.tools.resolve({agent, signal:payload.signal});
  try {
    const promptContext = {agent, scope:agent, toolSet, signal:payload.signal};
    const prompt = await f.middleware('system-prompt/assemble', [{}, promptContext],
      () => agent.ctx.systemPrompt.assemble(promptContext));
    session.append('step/start', {turn, step});
    const config = await f.middleware('agent/request', [payload], () => ({provider:'local-fixture', model:'scripted'}));
    const call = await llm.prepareCall(config, payload.signal);
    session.append('system/message', {turn, step, message:createSystemMessage(renderPrompt(prompt))}, {surfaceOp:'append'});
    const sections = renderContextSections(prompt);
    if (sections.length) session.append('user/message', createUserMessage({source:{kind:'runtime-context', form:'snapshot', sections},
      content:[{type:'text', text:joinContextSections(sections)}]}), {surfaceOp:'append'});
    for (const message of decision.messages) session.append('user/message', message, {surfaceOp:'append'});
    const options = {...call.config, sessionId:id, messages:session.deriveMessages(), signal:payload.signal,
      tools:agent.ctx.tools.schemas(agent, toolSet)};
    const stream = await f.middleware('llm/stream', [options], () => call.stream(options));
    for await (const chunk of stream) assert.equal(chunk.type, 'finish', '本地脚本适配器应完成请求');
    assert.ok(received?.some(m => m.id === question.id), '模型适配器没有收到本步真实问题');
  } finally {
    toolSet.dispose();
  }
  // 只读首步这一回的投影，轮末补采以前保存会话缓存。
  const contexts = calls.mock.calls.filter(c => c.arguments[0] === 'context');
  assert.equal(contexts.length, 1, '首步应只调用一次 Memory context：' + (memory.lastError ?? ''));
  const [contextCall] = contexts;
  const packed = await contextCall.result;
  const {query:actualQuery, limit, include_recent} = contextCall.arguments[1];
  assert.equal(actualQuery, query);
  assert.equal(include_recent, true);
  assert.equal(limit, f.host.workspace.companionSettings().memoryRecallCount);
  const context = memory.context(id);
  const reason = {kind:'completed'};
  session.append('step/end', {turn, step, reason});
  await f.emit('session/event', session, session.append('turn/end', {turn, reason}));
  agent.status = 'idle';
  return {kind:decision.kind, packed, context, decision:decision.messages, received, question, sourceId};
}

function assertDelivered(trace, text) {
  assert.equal(trace.kind, 'enter');
  assert.ok(hasOriginal(trace.packed.records, text) && trace.packed.text.includes(text),
    'provider context 打包时丢失旧原话：' + text);
  assert.ok(!trace.packed.records.some(r => r.dependencies.sources.some(s => s.id === trace.sourceId)),
    '首步投影含本轮问题的来源');
  for (const block of [trace.packed.text, trace.context]) assert.ok(!block.includes(trace.sourceId));
  assert.ok(trace.context.includes(text), 'memory.recall 后的会话 context 丢失旧原话：' + text);
  for (const [stage, messages] of [['decision.messages', trace.decision], ['agent/request 后的模型请求', trace.received]]) {
    const block = recalled(messages).find(m => messageText(m).includes(text));
    assert.ok(block, stage + ' 的 chatpet-recall 消息缺少旧原话：' + text);
    assert.ok(recalled(messages).every(m => !messageText(m).includes(trace.sourceId)), stage + ' 的召回块含本轮问题来源');
    assert.ok(messages.indexOf(block) < messages.findIndex(m => m.id === trace.question.id), stage + ' 应在本步问题前送入记忆');
  }
}

for (const [label, query, expected] of [
  ['带关键词', catQuestion, [cat]],
  ['不带关键词', vagueQuestion, [cat, trip]],
]) {
  test('旧标准会话升级后，新当面首轮' + label, async t => {
    const {f, upgrade} = await legacyFixture(t);
    await sayInOld(f, cat);
    await sayInOld(f, trip);
    await upgrade();
    for (const text of [cat, trip]) await bankFact(f, text);
    const trace = await firstFaceRequest(t, f, query);
    for (const text of expected) assertDelivered(trace, text);
  });
}

test('超出 recent 窗口后，带关键词的首轮仍应召回早期猫名', async t => {
  const {f, upgrade} = await legacyFixture(t);
  const limit = f.host.workspace.companionSettings().memoryRecallCount;
  await sayInOld(f, cat);
  await sayInOld(f, trip);
  for (let i = 1; i <= limit; ++i) {
    const later = await sayInOld(f, '窗台第 ' + i + ' 盆薄荷发芽了');
    assert.equal(workFor(f, later)?.state, 'acknowledged', '每条填充原话都应进入 recent 窗口');
  }
  await upgrade();
  await bankFact(f, cat);
  const trace = await firstFaceRequest(t, f, catQuestion);
  assertDelivered(trace, cat);
});

test('未完成的旧轮留有 queued 主人补充，新当面首步补采并召回', async t => {
  const {f, upgrade} = await legacyFixture(t);
  await sayInOld(f, cat);
  const turn = await f.begin(oldId, owner('再补充一下行程'));
  const last = owner(trip);
  // 首步和正常轮末都会 prepare。第二步的主人补充已入队，在轮末前重启。
  await f.step(turn, [last]);
  turn.toolSet.dispose();
  assert.equal(workFor(f, last)?.state, 'queued', '升级前应有真正的待采集来源');
  await upgrade();
  assert.equal(workFor(f, last)?.state, 'queued', '新会话首步之前旧来源应仍在队列');
  const trace = await firstFaceRequest(t, f, vagueQuestion);
  assert.equal(workFor(f, last)?.state, 'acknowledged', '新当面首步 prepare 没有补采旧会话来源');
  await bankFact(f, trip);
  assertDelivered(trace, trip);
});

test('决定 7：升级后普通旧会话的新事实留在原生日志，不能进入伙伴记忆', async t => {
  const {f, upgrade} = await legacyFixture(t);
  await sayInOld(f, cat);
  await upgrade();
  const newer = '我的猫喜欢合成紫毯93';
  const ordinary = await sayInOld(f, newer);
  assert.ok(f.agent(oldId).session.snapshotEvents().some(e => e.type === 'user/message'
    && e.data.id === ordinary.id && messageText(e.data) === newer), '普通会话必须真实接收新事实');
  assert.equal(sourceFor(f, ordinary), undefined, '决定 7：普通会话产生了伙伴来源');
  await bankFact(f, cat);
  const memory = f.service('petMemory');
  const page = await memory.findForOwner('world', newer);
  assert.ok(!page.items.some(row => row.excerpt.includes(newer)), '普通会话的新事实进了记忆库');
  const trace = await firstFaceRequest(t, f, catQuestion);
  assertDelivered(trace, cat); // 正对照：同一原会话在升级前的事实依旧可用。
  assert.ok(!hasOriginal(trace.packed.records, newer) && !trace.context.includes(newer), '普通会话的新事实进入了首步召回');
  for (const messages of [trace.decision, trace.received])
    assert.ok(!messages.some(m => messageText(m).includes(newer)), '普通会话的新事实泄入新当面请求');
});

test('新当面首步暂缓本轮问题，另一会话可补采旧待办，取消或换绑可释放', {timeout:120_000}, async t => {
  for (const action of ['放行', '取消', '换绑']) await t.test(action, async t => {
    const {f, upgrade} = await legacyFixture(t);
    const turn = await f.begin(oldId, owner('再补充一下猫名'));
    const old = owner(cat);
    await f.step(turn, [old]);
    turn.toolSet.dispose();
    await upgrade();
    const memory = f.service('petMemory');
    const other = await f.create('other-face');
    // 首次连接已就绪，但新当面尚未扫队列；另一会话可独立完成同库的 prepare。
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const start = memory.connection.start.bind(memory.connection);
    t.mock.method(memory.connection, 'start', async (...args) => {
      await start(...args);
      entered.resolve();
      await release.promise;
    }, {times:1});
    const controller = new AbortController();
    const pending = firstFaceRequest(t, f, catQuestion, controller.signal);
    let questionId, trace;
    try {
      await Promise.race([entered.promise, pending.then(() => assert.fail('首步未到达等待点'))]);
      const store = f.host.workspace.runtime.store;
      [questionId] = store.require('native-current-inputs', 'new-face');
      assert.equal(store.require('source', questionId).text, catQuestion);
      assert.equal(workFor(f, old).state, 'queued');
      await prepareMemory(f, other);
      const oldWork = workFor(f, old);
      assert.equal(oldWork.state, 'acknowledged');
      assert.equal(store.require('memory-ack', oldWork.sourceId).observationId, oldWork.observationId);
      assert.equal(store.require('memory-source-work', questionId).state, 'queued');
      assert.equal(store.get('memory-ack', questionId), undefined);
      if (action === '取消') controller.abort();
      if (action === '换绑') {
        const path = join(f.root, 'other-bank');
        mkdirSync(path);
        await f.bind(path);
        assert.equal(f.host.workspace.status().target.path, path);
        await memory.findForOwner('world', catQuestion); // 新目录有独立的 provider，两处逻辑库同名。
      }
    } finally {
      release.resolve();
      trace = await pending;
    }
    if (action === '放行') return assertDelivered(trace, cat);
    assert.equal(trace.kind, 'reject');
    assert.equal(trace.received, undefined, '失效首步仍到达模型入口');
    assert.equal(f.host.workspace.runtime.store.get('memory-ack', questionId), undefined);
    if (action === '换绑') {
      const result = await memory.connection.call('validate', {sources:[{id:questionId, revision:'1'}]}, f.host.workspace.storageId());
      assert.equal(result.decision, 'unknown', '新目录的 Memory 收到了旧首步的问题');
      await f.bind(f.repo);
    }
    const store = f.host.workspace.runtime.store;
    assert.equal(store.get('memory-ack', questionId), undefined);
    assert.equal(store.require('memory-source-work', questionId).state, 'queued');
    await prepareMemory(f, other);
    assert.equal(store.require('memory-source-work', questionId).state, 'acknowledged');
    assert.ok(store.require('memory-ack', questionId).observationId);
  });
});
