import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export const repo = realpathSync(fileURLToPath(new URL('../../../', import.meta.url)));
export const read = path => JSON.parse(readFileSync(path, 'utf8'));
export const save = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n', {mode:0o600});
export const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const run = (command, args, cwd, env) => execFileSync(command, args, {cwd, env, encoding:'utf8', stdio:'pipe'}).trim();
export function toolEnv(dir) {
  return {PATH:dirname(process.execPath) + ':/usr/bin:/bin', HOME:dir, TMPDIR:dir, XDG_CONFIG_HOME:dir,
    npm_config_userconfig:'/dev/null', npm_config_globalconfig:join(dir, 'empty-global.npmrc'), npm_config_cache:join(dir, 'npm'),
    npm_config_offline:'true', npm_config_ignore_scripts:'true', npm_config_audit:'false', CI:'true',
    GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:'/dev/null', GIT_NO_LAZY_FETCH:'1', GIT_ALLOW_PROTOCOL:'file'};
}
export function fingerprint(file, env, installed) {
  const script = fileURLToPath(new URL('./c4-fingerprint.py', import.meta.url));
  return JSON.parse(run(join(repo, '.venv/bin/python'), ['-I', script, file, ...(installed ? [installed] : [])], repo, env));
}
export function pack(input, label, tag, output, env) {
  const tarball = join(output, label + '.tgz');
  let commit;
  if (!tag && input.endsWith('.tgz')) copyFileSync(resolve(input), tarball);
  else {
    const ref = tag ? 'refs/tags/' + input : input;
    commit = run('/usr/bin/git', ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}'], repo, env);
    const scratch = mkdtempSync(join(output, 'archive-'));
    try {
      const source = join(scratch, 'source'), tar = join(scratch, 'source.tar');
      mkdirSync(source);
      run('/usr/bin/git', ['archive', '-o', tar, commit], repo, env);
      run('/usr/bin/tar', ['xf', tar, '-C', source], scratch, env);
      const locator = {...env, PATH:process.env.PATH, MISE_CACHE_DIR:env.TMPDIR, MISE_STATE_DIR:env.TMPDIR};
      if (process.env.MISE_DATA_DIR) locator.MISE_DATA_DIR = process.env.MISE_DATA_DIR;
      const pnpm = process.env.npm_execpath || run('mise', ['which', 'pnpm'], repo, locator);
      run(pnpm, ['pack', '--out', tarball], source, env);
    } finally { rmSync(scratch, {recursive:true, force:true}); }
  }
  const info = fingerprint(tarball, env);
  if (tag && /^v\d+\.\d+\.\d+$/.test(input)) assert.equal(info.version, input.slice(1));
  const manifest = JSON.parse(run('/usr/bin/tar', ['-xOf', tarball, 'package/package.json'], repo, env));
  return {input, commit, tarball, sha256:sha(tarball), ...info,
    optionalDependencies:manifest.optionalDependencies ?? {}, hasChannelExport:Object.hasOwn(manifest.exports ?? {}, './60-Channels')};
}

// Only offline runtime dependencies needed by these scenarios are staged.
const optionalForRoundtrip = pkg => Object.entries(pkg.optionalDependencies)
  .filter(([name]) => name === '@snowluma/sdk' || name === 'ws');
export function prepareDependencies(dir, env, ...packages) {
  const deps = {};
  const declared = new Set(packages.flatMap(pkg => optionalForRoundtrip(pkg).map(([name]) => name)));
  for (const name of declared) {
    const source = realpathSync(join(repo, 'node_modules', name));
    const manifest = read(join(source, 'package.json'));
    assert.equal(manifest.name, name);
    assert.deepEqual(manifest.dependencies ?? {}, {});
    const file = join(dir, name.split('/').at(-1) + '.tgz');
    run('/usr/bin/tar', ['czf', file, '-s', ',^\\.,package,', '--exclude=./node_modules', '-C', source, '.'], dir, env);
    deps[name] = 'file:' + file;
  }
  return deps;
}
export function install(dir, selected, deps, env) {
  const profile = join(dir, 'dsh/profiles/desktop'), modules = join(profile, 'node_modules');
  mkdirSync(profile, {recursive:true});
  const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'];
  const dependencies = {};
  if (selected) {
    assert.equal(sha(selected.tarball), selected.sha256);
    bundles.push('her-world');
    dependencies['her-world'] = 'file:' + selected.tarball;
    for (const [name] of optionalForRoundtrip(selected)) dependencies[name] = deps[name];
  }
  // The profile may switch between distinct archives with the same npm version.
  rmSync(modules, {recursive:true, force:true});
  save(join(profile, 'package.json'), {name:'dsh-profile-desktop', private:true, dependencies, dsh:{profile:{bundles}}});
  if (selected) {
    run(join(dirname(process.execPath), 'npm'), ['install', '--offline', '--ignore-scripts', '--legacy-peer-deps',
      '--omit=optional', '--no-package-lock', '--no-audit', '--no-fund'], profile, env);
    assert.equal(read(join(modules, 'her-world/package.json')).version, selected.version);
    const pkg = join(modules, 'her-world');
    assert.equal(realpathSync(pkg), pkg);
    assert.equal(fingerprint(selected.tarball, env, pkg).contentSha256, selected.contentSha256);
    for (const [name, version] of optionalForRoundtrip(selected)) {
      assert.equal(read(join(modules, name, 'package.json')).version,
        version);
    }
  } else assert.ok(!existsSync(join(modules, 'her-world')));
  return profile;
}
