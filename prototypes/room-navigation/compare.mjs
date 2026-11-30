import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { runScenarios } from './scenarios.mjs';

const root = new URL('./', import.meta.url);
const fixture = JSON.parse(readFileSync(new URL('home.json', root), 'utf8'));
const candidates = [
  { name: 'grid', load: () => import('./grid/index.mjs'), create: 'createGrid' },
  { name: 'recast', load: () => import('./recast/index.mjs'), create: 'createRecast' },
];

function lines(file) {
  return readFileSync(new URL(file, root), 'utf8').trimEnd().split('\n').length;
}

function recastDependencies() {
  const packages = new Map();
  function visit(name, from) {
    if (packages.has(name)) return;
    let dir = dirname(from.resolve(name));
    let manifest;
    for (;;) {
      try {
        manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
        if (manifest.name === name) break;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      const parent = dirname(dir);
      if (parent === dir) throw new Error(`缺少 ${name} 的 package.json`);
      dir = parent;
    }
    const bytes = readdirSync(dir, { recursive: true, withFileTypes: true }).reduce((sum, entry) =>
      entry.isFile() ? sum + statSync(join(entry.parentPath, entry.name)).size : sum, 0);
    packages.set(name, { name, version: manifest.version, license: manifest.license, bytes });
    const next = createRequire(join(dir, 'package.json'));
    for (const dependency of Object.keys(manifest.dependencies ?? {})) visit(dependency, next);
  }
  visit('recast-navigation', createRequire(new URL('recast/index.mjs', root)));
  return [...packages.values()];
}

export async function compareNavigation() {
  const results = [];
  for (const { name, load, create } of candidates) {
    const dependencies = [];
    const codeLines = lines(`${name}/index.mjs`);
    try {
      if (name === 'recast') dependencies.push(...recastDependencies());
      const adapter = await load();
      await adapter.init?.();
      const result = runScenarios(adapter[create], fixture);
      results.push({ name, codeLines, dependencies, dependencyBytes: dependencies.reduce((sum, pkg) => sum + pkg.bytes, 0),
        ...(name === 'recast' ? { wasmLicenses: ['Zlib (Recast/Detour)', 'MIT (FastLZ)'] } : {}),
        ...result, ok: result.scenarios.every(({ ok }) => ok) });
    } catch (error) {
      results.push({ name, codeLines, dependencies, ok: false, error: error.message });
    }
  }
  return { commonCodeLines: lines('geometry.mjs') + lines('navigator.mjs'), results };
}
