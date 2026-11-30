import assert from 'node:assert/strict';
import {join} from 'node:path';
import {existsSync, statSync} from 'node:fs';
import {backupPlan} from '../../lib/offline-backup.mjs';
import {until} from '../../measure/lib/confinement.mjs';
import {read} from './c4-packages.mjs';
import {samples, seedWriting, verifyFiles} from './c4-fixture.mjs';
import {rawLog, talk} from './c4-sessions.mjs';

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
    const recordsPath = 'memory/records/companion-writing.js';
    const dist = join(p.profile, 'node_modules/her-world/dist/src');
    const {readCompanionWriting} = await p.fromPackage(
      existsSync(join(dist, recordsPath)) ? recordsPath : 'core/companion-writing.js');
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

export async function extractDistillRoundtrip(phase, p, state) {
  const {resolveCompanionHome} = await p.fromPackage('core/companion-foundation.js');
  const home = await resolveCompanionHome(p.ctx, p.host);
  assert.ok(home, 'EXTRACT_DISTILL_HOME_UNAVAILABLE');
  const memory = p.host.native.memory;
  await memory.prepare(home.id);
  const bank = memory.connection;
  const raw = 'SYNTHETIC_C4_EXTRACT：纸灯放左边，木盒放右边。';
  const rawSecond = '木盒放右边。';
  const readMemory = id => bank.call('read', {memory_id:id});
  if (phase === 'baseline') {
    await talk(p,'extract_distill_baseline',home);
    assert.ok(p.host.native.toolTable.get('read_review_dialogue'), 'EXTRACT_DISTILL_OLD_REVIEW_UNAVAILABLE');
    return {home:home.id};
  }
  if (phase === 'candidate') {
    await talk(p,'extract_distill_candidate',home,raw);
    const store = p.host.workspace.runtime.store;
    const source = store.get('native-session-sources',home.id).map(id => store.get('source',id)).find(row=>row?.text===raw);
    assert.equal(source?.occasion,'当面');
    const references = [{id:source.sourceId,revision:'1'}];
    const first = await bank.call('propose',{operation_id:'c4-extract-first',kind:'fact',content:'我记下纸灯放左边。',
      sources:references,evidence_quotes:['纸灯放左边']});
    const second = await bank.call('propose',{operation_id:'c4-extract-second',kind:'fact',content:'我记下木盒放右边。',
      sources:references,evidence_quotes:[rawSecond]});
    assert.equal((await readMemory(first.id)).evidence_quotes[0].speaker,'主人');
    assert.equal((await readMemory(second.id)).evidence_quotes[0].text,rawSecond);
    state.extractDistill = {first:first.id,second:second.id,source:references[0],home:home.id};
    return {typed:2,originals:1};
  }
  const {first,second,source,home:originalHome} = state.extractDistill;
  if (phase === 'downgrade') {
    const oldSource = p.host.workspace.runtime.store.get('source',source.id);
    assert.equal(oldSource.occasion,'当面');
    const dialogue = await memory.dialogueForDay(p.workspace.id,p.sessionIds(),{query:raw,timeZone:'UTC'});
    assert.ok(dialogue.items.some(row=>row.text===raw && row.role==='user'));
    const originals = await Promise.all([readMemory(first),readMemory(second)]);
    assert.ok(originals.every(row=>row.memory.type==='semantic' && row.conversation.length===1));
    const {records} = await bank.call('recall',{query:'纸灯 木盒',include_recent:true,limit:40});
    assert.ok([first,second].every(id=>records.some(row=>row.memory.id===id)));
    assert.ok(p.host.native.toolTable.get('read_review_dialogue'));
    const corrected = await bank.call('correct',{memory_id:first,expected_version:originals[0].memory.version,
      content:'我在旧版纠正了纸灯的位置。',sources:[source],evidence_quotes:['纸灯放左边']});
    assert.equal(corrected.id,first);
    assert.equal((await bank.call('withdraw',{memory_id:first,expected_version:corrected.version})).withdrawal_state,'settled');
    await talk(p,'extract_distill_downgrade',home);
  }
  for (const id of [first,second]) await assert.rejects(readMemory(id),{status:409});
  assert.equal(await bank.validate({sources:[source],memories:[]}), 'ineligible');
  const {events} = await rawLog(p,originalHome);
  assert.ok(events.some(event => event.type==='user/message' && event.data.content.some(part => part.text===raw)));
  if (phase === 'reupgrade') await talk(p,'extract_distill_reupgrade',home);
  return {withdrawn:1,legacyCollateral:1,originalLogRetained:true};
}
