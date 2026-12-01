import type {Context} from '@deepseek-ai/cordis';

const startedProfiles = Symbol.for('her-world.records.process-start');
type StartedProcess = NodeJS.Process & {[startedProfiles]?: Set<string>};
type ReadySignal = {onReady(listener: () => void): () => void};

/** A process marker catches later Her World reloads. AppReady also catches the
 * first load of this code when the running release has no marker yet. */
export function coldRecordStart(ctx: Context, profile: string) {
  const profiles = ((process as StartedProcess)[startedProfiles] ??= new Set());
  const ready = (ctx as unknown as {get(name: 'appReady'): ReadySignal | undefined}).get('appReady');
  let hot = profiles.has(profile);
  ready?.onReady(() => { hot = true; })();
  profiles.add(profile);
  return !hot;
}
