import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createCore } from '../../dist/src/core/index.js';
import { content, openDomains } from '../../scripts/fixtures/synthetic-companion.mjs';
import { fileHashes } from '../../scripts/lib/repo-storage.mjs';
import { economyPaths, offlineFixture } from './offline-helpers.mjs';

const command = fileURLToPath(new URL('../../scripts/migrate/room-inventory.mjs', import.meta.url));
const planId = 'SYNTHETIC_PLAN_ID_817';
const stepId = 'SYNTHETIC_STEP_817.到窗边坐一会';
const operationId = `life:${planId}:${stepId}`;
const unknownKey = 'SYNTHETIC_UNKNOWN_KEY_817';
const unknownSpot = 'SYNTHETIC_SPOT_817';
const rawVersion = 'SYNTHETIC_RAW_VERSION_817';
const parseText = 'SYNTHETIC_PARSE_ERROR_817';
const tableName = 'SYNTHETIC_PRIVATE_TABLE_817';
const rawInvalidJSON = '"unfinished JSON ' + parseText;
const expectedParseError = (() => {
  try { JSON.parse(rawInvalidJSON); }
  catch (error) { return error.message; }
})();

function write(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
}

function edit(file, update) {
  const value = JSON.parse(readFileSync(file, 'utf8'));
  update(value);
  write(file, value);
}

function changeCore(f, kind, update) {
  const db = new DatabaseSync(join(f.config.dataDir, 'core.sqlite'));
  try {
    const value = JSON.parse(db.prepare("SELECT value FROM records WHERE kind=? AND id='current'").get(kind).value);
    update(value);
    db.prepare("UPDATE records SET value=? WHERE kind=? AND id='current'").run(JSON.stringify(value), kind);
  } finally { db.close(); }
}

function run(f, name, installation = f.installation, copy = f.out) {
  const out = join(f.out, 'reports', name + '.json');
  mkdirSync(dirname(out), { recursive: true });
  const args = ['--copy', copy, '--installation', installation, '--report', out];
  const result = spawnSync(process.execPath, [command, ...args], { encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  const report = statSync(out, { throwIfNoEntry: false }) ? readFileSync(out, 'utf8') : '';
  for (const stream of [result.stdout, result.stderr, report]) {
    for (const secret of [...Object.values(content), planId, stepId, operationId, unknownKey, unknownSpot,
      rawVersion, parseText, expectedParseError, tableName, f.out, f.storageId, f.target.id, f.config.companionId]) {
      assert.ok(!stream.includes(secret), '盘点输出不得含原始内容或身份');
    }
  }
  return { ...result, out, report: report ? JSON.parse(report) : null };
}

function status(result, codes = []) {
  const ok = codes.length === 0;
  assert.equal(result.status, ok ? 0 : 1);
  assert.equal(ok ? result.stderr : result.stdout, '');
  assert.deepEqual(JSON.parse(ok ? result.stdout : result.stderr), { ok, codes });
}

const bodyRow = { operationId, status: 'completed', phase: 'completed', kind: 'move', input: { operationId } };
const admissionWait = { version: 1, kind: 'owner-activity', operationId, requestId: content.profile,
  observedAt: '2026-01-01T00:00:00Z' };

function plans(f, fields) {
  return { version: 1, currentPlan: {
    version: 1, id: planId, companionId: f.config.companionId, storageId: f.storageId, goal: content.self, reason: content.profile,
    status: 'active', cursor: 1, steps: [
      { id: 'previous-step', kind: 'hold', activity: content.diary, durationMinutes: 1 },
      { id: stepId, kind: 'move', activity: content.self, room: 'yard', spot: 'path', [unknownKey]: content.memory },
    ], operationId, ...fields,
  } };
}

test('拒绝越界的回执、回执数据路径、父目录链接和硬链接', async t => {
  const other = await offlineFixture(t);
  const cases = {
    'receipt-outside': (f, other) => other.installation,
    'receipt-link': (f, other) => {
      const link = join(f.out, 'linked-installation.json');
      symlinkSync(other.installation, link); return link;
    },
    'receipt-core': (f, other) => edit(f.installation, r => { r.config.dataDir = other.config.dataDir; }),
    'receipt-profile': (f, other) => edit(f.installation, r => { r.profileDir = other.profile; }),
    'receipt-memory': (f, other) => edit(f.installation, r => { r.config.memory = other.config.memory; }),
    'receipt-actual': (f, other) => edit(f.installation, r => { r.actualPaths = { coreDataDir: other.config.dataDir }; }),
    'receipt-parent-link': (f, other) => {
      const link = join(f.out, 'linked');
      symlinkSync(other.out, link); return join(link, 'installation.json');
    },
    'core-parent-link': (f, other) => {
      renameSync(f.config.dataDir, join(f.out, 'original-core'));
      symlinkSync(other.config.dataDir, f.config.dataDir);
    },
    'core-path-escape': (f, other) => changeCore(f, 'preferences', row => { row.workspace.path = other.repo; }),
    'registry-path-escape': (f, other) => edit(join(f.home, 'storages/workspace.json'), r => {
      r.tables.workspaces[f.target.id].path = other.repo;
    }),
    'home-link': (f, other) => {
      const outside = join(other.data, 'behavior/home.json');
      write(outside, { activity: content.self });
      const path = join(f.data, 'behavior/home.json');
      mkdirSync(dirname(path), { recursive: true }); symlinkSync(outside, path);
    },
    'wallet-wal-link': (f, other) => {
      symlinkSync(other.installation, economyPaths(f).database + '-wal');
    },
    'receipt-hardlink': f => {
      linkSync(f.installation, join(f.out, 'another-installation.json'));
    },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    await t.test(name, async t => {
      const f = await offlineFixture(t, false);
      const installation = mutate(f, other) ?? f.installation;
      const result = run(f, name, installation);
      status(result, [/link/.test(name) ? 'symlink-or-hardlink' : 'binding-changed']);
      assert.equal(result.report, null);
    });
  }
  await t.test('copy-root-parent-link', async t => {
    const f = await offlineFixture(t, false);
    const link = join(f.out, 'linked-copy-parent');
    symlinkSync(dirname(other.out), link);
    const copy = join(link, basename(other.out));
    const result = run(f, 'copy-root-parent-link', join(copy, 'installation.json'), copy);
    status(result, ['symlink-or-hardlink']);
    assert.equal(result.report, null);
  });
});

test('拒绝不一致的绑定和仍有写入者的副本', async t => {
  const cases = {
    'core-binding': [f => changeCore(f, 'workspace-binding', row => { row.target.id = content.self; }), 'binding-changed'],
    'registry-binding': [f => edit(join(f.home, 'storages/workspace.json'), r => {
      r.tables.workspaces[f.target.id].path = f.out;
    }), 'binding-changed'],
    'plan-binding': [f => write(join(f.data, 'life/life.json'), plans(f, { storageId: content.self })), 'binding-changed'],
    'economy-binding': [f => write(economyPaths(f).adoption, { storageId: content.self, companionId: f.config.companionId }), 'binding-changed'],
    'core-writer': [f => writeFileSync(join(f.config.dataDir, 'core.lock'), `${process.pid}:${content.self}`), 'writer-running'],
    'economy-writer': [f => writeFileSync(join(f.data, 'economy/economy.lock'), `${process.pid}:${content.self}`), 'writer-running'],
    'migration-writer': [f => writeFileSync(join(f.data, 'migration.lock'), `${process.pid}:${content.self}`), 'writer-running'],
    'memory-writer': [f => write(join(f.data, 'memory/runtime/service.json'), { pid: process.pid, secret: content.memory }), 'writer-running'],
  };
  for (const [name, [mutate, code]] of Object.entries(cases)) {
    await t.test(name, async t => {
      const f = await offlineFixture(t, false);
      mutate(f);
      const result = run(f, name);
      status(result, [code]);
      assert.equal(result.report, null);
    });
  }
});

test('原样盘点两份 Body，计划只用现用检查点的同号回执', async t => {
  const f = await offlineFixture(t, false);
  const behavior = join(f.data, 'behavior/home.json');
  const life = join(f.data, 'life/home.json');
  const plan = join(f.data, 'life/life.json');
  write(behavior, { asleep: true, plannedExecutions: { [operationId]: bodyRow } });
  const rawLife = { v: rawVersion, activity: content.self, [unknownKey]: content.profile,
    room: 'living', spot: 'sofa', lastEventAt: { [unknownKey]: 1 }, visitors: { counts: { [unknownKey]: 3 } },
    freeTarget: { pos: [0, 0], until: Date.now() },
    route: { points: [[0, 0], [1, 1]], target: { room: 'garden', spot: unknownSpot, plannedOperationId: operationId } } };
  write(life, rawLife);
  write(join(f.data, 'life/garden.json'), { plots: [{}], care: { task: { requestId: operationId }, queue: [], receipts: [] } });
  write(plan, plans(f, { admissionWait }));
  const before = fileHashes(f.repo);
  const first = run(f, 'awaiting-admission');
  status(first);
  assert.deepEqual(fileHashes(f.repo), before);
  assert.equal(statSync(first.out).mode & 0o777, 0o600);
  const [older, current] = first.report.body;
  assert.deepEqual([older.path, older.exists, older.current], ['.chatpet/data/behavior/home.json', true, false]);
  assert.deepEqual([current.path, current.exists, current.current], ['.chatpet/data/life/home.json', true, true]);
  assert.equal(older.fields.asleep, 1);
  assert.equal(current.fields.asleep, 0);
  assert.equal(current.fields.route, 1);
  assert.equal(current.fields.routePoints, 2);
  assert.equal(current.fields.freeTarget, 1);
  assert.equal(current.fields.unknownLocationReferences, 1);
  assert.equal(current.fields.unknownKeys, 1);
  assert.equal(current.fields.unrecognizedVersion, 1);
  assert.equal(current.fields.lastEventAt, 1);
  assert.equal(current.fields['visitors.counts'], 1);
  assert.equal(first.report.plan.fields.unknownLocationReferences, 0);
  assert.deepEqual(first.report.plan.currentStep, { state: 'awaiting-admission', bodyReceipt: 'absent' });
  assert.equal(first.report.garden.state, 'legacy');
  assert.equal(first.report.garden.fields.task, 1);

  write(life, { ...rawLife, plannedExecutions: { [operationId]: bodyRow } });
  write(plan, plans(f, { status: 'waiting', execution: { operationId, status: 'running', phase: 'moving' } }));
  const waiting = run(f, 'awaiting-receipt');
  status(waiting);
  assert.deepEqual(waiting.report.plan.currentStep, { state: 'awaiting-receipt', bodyReceipt: 'present' });

  rmSync(life); rmSync(behavior);
  const unresolved = run(f, 'unknown-submission');
  status(unresolved);
  assert.deepEqual(unresolved.report.plan.currentStep, { state: 'awaiting-receipt', bodyReceipt: 'absent' });
});

test('一个坏档只给原因码，其余文件和当前 Body 路径照盘', async t => {
  const f = await offlineFixture(t, false);
  write(join(f.data, 'behavior/home.json'), { activity: content.self, plannedExecutions: { [operationId]: bodyRow } });
  const current = join(f.data, 'life/home.json');
  mkdirSync(dirname(current), { recursive: true });
  writeFileSync(current, rawInvalidJSON);
  write(join(f.data, 'life/life.json'), plans(f, { status: 'paused', admissionWait }));
  write(join(f.data, 'life/garden.json'), { plots: [{}], care: { queue: [{ requestId: operationId }] } });
  const before = fileHashes(f.repo);
  const result = run(f, 'damage');
  status(result, ['life-home-invalid']);
  assert.deepEqual(fileHashes(f.repo), before);
  assert.deepEqual(result.report.body[1], { path: '.chatpet/data/life/home.json', exists: true, current: true });
  assert.equal(result.report.body[0].fields.plannedExecutions, 1);
  assert.equal(result.report.plan.status, 'paused');
  assert.deepEqual(result.report.plan.currentStep, { state: 'unresolved', bodyReceipt: 'unavailable' });
  assert.equal(result.report.garden.state, 'authority-unresolved');
  assert.equal(result.report.garden.fields.queue, 1);

  write(current, { activity: content.self });
  writeFileSync(join(f.data, 'life/life.json'), rawInvalidJSON);
  const planDamage = run(f, 'plan-damage');
  status(planDamage, ['life-state-invalid']);
  assert.deepEqual(planDamage.report.plan, { path: '.chatpet/data/life/life.json', exists: true });
  assert.equal(planDamage.report.body[1].current, true);
  assert.equal(planDamage.report.garden.fields.queue, 1);
});

test('钱包读取含 WAL 的临时副本，并只报告固定字段和条数', async t => {
  const f = await offlineFixture(t, false);
  const host = createCore(f.config);
  const domains = openDomains(host);
  try { await domains.economy.snapshot(f.target.id); }
  finally { await domains.close(); await host.close(); }

  const { database } = economyPaths(f);
  const staging = join(f.out, 'wallet-synthesis.sqlite');
  renameSync(database, staging);
  const wallet = new DatabaseSync(staging);
  try {
    wallet.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0');
    wallet.exec(`CREATE TABLE "${tableName}"(private TEXT)`);
    const garden = { version: rawVersion, plots: [{ cropId: content.self }], care: {
      task: { requestId: operationId }, queue: [{}], receipts: [],
    }, [unknownKey]: content.diary };
    wallet.prepare("UPDATE meta SET value=? WHERE key='garden'").run(JSON.stringify(garden));
    wallet.prepare('INSERT INTO garden_receipts VALUES (?,?)').run(operationId, JSON.stringify({ stepId, text: content.self }));
    copyFileSync(staging, database);
    copyFileSync(staging + '-wal', database + '-wal');
  } finally { wallet.close(); }
  const before = fileHashes(f.repo);
  const result = run(f, 'wallet');
  status(result);
  assert.deepEqual(fileHashes(f.repo), before);
  assert.equal(result.report.garden.state, 'wallet');
  assert.deepEqual(result.report.garden.fields, {
    plots: 1, task: 1, queue: 1, pendingConflict: 0, unknownKeys: 1, receipts: 1, unknownTables: 1,
  });

  rmSync(database); rmSync(database + '-wal');
  const missing = run(f, 'missing-wallet');
  status(missing, ['economy-database-missing']);
  assert.equal(missing.report.garden.state, 'missing-adopted');
});
