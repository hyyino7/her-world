import type {Context} from '@deepseek-ai/cordis';
import {NativeToolRegistry} from '@deepseek-ai/dsh-tools/pipeline';
import type {} from '@deepseek-ai/dsh-tools';
import {buildSessionHeader,checkSessionLog,SessionId,type SessionEvent,type SessionHeader,type SessionHeaderMeta} from '@deepseek-ai/dsh-session';
import {ArraySessionData,SessionDataService,type SessionData,type SessionDataCreateOptions} from '@deepseek-ai/dsh-session-data';
import SessionProjections from '@deepseek-ai/dsh-session-projection';
import {Session} from '@deepseek-ai/dsh-session-store';

/** A detached in-memory Session for tests; a non-empty seed is replayed as stored history. */
export function createSession(id:string,seed:readonly SessionEvent[]=[],header?:Omit<Partial<SessionHeader>,'id'|'version'>,
  /** Pass the host's `sessionData` when the code under test reads Session state such as `requestHeader()`. */
  service?:SessionDataService) {
  const sessionId=SessionId(id);
  const log=checkSessionLog(sessionId,buildSessionHeader(sessionId,header),seed,undefined,'snapshot');
  return Session.fromData(new ArraySessionData(log,service ?? {} as never),{mode:'create'});
}

class MemorySessionData extends SessionDataService {
  protected async createData(header:SessionHeader,options:SessionDataCreateOptions):Promise<SessionData> {
    return new ArraySessionData(checkSessionLog(header.id,header,(options as {events?:SessionEvent[]}).events,undefined,'snapshot'),this);
  }
  async open():Promise<never> {throw Error('Test session data does not persist sessions');}
}

/** The services DSH's SystemPrompt and Session store wait for before they activate. */
export async function installSessionServices(ctx:Context) {
  if(ctx.get('sessionData'))return;
  await ctx.plugin(MemorySessionData);
  await ctx.plugin(SessionProjections);
}

/** DSH 0.3 keeps tools unavailable until the composition mounts a registry root; call after `Tools`. */
export async function installToolRoot(ctx:Context) {
  await ctx.plugin({inject:['tools'],apply(owner:Context){owner.tools.setRoot(new NativeToolRegistry());}});
}

/** A live Session in DSH's store, replacing the removed `ctx.sessions.create`; it lasts as long as the test host. */
export function createStoredSession(ctx:Context,id:string,options:{meta?:SessionHeaderMeta;seed?:readonly SessionEvent[]}={}) {
  const sessionId=SessionId(id);
  const log=checkSessionLog(sessionId,buildSessionHeader(sessionId,options.meta),options.seed ?? [],undefined,'snapshot');
  const session=ctx.sessions.prepare(new ArraySessionData(log,ctx.sessionData),{mode:'create'});
  ctx.sessions.enter(session);
  ctx.sessions.announce(session);
  return session;
}
