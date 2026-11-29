import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { join } from 'node:path';
import { createHome } from '#dsh-world/life/home';
import {lstatSync} from 'node:fs';
import {createLifeStore} from '#dsh-world/life/lifeStore';
import {checkCompanionComposition,companionPresets} from './companion-presets.js';
import { Faults } from '#dsh-world/faults';
import { renderTemplate } from '#dsh-world/worldPrompt';
import type { PetCoreHost } from './index.js';
import type { PetWorld } from '../world/service.js';
import { check } from './storage.js';
import { registerWorldPrompt } from './native/prompt.js';
import { readSelfPrompt, trackCompanionWriting, type CompanionWritingScope } from './companion-writing.js';
import { companionRecordPaths } from './record-paths.js';
import type { HomeBinding } from './workspace.js';

interface NativeWorkspace {
  id: string; path: string; sessionIds: readonly string[];
  attachSession(id: string): Promise<void>;
}
interface NativeServices {
  get(name: string): any;
  sessionController: {
    create(input: {workspaceId: string; agentPreset: string}): Promise<{sessionId: string}>;
    resolveAgent(id: string): Promise<{agent?: Agent; error?: {code?: string; message?: string}}>;
    rename(input: {sessionId: string; title: string}): Promise<unknown>;
  };
}

function workspace(ctx: Context, host: PetCoreHost) {
  const native = ctx as unknown as NativeServices, current = host.workspace.status();
  const registry = native.get('workspaceRegistry') as {get(id: string): NativeWorkspace | undefined; archivedSessionIds: readonly string[]} | undefined;
  const target = current.state === 'ready' && current.target ? registry?.get(current.target.id) : undefined;
  return target && target.path === current.target?.path ? {target, registry:registry!} : undefined;
}

/** Core selects one canonical record location independently of Life. */
export function companionWritingScope(ctx: Context, host: PetCoreHost): CompanionWritingScope | undefined {
  const current = workspace(ctx, host);
  if (!current) return;
  const directory = companionRecordPaths(current.target.path).directory;
  return {id:current.target.id, directory, sessionIds:current.target.sessionIds,
    timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone,
    isHome:id => isCompanionHome(ctx,host,id)};
}

function recordedHome(host: PetCoreHost): string | undefined {
  const scope = host.workspace.homeScope();
  return scope && host.workspace.readCompanionHome(scope)?.sessionId;
}

/** Foreground home identity does not imply that autonomous Life is enabled. */
export function isCompanionHome(ctx: Context, host: PetCoreHost, sessionId: string): boolean {
  const current = workspace(ctx,host);
  const session = ctx.sessions.get(sessionId as Agent['id']);
  const scope = host.workspace.homeScope();
  if (!session || !scope || host.workspace.readCompanionHome(scope,false) && host.workspace.currentPreset(session) !== companionPresets.life.id) return false;
  return !!current && host.workspace.sessionStatus(session,current.registry)?.state === 'ready' && current.target.sessionIds.includes(sessionId)
    && !current.registry.archivedSessionIds.includes(sessionId) && !host.native.isGuest(sessionId) && recordedHome(host) === sessionId;
}

const homes = new WeakMap<PetCoreHost, {generation:number; home:ReturnType<typeof createHome>}>();
const owners = new WeakMap<PetCoreHost,Context>();
interface Opening { generation: number; promise?: Promise<string>; candidate?: string }
const openings = new WeakMap<PetCoreHost, Opening>();

function currentHomeWorkspace(ctx: Context, host: PetCoreHost, scope: HomeBinding) {
  host.workspace.readCompanionHome(scope);
  const current = workspace(ctx, host);
  check(current, 'Companion home workspace is unavailable');
  return current;
}
function controller(ctx: Context) {
  const value = (ctx as unknown as NativeServices).get('sessionController') as NativeServices['sessionController'] | undefined;
  check(value, 'Native session controller is unavailable');
  return value;
}
async function inspectHomeAgent(ctx: Context, host: PetCoreHost, scope: HomeBinding, id: string) {
  const before = currentHomeWorkspace(ctx,host,scope);
  if (before.registry.archivedSessionIds.includes(id)) return;
  check(before.target.sessionIds.includes(id) && !host.native.isGuest(id), 'Companion home does not belong to the workspace');
  const result = await controller(ctx).resolveAgent(id);
  const after = currentHomeWorkspace(ctx,host,scope);
  if (after.registry.archivedSessionIds.includes(id) || !result.agent && result.error?.code === 'session/not-found') return;
  check(!result.error && result.agent?.id === id && !host.native.isGuest(id)
    && after.target.sessionIds.includes(id) && result.agent.session.header.cwd === scope.path
    && !result.agent.session.header.parentSession && result.agent.session.header.origin !== 'subagent', 'Companion home is unavailable');
  return result.agent;
}
export async function resolveHomeAgent(ctx: Context, host: PetCoreHost, scope: HomeBinding, id: string) {
  const agent = await inspectHomeAgent(ctx,host,scope,id);
  if (!agent || recordedHome(host) !== id) return;
  if (host.workspace.readCompanionHome(scope,false)) {
    if (host.workspace.currentPreset(agent.session) !== companionPresets.life.id) return;
    checkCompanionComposition(ctx,agent,companionPresets.life.id);
  }
  return agent;
}

// 已投递的凭证只由原消费者结清。同步复核也用于创建候选之后、比较写入之前。
function legacyBusy(host: PetCoreHost, scope: HomeBinding, agent?: Agent) {
  if (agent && (agent.status !== 'idle' || agent.inbox.nextStep.length || agent.inbox.nextTurn.length)) return true;
  const receipts = host.workspace.runtime.store.all<{storageId:string; owner:boolean; state:string}>('channel-received');
  if (receipts.some(row => row.storageId === scope.storageId && row.owner && row.state !== 'ignored' && row.state !== 'admitted')) return true;
  try {
    const {lifeDirectory} = companionRecordPaths(scope.path);
    if (!lstatSync(join(lifeDirectory,'life.json'),{throwIfNoEntry:false})) return false;
    const state = createLifeStore(lifeDirectory,Intl.DateTimeFormat().resolvedOptions().timeZone).read();
    return state.version !== 1 || Boolean(state.delivering || state.planningWake || state.reviewWake || state.factAcknowledgement);
  } catch { return true; }
}

function offerArrival(host: PetCoreHost, scope: HomeBinding, sessionId: string) {
  if (host.workspace.readCompanionHome(scope)?.arrivalPending)
    host.native.companionPorts.get('applyHomeArrival')?.(scope,sessionId);
}
export function ensureCompanionHomeSession(ctx: Context, host: PetCoreHost, scope: HomeBinding, _preset?: string): Promise<string> {
  currentHomeWorkspace(ctx,host,scope);
  let state = openings.get(host);
  if (!state || state.generation !== scope.generation) openings.set(host,state = {generation:scope.generation});
  const flight = state;
  return flight.promise ??= Promise.resolve().then(async () => {
    const old = host.workspace.readCompanionHome(scope);
    const legacy = old && !host.workspace.readCompanionHome(scope,false);
    const previous = old && await resolveHomeAgent(ctx,host,scope,old.sessionId);
    const retain = () => {
      if (legacy && legacyBusy(host,scope,previous)) {
        check(previous, '旧生活会话仍有未结事务，请恢复原会话后重试');
        return true;
      }
      return !!previous && !legacy;
    };
    if (retain()) return old!.sessionId;
    const preset = companionPresets.life.id;
    const candidate = async (id:string) => {
      const agent = await inspectHomeAgent(ctx,host,scope,id);
      if (!agent || host.workspace.currentPreset(agent.session) !== preset) return false;
      checkCompanionComposition(ctx,agent,preset);
      return true;
    };
    let sessionId = flight.candidate;
    if (!sessionId || !await candidate(sessionId)) {
      currentHomeWorkspace(ctx,host,scope);
      sessionId = (await controller(ctx).create({workspaceId:scope.workspaceId,agentPreset:preset})).sessionId;
      flight.candidate = sessionId;
      check(await candidate(sessionId),'New companion home is unavailable');
    }
    currentHomeWorkspace(ctx,host,scope);
    if (retain()) return old!.sessionId;
    host.workspace.writeCompanionHome(scope,old,{sessionId,arrivalPending:true});
    flight.candidate = undefined;
    offerArrival(host,scope,sessionId);
    return sessionId;
  }).finally(() => { flight.promise = undefined; });
}

/** Reuse World's recorded native home without starting its schedules or wakeups. */
export async function resolveCompanionHome(ctx: Context, host: PetCoreHost, _preset?: string): Promise<Agent> {
  ctx = owners.get(host) ?? ctx;
  const scope = host.workspace.homeScope();
  check(scope, 'Bind the companion workspace before opening its home');
  await ctx.get('petTranscripts')?.restore();
  const current = currentHomeWorkspace(ctx,host,scope);
  let cached = homes.get(host);
  if (!cached || cached.generation !== scope.generation) {
    const native = ctx as unknown as NativeServices, bound = current.target;
    const selected = () => currentHomeWorkspace(ctx,host,scope);
    const active = () => host.workspace.homeScope()?.generation === scope.generation;
    const member = (session: Agent['session']) => active() && !selected().registry.archivedSessionIds.includes(session.id)
      && !host.native.isGuest(session.id) && host.workspace.sessionStatus(session,selected().registry)?.state === 'ready';
    const selectedPreset = companionPresets.life.id;
    const logger = ctx.logger('chatpet-home');
    const home = createHome({roomDir:bound.path, agentPreset:selectedPreset,
      get title() {const name=host.workspace.runtime.identity().displayName; return name ? name + '的家' : '伙伴的家';}, roomTitle:bound.path,
      faults:new Faults(), logger, stopped:() => !active(),
      current:() => host.workspace.readCompanionHome(scope,false)?.sessionId,
      moveIn:() => {}, // The shared creator commits before upstream opens the new Agent.
      opened:agent => {check(member(agent.session),'Companion home left its workspace');offerArrival(host,scope,agent.id);},
      inWorld:member,
      host:{
        workspace:async () => selected().target,
        createSession:async (_cwd,agentPreset,workspaceId) => {
          check(workspaceId === bound.id,'Companion home binding changed');
          return ensureCompanionHomeSession(ctx,host,scope,agentPreset);
        },
        resolveAgent:id => resolveHomeAgent(ctx,host,scope,id),
        isArchived:id => selected().registry.archivedSessionIds.includes(id),
        rename:async (id,title) => {selected(); await controller(ctx).rename({sessionId:id,title});},
        origin:() => native.get('webServer')?.getOrigin() ?? '',
      },
    });
    cached = {generation:scope.generation,home}; homes.set(host,cached);
  }
  return cached.home.open();
}

/** Installs only scoped native prompt sections and existing guarded file-tool hooks. */
export function renderCompanionFoundation(ctx: Context, host: PetCoreHost, world: PetWorld, agent: Agent): string {
  if (world.sessionStatus(agent.session)?.state !== 'ready') return '';
  const scope = companionWritingScope(ctx,host); if (!scope) return '';
  const get = (ctx as unknown as NativeServices).get.bind(ctx);
  return renderTemplate(host.workspace.foundation().text,
    {memory:!!host.native.memoryFor(agent.id),emotion:!!get('petEmotion'),behavior:host.native.companionPorts.get('bodyAvailable')?.() ?? false,records:true},
    {selfFile:join(scope.directory,'self.md')});
}

export function installCompanionFoundation(ctx: Context, host: PetCoreHost, world: PetWorld): () => void {
  owners.set(host,ctx);
  const prepared = new WeakMap<Agent,{workspaceId:string; text:string}>();
  const getScope = () => companionWritingScope(ctx,host);
  const stopScope = host.native.companionPorts.bind(ctx, agent => {
    if (host.native.isGuest(agent.id)
      || world.sessionStatus(agent.session)?.state !== 'ready') return;
    const current = workspace(ctx,host), scope = getScope();
    if (!current || !scope || !scope.sessionIds.includes(agent.id) || current.registry.archivedSessionIds.includes(agent.id)) return;
    return {workspaceId:scope.id, path:current.target.path, storageId:host.workspace.storageId()};
  });
  const stopWriting = trackCompanionWriting(ctx,host,getScope);
  const stopHomeEvents = ctx.on('session/event',(session,event) => {
    if (event.type === 'turn/end') homes.get(host)?.home.turnEnded(session.id);
  });
  let lastHomeTitle = '';
  const refreshHomeTitle = () => {
    try {
      const current = workspace(ctx,host), id = recordedHome(host);
      if (!current || !id || !current.target.sessionIds.includes(id)) return;
      const name=host.workspace.runtime.identity().displayName, title=name ? name + '的家' : '伙伴的家';
      const key=JSON.stringify([current.target.id,id,title]);
      if (lastHomeTitle === key) return;
      lastHomeTitle = key;
      void (ctx as unknown as NativeServices).sessionController.rename({sessionId:id,title})
        .catch(error => {lastHomeTitle=''; ctx.logger('chatpet-home').warn('Shared home title could not be refreshed',error);});
    } catch (error) {ctx.logger('chatpet-home').warn('Shared home title is unavailable',error);}
  };
  const stopIdentity = ctx.on('pet/core.changed',refreshHomeTitle);
  const stopIdentityTurn = ctx.on('agent/request',(_request,next) => {refreshHomeTitle(); return next();});
  const foundation = registerWorldPrompt(ctx,'chatpet.foundation',12,agent => renderCompanionFoundation(ctx,host,world,agent));
  const records = registerWorldPrompt(ctx,'chatpet.records',13,agent => {
    const scope = getScope();
    if (!scope || world.sessionStatus(agent.session)?.state !== 'ready') return '';
    return `【核心记录位置】\n自述：${join(scope.directory,'self.md')}\n日记目录：${join(scope.directory,'diary')}\n它们是你的自述与真实经历原文，使用当前原生文件工具按需阅读和更新。没有内容时保持空白，不编造经历。关闭自主生活或长期记忆不影响这些文件。`;
  });
  const self = registerWorldPrompt(ctx,'chatpet.self',35,agent => {
    const saved = prepared.get(agent), scope = getScope();
    return scope && saved?.workspaceId === scope.id && world.sessionStatus(agent.session)?.state === 'ready' ? saved.text : '';
  },async agent => {
    prepared.delete(agent);
    const scope = getScope();
    if (!scope || world.sessionStatus(agent.session)?.state !== 'ready') return;
    const text = await readSelfPrompt(host,scope,agent.id);
    if (text && getScope()?.id === scope.id) prepared.set(agent,{workspaceId:scope.id,text});
  });
  return () => {
    foundation(); records(); self(); stopWriting(); stopHomeEvents(); stopScope(); stopIdentity(); stopIdentityTurn();
    homes.delete(host); openings.delete(host); if (owners.get(host) === ctx) owners.delete(host);
  };
}
