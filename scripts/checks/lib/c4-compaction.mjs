import assert from 'node:assert/strict';
import {until} from '../../measure/lib/qq.mjs';
import {rawLog, talk} from './c4-sessions.mjs';

const entries = ['home', 'room'];

export async function compactEntries(p, phase, ids, localized) {
  const checkpoints = {};
  for (const entry of localized ? entries : ['home']) {
    const agent = p.ctx.agents.get(ids[entry]);
    const step = phase + '_compact_' + entry;
    await talk(p, step + '_history', agent, 'SYNTHETIC_C4_HISTORY_' + entry + ' 合成对话里我答应主人整理书架。'.repeat(80));
    const text = localized && phase === 'candidate'
      ? '我答应主人整理书架。合成检查点 ' + entry
      : 'Synthetic baseline checkpoint for the bookshelf ' + entry;
    p.trace.step.id = step;
    p.trace.reply = () => ({text});
    const engine = p.ctx.agentPresets.serviceFor(agent, 'compaction');
    const checkpoint = await engine.compactNow(agent, AbortSignal.timeout(60000));
    assert.ok(checkpoint?.shadowedSeqs.length);
    assert.ok(p.streams.some(s => s.session === agent.id && s.step === step && s.ended && s.purpose === 'compaction'));
    assert.ok(await p.ctx.sessions.flush(agent.session));
    const {events} = await rawLog(p, agent.id);
    const summary = events.find(e => e.seq === checkpoint.summarySeq);
    assert.equal(summary?.type, 'compaction/summary');
    assert.deepEqual(summary.data.summary.map(part => part.text), [text]);
    assert.ok(checkpoint.shadowedSeqs.every(seq => events.some(e => e.seq === seq)));
    checkpoints[entry] = {session:agent.id, seq:summary.seq, text};
  }
  return checkpoints;
}

// 先在旧版 provider 留下一份有来源且确实可读、可回想的英文摘要，供新版验证过滤。
export async function seedOldSummary(p, checkpoint) {
  const {session, seq, text} = checkpoint;
  const memory = p.host.native.memory;
  const binding = await memory.prepare(session);
  const bank = memory.connection;
  const sources = p.host.workspace.runtime.store.get('native-session-sources', session);
  assert.ok(sources?.length, 'BASELINE_SUMMARY_SOURCES_MISSING');
  await memory.capture(sources, binding);
  const old = await bank.call('summary', {session_id:session, summary_seq:seq, content:text,
    sources:sources.map(id => ({id, revision:'1'}))});
  const recalled = await bank.call('recall', {query:text, limit:50, include_recent:true});
  assert.ok(recalled.records.some(row => row.memory.id === old.id), 'OLD_SUMMARY_NEVER_RECALLED');
  return old.id;
}

async function saveThreshold(p, operation, settings) {
  const saved = await p.host.services.workspace.saveCompanion(p.host.operator.request('SYNTHETIC_C4_BATCH_' + operation), {
    workspaceId:p.workspace.id, expectedSettings:p.host.workspace.companionConfiguration(), settings,
  });
  assert.ok(saved.ok, JSON.stringify(saved.error));
}

// 候选冷启动后再恢复真实定时器，防止造数期间摘要被提前消费。
export async function holdBatch(p) {
  const previous = p.host.workspace.companionConfiguration();
  await saveThreshold(p, 'hold', {...previous, memorySummaryTurns:null, memorySummaryIdleMinutes:null});
  return previous;
}

export async function joinAfterRestart(p, checkpoint, oldId, originalSettings) {
  const {session, seq, text} = checkpoint;
  const {agent} = await p.ctx.sessionController.resolveAgent(session);
  assert.equal(agent?.id, session);
  const {workspace} = p.host;
  const store = workspace.runtime.store;
  const pending = store.get('memory-batch', session);
  assert.ok(pending?.turns && !pending.summary, 'EXPECTED_LOG_ONLY_CHECKPOINT');
  const held = workspace.companionConfiguration();
  await saveThreshold(p, 'settle', {...held, memorySummaryTurns:1, memorySummaryMinimumMinutes:0});
  try {
    await until(() => {
      const row = store.get('memory-batch', session);
      assert.ok(!row?.error, row?.error);
      if (!row?.lastSummary || row.turns) return false;
      assert.equal(row.lastSummary.seq, seq, 'BACKGROUND_USED_ANOTHER_CHECKPOINT');
      assert.equal(row.lastSummary.state, 'joined', row.lastSummary.reason);
      return true;
    }, 'BACKGROUND_SUMMARY_MISSING');
  } finally {
    await saveThreshold(p, 'restore', originalSettings);
  }
  const {digest} = await p.fromPackage('core/storage.js');
  const savedId = store.get('native-summary-memory', digest([session, seq]));
  assert.ok(savedId && savedId !== oldId);
  const bank = p.host.native.memory.connection;
  const {memory:current} = await bank.call('read', {memory_id:savedId});
  assert.equal(current.content, text);
  assert.equal(current.metadata.template, 'companion-1');
  assert.equal(current.metadata.native_session, session);
  assert.equal(current.metadata.summary_seq, seq);
  const {memory:old} = await bank.call('read', {memory_id:oldId});
  assert.equal(old.metadata.template, undefined);
  for (const query of [text, old.content]) {
    const result = await bank.call('recall', {query, limit:50, include_recent:true});
    assert.ok(!result.records.some(row => row.memory.id === oldId), 'OLD_SUMMARY_RECALLED');
    if (query === text) assert.ok(result.records.some(row => row.memory.id === savedId), 'NEW_SUMMARY_NOT_RECALLED');
  }
  return {session, seq, template:current.metadata.template, newRecalled:true, oldReadable:true, oldRecalled:false};
}

// 把首个普通推理流和对应 HTTP 请求绑定，防止用回想文本或其他会话的检查点通过验收。
export async function continuations(p, phase, checkpoints, only = entries) {
  const receipts = [];
  for (const entry of only) {
    const {session, seq, text} = checkpoints[entry];
    const {events} = await rawLog(p, session);
    const summary = events.find(e => e.seq === seq);
    assert.equal(summary?.type, 'compaction/summary');
    assert.deepEqual(summary.data.summary.map(part => part.text), [text]);
    const step = phase + '_' + entry;
    const stream = p.streams.find(s => s.session === session && s.step === step && !s.purpose);
    assert.ok(stream?.ended && stream.httpAttempt > 0, 'COLD_CONTINUATION_STREAM_MISSING');
    receipts.push({session, seq, text, step, request:stream.request, attempt:stream.attempt});
  }
  return receipts;
}

export function checkCheckpointPosts(posts, receipts) {
  for (const receipt of receipts) {
    const matching = posts.filter(post => post.session === receipt.session && post.step === receipt.step
      && post.request === receipt.request && post.attempt === receipt.attempt);
    assert.ok(matching.length, 'COLD_CONTINUATION_POST_MISSING');
    for (const post of matching) {
      const body = JSON.parse(Buffer.from(post.raw, 'base64'));
      assert.ok(body.messages.some(message => message.role === 'user' && Array.isArray(message.content)
        && message.content.some((part, index, parts) => part.type === 'text' && part.text.endsWith('<compacted-summary>')
          && parts[index+1]?.type === 'text' && parts[index+1].text === receipt.text
          && parts[index+2]?.text === '</compacted-summary>')), 'COLD_CHECKPOINT_NOT_IN_REQUEST');
    }
  }
}
