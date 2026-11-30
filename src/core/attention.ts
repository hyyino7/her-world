import {sameHomeBinding} from './home-binding.js';
import type {CoreStore} from './storage.js';
import type {HomeBinding} from './workspace.js';

const kind = 'companion-attention';
interface SequenceRecord {version: 1; next: number}

interface TurnToken {
  readonly binding: Readonly<HomeBinding>;
  readonly sessionId: string;
  readonly turn: number;
  readonly admittedSeq: number;
  observedSeq: number;
}
export type AttentionToken = Readonly<TurnToken>;
export type Attention = Pick<CompanionAttention,
  'token'|'current'|'observe'|'issueSequence'|'markOwnerEffect'|'latestOwnerEffect'|'stale'>;

interface SessionTurns {
  lastTurn: number;
  active?: number;
  tokens: Map<number, TurnToken>;
}

export class CompanionAttention {
  private binding?: HomeBinding;
  private issued = 0;
  private ownerEffect = 0;
  private readonly sessions = new Map<string, SessionTurns>();

  constructor(private readonly store: CoreStore, private readonly homeScope: () => HomeBinding | undefined,
    private readonly warn: () => void) {}

  private refreshBinding() {
    const binding = this.homeScope();
    if (!sameHomeBinding(binding, this.binding)) {
      this.binding = binding;
      this.issued = this.ownerEffect = 0;
      // An in-flight tool still needs its original token to reject a stale binding.
      for (const [id, session] of this.sessions) {
        if (session.active === undefined) this.sessions.delete(id);
        else for (const turn of session.tokens.keys()) {
          if (turn !== session.active) session.tokens.delete(turn);
        }
      }
    }
    return binding;
  }

  private issue(binding: HomeBinding): number | undefined {
    try {
      const seq = this.store.transaction(() => {
        const record = this.store.get<SequenceRecord>(kind, binding.storageId);
        const next = record === undefined ? 1 : record.next;
        if ((record !== undefined && record.version !== 1) || !Number.isSafeInteger(next)
          || next < 1 || next === Number.MAX_SAFE_INTEGER) throw Error('Invalid companion attention counter');
        this.store.put(kind, binding.storageId, {version: 1, next: next + 1} satisfies SequenceRecord);
        return next;
      });
      this.issued = seq;
      return seq;
    } catch {
      this.warn();
    }
  }

  beginTurn(sessionId: string, turn: number) {
    if (!this.sessions.has(sessionId)) return;
    const binding = this.refreshBinding();
    const session = this.sessions.get(sessionId);
    if (!session) return;
    delete session.active;
    for (const [previous, token] of session.tokens) {
      if (previous !== session.lastTurn || !sameHomeBinding(binding,token.binding)) session.tokens.delete(previous);
    }
    session.lastTurn = turn;
    if (!session.tokens.size) this.sessions.delete(sessionId);
  }

  admit(sessionId: string, turn: number, binding: HomeBinding): AttentionToken | undefined {
    if (!sameHomeBinding(this.refreshBinding(), binding)) return;
    const seq = this.issue(binding);
    if (seq === undefined) return;
    const session = this.sessions.get(sessionId) ?? {lastTurn: turn, tokens: new Map<number, TurnToken>()};
    const token: TurnToken = {binding: Object.freeze({...binding}), sessionId, turn, admittedSeq: seq, observedSeq: seq};
    session.tokens.set(turn, token);
    session.active = turn;
    this.sessions.set(sessionId, session);
    return token;
  }

  finishTurn(sessionId: string, turn: number) {
    const binding = this.refreshBinding();
    const session = this.sessions.get(sessionId);
    if (session?.active !== turn) return;
    delete session.active;
    if (!sameHomeBinding(binding,session.tokens.get(turn)?.binding)) session.tokens.delete(turn);
    if (!session.tokens.size) this.sessions.delete(sessionId);
  }

  dropSession(sessionId: string) { this.sessions.delete(sessionId); }
  clear() { this.sessions.clear(); }

  token(sessionId: string, turn: number): AttentionToken | undefined {
    const binding = this.refreshBinding();
    const token = this.sessions.get(sessionId)?.tokens.get(turn);
    return token && sameHomeBinding(binding,token.binding) ? token : undefined;
  }

  current(sessionId: string): AttentionToken | undefined {
    this.refreshBinding();
    const session = this.sessions.get(sessionId);
    return session?.active === undefined ? undefined : session.tokens.get(session.active);
  }

  observe(token: AttentionToken): void {
    if (!sameHomeBinding(this.refreshBinding(), token.binding)) return;
    const stored = this.sessions.get(token.sessionId)?.tokens.get(token.turn);
    if (stored === token) stored.observedSeq = this.issued;
  }

  issueSequence(binding: HomeBinding): number | undefined {
    if (!sameHomeBinding(this.refreshBinding(), binding)) return;
    return this.issue(binding);
  }

  markOwnerEffect(binding: HomeBinding): number | undefined {
    const seq = this.issueSequence(binding);
    if (seq !== undefined) this.ownerEffect = seq;
    return seq;
  }

  latestOwnerEffect(binding: HomeBinding): number {
    return sameHomeBinding(this.refreshBinding(), binding) ? this.ownerEffect : 0;
  }

  bindingCurrent(token: AttentionToken): boolean {
    return sameHomeBinding(this.refreshBinding(), token.binding);
  }

  stale(token: AttentionToken): boolean {
    return !this.bindingCurrent(token) || this.ownerEffect > token.observedSeq;
  }
}
