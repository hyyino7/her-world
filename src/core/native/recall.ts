import {createSystemMessage, createUserMessage} from '@deepseek-ai/dsh-llm';
import type {Session} from '@deepseek-ai/dsh-session';
import type {Decision, Dependencies, ValidationItem} from '../../memory/client.js';
import {formatLocalTime} from '#dsh-world/timeContext';

type Opening = {kind: 'chatpet-recall'; form: 'opening'; bank: string; dependencies: Dependencies};

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'chatpet-recall': Opening | {kind: 'chatpet-recall'; form: 'recall'; bank: string};
    'chatpet-hint': {kind: 'chatpet-hint'};
  }
}

export const dayMs = 24 * 60 * 60_000;
export const memoryHint = () => createUserMessage({source: {kind: 'chatpet-hint'},
  content: [{type: 'text', text: '开场里没有的，就用回想和翻看工具去更早的记忆里找。'}]});

export function relativeTime(at: number, now: number, zone: string) {
  const local = formatLocalTime(new Date(at), zone);
  const day = (value: string) => Date.parse(value.slice(0, 10)) / dayMs;
  const days = day(formatLocalTime(new Date(now), zone)) - day(local);
  if (days > 1) return `${days} 天前`;
  if (days === 1) {
    const hour = Number(local.slice(11, 13));
    return '昨天' + (hour < 6 ? '凌晨' : hour < 12 ? '上午' : hour < 18 ? '下午' : '晚上');
  }
  const minutes = Math.floor((now - at) / 60_000);
  return minutes < 1 ? '刚刚' : minutes < 60 ? `${minutes} 分钟前` : `${Math.floor(minutes / 60)} 小时前`;
}

export class WorldRecall {
  private readonly compactedSessions = new WeakSet<Session>();

  refresh(session: Session, bank: string, lastRequest: number | undefined, idleMs: number, now: number): boolean {
    if (this.compactedSessions.has(session) || lastRequest !== undefined && now - lastRequest > idleMs) return true;
    // The replacement of an invalid opening retains its native source reference.
    // An intentional withdrawal must not itself cause the next turn to reload.
    let latest = -1;
    for (const seq of session.surface.nodes) {
      const event = session.eventAt(seq);
      const original = event?.type === 'system/message' && event.sourceEventSeqs?.length === 1
        ? session.eventAt(event.sourceEventSeqs[0]) : event;
      if (original?.type === 'user/message' && original.data.source.kind === 'chatpet-recall'
        && original.data.source.form === 'opening' && original.data.source.bank === bank) latest = Math.max(latest, original.seq);
    }
    if (latest < 0) return true;
    return session.snapshotEvents().some(event => event.seq > latest && event.type === 'compaction/end' && event.data.error === undefined);
  }

  compacted(session: Session) { this.compactedSessions.add(session); }

  prepare(session: Session, bank: string, text: string, dependencies: Dependencies) {
    this.compactedSessions.delete(session);
    return createUserMessage({source: {kind: 'chatpet-recall', form: 'opening', bank, dependencies}, content: [{type: 'text', text}]});
  }

  async request(session: Session, turn: number, step: number, bank: string | undefined,
    validate: (items: ValidationItem[]) => Promise<Record<string, Decision>>, isCurrent: () => boolean) {
    const nodes = session.surface.nodes.flatMap(seq => {
      const event = session.eventAt(seq);
      return event?.type === 'user/message' && event.data.source.kind === 'chatpet-recall'
        ? [{seq, source: event.data.source}] : [];
    });
    const items = nodes.flatMap(({seq, source}) =>
      source.form === 'opening' && source.bank === bank && (source.dependencies.sources.length || source.dependencies.memories.length)
        ? [{key: String(seq), ...source.dependencies}] : []);
    const decisions = items.length ? await validate(items) : {};
    const visible = new Set(session.surface.nodes);
    for (const {seq, source} of nodes) {
      if (!visible.has(seq)) continue;
      if (source.form === 'opening' && source.bank === bank && isCurrent() &&
        (decisions[String(seq)] === 'eligible' || !source.dependencies.sources.length && !source.dependencies.memories.length)) continue;
      session.append('system/message', {turn, step, message: createSystemMessage('')}, {
        surfaceOp: {op:'replace', startSeq: seq, endSeq: seq}, sourceEventSeqs: [seq],
      });
    }
  }
}
