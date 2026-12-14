import {Context, FiberState} from '@deepseek-ai/cordis';
import type {Agent} from '@deepseek-ai/dsh-agent';
import type {ActivityRecord} from '../../world/life/types.js';
import {RegistrationTable, serviceIsolation} from './registry.js';
import type {HomeBinding} from '../workspace.js';
import type {ReadyCompaction} from '../companion-compaction.js';

export interface CompanionBinding {
  workspaceId: string;
  path: string;
  storageId: string;
}

export interface ActivityReader {
  activityDays(binding: CompanionBinding): readonly string[];
  activity(binding: CompanionBinding, day: string): readonly ActivityRecord[];
}
export interface DiaryWindow {open: ReadonlySet<string>; backfill: ReadonlySet<string>}

type OwnerScope = (agent: Agent) => CompanionBinding | undefined;
interface Ports {
  bodyAvailable(): boolean;
  activities: ActivityReader;
  lifeOwnsAlbum(sessionId: string): boolean;
  watchingTelevision(sessionId: string): boolean;
  isRunningLifeHome(sessionId: string): boolean;
  faceBusyUntil(): number | undefined;
  lifeTransactionsBusy(scope: HomeBinding): boolean;
  applyHomeArrival(scope: HomeBinding, sessionId: string): boolean;
  recordsReady(scope: HomeBinding): boolean;
  diaryWindow(scope: HomeBinding, today: string): DiaryWindow | undefined;
  readyCompactionMaterial(agent: Agent): ReadyCompaction | undefined;
  reportCompactionLanding(agent: Agent, materialId: string, compactionId: string | null): void;
}

const roomService = 'petRoom';
type OpenRoomWindow = (workspaceId: string) => Promise<{running:boolean;ready:boolean;workspaceId:string|null}>;

export class CompanionPorts {
  private readonly roomWindows = new Map<symbol, RegistrationTable<{scope: Context; open: OpenRoomWindow}>>();
  private scope?: {ctx: Context; ownerScope: OwnerScope};
  private readonly slots: {[K in keyof Ports]: RegistrationTable<Ports[K]>} = {
    bodyAvailable: new RegistrationTable(),
    activities: new RegistrationTable(),
    lifeOwnsAlbum: new RegistrationTable(),
    watchingTelevision: new RegistrationTable(),
    isRunningLifeHome: new RegistrationTable(),
    faceBusyUntil: new RegistrationTable(),
    lifeTransactionsBusy: new RegistrationTable(),
    applyHomeArrival: new RegistrationTable(),
    recordsReady: new RegistrationTable(),
    diaryWindow: new RegistrationTable(),
    readyCompactionMaterial: new RegistrationTable(),
    reportCompactionLanding: new RegistrationTable(),
  };

  bind(ctx: Context, ownerScope: OwnerScope) {
    const scope = this.scope = {ctx, ownerScope};
    return () => { if (this.scope === scope) this.scope = undefined; };
  }

  /** Match the consumer's Cordis visibility for this provider's service. */
  scopeFor(provider: Context, service: string) {
    const scope = this.scope;
    if (scope && scope.ctx[Context.root] === provider[Context.root] &&
        scope.ctx[Context.isolate][service] === provider[Context.isolate][service]) return scope;
  }

  registerRoomWindow(scope: Context, open: OpenRoomWindow) {
    const label = serviceIsolation(scope, roomService);
    let slot = this.roomWindows.get(label);
    if (!slot) this.roomWindows.set(label, slot = new RegistrationTable());
    const registration = slot.register(roomService, {scope, open});
    return {
      revoke: () => {
        if (registration.lease.isCurrent()) this.roomWindows.delete(label);
        return registration.revoke();
      },
    };
  }

  roomWindowFor(ctx: Context): OpenRoomWindow | undefined {
    const entry = this.roomWindows.get(serviceIsolation(ctx, roomService))?.get(roomService);
    if (entry?.lease.isCurrent() && entry.value.scope[Context.root] === ctx[Context.root] &&
        entry.value.scope.fiber.state === FiberState.ACTIVE) return entry.value.open;
  }

  register<K extends keyof Ports>(name: K, port: Ports[K]) { return this.slots[name].register(name, port); }

  get<K extends keyof Ports>(name: K): Ports[K] | undefined {
    const entry = this.slots[name].get(name);
    if (entry?.lease.isCurrent()) return entry.value;
  }
}
