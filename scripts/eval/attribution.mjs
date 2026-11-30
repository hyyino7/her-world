import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir, userInfo} from 'node:os';
import {isAbsolute, join, resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {localDayStart} from '#dsh-world/memoryStore';
import {CoreStore, digest} from '../../dist/src/core/storage.js';
import {MemoryConnection} from '../../dist/src/memory/client.js';
import vocabulary from '../../src/memory/kinds.json' with {type: 'json'};
import samples from '../../tests/eval/attribution-samples.json' with {type: 'json'};

const [operation, ...args] = process.argv.slice(2);
const fake = args.length === 1 && args[0] === '--fake';
const fixturePointer = join(tmpdir(), `her-world-c9-${userInfo().uid}-${digest(resolve('.')).slice(7, 23)}.json`);
const days = [...new Set(samples.map(sample => sample.day))];
const identity = {companionId: 'c9-fixture', ownerActorId: 'c9-owner', scopeId: 'c9-owner', bankId: 'c9-bank'};
const sourceId = sample => `${sample.speaker === '我' ? 'result:native' : 'native-input'}:${digest(['c9-attribution', sample.id])}`;

function workspace() {
  if (!fake) {
    assert.ok(isAbsolute(args[0] ?? '') && args[1] && args.length <= 3,
      '用法：attribution.mjs prepare|score <隔离工作区绝对路径> <伙伴会话 ID> [Bank ID]，或 --fake');
    return {root: realpathSync(args[0]), session: args[1], bankId: args[2]};
  }
  if (operation === 'prepare') {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'her-world-c9-fixture-')));
    return {root, session: 'c9-session', bankId: identity.bankId};
  }
  const saved = JSON.parse(readFileSync(fixturePointer, 'utf8'));
  assert.ok(realpathSync(saved.root) === saved.root && saved.root.startsWith(join(realpathSync(tmpdir()), 'her-world-c9-fixture-')));
  return saved;
}

function seedCore({root, session, bankId}) {
  const core = join(root, '.chatpet/data/core');
  if (!fake) assert.ok(existsSync(join(core, 'core.sqlite')), '请使用已有伙伴会话的隔离工作区。');
  const store = new CoreStore(core);
  try {
    const settings = fake ? identity : {...store.get('identity', 'current'), scopeId: store.meta('scope')};
    const storageId = bankId ?? store.meta('workspace.storage-id');
    assert.ok(settings.companionId && settings.ownerActorId && settings.scopeId && storageId, '隔离工作区的伙伴或 Bank 身份无法核对。');
    assert.ok(fake || store.get('memory-session', session)?.workspaceId === storageId, '请使用已启用 Memory 且属于此 Bank 的伙伴会话。');
    const rows = [];
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    store.transaction(() => {
      if (fake) store.put('memory-session', session, {workspaceId: storageId, path: root, archived: false});
      const admitted = store.get('native-session-sources', session) ?? [];
      for (const [index, sample] of samples.entries()) {
        const id = sourceId(sample);
        const recordedAt = new Date(localDayStart(sample.day, timeZone).ms + (12 * 60 + index % 8) * 60_000).toISOString();
        const self = sample.speaker === '我';
        const row = {sourceId: id, origin: self ? 'model_interpretation' : 'owner_statement',
          actorId: self ? settings.companionId : settings.ownerActorId, occasion: '当面',
          locator: `dsh:${session}:${sample.id}`, rootSourceIds: self ? [rows.at(-1).sourceId] : [], text: sample.text, recordedAt};
        const previous = store.get('source', id);
        if (previous) assert.deepEqual(previous, row, '已存在的合成原话不同，请核对评测工作区。');
        else {
          store.put('source', id, row);
          store.put('memory-source-work', id, {sourceId: id, workspaceId: storageId, sourceKind: self ? 'agent_inference' : 'user_statement',
            attribution: {channel: 'dsh', sessionId: session}, state: 'queued', observationId: null});
        }
        rows.push(row);
      }
      store.put('native-session-sources', session, [...new Set([...admitted, ...rows.map(row => row.sourceId)])]);
    });
    return {rows, scope: {companionId: settings.companionId, scopeId: settings.scopeId, bankId: storageId}};
  } finally { store.close(); }
}

async function fakeReview(root, {rows, scope}) {
  const memory = new MemoryConnection({python: resolve('.venv/bin/python'), dataDir: join(root, '.chatpet/data/memory')});
  try {
    await memory.start(scope, root, true);
    for (const [index, sample] of samples.entries()) {
      const row = rows[index];
      const source = {source_id: row.sourceId, revision: '1', content: row.text, actor_id: row.actorId,
        source_kind: sample.speaker === '我' ? 'agent_inference' : 'user_statement',
        roots: row.rootSourceIds.map(id => ({id, revision: '1'})), occasion: row.occasion,
        occurred_at: row.recordedAt, conversation_context: true};
      await memory.call('observe', source, scope.bankId);
      // The scripted model supplies these choices. Exercise unknown, incorrect and omitted answers too.
      if (index === 37) continue;
      const subject = index === 38 ? '未知' : index === 39 ? '合成人物甲' : sample.subject;
      const mode = index === 39 ? '转述' : sample.mode;
      await memory.call('propose', {operation_id: sample.id, content: `我记下：${sample.text}`,
        kind: vocabulary.kinds['事实'], subject, mode, sources: [],
        evidence_quotes: [{ref: digest(row.sourceId).slice(7, 15), text: sample.text}]}, scope.bankId);
    }
  } finally { await memory.close(); }
}

function score({root, bankId}) {
  if (!bankId) {
    const core = new DatabaseSync(join(root, '.chatpet/data/core/core.sqlite'), {readOnly: true});
    try { bankId = JSON.parse(core.prepare("SELECT value FROM meta WHERE key='workspace.storage-id'").get()?.value ?? 'null'); }
    finally { core.close(); }
  }
  assert.ok(bankId, '隔离工作区的 Bank 身份无法核对。');
  const db = new DatabaseSync(join(root, '.chatpet/data/memory/data/memory.db'), {readOnly: true});
  const answers = new Map(samples.map(sample => [sourceId(sample), sample]));
  let correct = 0, incorrect = 0, incorrectMode = 0, unknown = 0;
  const answered = new Set(), counted = new Set();
  try {
    const rows = db.prepare(`
      SELECT memory.id, json_extract(quote.value, '$.source.id') AS source,
        json_extract(memory.metadata_json, '$.pet_subject') AS subject,
        json_extract(memory.metadata_json, '$.pet_mode') AS mode
      FROM memories AS memory
      JOIN observations AS derived
        ON json_extract(derived.metadata_json, '$.source_ref.source_id') = json_extract(memory.metadata_json, '$.pet_sources[0].id')
      JOIN json_each(derived.metadata_json, '$.pet_quotes') AS quote
      WHERE memory.status IN ('active', 'candidate')
        AND json_extract(memory.metadata_json, '$.pet_author') = 'companion'
        AND json_extract(memory.metadata_json, '$.pet_kind') = ?
        AND json_extract(memory.metadata_json, '$.pet_scope.workspaceId') = ?
        AND json_extract(quote.value, '$.source.id') IN (${samples.map(() => '?').join(',')})
    `).iterate(vocabulary.kinds['事实'], bankId, ...answers.keys());
    for (const row of rows) {
      const key = JSON.stringify([row.id, row.source]);
      if (counted.has(key)) continue;
      counted.add(key);
      answered.add(row.source);
      const expected = answers.get(row.source);
      if (!row.subject || row.subject === '未知' || !row.mode) unknown++;
      else if (row.subject !== expected.subject) incorrect++;
      else if (row.mode !== expected.mode) incorrectMode++;
      else correct++;
    }
  } finally { db.close(); }
  const skipped = samples.length - answered.size, count = correct + incorrect + incorrectMode + unknown;
  const accuracy = count ? correct / count : null;
  return {'有标准答案的已记条数': count, '归对': correct, '归错人': incorrect, '记错方式': incorrectMode, '记成未知': unknown,
    '没记': skipped, '准确率': accuracy, '结果': count < 20 ? '待验' : accuracy >= 0.9 ? '通过' : '未通过'};
}

assert.ok(['prepare', 'score'].includes(operation), '请选择 prepare 或 score。');
assert.ok(samples.length >= 40 && days.length === 5 && new Set(samples.map(row => row.id)).size === samples.length);
const target = workspace();
if (operation === 'prepare') {
  const seeded = seedCore(target);
  if (fake) {
    await fakeReview(target.root, seeded);
    writeFileSync(fixturePointer, JSON.stringify(target), {mode: 0o600});
  }
  console.log(JSON.stringify({'模式': fake ? '假模型' : '合成原话已写入', '原话条数': samples.length, '回顾日期': days}));
} else {
  const result = score(target);
  if (fake) {
    assert.deepEqual([result['归对'], result['归错人'], result['记错方式'], result['记成未知'], result['没记']], [37, 1, 0, 1, 1]);
    rmSync(target.root, {recursive: true});
    rmSync(fixturePointer);
  }
  console.log(JSON.stringify(result));
}
