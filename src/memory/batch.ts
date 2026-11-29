import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { digest } from '../core/storage.js';
import { companionSummaryText, readCompanionTemplate } from '../core/companion-compaction.js';
import type { ContentBlock } from '@deepseek-ai/dsh-llm';
import type { PetCoreHost } from '../core/index.js';

interface Summary { seq: number; content: string; sources: string[]; turns: number }
interface Pending { summary?: Summary; retryAt?: number; failures?: number; sessionId: string; workspaceId: string; path: string; turns: number; lastActivity: number; lastAttempt: number; error?: string; lastSummary?: {seq:number;state:'joined'|'withheld';reason:string|null;at:number} }
type Events = ReturnType<Agent['session']['snapshotEvents']>;
type Engine = {compactNow(agent: Agent, signal: AbortSignal): Promise<{summarySeq: number; summary: ContentBlock[]} | null>};

// DSH appends the replacement immediately after its summary. A successful close
// from another transaction cannot authorize either event.
function committedSummary(events: Events, row: Pending) {
  const closed = new Set<string>();
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event.type === 'compaction/end' && event.data.error === undefined) {
      closed.add(event.data.compactionId);
    } else if (event.type === 'compaction/summary' && closed.has(event.data.compactionId)) {
      if (row.summary) {
        if (event.seq !== row.summary.seq || companionSummaryText(event.data.summary) !== row.summary.content) continue;
      } else if (event.time < row.lastActivity || event.seq <= (row.lastSummary?.seq ?? -1)) continue;
      const next = events[i + 1];
      if (next?.type === 'user/message' && typeof next.surfaceOp === 'object' && next.surfaceOp.op === 'replace' &&
          next.data.source.kind === 'compact-checkpoint' && next.data.source.compactionId === event.data.compactionId &&
          next.sourceEventSeqs?.includes(event.seq)) return event;
    }
  }
}
/** dsh-chatbot's turn/idle/minimum-interval policy over DSH's existing
 * compaction maintenance transaction. Original events remain in the native log. */
export function installMemoryBatch(ctx: Context, host: PetCoreHost): () => Promise<void> {
  const store = host.workspace.runtime.store;
  const running = new Map<string, { abort: AbortController; done: Promise<void> }>();
  const reviews = new Set<string>();
  const requests = host.native.registerReviewCompaction(
    id => { if (host.native.memoryFor(id)) reviews.add(id); },
    id => Boolean(store.get<Pending>('memory-batch', id)?.turns),
  );
  const matches = (row: Pending) => {
    const status = host.workspace.status();
    return !!host.native.nativeScopeFor(row.sessionId) && status.state === 'ready' && status.target?.id === row.workspaceId && status.target.path === row.path;
  };
  function engineFor(agent: Agent): Engine | undefined {
    const services = ctx as unknown as {get(key: 'agentPresets'): {serviceFor?(agent: Agent, key: 'compaction'): Engine | undefined} | undefined};
    return services.get('agentPresets')?.serviceFor?.(agent, 'compaction');
  }
  ctx.on('session/event', (session, event) => {
    if (!host.native.memoryFor(session.id) || event.type !== 'turn/end' || event.data.reason.kind !== 'completed') return;
    const native = ctx as unknown as { get(key: string): Parameters<PetCoreHost['workspace']['sessionStatus']>[1] };
    const bound = host.workspace.sessionStatus(session, native.get('workspaceRegistry'));
    const scope=host.native.nativeScopeFor(session.id);
    if(!scope || (!scope.guest && (bound?.state!=='ready' || !bound.target)))return;
    const agent = ctx.agents.get(session.id);
    if (!agent || !engineFor(agent)) return;
    const old = store.get<Pending>('memory-batch', session.id);
    store.put('memory-batch', session.id, { sessionId: session.id, workspaceId: scope.workspaceId, path: scope.path,
      turns: (old?.turns ?? 0) + 1, lastActivity: event.time, lastAttempt: old?.lastAttempt ?? 0, retryAt:old?.retryAt ?? 0, failures:old?.failures ?? 0, ...(old?.summary ? {summary:old.summary} : {}),...(old?.lastSummary?{lastSummary:old.lastSummary}:{}) });
  }, { global: true });
  async function run(row: Pending, agent: Agent, compaction: Engine | undefined, recovered: ReturnType<typeof committedSummary>, signal: AbortSignal) {
    const memory = host.native.memoryFor(row.sessionId);
    if (!memory) throw Error('Memory service is unavailable');
    const binding=await memory.prepare(row.sessionId);
    if (!matches(row) || signal.aborted) return false;
    memory.assertBinding(binding);
    let pending: Summary | undefined;
    if (recovered) {
      pending = row.summary ?? {seq: recovered.seq, content: companionSummaryText(recovered.data.summary),
        sources: store.get<string[]>('native-session-sources',row.sessionId) ?? [], turns: row.turns};
    }
    if (!pending && compaction) {
      const result = await compaction.compactNow(agent, signal);
      if (!matches(row) || signal.aborted) return false;
      memory.assertBinding(binding);
      if (result) {
        pending = { seq: result.summarySeq,
          content: companionSummaryText(result.summary),
          sources: store.get<string[]>('native-session-sources', row.sessionId) ?? [], turns: row.turns };
        const latest = store.get<Pending>('memory-batch', row.sessionId)!;
        store.put('memory-batch', row.sessionId, {...latest, summary:pending});
      }
    }
    const consumedTurns = pending?.turns ?? row.turns;
    if (pending) {
      const checkpoint=pending.seq;
      let withheld:string|null=null;
      const sources=[...pending.sources];
      memory.assertBinding(binding);const bank=binding.storageId;
      const tracked=sources.every(id=>store.get<{workspaceId:string}>('memory-source-work',id)?.workspaceId===bank);
      // A native checkpoint can still contain original text from a Memory-off
      // period. Keep it in DSH, but do not silently backfill it into the Bank.
      if(!tracked){pending=undefined;withheld='memory_off_sources_not_observed';}
      if(pending)await memory.capture(sources,binding);
      // Withhold a checkpoint containing withdrawn material without rejecting
      // the native chat or retrying the same unusable summary indefinitely.
      if (!matches(row) || signal.aborted) return false;
      const decision=pending ? await memory.connection.validate({sources:sources.map(id=>({id,revision:'1'})),memories:[]},bank) : 'ineligible';
      memory.assertBinding(binding);
      if (!matches(row) || signal.aborted) return false;
      if(decision==='unknown')throw Error('Memory summary source status unavailable');
      if(decision==='ineligible' && pending){pending=undefined;withheld='source_withdrawn_or_corrected';}
      const event = recovered ?? (pending && agent.session.snapshotEvents().find(event => event.seq === checkpoint));
      const template = pending && event?.type === 'compaction/summary' && companionSummaryText(event.data.summary) === pending.content
        ? readCompanionTemplate(store, row.sessionId, event.data.compactionId, pending.content) : undefined;
      const saved=pending && sources.length ? await memory.connection.call<{id:string}>('summary', { session_id: row.sessionId, summary_seq: pending.seq, content: pending.content,
        sources:sources.map(id=>({id,revision:'1'})), ...(template ? {template} : {}) },bank) : undefined;
      memory.assertBinding(binding);
      if (!matches(row) || signal.aborted) return false;
      if(saved?.id && pending)store.put('native-summary-memory',digest([row.sessionId,pending.seq]),saved.id);
      const latest=store.get<Pending>('memory-batch',row.sessionId)!;
      store.put('memory-batch',row.sessionId,{...latest,lastSummary:{seq:checkpoint,state:saved?.id?'joined':'withheld',reason:saved?.id?null:withheld ?? 'no_observed_sources',at:Date.now()}});
    }
    memory.assertBinding(binding);
    const latest = store.get<Pending>('memory-batch', row.sessionId)!;
    // Maintenance serializes waking input; preserve any newly completed turns.
    const {summary: _summary, error: _error, ...clean} = latest;
    store.put('memory-batch', row.sessionId, { ...clean, turns: Math.max(0, latest.turns - consumedTurns), failures:0, retryAt:0 });
    return true;
  }
  const interval = setInterval(() => {
    for (const row of store.all<Pending>('memory-batch')) {
      if (!row.turns || !matches(row) || running.has(row.sessionId)) continue;
      const agent = ctx.agents.get(row.sessionId as never);
      if (!agent || agent.status !== 'idle') continue;
      const compaction = engineFor(agent);
      const configured = host.workspace.companionConfiguration(), now = Date.now();
      const review = reviews.has(row.sessionId) && host.native.companionPorts.get('isRunningLifeHome')?.(row.sessionId);
      const dueTurns = configured.memorySummaryTurns != null && row.turns >= configured.memorySummaryTurns;
      const dueIdle = configured.memorySummaryIdleMinutes != null && now - row.lastActivity >= configured.memorySummaryIdleMinutes * 60_000;
      const due = (review || dueTurns || dueIdle) && !(row.retryAt && now < row.retryAt) &&
        !(row.lastAttempt && now - row.lastAttempt < Math.max(1000, (configured.memorySummaryMinimumMinutes ?? 0) * 60_000));
      if (!due && compaction) continue;
      const recovered = committedSummary(agent.session.snapshotEvents(), row);
      if (!compaction && !recovered) {
        const {summary: _invalid, ...rest} = row;
        store.put('memory-batch', row.sessionId, {...rest, turns: 0, failures: 0, retryAt: 0, error: 'no_compaction_service'});
        reviews.delete(row.sessionId);
        continue;
      }
      if (!due) continue;
      const abort = new AbortController();
      store.put('memory-batch', row.sessionId, { ...row, lastAttempt: now });
      const done = run(row, agent, compaction, recovered, abort.signal).then(consumed => {
        if (consumed && !abort.signal.aborted && review) reviews.delete(row.sessionId);
      }).catch(error => {
        const latest = store.get<Pending>('memory-batch', row.sessionId);
        if (latest && matches(row)) {
          const messages: string[] = [];
          for (let e: unknown = error; e instanceof Error; e = e.cause) messages.push(e.message);
          const failures = (latest.failures ?? 0)+1;
          // dsh-chatbot native-chat.ts: failed work backs off, retaining originals.
          const delay = [60_000,300_000,900_000,3_600_000][Math.min(failures-1,3)];
          store.put('memory-batch', row.sessionId, { ...latest, failures, retryAt:Date.now()+delay, error: messages.join(': ') || 'Summary failed' });
        }
        ctx.logger('chatpet-memory').warn('Batch summary pending; original conversation retained', error);
      }).finally(() => running.delete(row.sessionId));
      running.set(row.sessionId, { abort, done });
    }
  }, 1000);
  interval.unref();
  const stop = async () => {
    clearInterval(interval);
    const revoke = requests.revoke();
    reviews.clear();
    for (const job of running.values()) job.abort.abort();
    await Promise.all([...running.values()].map(job => job.done).concat(revoke));
  };
  ctx.effect(() => stop);
  return stop;
}
