import assert from 'node:assert/strict';
import {readFileSync, realpathSync, writeFileSync, symlinkSync, mkdirSync} from 'node:fs';
import {createRequire, registerHooks} from 'node:module';
import {dirname, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {mountFixtureServices} from '../../lib/native-fixture-mount.mjs';
import {mountInstalledStandard} from '../../checks/lib/native-standard-preset.mjs';
import {traceAdapter,traceSeries} from './trace.mjs';

export const app = '/Applications/DeepSeek Harness.app/Contents';
const anchor = join(app,'Resources/app.asar/dsh/package.json');
export async function openProfile({dir, root, baseURL, off, reference, state, repo, override, resumeChecks}) {
  const require = createRequire(anchor), load = name => import(require.resolve('@deepseek-ai/' + name));
  assert.equal(require('./package.json').version,'0.2.2-rc.5');
  const {resolveDshHome,resolveAgentsHome} = await load('dsh-home-paths');
  assert.equal(realpathSync(process.cwd()),root);
  assert.equal(process.env.HOME,join(dir,'home'));
  assert.equal(resolveDshHome(),join(dir,'dsh'));
  assert.equal(resolveAgentsHome(),join(dir,'agents'));
  const boot = await load('dsh-app-boot'), profile = boot.resolveProfileDir('desktop');
  assert.equal(profile,join(dir,'dsh/profiles/desktop'));
  const pkg = join(profile,'node_modules/her-world');
  boot.initProfile(profile,['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','her-world']);
  const installed = createRequire(join(profile,'package.json'));
  assert.equal(realpathSync(installed.resolve('her-world/package.json')),join(pkg,'package.json'));
  const manifest = installed('her-world/package.json');
  // The restored optional dependencies are local. Peers must use the host's
  // exact rc.5 instance, and the bundle entrypoints must resolve in the tgz.
  for (const name of ['@snowluma/sdk','ws']) {
    const link = join(pkg,'node_modules',name);
    mkdirSync(dirname(link),{recursive:true});
    const dependency=realpathSync(join(repo,'node_modules',name));
    if (resumeChecks) assert.equal(realpathSync(link),dependency);
    else symlinkSync(dependency,link,'dir');
  }
  const peers = new Map(Object.keys(manifest.peerDependencies).map(n => [n,pathToFileURL(require.resolve(n)).href]));
  peers.set('her-world/00-Core',pathToFileURL(installed.resolve('her-world/00-Core')).href);
  registerHooks({resolve(name,context,next) {
    if (peers.has(name)) return {url:peers.get(name),shortCircuit:true};
    return next(name,context);
  }});
  const overrides = [
    {id:'llm-deepseek', config:{baseURL,apiKeyEnv:'CHATPET_MEASURE_TOKEN'}},
    {id:'00-Core', config:{cwd:root,dataDir:join(root,'.chatpet/data/core'),companionId:'fish',scopeId:'measure',
      ownerActorId:'owner',displayName:'SYNTHETIC_伙伴',character:'SYNTHETIC_一起照料灯塔。',
      memory:{python:join(repo,'.venv/bin/python'),serviceEntry:join(repo,'scripts/measure/lib/memory-port.py'),dataDir:join(root,'.chatpet/data/memory')}}},
    {id:'60-Channels',config:{deviceDirectory:profile}},
  ];
  let patch = overrides.map(row => '- '+JSON.stringify(row)).join('\n');
  if (override) {
    // A profile replaces this row's config. Preserve the factory's complete
    // YAML (including !!js values) and change only its deployment persona.
    const factory = join(dirname(dirname(require.resolve('@deepseek-ai/dsh-web-app'))),'presets/standard.patch.yml');
    const source = readFileSync(factory,'utf8');
    const row = source.slice(source.indexOf('    - id: preset-standard')).replace(/^    /gm,'');
    const changed = row.replace('You are a coding agent powered by the {{model}} model.','SYNTHETIC_STANDARD_OVERRIDE');
    assert.ok(row.startsWith('- id: preset-standard') && changed !== row);
    patch += '\n'+changed;
  }
  writeFileSync(join(profile,'cordis.patch.yml'),patch);
  const loaded = boot.loadProfileDirectory('measure',profile,anchor);
  assert.deepEqual(loaded.skippedBundles,[]);
  assert.equal(realpathSync(loaded.layers.find(l=>l.packageName==='her-world').packageDir),pkg);
  const rows = boot.composeEntries([...loaded.layers.map(l=>l.patches),loaded.patches]);
  const entry = id => { const row=rows.find(r=>r.id===id); assert.ok(row,id); return row; };
  const {Context,EventsService} = await load('cordis'), ctx = new Context();
  traceSeries(EventsService,pkg,state);
  ctx.baseUrl = pathToFileURL(join(dirname(anchor),'index.js')).href;
  const fromPackage = name => import(pathToFileURL(join(pkg,name)));
  const plugins=[];
  async function plugin(id) {
    const row = entry(id), file = realpathSync(installed.resolve(row.name));
    assert.ok(file.startsWith(pkg + '/'));
    plugins.push(await ctx.plugin(await import(pathToFileURL(file)), row.config));
  }
  const mount = await mountFixtureServices(ctx,load,root);
  await mountInstalledStandard(ctx,require);
  for (const n of ['dsh-typert-registry','dsh-api-remote-access','dsh-api-gateway','dsh-session-query']) await mount(n);
  await mount('dsh-attachment-local',{dshHome:resolveDshHome()});
  await mount('dsh-host-webserver',{host:'127.0.0.1',port:0,compression:'none'});
  await ctx.plugin(scope => {scope.provide('fileUploads',{registerAgentResolver:()=>()=>{}});});
  await mount('dsh-agent-default-model',entry('agent-default-model').config);
  await mount('dsh-api-session-controller',{nativeOpen:false});
  const streams = traceAdapter(ctx.llm,baseURL,state);
  await mount('dsh-llm-retry');
  const provider = entry('llm-deepseek');
  assert.equal(provider.config.baseURL,baseURL);
  await mount('dsh-llm-deepseek-api-key',provider.config);
  assert.deepEqual(ctx.llm.listProviders().map(p=>p.id),['deepseek-official']);
  const model = await ctx.llm.resolveModelInfo('deepseek-official','deepseek-flash');
  assert.equal(model.context.contextWindow,1048576,'rc.5 Flash 上下文窗口应为 1048576 个 token');
  assert.equal(model.systemPromptUpdate,'in-history'); assert.equal(model.toolUpdate,'addition-only');
  if (resumeChecks) {
    // A new host process with only the standard preset mounted can still
    // inspect the durable log, but cannot bind its missing companion preset.
    const missing=await ctx.sessionController.resolveAgent('cold-uninstall');
    assert.ok(missing.error && !missing.agent);
    const reader=await ctx.sessionPersistence.open('cold-uninstall','read');
    try {assert.ok((await reader.read()).events.some(e=>e.type==='agent-preset/selected'));}
    finally {await reader.close();}
    assert.ok((await ctx.sessionController.resolveAgent('inside-standard')).agent);
  }
  await plugin('00-Core');
  const host = ctx.petCore, switches = [...(reference ? [] : host.native.measureOff)];
  assert.deepEqual(switches,off ? [off] : []);
  const request = id => host.operator.request('SYNTHETIC_' + id);
  const ok = result => {assert.ok(result.ok,result.error?.code); return result.value;};
  const workspace = await ctx.workspaceRegistry.create(root,'SYNTHETIC_灯塔');
  const prefs = ok(await host.services.preferences.read(request('read'),{}));
  if (resumeChecks) {
    assert.equal(prefs.workspace?.id,workspace.id);
    assert.equal(host.workspace.status().state,'ready');
  } else {
    const saved = ok(await host.services.preferences.save(request('bind'),{expectedRevision:prefs.revision,
      conversation:prefs.conversation,workspace:{id:workspace.id,path:root,title:workspace.title}}));
    ok(await host.services.workspace.initialize(request('init'),{expectedPreferencesRevision:saved.revision}));
  }
  for (const id of ['10-Memory','20-Emotion','22-Economy','25-Behavior','40-Life','50-Room','60-Channels']) await plugin(id);
  assert.ok(ctx.petMemory && ctx.petChannels && ctx.petLife);
  const companionRows = rows.filter(row=>row.name==='@deepseek-ai/dsh-agent-preset' && row.config?.id?.startsWith('chatpet-companion-'));
  for (const row of companionRows) {
    await ctx.loader.create(row);
    await ctx.loader.await();
    const preset=await ctx.agentPresets.resolve(row.config.id);
    assert.ok(!preset.broken,preset.broken);
  }
  const {resolveCompanionHome} = await fromPackage('dist/src/core/companion-foundation.js');
  const agent = await resolveCompanionHome(ctx,host);
  const {readLedger} = await fromPackage('dist/src/core/usage/ledger.js');
  const ledger = () => readLedger(root,db => db.prepare('SELECT rowid, * FROM calls ORDER BY rowid').all()) ?? [];
  return {ctx,host,root,dir,workspace,agent,ledger,streams,model,switches,fromPackage,companionRows,unload:async()=>{
    for (const row of companionRows) await ctx.loader.remove(row.id);
    await ctx.loader.await();
    for (const fiber of plugins.toReversed()) await fiber.dispose();
  }};
}
