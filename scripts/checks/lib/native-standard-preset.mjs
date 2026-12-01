// Test preparation through the installed host's own patch and Loader APIs.
// No copied plugin roster and no activation of the user's third-party bundles.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

export function registerInstalledCompanionModules(hostRequire) {
  const local = createRequire(import.meta.url);
  const modules = new Map(Object.keys(local('../../../package.json').peerDependencies)
    .map(name => [name, pathToFileURL(hostRequire.resolve(name)).href]));
  modules.set('her-world/00-Core', pathToFileURL(local.resolve('her-world/00-Core')).href);
  registerHooks({ resolve(name, context, next) {
    return modules.has(name) ? { url: modules.get(name), shortCircuit: true } : next(name, context);
  } });
}

export async function mountInstalledStandard(ctx, hostRequire) {
  const { resolveDshHome } = await import(hostRequire.resolve('@deepseek-ai/dsh-home-paths'));
  const { loadProfileDirectory, readProfilePatches, composeEntries } = await import(hostRequire.resolve('@deepseek-ai/dsh-app-boot'));
  const home = resolveDshHome(), profileDir = join(home, 'profiles/desktop');
  const installAnchor = fileURLToPath(new URL('./package.json', ctx.baseUrl));
  // Use the same bundle/profile/home composition as boot. Only the selected
  // preset and its missing host seams are mounted; account/UI/plugin bundles
  // are not started. Do not persist or normalize the user's configuration.
  const manifestPath = join(profileDir, 'package.json'), before = readFileSync(manifestPath);
  const profile = loadProfileDirectory('chatpet-check', profileDir, installAnchor);
  assert.deepEqual(readFileSync(manifestPath), before, 'Profile reading must not change its manifest');
  assert.equal(profile.skippedBundles.length, 0, 'Inspect skipped profile layers instead of silently testing a different composition');
  const patches = readProfilePatches('chatpet-check', { name: 'desktop', dir: profileDir, patchPath: profile.patchPath,
    installAnchor, cwd: process.cwd(), home, startedBundles: profile.layers.map(layer => layer.packageName),
    overlays: [], telemetryDisabledEnv: process.env.DSH_TELEMETRY_DISABLED }, profile);
  const warnings = [];
  const rows = composeEntries([patches], warning => warnings.push(warning));
  // Provision missing host seams with their installed base declarations. These
  // are real services, not test doubles. No tool/task is invoked here.
  const dependencies = new Set(['jobs', 'skill', 'goal', 'web', 'subagent', 'subagent-spawn-in-process',
    'subagent-fork-in-process', 'ptc-runtime']);
  for (const row of rows.filter(row => dependencies.has(row.id)))
    await ctx.loader.create(row);
  const path = join(dirname(dirname(hostRequire.resolve('@deepseek-ai/dsh-web-app'))), 'presets/standard.patch.yml');
  const content = readFileSync(path, 'utf8');
  const preset = rows.find(row => row.id === 'preset-standard');
  assert.equal(preset?.config.id, 'standard');
  const id = await ctx.loader.create(preset);
  await ctx.loader.await();
  const actual = await ctx.agentPresets.resolve('standard');
  assert.ok(!actual.broken, actual.broken);
  console.log(JSON.stringify({ check: 'installed-standard-preset', source: path,
    sha256: createHash('sha256').update(content).digest('hex'), profileLayers: profile.layers.map(layer => layer.packageName),
    compositionWarningCount: warnings.length, declaredPlugins: preset.config.plugins.length, status: 'mounted' }));
  return () => ctx.loader.remove(id);
}

export async function mountCompanionPresets(ctx) {
  const { parse } = await import('yaml');
  const { companionPresets } = await import('../../../dist/src/core/companion-presets.js');
  const entries = parse(readFileSync(new URL('../../../cordis.patch.yml', import.meta.url), 'utf8'))
    .flatMap(patch => patch.insert ?? []);
  for (const { id } of Object.values(companionPresets)) {
    const row = entries.find(entry => entry.name === '@deepseek-ai/dsh-agent-preset' && entry.config?.id === id);
    assert.ok(row, id);
    await ctx.loader.create(row);
    await ctx.loader.await();
    const preset = await ctx.agentPresets.resolve(id);
    assert.ok(preset && !preset.broken, id);
  }
}
