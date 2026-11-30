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
const memoryDb = root => join(root, '.chatpet/data/memory/data/memory.db');
const runPointer = ({root, session}) => fake ? fixturePointer
  : join(tmpdir(), `her-world-c9-${userInfo().uid}-${digest([root, session]).slice(7)}.json`);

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

function priorAuthoredIds(root, bankId) {
  if (!existsSync(memoryDb(root))) return [];
  const db = new DatabaseSync(memoryDb(root), {readOnly: true});
  try {
    return db.prepare(`
      SELECT id FROM memories
      WHERE json_extract(metadata_json, '$.pet_author') = 'companion'
        AND json_extract(metadata_json, '$.pet_scope.workspaceId') = ?
    `).all(bankId).map(row => row.id);
  } finally { db.close(); }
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
    }
    const quote = index => ({ref: digest(rows[index].sourceId).slice(7, 15), text: samples[index].text});
    const remember = (operation_id, subject, mode, indices) => memory.call('propose', {
      operation_id, content: `我记下：${indices.map(index => samples[index].text).join('')}`,
      kind: vocabulary.kinds['事实'], subject, mode, sources: [], evidence_quotes: indices.map(quote),
    }, scope.bankId);
    await remember('C9-38-上次回顾', samples[37].subject, samples[37].mode, [37]);
    const previousMemoryIds = priorAuthoredIds(root, scope.bankId);
    await remember('C9-40-另一条', samples[39].subject, samples[39].mode, [39]);
    for (const [index, sample] of samples.entries()) {
      // The scripted model supplies these choices. Exercise unknown, incorrect and omitted answers too.
      if (index === 37) continue;
      const subject = index === 38 ? '未知' : index === 39 ? '合成人物甲' : sample.subject;
      const mode = index === 1 ? '提问' : index === 39 ? '转述' : sample.mode;
      await remember(sample.id, subject, mode, index === 1 ? [1, 5] : [index]);
    }
    return previousMemoryIds;
  } finally { await memory.close(); }
}

function score(target) {
  let {root, bankId} = target;
  if (!bankId) {
    const core = new DatabaseSync(join(root, '.chatpet/data/core/core.sqlite'), {readOnly: true});
    try { bankId = JSON.parse(core.prepare("SELECT value FROM meta WHERE key='workspace.storage-id'").get()?.value ?? 'null'); }
    finally { core.close(); }
  }
  const pointer = runPointer(target);
  const prepared = existsSync(pointer) ? JSON.parse(readFileSync(pointer, 'utf8')) : null;
  assert.ok(bankId && prepared?.bankId === bankId, '隔离工作区的 Bank 身份无法核对。');
  const previousMemoryIds = new Set(prepared.previousMemoryIds);
  const db = new DatabaseSync(memoryDb(root), {readOnly: true});
  const answers = new Map(samples.map(sample => [sourceId(sample), sample]));
  const verdicts = new Map();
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
      if (previousMemoryIds.has(row.id)) continue;
      const expected = answers.get(row.source);
      const verdict = verdicts.get(row.source) ?? {incorrect: false, unknown: false, incorrectMode: false};
      if (!row.subject || row.subject === '未知') verdict.unknown = true;
      else if (row.subject !== expected.subject) verdict.incorrect = true;
      verdict.incorrectMode ||= row.mode !== expected.mode;
      verdicts.set(row.source, verdict);
    }
  } finally { db.close(); }
  let correct = 0, incorrect = 0, incorrectMode = 0, unknown = 0;
  for (const verdict of verdicts.values()) {
    if (verdict.incorrect) incorrect++;
    else if (verdict.unknown) unknown++;
    else correct++;
    if (verdict.incorrectMode) incorrectMode++;
  }
  const count = verdicts.size, skipped = samples.length - count;
  const accuracy = count ? correct / count : null;
  return {'有标准答案的已记条数': count, '归对': correct, '归错人': incorrect, '记错方式': incorrectMode, '记成未知': unknown,
    '没记': skipped, '准确率': accuracy, '结果': count < 20 ? '待验' : accuracy >= 0.9 ? '通过' : '未通过'};
}

assert.ok(['prepare', 'score'].includes(operation), '请选择 prepare 或 score。');
assert.ok(samples.length >= 40 && days.length === 5 && new Set(samples.map(row => row.id)).size === samples.length);
const target = workspace();
if (operation === 'prepare') {
  const seeded = seedCore(target);
  const bankId = seeded.scope.bankId;
  const previousMemoryIds = fake ? await fakeReview(target.root, seeded) : priorAuthoredIds(target.root, bankId);
  writeFileSync(runPointer(target), JSON.stringify({root: target.root, session: target.session, bankId, previousMemoryIds}), {mode: 0o600});
  console.log(JSON.stringify({'模式': fake ? '假模型' : '合成原话已写入', '原话条数': samples.length, '回顾日期': days}));
} else {
  const result = score(target);
  if (fake) {
    try {
      assert.deepEqual(result, {'有标准答案的已记条数': 39, '归对': 37, '归错人': 1, '记错方式': 3, '记成未知': 1,
        '没记': 1, '准确率': 37 / 39, '结果': '通过'});
    } finally {
      rmSync(target.root, {recursive: true});
      rmSync(fixturePointer);
    }
  }
  console.log(JSON.stringify(result));
}
