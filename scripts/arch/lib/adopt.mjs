import {execFileSync} from 'node:child_process';
import {lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, posix} from 'node:path';
import {readJson, ts, walk} from './ast.mjs';
import {isRepositoryPath} from './move.mjs';
import {resolveImport} from './rules.mjs';
import {scan} from './scan.mjs';

const vendorModule = 'vendor/dsh-world/lib/';
const oldTemplate = "new URL('../../templates/alarm.md', import.meta.url)";
const newTemplate = "new URL('../templates/alarm.md', import.meta.resolve('#dsh-world/faults'))";

function filesUnder(root, directory) {
  let path = root;
  for (const part of directory.split('/')) {
    path = join(path, part);
    if (!lstatSync(path).isDirectory()) throw Error(`接管对照必须指向实际目录：${directory}`);
  }
  function list(parent, prefix) {
    return readdirSync(parent, {withFileTypes: true}).flatMap(entry => {
      const name = prefix + entry.name;
      if (entry.isDirectory()) return list(join(parent, entry.name), name + '/');
      if (entry.isFile()) return [name];
      throw Error(`接管目录只接受普通文件：${directory}/${name}`);
    });
  }
  return list(path, '').sort();
}

function importRewrites(file, directory, source, imports) {
  const edits = [];
  walk(source, node => {
    let specifier;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) specifier = node.moduleSpecifier;
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) specifier = node.argument.literal;
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) specifier = node.arguments[0];
    if (!specifier || !ts.isStringLiteral(specifier) || !/^\.\.?\//.test(specifier.text)) return;
    const target = posix.normalize(posix.join(posix.dirname(file), specifier.text));
    if (!target.startsWith(vendorModule) || target.startsWith(directory + '/')) return;
    const name = target.slice(vendorModule.length).replace(/\.(?:js|ts)$/, '');
    const alias = '#dsh-world/' + name;
    if (resolveImport(file, alias, imports) !== target.replace(/\.ts$/, '.js')) return;
    edits.push({start: specifier.getStart(source) + 1, end: specifier.end - 1, replacement: alias});
  });
  return edits;
}

function matchesCopy(original, copy, file, directory, imports) {
  if (original.equals(copy)) return true;
  if (!/\.(?:js|ts)$/.test(file)) return false;
  const sourceText = original.toString('utf8');
  if (!Buffer.from(sourceText).equals(original)) return false;
  const source = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true);
  const edits = importRewrites(file, directory, source, imports);
  if (file === vendorModule + 'life/messages.js') {
    const line = `export const DEFAULT_ALARM_FILE = fileURLToPath(${oldTemplate});`;
    const declaration = source.statements.find(statement =>
      ts.isVariableStatement(statement) && statement.getText(source) === line);
    if (declaration) {
      const start = declaration.getStart(source);
      if (start === 0 || sourceText[start - 1] === '\n') {
        edits.push({start, end: declaration.end, replacement: line.replace(oldTemplate, newTemplate)});
      }
    }
  }

  let sourceOffset = 0, copyOffset = 0;
  function consume(bytes) {
    if (!copy.subarray(copyOffset, copyOffset + bytes.length).equals(bytes)) return false;
    copyOffset += bytes.length;
    return true;
  }
  for (const {start, end, replacement} of edits.sort((a, b) => a.start - b.start)) {
    if (!consume(Buffer.from(sourceText.slice(sourceOffset, start)))) return false;
    if (!consume(Buffer.from(replacement)) && !consume(Buffer.from(sourceText.slice(start, end)))) return false;
    sourceOffset = end;
  }
  return consume(Buffer.from(sourceText.slice(sourceOffset))) && copyOffset === copy.length;
}

export function baselineAdoption(root, mappingFile) {
  const mapping = readJson(mappingFile);
  if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping) || Object.keys(mapping).length !== 1) {
    throw Error('--adopt 对照必须是仅有一项的 JSON 对象（vendor 目录 → src 目录）');
  }
  const [[from, to]] = Object.entries(mapping);
  if (!isRepositoryPath(from) || !isRepositoryPath(to) || !from.startsWith('vendor/') || !to.startsWith('src/')) {
    throw Error('--adopt 对照必须使用 vendor/ 和 src/ 下的仓库相对目录路径');
  }
  const originals = new Set(filesUnder(root, from));
  const copies = new Set(filesUnder(root, to));
  // 来源记录由接管提交新建，独立于上游文件的一一对应关系。
  if (!originals.has('origin.json')) copies.delete('origin.json');
  const extra = [...copies].find(name => !originals.has(name));
  const missing = [...originals].find(name => !copies.has(name));
  if (extra || missing) throw Error(`接管文件清单不一致：${extra ? '多出 ' + extra : '缺少 ' + missing}`);
  const imports = readJson(join(root, 'package.json')).imports ?? {};
  for (const name of originals) {
    const file = from + '/' + name;
    const original = readFileSync(join(root, file)), copy = readFileSync(join(root, to, name));
    if (!matchesCopy(original, copy, file, from, imports)) throw Error(`接管文件内容不一致：${to}/${name}`);
  }
  return to;
}

export function preAdoptionDefinitions(root, directory, objectTables) {
  const git = args => execFileSync('git', args, {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
  let head;
  try {
    head = git(['rev-parse', '--verify', 'HEAD']).toString().trim();
  } catch {
    throw Error('--adopt 需要 Git HEAD 指向接管前的提交');
  }
  const layers = JSON.parse(git(['show', head + ':arch/layers.json']));
  const sources = new Set(Object.values(layers.modules).flatMap(module =>
    module.generated.flatMap(file => file.sources))
    .filter(file => !file.startsWith('vendor/') && !file.startsWith('src/')));
  const snapshot = mkdtempSync(join(tmpdir(), 'her-world-arch-adopt-'));
  try {
    const archive = join(snapshot, 'head.tar');
    // 从接管前的源码解析词表，包括经其他文件展开的对象表。
    git(['archive', '--format=tar', '--output=' + archive, head, '--',
      'src', 'arch/layers.json', 'arch/storage.json', 'package.json', ...sources]);
    execFileSync('tar', ['-xf', archive, '-C', snapshot], {stdio: 'pipe'});
    return scan(snapshot, {objectTables, excludeDirectory: directory}).definitions;
  } finally {
    rmSync(snapshot, {recursive: true, force: true});
  }
}
