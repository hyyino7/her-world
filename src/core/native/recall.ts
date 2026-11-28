import { createSystemMessage, createUserMessage } from '@deepseek-ai/dsh-llm';
import type { Session, UserMessage } from '@deepseek-ai/dsh-session';

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap { 'chatpet-recall': {kind: 'chatpet-recall'; form: 'recall'; bank: string} }
}
interface Refresh { bank: string; loaded: boolean; replacement?: {id?: string; available: boolean} }

/** dsh-world 0.7.4 runtime.ts: select once per native turn or after compaction, admit
 * ahead of new input, and retire old recall nodes only inside an open step.
 * The authoritative material here is the existing scoped Mnemosyne projection. */
export class WorldRecall {
  private readonly sessions = new WeakMap<Session, Refresh>();
  refresh(session: Session, bank: string, firstStep: boolean): boolean {
    let state = this.sessions.get(session);
    if (!state || state.bank !== bank) {
      state = {bank, loaded: false};
      this.sessions.set(session, state);
    }
    return !state.loaded || firstStep;
  }
  compacted(session: Session) {
    const state = this.sessions.get(session);
    if (state) state.loaded = false;
  }
  prepare(session: Session, text: string, available = true): UserMessage | undefined {
    const state = this.sessions.get(session)!;
    const message = text ? createUserMessage({source:{kind:'chatpet-recall', form:'recall', bank:state.bank}, content:[{type:'text',text}]}) : undefined;
    state.replacement = {id:message?.id, available};
    return message;
  }
  request(session: Session, turn: number, step: number, admitted: boolean, retainHistory = false) {
    const state = this.sessions.get(session);
    if (admitted && !state?.replacement) return;
    for (const seq of [...session.surface.nodes]) {
      const event = session.eventAt(seq);
      if (event?.type !== 'user/message' || event.data.source.kind !== 'chatpet-recall'
        || admitted && (event.data.id === state?.replacement?.id
          || retainHistory && state?.replacement?.available && event.data.source.bank === state.bank)) continue;
      session.append('system/message', {turn, step, message:createSystemMessage('')}, {
        surfaceOp:{op:'replace', startSeq:seq, endSeq:seq}, sourceEventSeqs:[seq],
      });
    }
    if (admitted && state) { state.loaded = true; delete state.replacement; }
    else this.sessions.delete(session);
  }
}
