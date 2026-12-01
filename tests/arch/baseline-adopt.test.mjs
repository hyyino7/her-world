import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {workspace, saveBaseline, check} from './helpers.mjs';

const vendor = 'vendor/dsh-world/lib/life';
const copied = 'src/world/life';
const words = "export const words = ['active', 'idle', 'asleep'];\n";
const oldRule = 'src/core/old.ts';
const args = ['--write-baseline', '--adopt', 'adopt.json'];

function fixture(t, source = words) {
  const work = workspace(t, {
    'src/core/words.js': words,
    [oldRule]: "export function old(ctx) { ctx.get('petLife'); }",
    [vendor + '/words.js']: source,
  });
  work.write('package.json', JSON.stringify({type: 'module', imports: {'#dsh-world/*': './vendor/dsh-world/lib/*.js'}}));
  saveBaseline(work);
  const git = (...args) => execFileSync('git', args, {cwd: work.root, stdio: 'pipe'});
  git('init', '--quiet', '--template=');
  git('add', '--all');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '--quiet', '-m', '接管前');
  work.write(oldRule, '');
  work.write(copied + '/words.js', source);
  work.write('adopt.json', JSON.stringify({[vendor]: copied}));
  return work;
}

function baselines(work) {
  return ['rules', 'vocabulary'].map(name => readFileSync(join(work.root, `arch/baseline/${name}.json`), 'utf8'));
}

function rejected(work, message, flags = args) {
  const before = baselines(work);
  const result = check(work.root, flags);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, message);
  assert.deepEqual(baselines(work), before);
}

test('接管只收录由副本产生的双向 R8，并在整组通过后收紧规则基线', t => {
  const work = fixture(t);
  const result = check(work.root, args);
  assert.equal(result.status, 0, result.stderr);
  const [rules, vocabulary] = baselines(work).map(json => JSON.parse(json).entries);
  assert.deepEqual(rules, []);
  assert.equal(vocabulary.length, 2);
  assert.deepEqual(vocabulary, work.scan().vocabulary);
  assert.equal(check(work.root).status, 0);
});

for (const [rule, violation] of Object.entries({
  R1: "import '../../living/plan/plan.js';",
  R2: "export function use(ctx) { ctx.get('petLife'); }",
  R3: "export function use(ctx) { ctx.emit('pet/not-declared'); }",
  R4: 'export function use(host) { host.native.lifeAdmission = undefined; }',
})) {
  test(`接管原样复制引起的 ${rule} 新增也阻断整组写入`, t => {
    const work = fixture(t, words + violation);
    assert.ok(work.scan().rules.some(item => item.rule === rule));
    rejected(work, new RegExp(`拒绝新增.*${rule}`));
  });
}

test('接管以外新增的 R8 阻断整组写入', t => {
  const work = fixture(t);
  work.write('src/core/unrelated.js', words);
  rejected(work, /只允许接管产生的 R8 新增/);
});

test('副本外新增或改动的定义即使只和副本重复，也阻断整组写入', t => {
  const addedWords = "export const words = ['ready', 'waiting', 'done'];\n";
  const work = fixture(t, addedWords);
  work.write('src/core/unrelated.js', addedWords);
  rejected(work, /只允许接管产生的 R8 新增/);
  unlinkSync(join(work.root, 'src/core/unrelated.js'));
  work.write('src/core/words.js', addedWords);
  rejected(work, /只允许接管产生的 R8 新增/);
});

test('允许逐处改写跨目录导入和默认闹钟模板路径', t => {
  const work = fixture(t);
  const declaration = "export const DEFAULT_ALARM_FILE = fileURLToPath(new URL('../../templates/alarm.md', import.meta.url));\r\n";
  const prefix = `import { errorText } from '../faults.js';\r\nimport './words.js';\r\n// ${declaration}`;
  const original = prefix + declaration;
  const copy = prefix.replace('../faults.js', '#dsh-world/faults') +
    declaration.replace("'../../templates/alarm.md', import.meta.url", "'../templates/alarm.md', import.meta.resolve('#dsh-world/faults')");
  work.write(vendor + '/messages.js', original);
  work.write(copied + '/messages.js', copy);
  const result = check(work.root, args);
  assert.equal(result.status, 0, result.stderr);

  for (const changed of [copy.replace('faults', 'self'), copy.replace('alarm.md', 'other.md'), copy.replaceAll('\r\n', '\n')]) {
    work.write(copied + '/messages.js', changed);
    rejected(work, /接管文件内容不一致/);
  }
});

test('拒绝接管文件内容改动、额外文件和缺失文件', t => {
  const work = fixture(t);
  work.write(copied + '/words.js', words + '\n');
  rejected(work, /接管文件内容不一致/);
  work.write(copied + '/words.js', words);
  work.write(copied + '/extra.txt', 'extra');
  rejected(work, /接管文件清单不一致：多出 extra.txt/);
  unlinkSync(join(work.root, copied, 'extra.txt'));
  unlinkSync(join(work.root, copied, 'words.js'));
  rejected(work, /接管文件清单不一致：缺少 words.js/);
});

test('接管对照必须使用仓库内的对应目录且与写入模式一起使用', t => {
  const work = fixture(t);
  rejected(work, /必须与 --write-baseline 一起使用/, ['--adopt', 'adopt.json']);
  work.write('adopt.json', JSON.stringify({[vendor]: 'src/../other'}));
  rejected(work, /仓库相对目录路径/);
});
