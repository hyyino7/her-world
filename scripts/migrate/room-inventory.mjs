#!/usr/bin/env node
import { lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { staleMigrationLock } from '../companion-backup.mjs';
import { assertStopped, copyDatabase } from '../lib/repo-storage.mjs';
import { InventoryError, checked, diagnostic, requireInventory } from './errors.mjs';
import { json, readInstallation, regular } from './io.mjs';
import { emptyHomeState, HOME_LAYOUT } from '../../vendor/feiyu-room-template/home-state.js';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const list = value => Array.isArray(value) ? value : [];
const nonempty = value => typeof value === 'string' && value.length > 0;
const keys = value => object(value) ? Object.keys(value) : [];
const unknown = (value, fields) => keys(value).filter(key => !fields.includes(key)).length;

const files = {
  behavior: '.chatpet/data/behavior/home.json',
  life: '.chatpet/data/life/home.json',
  plan: '.chatpet/data/life/life.json',
  wallet: '.chatpet/data/economy/economy.sqlite',
  journal: '.chatpet/data/migrations.jsonl',
};
const homeKeys = [...keys(emptyHomeState(0)), 'arrivedAt', 'companionAction', 'currentPlannedOperation',
  'economyGardenAuthority', 'gardenClockEnabled', 'interactionReceipts', 'interactionReturn',
  'lifeControlEpoch', 'offlineBodyWindow', 'plannedExecutions', 'staminaSyncedAt', 'visitors'];
const planKeys = ['version', 'id', 'revision', 'companionId', 'storageId', 'goal', 'reason', 'status', 'steps',
  'cursor', 'operationId', 'dispatchUntil', 'admissionWait', 'execution', 'nextConsiderAt', 'reconsiderWhen',
  'triggeredConditions', 'pauseReason', 'replanReason', 'resumeOnEnable', 'readingAttentionOperationId',
  'createdAt', 'updatedAt'];
const stepKeys = ['id', 'kind', 'activity', 'presentationSlot', 'room', 'spot', 'garden', 'action', 'economy',
  'reading', 'durationMinutes', 'until'];
const planStatuses = ['active', 'paused', 'waiting', 'completed', 'cancelled'];
const executionStatuses = ['running', 'paused', 'interrupted', 'cancelled', 'completed', 'failed'];

function argumentsFor(argv) {
  const options = new Map();
  for (let i = 0; i < argv.length; i += 2) {
    const [key, value] = argv.slice(i, i + 2);
    requireInventory(['--copy', '--installation', '--report'].includes(key) && !options.has(key)
      && nonempty(value) && !value.startsWith('--'), 'usage');
    options.set(key, value);
  }
  requireInventory(options.has('--copy') && options.has('--installation'), 'usage');
  return options;
}

function inside(root, path) {
  const local = relative(root, path);
  return !isAbsolute(local) && local !== '..' && !local.startsWith('..' + sep);
}

function copyBoundary(input) {
  requireInventory(!input.split(sep).includes('..'), 'binding-changed');
  const supplied = resolve(input);
  const volume = parse(supplied).root;
  let root = volume;
  for (const part of relative(volume, supplied).split(sep).filter(Boolean)) {
    root = join(root, part);
    const stat = lstatSync(root, { throwIfNoEntry: false });
    requireInventory(stat, 'binding-changed');
    if (stat.isDirectory()) continue;
    // macOS /tmp and /var are system aliases, including in process TMPDIR.
    const alias = process.platform === 'darwin' && ['/tmp', '/var'].includes(root) && stat.isSymbolicLink();
    requireInventory(alias && realpathSync(root) === '/private' + root, 'symlink-or-hardlink');
    root = '/private' + root;
  }
  function pathInCopy(path) {
    requireInventory(typeof path === 'string' && isAbsolute(path) && !path.split(sep).includes('..')
      && !path.includes('\0'), 'binding-changed');
    if (inside(root, path)) return join(root, relative(root, path));
    requireInventory(inside(supplied, path), 'binding-changed');
    return join(root, relative(supplied, path));
  }

  function at(path, type = 'file') {
    const bounded = pathInCopy(path);
    const parts = relative(root, bounded).split(sep).filter(Boolean);
    let cursor = root;
    for (const part of type === 'directory' ? parts : parts.slice(0, -1)) {
      cursor = join(cursor, part);
      const stat = lstatSync(cursor, { throwIfNoEntry: false });
      requireInventory(!stat || stat.isDirectory(), 'symlink-or-hardlink');
    }
    return { path: bounded, exists: !!(type === 'directory'
      ? lstatSync(bounded, { throwIfNoEntry: false }) : regular(bounded)) };
  }

  function reportOutsideCopy(input) {
    requireInventory(!input.includes('\0'), 'usage');
    const path = resolve(input);
    requireInventory(!inside(root, path) && !inside(supplied, path), 'binding-changed');
    const copyStat = lstatSync(root, { bigint: true });
    let cursor = parse(path).root;
    for (const part of relative(cursor, dirname(path)).split(sep).filter(Boolean)) {
      cursor = join(cursor, part);
      const stat = lstatSync(cursor, { throwIfNoEntry: false, bigint: true });
      if (!stat) break;
      requireInventory(stat.isDirectory(), 'symlink-or-hardlink');
      // Directory identity also catches alternate spellings on case-insensitive volumes.
      requireInventory(stat.dev !== copyStat.dev || stat.ino !== copyStat.ino, 'binding-changed');
    }
    return path;
  }
  return { at, pathInCopy, reportOutsideCopy };
}

function assertOffline(boundary, directory, kind) {
  const lease = kind === 'memory' ? 'runtime/service.json' : kind + '.lock';
  boundary.at(join(directory, lease));
  checked('writer-running', () => assertStopped(directory, kind));
}

function databaseAt(boundary, path) {
  const database = boundary.at(path);
  for (const suffix of ['-wal', '-shm', '-journal']) boundary.at(path + suffix);
  return database;
}

function fromDatabase(source, read) {
  // A read-only connection can still create SHM. Open only the private copy.
  const scratch = mkdtempSync(join(tmpdir(), 'room-inventory-'));
  try {
    const target = join(scratch, 'database.sqlite');
    try { copyDatabase(source, target); }
    catch (error) {
      requireInventory(error.code !== 'ERR_ASSERTION'
        || error.message !== 'SQLite source changed during copy; stop its writers and retry', 'writer-running');
      throw error;
    }
    const db = new DatabaseSync(target, { readOnly: true });
    try {
      db.exec('PRAGMA trusted_schema=OFF');
      return read(db);
    } finally { db.close(); }
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

function requireTables(db, ...names) {
  const table = db.prepare("SELECT type FROM pragma_table_list WHERE schema='main' AND name=?");
  if (!names.every(name => table.get(name)?.type === 'table')) throw new Error();
}

function discoverBinding(boundary, installation) {
  const { config, profileDir, actualPaths, binding: receiptBinding, storageRepo, initialization } =
    readInstallation(boundary.at(installation).path);
  const core = boundary.at(config.dataDir, 'directory');
  const profile = boundary.at(profileDir, 'directory');
  const memory = config.memory ? boundary.at(config.memory.dataDir, 'directory').path : null;
  requireInventory(profile.exists && dirname(profile.path) === join(dirname(dirname(profile.path)), 'profiles'),
    'binding-changed');
  if (actualPaths !== undefined) {
    const actualCore = boundary.at(actualPaths?.coreDataDir, 'directory').path;
    const actualMemory = actualPaths.memoryDataDir == null ? null
      : boundary.at(actualPaths.memoryDataDir, 'directory').path;
    requireInventory(actualCore === core.path && actualMemory === memory, 'binding-changed');
  }
  const profileLock = join(profile.path, '.her-world-setup.lock');
  const assertProfileIdle = () => requireInventory(!boundary.at(profileLock, 'directory').exists, 'writer-running');
  assertProfileIdle();
  assertOffline(boundary, core.path, 'core');
  const source = databaseAt(boundary, join(core.path, 'core.sqlite'));
  const saved = checked('binding-changed', () => fromDatabase(source.path, db => {
    requireTables(db, 'records', 'meta');
    const record = kind => JSON.parse(db.prepare("SELECT value FROM records WHERE kind=? AND id='current'").get(kind)?.value ?? 'null');
    const meta = key => JSON.parse(db.prepare('SELECT value FROM meta WHERE key=?').get(key)?.value ?? 'null');
    return { identity: record('identity'), scope: meta('scope'), selected: record('preferences')?.workspace,
      binding: record('workspace-binding'), storageId: meta('workspace.storage-id') };
  }));

  requireInventory([config.companionId, config.ownerActorId, config.scopeId, saved.selected?.id].every(nonempty)
    && saved.identity?.companionId === config.companionId && saved.identity?.ownerActorId === config.ownerActorId
    && saved.scope === config.scopeId, 'binding-changed');
  const repo = boundary.at(saved.selected.path, 'directory');
  const bound = boundary.at(saved.binding?.target?.path, 'directory');
  requireInventory(repo.exists && repo.path === bound.path && saved.binding.phase === 'ready'
    && saved.binding.target.id === saved.selected.id, 'binding-changed');
  const storageId = core.path !== repo.path && inside(repo.path, core.path)
    ? saved.storageId ?? saved.selected.id : saved.selected.id;
  requireInventory(nonempty(storageId), 'binding-changed');

  const savedWorkspace = receiptBinding?.workspace;
  requireInventory(savedWorkspace == null || savedWorkspace.id === saved.selected.id
    && boundary.pathInCopy(savedWorkspace.path) === repo.path, 'binding-changed');
  requireInventory(storageRepo === undefined || boundary.pathInCopy(storageRepo) === repo.path, 'binding-changed');
  requireInventory(initialization?.storageId === undefined || initialization.storageId === storageId, 'binding-changed');

  const registry = boundary.at(join(dirname(dirname(profile.path)), 'storages/workspace.json')).path;
  const registered = checked('binding-changed', () => json(registry)?.tables?.workspaces);
  requireInventory(object(registered) && Object.hasOwn(registered, saved.selected.id)
    && boundary.at(registered[saved.selected.id]?.path, 'directory').path === repo.path, 'binding-changed');

  const managed = join(repo.path, '.chatpet');
  const manifestFile = boundary.at(join(managed, 'manifest.json')).path;
  const manifest = checked('binding-changed', () => json(manifestFile));
  requireInventory(manifest?.companionId === config.companionId && manifest.schemaVersion === 3
    && Array.isArray(manifest.files) && !boundary.at(join(managed, '.initialization-pending.json')).exists, 'binding-changed');

  const economy = join(managed, 'data/economy');
  const migrationLock = boundary.at(join(managed, 'data/migration.lock')).path;
  const memoryDirs = new Set([memory, join(managed, 'data/memory')].filter(Boolean));
  for (const name of manifest.files) {
    if (typeof name !== 'string' || !name.endsWith('/data/memory.db')) continue;
    requireInventory(!isAbsolute(name) && !name.split(sep).includes('..'), 'binding-changed');
    memoryDirs.add(dirname(dirname(join(managed, name))));
  }
  const assertNoWriters = () => {
    assertProfileIdle();
    assertOffline(boundary, core.path, 'core');
    assertOffline(boundary, economy, 'economy');
    boundary.at(migrationLock);
    checked('writer-running', () => staleMigrationLock(migrationLock));
    for (const directory of memoryDirs) assertOffline(boundary, directory, 'memory');
  };
  assertNoWriters();
  return { repo: repo.path, identity: { companionId: config.companionId, storageId }, assertNoWriters };
}

function localRead(codes, code, read) {
  try { return read(); }
  catch (error) {
    if (error instanceof InventoryError) throw error;
    requireInventory(error?.detail?.code !== 'STALE_BINDING', 'binding-changed');
    codes.add(code);
    return null;
  }
}

function rawJson(file, code, codes, validate = () => true) {
  return file.exists ? localRead(codes, code, () => {
    const raw = json(file.path);
    if (!object(raw) || !validate(raw)) throw new Error();
    return raw;
  }) : null;
}

function hasBodyCreationTime(raw) {
  const createdAt = Number(raw.createdAt);
  return Number.isFinite(createdAt) && createdAt > 0;
}

function unknownLocations(references) {
  return references.filter(ref => {
    if (!object(ref) || ref.room === undefined && ref.spot === undefined) return false;
    if (ref.spot === 'free') return false;
    return typeof ref.room !== 'string' || typeof ref.spot !== 'string'
      || !Object.hasOwn(HOME_LAYOUT.spots, ref.room) || !Object.hasOwn(HOME_LAYOUT.spots[ref.room], ref.spot);
  }).length;
}

function bodyDetails(template, exists, current, raw) {
  const details = { path: template, exists, current };
  if (!raw) return details;
  const executions = Object.values(object(raw.plannedExecutions) ? raw.plannedExecutions : {});
  const defaultSpot = typeof raw.lastDefaultSpot === 'string' && raw.lastDefaultSpot
    ? raw.lastDefaultSpot.split('.') : [];
  return { ...details, fields: {
    unknownKeys: unknown(raw, homeKeys),
    unknownLocationReferences: unknownLocations([raw, raw.command, raw.route?.target, raw.dwell?.target,
      defaultSpot.length ? { room: defaultSpot[0], spot: defaultSpot.length === 2 ? defaultSpot[1] : undefined } : null,
      ...executions.map(row => row?.input)]),
    route: Number(object(raw.route)), dwell: Number(object(raw.dwell)), routePoints: list(raw.route?.points).length,
    asleep: Number(raw.asleep === true), sleepPending: Number(raw.sleepPending === true),
    freePos: Number(Array.isArray(raw.freePos)), freeTarget: Number(object(raw.freeTarget)),
    plannedExecutions: executions.length, interactionReceipts: keys(raw.interactionReceipts).length,
    lastEventAt: keys(raw.lastEventAt).length, 'visitors.counts': keys(raw.visitors?.counts).length,
    unrecognizedVersion: Number(Object.hasOwn(raw, 'v') && raw.v !== 1),
  } };
}

function stepState(plan, step, body, bodyInvalid, codes) {
  if (plan.operationId === undefined && !plan.admissionWait) return { state: step ? 'undispatched' : 'none' };
  if (!nonempty(plan.id) || !nonempty(step?.id) || plan.operationId !== `life:${plan.id}:${step.id}`) {
    codes.add('plan-invalid');
    return { state: 'unresolved' };
  }
  const op = plan.operationId, rows = body?.plannedExecutions;
  if (bodyInvalid) return { state: 'unresolved', bodyReceipt: 'unavailable' };
  if (rows !== undefined && !object(rows)) {
    codes.add('body-receipt-invalid');
    return { state: 'unresolved', bodyReceipt: 'unavailable' };
  }
  const row = rows && Object.hasOwn(rows, op) ? rows[op] : undefined;
  if (row !== undefined && (!object(row) || row.operationId !== op || !executionStatuses.includes(row.status)
    || row.kind !== undefined && row.kind !== step.kind
    || row.input?.operationId !== undefined && row.input.operationId !== op)) {
    codes.add('body-receipt-invalid');
    return { state: 'unresolved', bodyReceipt: 'conflicting' };
  }

  const bodyReceipt = row ? 'present' : 'absent';
  const execution = plan.execution;
  if (execution != null && (!object(execution) || execution.operationId !== op || !executionStatuses.includes(execution.status))) {
    codes.add('plan-invalid');
    return { state: 'unresolved', bodyReceipt };
  }
  const wait = plan.admissionWait;
  if (wait != null && (!object(wait) || wait.version !== 1 || wait.kind !== 'owner-activity' || wait.operationId !== op
    || !nonempty(wait.requestId) || typeof wait.observedAt !== 'string' || !Number.isFinite(Date.parse(wait.observedAt))
    || execution != null)) {
    codes.add('plan-invalid');
    return { state: 'unresolved', bodyReceipt };
  }
  if (wait && !row) return { state: 'awaiting-admission', bodyReceipt };
  if (row && (!execution || execution.status !== row.status || !nonempty(execution.phase)
    || execution.phase !== row.phase || !nonempty(execution.updatedAt) || execution.updatedAt !== row.updatedAt)
    || plan.status === 'waiting' && (!execution || execution.status === 'running'))
    return { state: 'awaiting-receipt', bodyReceipt };
  if (!row) return { state: execution ? 'reconciliation-required' : 'submission-unconfirmed', bodyReceipt };
  return { state: 'acknowledged', bodyReceipt };
}

function planDetails(raw, identity, body, bodyInvalid, codes) {
  if (raw?.currentPlan == null) return { path: files.plan, currentPlan: 0 };
  const plan = raw.currentPlan;
  if (object(plan)) {
    requireInventory(!Object.hasOwn(plan, 'companionId') || plan.companionId === identity.companionId, 'binding-changed');
    requireInventory(!Object.hasOwn(plan, 'storageId') || plan.storageId === identity.storageId, 'binding-changed');
  }
  if (!object(plan) || !nonempty(plan.companionId) || !nonempty(plan.storageId) || plan.version !== 1
    || !planStatuses.includes(plan.status) || !Array.isArray(plan.steps) || !plan.steps.every(object)
    || !Number.isSafeInteger(plan.cursor) || plan.cursor < 0 || plan.cursor > plan.steps.length) {
    codes.add('plan-invalid');
    return { path: files.plan, currentPlan: 1, state: 'unresolved' };
  }
  return { path: files.plan, currentPlan: 1, status: plan.status, fields: {
    steps: plan.steps.length, unknownLocationReferences: unknownLocations(plan.steps),
    unknownKeys: unknown(plan, planKeys) + plan.steps.reduce((sum, step) => sum + unknown(step, stepKeys), 0),
  }, currentStep: stepState(plan, plan.steps[plan.cursor], body, bodyInvalid, codes) };
}

function gardenFields(raw) {
  return { plots: list(raw.plots).length, task: Number(object(raw.care?.task)), queue: list(raw.care?.queue).length,
    pendingConflict: Number(object(raw.care?.pendingConflict)),
    unknownKeys: unknown(raw, ['version', 'updatedAt', 'coins', 'seeds', 'inventory', 'compost', 'plots', 'care',
      'stats', 'log', 'economyRevision', 'economyConfig']) };
}

function gardenDetails(sources, repo, identity, body, adoption, migrations, codes, directory) {
  let adopted = body?.economyGardenAuthority === true;
  for (const marker of [sources.adoption, sources.storage]) {
    const raw = rawJson(marker, 'economy-marker-invalid', codes);
    if (raw && localRead(codes, 'economy-marker-invalid', () => {
      adoption.assertEconomyIdentity(raw, identity);
      return true;
    })) adopted = true;
  }
  if (!sources.wallet.exists) {
    if (sources.journal.exists) {
      let journalValid = false;
      try {
        const journal = migrations.parseMigrationJournal(
          new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(sources.journal.path)));
        journalValid = !migrations.decodeMigrationJournal(journal, identity.storageId).truncated;
      } catch (error) {
        requireInventory(!(error instanceof migrations.MigrationBindingChanged), 'binding-changed');
      }
      if (!journalValid) codes.add('economy-journal-invalid');
      if (journalValid && adoption.readEconomyJournalEvidence(repo, identity.storageId)) adopted = true;
    }
    if (adopted) {
      codes.add('economy-database-missing');
      return { path: files.wallet, state: 'missing-adopted' };
    }
    const raw = rawJson(sources.legacyGarden, 'garden-invalid', codes);
    const unresolved = codes.has('economy-marker-invalid') || codes.has('economy-journal-invalid')
      || sources.currentBody.exists && !body;
    return { path: `${directory}/garden.json`, state: unresolved ? 'authority-unresolved'
      : raw ? 'legacy' : sources.legacyGarden.exists ? 'unreadable' : 'absent',
      ...(raw ? { fields: { ...gardenFields(raw), receipts: list(raw.care?.receipts).length } } : {}) };
  }
  const fields = localRead(codes, 'economy-database-invalid', () => fromDatabase(sources.wallet.path, db => {
    requireTables(db, 'meta', 'garden_receipts');
    if (!adoption.readEconomyDatabaseMarker(db, identity)) throw new Error();
    const count = db.prepare('SELECT count(*) AS n FROM garden_receipts').get().n;
    const unknownTables = db.prepare("SELECT count(*) AS n FROM pragma_table_list WHERE schema='main' AND type='table' AND name NOT IN ('meta','garden_receipts','items','requests','ledger','uses','readings','bookmarks','reading_operations','interaction_facts','console_wallet_requests','sqlite_sequence','sqlite_schema')").get().n;
    const garden = localRead(codes, 'garden-invalid', () => {
      const raw = JSON.parse(db.prepare("SELECT value FROM meta WHERE key='garden'").get()?.value);
      if (!object(raw)) throw new Error();
      return gardenFields(raw);
    });
    return { ...garden, receipts: count, unknownTables };
  }));
  return { path: files.wallet, state: fields ? 'wallet' : 'unreadable', ...(fields ? { fields } : {}) };
}

async function inventory(boundary, installation) {
  requireInventory(!installation.split(sep).includes('..'), 'binding-changed');
  const { repo, identity, assertNoWriters } = discoverBinding(boundary, resolve(installation));
  const behavior = boundary.at(join(repo, files.behavior));
  const life = boundary.at(join(repo, files.life));
  const current = life.exists ? life : behavior;
  const directory = dirname(life.exists ? files.life : files.behavior);
  const planFile = boundary.at(join(repo, files.plan));
  const adoption = await import('../../dist/src/living/economy/adoption.js');
  const migrations = await import('../../dist/src/core/storage-migration.js');
  const sources = {
    currentBody: current,
    wallet: databaseAt(boundary, join(repo, files.wallet)),
    adoption: boundary.at(join(repo, '.chatpet', adoption.ECONOMY_ADOPTION_FILE)),
    storage: boundary.at(join(repo, '.chatpet/data/economy/storage.json')),
    journal: boundary.at(join(repo, files.journal)),
    legacyGarden: boundary.at(join(repo, directory, 'garden.json')),
  };
  const codes = new Set();
  const rawBehavior = rawJson(behavior, 'behavior-home-invalid', codes, hasBodyCreationTime);
  const rawLife = rawJson(life, 'life-home-invalid', codes, hasBodyCreationTime);
  const rawBody = life.exists ? rawLife : rawBehavior;
  const rawPlan = rawJson(planFile, 'life-state-invalid', codes);
  const report = {
    body: [bodyDetails(files.behavior, behavior.exists, behavior.exists && !life.exists, rawBehavior),
      bodyDetails(files.life, life.exists, life.exists, rawLife)],
    plan: planFile.exists && !rawPlan ? { path: files.plan, exists: true }
      : { exists: planFile.exists, ...planDetails(rawPlan, identity, rawBody, current.exists && !rawBody, codes) },
    garden: gardenDetails(sources, repo, identity, rawBody, adoption, migrations, codes, directory),
  };
  assertNoWriters();
  return { report, codes: [...codes] };
}

async function main() {
  try {
    const options = argumentsFor(process.argv.slice(2));
    const boundary = copyBoundary(options.get('--copy'));
    const output = options.has('--report') ? boundary.reportOutsideCopy(options.get('--report')) : null;
    const { report, codes } = await inventory(boundary, options.get('--installation'));
    if (output !== null) {
      const path = boundary.reportOutsideCopy(output);
      try { writeFileSync(path, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); }
      catch { codes.push('report-write-failed'); }
    }
    const ok = codes.length === 0;
    process.exitCode = ok ? 0 : 1;
    (ok ? console.log : console.error)(JSON.stringify({ ok, codes }));
  } catch (error) {
    process.exitCode = 1;
    console.error(JSON.stringify({ ok: false, codes: [JSON.parse(diagnostic(error)).code] }));
  }
}
if (import.meta.main) await main();
