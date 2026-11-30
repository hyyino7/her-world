import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const app = '/Applications/DeepSeek Harness.app/Contents';

function launch() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'her-world-room-nav-')));
  try {
    const child = spawnSync(join(app, 'MacOS/DeepSeek Harness'),
      ['--expose-internals', fileURLToPath(import.meta.url), '--dsh-worker'], {
        cwd: home, stdio: 'inherit', timeout: 90_000, killSignal: 'SIGKILL',
        env: {
          PATH: '/usr/bin:/bin', HOME: home, TMPDIR: home,
          DSH_HOME: join(home, 'dsh'), DSH_AGENTS_HOME: join(home, 'agents'),
          DSH_TELEMETRY_DISABLED: '1', ELECTRON_RUN_AS_NODE: '1',
        },
      });
    if (child.error) throw child.error;
    if (child.signal) throw new Error(`DSH Electron: ${child.signal}`);
    process.exitCode = child.status ?? 1;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

async function runInDsh() {
  assert.ok(process.versions.electron, '需要 DSH 的 Electron');
  const home = realpathSync(process.cwd());
  assert.equal(process.env.HOME, home);
  assert.equal(process.env.DSH_HOME, join(home, 'dsh'));
  assert.equal(process.env.DSH_AGENTS_HOME, join(home, 'agents'));

  const appRequire = createRequire(join(app, 'Resources/app.asar/dsh/package.json'));
  const load = name => import(appRequire.resolve('@deepseek-ai/' + name));
  const { resolveDshHome, resolveAgentsHome } = await load('dsh-home-paths');
  assert.equal(resolveDshHome(), join(home, 'dsh'));
  assert.equal(resolveAgentsHome(), join(home, 'agents'));

  const boot = await load('dsh-app-boot');
  const profile = boot.resolveProfileDir('desktop');
  assert.equal(profile, join(home, 'dsh/profiles/desktop'));
  boot.initProfile(profile, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']);
  const { Context } = await load('cordis');
  const ctx = new Context();
  ctx.baseUrl = pathToFileURL(join(app, 'Resources/app.asar/dsh/index.js')).href;
  try {
    let report;
    await ctx.plugin({ async apply() {
      const { compareNavigation } = await import('./compare.mjs');
      report = await compareNavigation();
    } });
    assert.ok(report, 'DSH Context 中未完成导航对比');
    const host = { dsh: appRequire('./package.json').version, electron: process.versions.electron };
    console.log(JSON.stringify({ host, ...report }, null, 2));
    if (report.results.some(({ ok }) => !ok)) process.exitCode = 1;
  } finally {
    await ctx.fiber.dispose();
  }
}

if (process.argv[2] === '--dsh-worker') await runInDsh();
else launch();
