import assert from 'node:assert/strict';
import {existsSync, realpathSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {mountFixtureServices} from '../../lib/native-fixture-mount.mjs';
import {mountInstalledStandard} from './native-standard-preset.mjs';
import {traceAdapter} from '../../measure/lib/trace.mjs';
import {reply} from './c4-fixture.mjs';
import {install, repo} from './c4-packages.mjs';

export async function open(input, state, cleanup) {
  const root = realpathSync(process.cwd()), dir = dirname(root), home = join(dir, 'dsh');
  assert.ok(process.versions.electron && process.env.ELECTRON_RUN_AS_NODE === '1');
  assert.equal(process.env.HOME, join(dir, 'home'));
  const anchor = join(input.app, 'Resources/app.asar/dsh/package.json'), require = createRequire(anchor);
  const load = name => import(require.resolve('@deepseek-ai/' + name));
  const version = require('./package.json').version;
  assert.ok(['0.2.2-rc.1','0.2.2-rc.5'].includes(version), 'unsupported-host-version');
  const paths = await load('dsh-home-paths'), boot = await load('dsh-app-boot');
  assert.equal(paths.resolveDshHome(), home);
  assert.equal(paths.resolveAgentsHome(), join(dir, 'agents'));
  const profile = boot.resolveProfileDir('desktop');
  assert.equal(profile, join(home, 'profiles/desktop'));
  const {Context} = await load('cordis'), ctx = new Context();
  cleanup.defer(() => ctx.fiber.dispose());
  const config = {cwd:root, dataDir:join(root, '.chatpet/data/core'), scopeId:'synthetic-c4',
    companionId:'synthetic-c4', ownerActorId:'synthetic-owner', displayName:'SYNTHETIC_C4', character:'SYNTHETIC_C4',
    memory:{python:join(repo,'.venv/bin/python'), serviceEntry:join(repo,'scripts/measure/lib/memory-port.py'),
      dataDir:join(root,'.chatpet/data/memory')}};
  if (input.withoutBank) delete config.memory;
  const installed = !['standard-control','cold-uninstall'].includes(input.phase);
  boot.initProfile(profile, []);
  if (input.phase === 'baseline') writeFileSync(join(profile,'cordis.patch.yml'), JSON.stringify([
    {id:'00-Core', config},
  ]));
  const loaded = boot.loadProfileDirectory('c4', profile, anchor);
  assert.deepEqual(loaded.skippedBundles, []);
  const layer = loaded.layers.find(l => l.packageName === 'her-world');
  const pkg = join(profile, 'node_modules/her-world');
  if (installed) assert.equal(realpathSync(layer.packageDir), pkg);
  else { assert.ok(!layer); assert.ok(!existsSync(pkg)); }
  ctx.baseUrl = pathToFileURL(join(profile, 'cordis.yml')).href;
  const resolution = await boot.createRuntimeResolution({installAnchor:anchor, profile:loaded, home});
  await ctx.plugin(boot.PluginPackages, {resolution});
  const mount = await mountFixtureServices(ctx, load, root);
  const installation = ctx.extend({baseUrl:pathToFileURL(anchor).href});
  await mountInstalledStandard(installation, require);
  for (const name of ['dsh-typert-registry','dsh-api-remote-access','dsh-api-gateway','dsh-session-query']) await mount(name);
  await mount('dsh-attachment-local', {dshHome:home});
  await mount('dsh-host-webserver', {host:'127.0.0.1',port:0,compression:'none'});
  await ctx.plugin(scope => {scope.provide('fileUploads',{registerAgentResolver:()=>()=>{}});});
  await mount('dsh-agent-default-model', {provider:'deepseek-official', model:'deepseek-flash'});
  await mount('dsh-api-session-controller', {nativeOpen:false});
  const trace = {id:'c4', step:{id:input.phase, attempt:1}, blocked:[], reply:()=>({text:reply})};
  const streams = traceAdapter(ctx.llm, input.baseURL, trace);
  await mount('dsh-llm-retry');
  await mount('dsh-llm-deepseek-api-key', {baseURL:input.baseURL, apiKeyEnv:'CHATPET_MEASURE_TOKEN'});
  assert.deepEqual(ctx.llm.listProviders().map(p => p.id), ['deepseek-official']);
  if (input.truthSwitch === 'hot' || input.truthSwitch === 'seed-person') {
    await ctx.plugin(scope => {scope.provide('appReady',{onReady(listener){listener();return ()=>{};}});});
  }
  let withdrawalProbe;
  if (input.withdrawalProbe) {
    const {MemoryConnection} = await import(pathToFileURL(join(pkg,'dist/src/memory/client.js')));
    const original = MemoryConnection.prototype.call;
    let release;
    const hold = new Promise(resolve => {release=resolve;});
    withdrawalProbe = {entered:false, release};
    MemoryConnection.prototype.call = async function(operation,...args) {
      if (operation==='replay_withdrawal') {
        withdrawalProbe.entered=true;
        await hold;
      }
      return original.call(this,operation,...args);
    };
    cleanup.defer(()=>{release();MemoryConnection.prototype.call=original;});
  }
  const ids = [], rows = layer ? boot.composeEntries([layer.patches, loaded.patches]) : [];
  // Mount and remove the installed bundle's actual declarations, including preset rows.
  for (const row of rows) ids.push(await ctx.loader.create(row));
  await ctx.loader.await();
  const host = ctx.get('petCore');
  if (installed) for (const name of ['petCore','petLife','petDesktop','petRoom',...input.withoutBank ? [] : ['petMemory']])
    assert.ok(ctx.get(name), name);
  if (installed) assert.equal(Boolean(ctx.get('petChannels')), input.legacyChannels, 'CHANNEL_SERVICE_ROSTER');
  const ok = result => { assert.ok(result.ok, result.error?.code); return result.value; };
  const request = label => host.operator.request('SYNTHETIC_C4_' + label);
  if (input.phase === 'standard-control' || (input.scenario || input.truthSwitch) && input.phase === 'baseline')
    state.workspaceId = (await ctx.workspaceRegistry.create(root, 'SYNTHETIC_C4')).id;
  if (input.phase === 'baseline') {
    const ws = ctx.workspaceRegistry.get(state.workspaceId);
    const prefs = ok(await host.services.preferences.read(request('read'), {}));
    const bound = ok(await host.services.preferences.save(request('bind'), {expectedRevision:prefs.revision,
      conversation:{...prefs.conversation, maxSteps:9}, workspace:{id:ws.id,path:root,title:ws.title}}));
    ok(await host.services.workspace.initialize(request('init'), {expectedPreferencesRevision:bound.revision}));
  }
  const workspace = ctx.workspaceRegistry.get(state.workspaceId);
  assert.equal(workspace?.path, root);
  const sessionIds = () => [...ctx.workspaceRegistry.get(workspace.id).sessionIds];
  const presetRows = rows.filter(r => r.name === '@deepseek-ai/dsh-agent-preset');
  const presets = presetRows.map(r => r.config.id);
  assert.equal(presets.includes('chatpet-channel-guest'), installed && input.legacyChannels, 'CHANNEL_PRESET_ROSTER');
  for (const id of presets) assert.ok(!(await ctx.agentPresets.resolve(id)).broken, id);
  async function unload() {
    for (const id of ids.toReversed()) {
      const fiber = ctx.loader.resolve(id).fiber;
      ctx.loader.remove(id);
      await fiber?.await();
    }
    await ctx.loader.await();
    install(dir, null);
    writeFileSync(join(profile,'cordis.patch.yml'), '[]');
    await ctx.pluginPackages.refresh();
    assert.ok(!ctx.get('petCore'));
    const roster = await ctx.agentPresets.list();
    assert.ok(presets.every(id => !roster.some(p => p.id === id)));
  }
  return {ctx, root, dir, profile, config, host, workspace, version, sessionIds, streams, trace, unload, load, presets, ports:input.ports,
    withdrawalProbe,
    preferences: async () => ok(await host.services.preferences.read(request('verify'), {})),
    fromInstalled: file => import(pathToFileURL(join(pkg, file))),
    fromPackage: file => import(pathToFileURL(join(pkg, 'dist/src', file)))};
}
