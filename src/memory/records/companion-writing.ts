import type { Context } from '@deepseek-ai/cordis';
import { existsSync, lstatSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { collectPaths } from '../../world/life/activity.js';
import { readStable } from '#dsh-world/memoryFiles';
import { SELF_CAP } from '#dsh-world/self';
import type { PetCoreHost } from '../../core/index.js';
import { check } from '../../core/storage.js';
import { companionRecordPaths } from '../../core/record-paths.js';

export interface CompanionWritingScope {
  id: string; directory: string; timeZone: string; sessionIds: readonly string[];
  running?:boolean; isHome(id: string): boolean;
}
const owned = (path: string) => path === 'self.md' || /^(?:diary|self\.history)\/\d{4}-\d{2}-\d{2}\.md$/.test(path);

export function protectRecordExport(root: string, path: string, displayPath?: string) {
  const directory = join(root, '.chatpet');
  if ([path, displayPath].some(file => file && owned(relative(directory,file).split(sep).join('/'))))
    throw Error('这是记忆库导出的副本，不能直接改。写日记用 pet_diary_write，改自述用 pet_self_write。');
}

export function companionWritingFile(host: Pick<PetCoreHost, 'workspace'>, scope: CompanionWritingScope, name: string) {
  const current = host.workspace.status();
  check(owned(name) && current.state === 'ready' && current.target?.id === scope.id
    && companionRecordPaths(current.target.path).directory === scope.directory, 'Companion writing is outside the bound workspace');
  let path = current.target.path;
  const parts = relative(current.target.path, join(scope.directory, name)).split(sep);
  for (const part of parts) {
    path = join(path, part);
    const stat = lstatSync(path, {throwIfNoEntry: false});
    if (!stat) continue;
    check(!stat.isSymbolicLink() && (path === join(scope.directory, name) ? stat.isFile() && stat.nlink === 1 : stat.isDirectory()),
      'Unexpected companion writing path');
  }
  return path;
}
/** Self and diaries are module-owned documents, not Memory projections. Bank
 * withdrawal does not erase these files or make an owner conversation unusable.
 * Native scope and stable-file checks remain independent of Memory availability. */
export async function readCompanionWriting(host: Pick<PetCoreHost, 'workspace'>, scope: CompanionWritingScope, name: string, consumerSessionId?: string): Promise<string | undefined> {
  if (consumerSessionId && !scope.sessionIds.includes(consumerSessionId)) return;
  const file = companionWritingFile(host, scope, name);
  if (!existsSync(file)) return;
  const read = await readStable(file);
  if (read.kind === 'missing') return;
  check(read.kind === 'ok', 'Companion writing is unreadable or changing');
  companionWritingFile(host, scope, name);
  return read.content;
}

export async function readSelfPrompt(host: PetCoreHost, scope: CompanionWritingScope, sessionId: string) {
  if (!scope.sessionIds.includes(sessionId)) return '';
  const records = host.records.forWorkspace(scope.id);
  await records.awaitWriteReady();
  const entry = await records.read({record:'self', key:'self'});
  records.assertCurrent();
  if (!entry) return '';
  if (entry.textError) return entry.textError;
  const content = entry.text?.trim();
  if (!content) return '';
  const chars = Array.from(content);
  const capped = chars.length > SELF_CAP;
  const tag = entry.version ? `<我是谁.md version="${entry.version}">` : '<我是谁.md>';
  const body = `${tag}\n${capped ? chars.slice(0, SELF_CAP).join('') : content}\n</我是谁.md>`;
  return capped ? `${body}\n（后面还有 ${chars.length - SELF_CAP} 字没读进来；挑最要紧的留下吧。）` : body;
}

/** Keep the existing local path guard; DSH still owns file-tool permissions.
 * There is no whole-chat dependency graph or Memory mode stored by this hook. */
export function trackCompanionWriting(ctx: Context, host: PetCoreHost, getScope: () => CompanionWritingScope | undefined) {
  return ctx.on('tools/pre-execute', (exec, next) => {
    const scope = getScope(), agent = exec.agent;
    if (!scope || !agent || !scope.sessionIds.includes(agent.id) || exec.name !== 'read') return next();
    for (const path of collectPaths(exec.arguments, false, [])) {
      const name = relative(scope.directory, resolve(agent.session.header.cwd ?? scope.directory, path)).split(sep).join('/');
      if (owned(name)) companionWritingFile(host, scope, name);
    }
    return next();
  });
}
