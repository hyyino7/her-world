import { sameHomeBinding } from './home-binding.js';
const kind = 'companion-attention';
export class CompanionAttention {
    store;
    homeScope;
    warn;
    binding;
    issued = 0;
    ownerEffect = 0;
    sessions = new Map();
    constructor(store, homeScope, warn) {
        this.store = store;
        this.homeScope = homeScope;
        this.warn = warn;
    }
    refreshBinding() {
        const binding = this.homeScope();
        if (!sameHomeBinding(binding, this.binding)) {
            this.binding = binding;
            this.issued = this.ownerEffect = 0;
            this.sessions.clear();
        }
        return binding;
    }
    issue(binding) {
        try {
            const seq = this.store.transaction(() => {
                const record = this.store.get(kind, binding.storageId);
                const next = record === undefined ? 1 : record.next;
                if ((record !== undefined && record.version !== 1) || !Number.isSafeInteger(next)
                    || next < 1 || next === Number.MAX_SAFE_INTEGER)
                    throw Error('Invalid companion attention counter');
                this.store.put(kind, binding.storageId, { version: 1, next: next + 1 });
                return next;
            });
            this.issued = seq;
            return seq;
        }
        catch {
            this.warn();
        }
    }
    beginTurn(sessionId, turn) {
        if (!this.sessions.has(sessionId))
            return;
        this.refreshBinding();
        const session = this.sessions.get(sessionId);
        if (!session)
            return;
        delete session.active;
        for (const previous of session.tokens.keys())
            if (previous !== session.lastTurn)
                session.tokens.delete(previous);
        session.lastTurn = turn;
        if (!session.tokens.size)
            this.sessions.delete(sessionId);
    }
    admit(sessionId, turn, binding) {
        if (!sameHomeBinding(this.refreshBinding(), binding))
            return;
        const seq = this.issue(binding);
        if (seq === undefined)
            return;
        const session = this.sessions.get(sessionId) ?? { lastTurn: turn, tokens: new Map() };
        const token = { binding: Object.freeze({ ...binding }), sessionId, turn, admittedSeq: seq, observedSeq: seq };
        session.tokens.set(turn, token);
        session.active = turn;
        this.sessions.set(sessionId, session);
        return token;
    }
    finishTurn(sessionId, turn) {
        const session = this.sessions.get(sessionId);
        if (session?.active === turn)
            delete session.active;
    }
    dropSession(sessionId) { this.sessions.delete(sessionId); }
    clear() { this.sessions.clear(); }
    token(sessionId, turn) {
        this.refreshBinding();
        return this.sessions.get(sessionId)?.tokens.get(turn);
    }
    current(sessionId) {
        this.refreshBinding();
        const session = this.sessions.get(sessionId);
        return session?.active === undefined ? undefined : session.tokens.get(session.active);
    }
    observe(token) {
        if (!sameHomeBinding(this.refreshBinding(), token.binding))
            return;
        const stored = this.sessions.get(token.sessionId)?.tokens.get(token.turn);
        if (stored === token)
            stored.observedSeq = this.issued;
    }
    issueSequence(binding) {
        if (!sameHomeBinding(this.refreshBinding(), binding))
            return;
        return this.issue(binding);
    }
    markOwnerEffect(binding) {
        const seq = this.issueSequence(binding);
        if (seq !== undefined)
            this.ownerEffect = seq;
        return seq;
    }
    latestOwnerEffect(binding) {
        return sameHomeBinding(this.refreshBinding(), binding) ? this.ownerEffect : 0;
    }
    bindingCurrent(token) {
        return sameHomeBinding(this.refreshBinding(), token.binding);
    }
    stale(token) {
        return !this.bindingCurrent(token) || this.ownerEffect > token.observedSeq;
    }
}
//# sourceMappingURL=attention.js.map