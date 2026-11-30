import assert from 'node:assert/strict';
import {join} from 'node:path';
import {statSync} from 'node:fs';
import {backupPlan} from '../../lib/offline-backup.mjs';
import {until} from '../../measure/lib/confinement.mjs';
import {read} from './c4-packages.mjs';
import {samples, seedWriting, verifyFiles} from './c4-fixture.mjs';
import {talk} from './c4-sessions.mjs';

const lifeFile = p => join(p.root, '.chatpet/data/life/life.json');
export const diskHome = p => read(lifeFile(p)).homeSessionId;
export const storageManifest = p => read(join(p.root, '.chatpet/data/storage-manifest.json'));
export async function seed(p, state) {
  seedWriting(p.root);
  state.settings = (await p.preferences()).conversation;
  state.companion = p.host.workspace.companionConfiguration();
  assert.equal(state.settings.maxSteps, 9);
  state.manifest = storageManifest(p);
  assert.ok(Object.keys(state.manifest.modules).length > 0);
  await p.host.native.memory.prepare(state.old.home);
  const bank = p.host.native.memory.connection;
  const content = 'SYNTHETIC_C4_WITHDRAWN', source = 'synthetic-c4-source';
  await bank.call('observe', {source_id:source, content, revision:'1', actor_id:p.config.ownerActorId});
  const fact = await bank.call('propose', {operation_id:'synthetic-c4-fact', content, sources:[{id:source,revision:'1'}]});
  state.fact = fact.id;
  assert.ok((await bank.call('recall', {query:content,limit:50})).records.some(row => row.memory.id === fact.id));
  await bank.call('withdraw', {memory_id:fact.id,expected_version:fact.version});
}
export async function dataChecks(p, state, check) {
  await check('storage-versions', () => {
    assert.deepEqual(storageManifest(p), state.manifest);
    const plan = backupPlan({repo:p.root, workspaceId:p.workspace.id, profileDir:p.profile, dshHome:process.env.DSH_HOME,
      config:p.config, storageId:p.host.workspace.storageId(), directories:{
        registry:join(p.root,'storage/workspace.json'), sessions:join(p.root,'sessions')}});
    assert.equal(plan.repo, p.root);
  });
  await check('old-settings', async () => {
    assert.deepEqual((await p.preferences()).conversation, state.settings);
    assert.deepEqual(p.host.workspace.companionConfiguration(), state.companion);
  });
  await check('exports', async () => {
    const directory = join(p.root, '.chatpet');
    verifyFiles(directory);
    const {readCompanionWriting} = await p.fromPackage('core/companion-writing.js');
    const scope = {id:p.workspace.id, directory, timeZone:'UTC', sessionIds:p.sessionIds(), isHome:id => id === state.old.home};
    for (const [name, expected] of Object.entries(samples)) assert.equal(await readCompanionWriting(p.host, scope, name), expected);
  });
  await check('withdrawn', async () => {
    await p.host.native.memory.prepare(state.old.home);
    const bank = p.host.native.memory.connection;
    await assert.rejects(bank.call('read', {memory_id:state.fact}),
      e => e.status === 409 && e.data?.detail === 'memory detail unavailable');
    const {records} = await bank.call('recall', {query:'SYNTHETIC_C4_WITHDRAWN',limit:50});
    assert.ok(!records.some(row => row.memory.id === state.fact || row.memory.content.includes('SYNTHETIC_C4_WITHDRAWN')));
  });
}
export async function paused(p, projected, persisted) {
  const snapshot = await p.ctx.petLife.snapshot(p.workspace.id);
  assert.equal(snapshot.enabled, false);
  assert.equal(snapshot.life.homeSessionId, projected);
  assert.equal(diskHome(p), persisted);
}
export async function resumeWrite(p, id) {
  const life = p.ctx.petLife, ws = p.workspace.id;
  const before = statSync(lifeFile(p), {bigint:true});
  assert.ok((await life.control(ws, true)).running);
  try {
    const agent = p.ctx.agents.get(id);
    await agent.whenIdle();
    await talk(p, 'mirror-write', agent);
    await until(() => {
      const after = statSync(lifeFile(p), {bigint:true});
      return diskHome(p) === id && (after.ino !== before.ino || after.mtimeNs !== before.mtimeNs);
    }, 'resumed-life-disk-mirror');
  } finally { await life.control(ws, false); }
}
