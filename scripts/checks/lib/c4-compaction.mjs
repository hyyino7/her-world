import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {until} from '../../measure/lib/confinement.mjs';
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
    checkpoints[entry] = {session:agent.id, seq:summary.seq, compactionId:checkpoint.compactionId, text};
  }
  return checkpoints;
}

// 留下一份无模板摘要供新版检查，另用基准支持的模板验证旧版召回。
export async function seedOldSummary(p, checkpoint) {
  const {session, seq, compactionId, text} = checkpoint;
  const memory = p.host.native.memory;
  const binding = await memory.prepare(session);
  const bank = memory.connection;
  const store = p.host.workspace.runtime.store;
  const {digest} = await p.fromPackage('core/storage.js');
  const template = store.get('companion-compaction-template',digest([session,compactionId]))?.template;
  const sources = store.get('native-session-sources',session);
  assert.ok(sources?.length, 'BASELINE_SUMMARY_SOURCES_MISSING');
  await memory.capture(sources, binding);
  const payload = {session_id:session, summary_seq:seq, content:text,
    sources:sources.map(id => ({id, revision:'1'}))};
  const old = await bank.call('summary', payload);
  const control = template
    ? await bank.call('summary', {...payload, summary_seq:seq+1_000_000, content:text+' SYNTHETIC_C4_TAGGED', template})
    : old;
  const recalled = await bank.call('recall', {query:control.content, limit:50, include_recent:true});
  assert.ok(recalled.records.some(row => row.memory.id === control.id), 'BASELINE_SUMMARY_NEVER_RECALLED');
  if (template) assert.ok(!recalled.records.some(row => row.memory.id === old.id),'UNTAGGED_BASELINE_SUMMARY_RECALLED');
  return {id:old.id, baselineTemplate:template ?? null};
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
  // 阈值取当前待整理轮数：接上旧检查点后只扣它覆盖的轮数（0.10.2 起），
  // 剩下的轮数低于阈值，后台不会紧接着去压一段过短的尾巴。
  await saveThreshold(p, 'settle', {...held, memorySummaryTurns:pending.turns, memorySummaryMinimumMinutes:0});
  try {
    await until(() => {
      const row = store.get('memory-batch', session);
      assert.ok(!row?.error, row?.error);
      if (!row?.lastSummary) return false;
      assert.equal(row.lastSummary.seq, seq, 'BACKGROUND_USED_ANOTHER_CHECKPOINT');
      assert.equal(row.lastSummary.state, 'joined', row.lastSummary.reason);
      assert.ok(row.turns >= 0 && row.turns < pending.turns, 'JOIN_DID_NOT_DEDUCT_COVERED_TURNS');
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
      assert.ok(hasCheckpoint(body,receipt.text),'COLD_CHECKPOINT_NOT_IN_REQUEST');
    }
  }
}


// 使用与既有冷续聊相同的线上检查点形状。
function hasCheckpoint(body, text) {
  return body.messages.some(message => message.role === 'user' && Array.isArray(message.content)
    && message.content.some((part,index,parts) => part.type === 'text' && part.text.endsWith('<compacted-summary>')
      && parts[index+1]?.type === 'text' && parts[index+1].text === text
      && parts[index+2]?.text === '</compacted-summary>'));
}

const face = 'chatpet-companion-face';
const materialRows = ['landed','removed','withdraw-in-old','unchanged','changed'];
const materialText = '我答应主人整理合成书架。';
const legacyText = '我在旧版整理了合成对话。';

function materialStore(p) { return p.host.workspace.runtime.store; }
function materialFor(p,id) { return materialStore(p).get('companion-compaction-material',id); }
function materialState(p,session,state) {
  return until(() => {
    const row = materialFor(p,session);
    return row?.state === state && row;
  },'C4_MATERIAL_EXPECTED_' + state.toUpperCase());
}
async function resumeFace(p,id) {
  const result = await p.ctx.sessionController.resolveAgent(id);
  assert.equal(result.agent?.id,id,'MATERIAL_FACE_RESUME_FAILED');
  return result.agent;
}

async function memoryForFact(p, sessionId, fact) {
  const {events} = await rawLog(p,sessionId);
  const input = events.find(event => event.type === 'user/message' && event.data.source.kind === 'user' &&
    event.data.content.some(block => block.text?.startsWith(fact)));
  assert.ok(input,'MATERIAL_FACT_INPUT_MISSING');
  const {digest} = await p.fromPackage('core/storage.js');
  const source = materialStore(p).get('native-user-source',digest([sessionId,input.data.id]));
  assert.ok(source,'MATERIAL_FACT_SOURCE_MISSING');
  const memory = p.host.native.memory;
  const binding = await memory.prepare(sessionId);
  await memory.capture([source],binding);
  const saved = await memory.connection.call('propose',{
    operation_id:'SYNTHETIC_C4_MATERIAL_FACT_' + sessionId, content:fact, evidence_quotes:[fact],
    sources:[{id:source,revision:'1'}],
  },binding.storageId);
  return {id:saved.id,version:saved.version};
}

async function withdrawFact(p,{session,fact}) {
  const memory = p.host.native.memory;
  const binding = await memory.prepare(session);
  const result = await memory.connection.call('withdraw',{
    memory_id:fact.id, expected_version:fact.version,
  },binding.storageId);
  assert.equal(result.withdrawal_state,'settled','MATERIAL_WITHDRAWAL_NOT_SETTLED');
}

async function materialContinuation(p, phase, key, entry, expected) {
  const agent = await resumeFace(p,entry.session);
  const posts = [];
  const previous = p.trace.observe;
  p.trace.observe = body => posts.push(body);
  try { await talk(p,'material_' + phase + '_' + key,agent); }
  finally { p.trace.observe = previous; }
  assert.equal(posts.length,1,'MATERIAL_CONTINUATION_POST_COUNT');
  assert.equal(hasCheckpoint(posts[0],materialText),expected,'MATERIAL_CONTINUATION_CHECKPOINT');
  return agent;
}

async function seedMaterials(p, state) {
  assert.ok(p.presets.includes(face),'MATERIAL_FACE_PRESET_MISSING');
  await holdBatch(p);
  const rows = state.materials = {};
  for (const key of materialRows) {
    const {sessionId} = await p.ctx.sessionController.create({workspaceId:p.workspace.id,agentPreset:face});
    const agent = await resumeFace(p,sessionId);
    const fact = '合成书架便签编号 ' + key + '。';
    for (let turn = 1; turn <= 5; turn++) {
      await talk(p,'material_seed_' + key + '_' + turn,agent,
        (turn===1 ? fact : '') + ' 合成测试里的主人和伙伴逐轮聊摆书。'.repeat(30));
    }
    const entry = rows[key] = {session:sessionId};
    if (key === 'removed' || key === 'withdraw-in-old') entry.fact = await memoryForFact(p,sessionId,fact);
  }
  const held = p.host.workspace.companionConfiguration();
  p.trace.step.id = 'material_prepare';
  p.trace.reply = () => ({text:materialText});
  await saveThreshold(p,'prepare-materials',{...held,memorySummaryTurns:5,memorySummaryMinimumMinutes:0});
  try {
    for (const entry of Object.values(rows)) {
      const ready = await materialState(p,entry.session,'ready');
      assert.ok(ready.memoryId && !ready.compactionId);
      entry.memoryId = ready.memoryId;
      entry.materialId = ready.id;
      const {events} = await rawLog(p,entry.session);
      assert.ok(!events.some(event=>event.type==='compaction/summary'),'PREPARED_MATERIAL_ALREADY_LANDED');
    }
  } finally { await saveThreshold(p,'hold-prepared-materials',held); }
  for (const key of ['landed','removed','withdraw-in-old']) {
    const entry = rows[key];
    await materialContinuation(p,'seed',key,entry,true);
    const row = await materialState(p,entry.session,'landed');
    assert.equal(row.memoryId,entry.memoryId);
    entry.compactionId = row.compactionId;
  }
  await withdrawFact(p,rows.removed);
  await materialContinuation(p,'seed','removed_retired',rows.removed,false);
}

async function checkUnavailableFaces(p, rows) {
  assert.ok(!p.presets.includes(face));
  for (const entry of Object.values(rows)) {
    const result = await p.ctx.sessionController.resolveAgent(entry.session);
    assert.ok(!result.agent,'UNSUPPORTED_MATERIAL_AGENT_RESUMED');
    const {preset} = await rawLog(p,entry.session);
    assert.equal(preset,face);
  }
}

async function changeReadySpan(p,entry) {
  const agent = await resumeFace(p,entry.session);
  p.trace.step.id = 'material_legacy_compact';
  p.trace.reply = () => ({text:legacyText});
  const result = await p.ctx.agentPresets.serviceFor(agent,'compaction').compactNow(agent,AbortSignal.timeout(60000));
  assert.ok(result?.shadowedSeqs.length,'OLD_COMPACTION_DID_NOT_CHANGE_SPAN');
  assert.ok(await p.ctx.sessions.flush(agent.session));
}

export async function runMaterialRoundtrip(phase,p,state) {
  if (phase==='baseline') {
    state.supportsFace = p.presets.includes(face);
    const sourcesModule = 'dist/src/core/companion-sources.js';
    state.baselineChecksCheckpointWithdrawal = state.supportsFace
      && existsSync(join(p.profile,'node_modules/her-world',sourcesModule))
      && typeof (await p.fromInstalled(sourcesModule)).withdrawCompactionCheckpoints === 'function';
    return {supportsFace:state.supportsFace, checksCheckpointWithdrawal:state.baselineChecksCheckpointWithdrawal};
  }
  if (phase==='candidate') {
    await seedMaterials(p,state);
    return {prepared:Object.keys(state.materials).length};
  }
  const rows = state.materials;
  if (phase==='downgrade' || phase==='rollback') {
    if (!state.supportsFace) {
      await checkUnavailableFaces(p,rows);
      return {supportsFace:false};
    }
    await materialContinuation(p,phase,'landed',rows.landed,true);
    await materialContinuation(p,phase,'removed',rows.removed,false);
    const downgrading = phase==='downgrade';
    if (downgrading) await withdrawFact(p,rows['withdraw-in-old']);
    // 再降级前，候选版已在 settle 阶段撤下检查点。
    const withdrawnInOldStillVisible = downgrading && !state.baselineChecksCheckpointWithdrawal;
    await materialContinuation(p,phase,'withdraw-in-old',rows['withdraw-in-old'],withdrawnInOldStillVisible);
    if (downgrading) await changeReadySpan(p,rows.changed);
    else await materialContinuation(p,phase,'unchanged',rows.unchanged,true);
    return {supportsFace:true, withdrawnInOldStillVisible};
  }
  await materialContinuation(p,phase,'landed',rows.landed,true);
  for (const key of ['removed','withdraw-in-old']) {
    const withdrawn = key==='removed' || state.supportsFace;
    await materialContinuation(p,phase,key,rows[key],!withdrawn);
  }
  for (const key of ['unchanged','changed']) {
    const expected = key === 'unchanged' || !state.supportsFace;
    const entry = rows[key];
    const agent = await materialContinuation(p,phase,key,entry,expected);
    const material = await materialState(p,entry.session,expected?'landed':'discarded');
    assert.equal(material.id,entry.materialId);
    assert.equal(material.memoryId,entry.memoryId);
    if (expected) {
      const {events} = await rawLog(p,agent.id);
      const summaries = events.filter(event=>event.type==='compaction/summary' && event.data.compactionId===material.compactionId);
      assert.equal(summaries.length,1,'MATERIAL_LANDED_MORE_THAN_ONCE');
    }
  }
  return {unchanged:'landed',changed:state.supportsFace?'discarded':'landed'};
}
