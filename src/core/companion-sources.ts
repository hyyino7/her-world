import {isDeepStrictEqual} from 'node:util';
import type {Agent} from '@deepseek-ai/dsh-agent';
import {createSystemMessage, type ContentBlock, type Message} from '@deepseek-ai/dsh-llm';
import type {SessionEvent, SessionSeq} from '@deepseek-ai/dsh-session';

import type {Decision, SourceDependency} from '../memory/client.js';
import {NATIVE_HISTORY_CONTEXT_SOURCES} from '../contracts/tables.js';
import type {EvidenceSource} from '../contracts/common.js';
import type {PetCoreHost} from './index.js';
import {sameHomeBinding} from './home-binding.js';
import {digest, type CoreStore} from './storage.js';

type Session = Agent['session'];
type Summary = SessionEvent<'compaction/summary'>;
type Checkpoint = SessionEvent<'user/message'>;
type Sources = SourceDependency[];
interface SourceReceipt {
  seqs?: readonly SessionSeq[];
  emptyTail?: readonly SessionSeq[];
  sources: Sources;
  storageId: string;
  contentDigest: string;
}

const kind = 'companion-compaction-sources';
const contextKinds = new Set<string>(NATIVE_HISTORY_CONTEXT_SOURCES);
const unique = (sources: Sources): Sources =>
  [...new Map(sources.map(source => [JSON.stringify([source.id, source.revision]), source])).values()];
const nativeDependency = (id: string): SourceDependency => ({id, revision: '1'});

export function recordCompactionSources(store: CoreStore, session: Session, compactionId: string, receipt: SourceReceipt) {
  store.put(kind, digest([session.id, compactionId]), receipt);
}

/** Both replay and material recovery must prove the exact replacement that DSH
 * appended directly after this summary. A close event is independent. */
export function checkpointSummary(session: Session, event: Checkpoint): Summary | undefined {
  if (event.data.source.kind !== 'compact-checkpoint' || typeof event.surfaceOp !== 'object' || event.seq === 0) return;
  const summary = session.eventAt((event.seq - 1) as SessionSeq);
  if (summary?.type !== 'compaction/summary' || summary.data.compactionId !== event.data.source.compactionId) return;
  const {start, end} = summary.data.shadowedRange;
  const {sourceEventSeqs} = event;
  if (event.surfaceOp.startSeq === start && event.surfaceOp.endSeq === end &&
      sourceEventSeqs?.includes(summary.seq) &&
      summary.data.shadowedSeqs.every(seq => sourceEventSeqs.includes(seq))) return summary;
}

class CompactionHistory {
  private readonly summaries = new Map<SessionSeq, Sources | undefined>();
  private inputs?: Map<SessionSeq, Sources | undefined>;
  constructor(private store: CoreStore, private session: Session, private storageId: string) {}

  /** Project ordinary input and assistant dependencies in event order. Only the
   * terminal textual assistant node owns the native result source. */
  private turnInputs() {
    if (this.inputs) return this.inputs;
    const inputs = new Map<SessionSeq, Sources | undefined>();
    let turn: number | undefined;
    let inherited = new Set<string>();
    let incomplete = false;
    let final: SessionEvent<'assistant/message'> | undefined;
    for (const event of this.session.snapshotEvents()) {
      if (event.type === 'turn/start') {
        turn = event.data.turn;
        inherited = new Set();
        incomplete = false;
        final = undefined;
      } else if (event.type === 'user/message' && !contextKinds.has(event.data.source.kind)) {
        const id = event.surfaceOp === 'append'
          ? this.store.get<string>('native-user-source', digest([this.session.id, event.data.id])) : undefined;
        inputs.set(event.seq, id ? [nativeDependency(id)] : undefined);
        if (turn !== undefined && event.surfaceOp === 'append') {
          if (id) inherited.add(id);
          else incomplete = true;
        }
      } else if (event.type === 'assistant/message' && event.data.turn === turn) {
        inputs.set(event.seq, !incomplete && inherited.size ? [...inherited].map(nativeDependency) : undefined);
        const parts = event.data.message.content;
        if (!parts.some(part => part.type === 'tool-call') && parts.some(part => part.type === 'text' && part.text.trim()))
          final = event;
      } else if (event.type === 'turn/end' && event.data.turn === turn) {
        if (final && event.data.reason.kind === 'completed') {
          const id = 'result:native:' + digest([this.session.id, turn]);
          const source = this.store.get<EvidenceSource>('source', id);
          if (source) {
            const text = final.data.message.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n');
            const prior = inputs.get(final.seq);
            inputs.set(final.seq, prior && text === source.text
              ? unique([...prior, ...source.rootSourceIds.map(nativeDependency), nativeDependency(id)]) : undefined);
          }
        }
        turn = undefined;
      }
    }
    this.inputs = inputs;
    return inputs;
  }

  node(event: SessionEvent): Sources | undefined {
    if (event.type === 'user/message' && event.data.source.kind === 'compact-checkpoint') {
      const summary = checkpointSummary(this.session, event);
      return summary && this.summary(summary);
    }
    return this.turnInputs().get(event.seq);
  }

  summary(event: Summary): Sources | undefined {
    if (this.summaries.has(event.seq)) return this.summaries.get(event.seq);
    this.summaries.set(event.seq, undefined);
    const receipt = this.store.get<SourceReceipt>(kind, digest([this.session.id, event.data.compactionId]));
    if (receipt && receipt.storageId !== this.storageId) return;
    const {shadowedSeqs} = event.data;
    const content = event.data.summary.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n');
    const matched = receipt?.seqs && shadowedSeqs.length >= receipt.seqs.length &&
      isDeepStrictEqual(shadowedSeqs, [...receipt.seqs, ...(receipt.emptyTail ?? []).slice(0, shadowedSeqs.length - receipt.seqs.length)]);
    if (receipt && matched && receipt.contentDigest === digest(content)) {
      this.summaries.set(event.seq, receipt.sources);
      return receipt.sources;
    }

    // Pre-existing checkpoints may have ingested untracked tools or recall.
    // Unknown provenance for any nonempty old node withholds the whole checkpoint.
    if (!shadowedSeqs.length) return;
    const sources: Sources = [];
    for (const seq of shadowedSeqs) {
      const node = this.session.eventAt(seq);
      if (!node || seq >= event.seq) return;
      if (!this.session.deriveEventMessage(node)) continue;
      const deps = this.node(node);
      if (!deps) return;
      for (const dep of deps) sources.push(dep);
    }
    const result = unique(sources);
    this.summaries.set(event.seq, result);
    return result;
  }
}

export function readCompactionSources(store: CoreStore, session: Session, summary: Summary, storageId: string) {
  return new CompactionHistory(store, session, storageId).summary(summary);
}

function systemHead(session: Session) {
  const seq = session.surface.nodes[0];
  const event = seq === undefined ? undefined : session.eventAt(seq);
  return event?.type === 'system/message' ? event : undefined;
}

function project(session: Session, seq: SessionSeq) {
  const event = session.eventAt(seq);
  return event ? session.deriveEventMessage(event) : null;
}

/** Match the positional prefix after the optional system head. DSH excludes
 * null projections from the input, so the durable range decides which of the
 * already-empty tail nodes it actually shadowed. */
export function summarizationNodes(session: Session, messages: readonly Message[]) {
  const head = systemHead(session);
  const headMessage = head && session.deriveEventMessage(head);
  if (headMessage && !isDeepStrictEqual(messages[0], headMessage)) return;
  let messageIndex = headMessage ? 1 : 0;
  const seqs: SessionSeq[] = [];
  const emptyTail: SessionSeq[] = [];
  for (const seq of session.surface.nodes.slice(head ? 1 : 0)) {
    const message = project(session, seq);
    if (messageIndex === messages.length) {
      if (message) break;
      emptyTail.push(seq);
      continue;
    }
    seqs.push(seq);
    if (message && !isDeepStrictEqual(message, messages[messageIndex++])) return;
  }
  if (messageIndex === messages.length) return {seqs, emptyTail};
}

const omitted = (text: string): ContentBlock => ({type: 'text', text});
const toolOmission = (name: string) => omitted('（工具 `' + name + '` 的内容已省略）');

export async function filterCompactionInput(host: PetCoreHost, session: Session, messages: readonly Message[],
  seqs?: readonly SessionSeq[], frozen?: {head: Message | null; region: readonly (Message | null)[]}):
  Promise<{messages: Message[]; sources: Sources}> {
  const binding = host.workspace.homeScope();
  const memory = host.native.memoryFor(session.id);
  const history = binding && memory && new CompactionHistory(host.workspace.runtime.store, session, binding.storageId);
  const head = systemHead(session);
  const headMessage = frozen ? frozen.head : head && session.deriveEventMessage(head);
  const hasHead = !!headMessage && isDeepStrictEqual(messages[0], headMessage);
  const nodes = (seqs ?? []).flatMap((seq, i) => {
    const event = session.eventAt(seq);
    const projection = frozen ? frozen.region[i] : event && session.deriveEventMessage(event);
    return event && projection ? [{event, projection}] : [];
  });
  const proof = messages.map((message, index) => {
    if (hasHead && index === 0) return undefined;
    const node = nodes[index - Number(hasHead)];
    if (!history || !node || (message.role !== 'assistant' && (message.role !== 'user' ||
        message.source.kind !== 'user' && message.source.kind !== 'compact-checkpoint')) ||
        !isDeepStrictEqual(node.projection, message)) return undefined;
    return history.node(node.event);
  });
  const items = proof.flatMap((sources, index) => sources ? [{key: String(index), sources, memories: []}] : []);
  const decisions = memory && binding && items.length ? await memory.connection.validateEach(items, binding.storageId) : {};
  const current = !!binding && sameHomeBinding(host.workspace.homeScope(), binding) && host.native.memoryFor(session.id) === memory;
  if (frozen && (!memory || !current || items.some(({key}) => (decisions[key] ?? 'unknown') === 'unknown')))
    throw Error('Memory material source status unavailable');
  const used: Sources = [];
  const toolNames = new Map<string, string>();
  const filtered = messages.flatMap((message, index): Message[] => {
    if (hasHead && index === 0) return [message];
    if (message.role === 'tool') {
      const name = toolNames.get(message.toolCallId) ?? '未知';
      toolNames.delete(message.toolCallId);
      return [{...message, content: [toolOmission(name)]}];
    }
    if (message.role === 'developer') {
      const changes = message.content.filter(part => part.type === 'tool-addition' || part.type === 'tool-removal');
      return changes.length ? [{...message, content: changes}] : [];
    }
    const eligible = current && decisions[String(index)] === 'eligible';
    const deps = proof[index];
    if (message.role === 'assistant') {
      const content: ContentBlock[] = eligible ? [] : [omitted('（这段回复依据的内容已撤回）')];
      for (const part of message.content) {
        if (part.type === 'text' && eligible) content.push(part);
        if (part.type !== 'tool-call') continue;
        toolNames.set(part.id, part.name);
        content.push(toolOmission(part.name), {...part, arguments: '{}'});
      }
      if (eligible && deps && message.content.some(part => part.type === 'text' && part.text.trim()))
        for (const dep of deps) used.push(dep);
      const {provider, model} = message.source;
      return content.length ? [{...message, source: {kind: 'model', provider, model}, content}] : [];
    }
    if (message.role !== 'user') return [];
    if (message.source.kind === 'chatpet-recall')
      return [{...message, content: [omitted('（这里是当时取回的记忆内容，已略去）')]}];
    if (message.source.kind !== 'user' && message.source.kind !== 'compact-checkpoint')
      return [{...message, source: {kind: 'user'}, content: [omitted('（这里是当时附入的会话上下文，已略去）')]}];
    if (!eligible || !deps) return [{...message, source: {kind: 'user'}, content: [omitted('（这句话已撤回）')]}];
    for (const dep of deps) used.push(dep);
    return [message];
  });
  return {messages: filtered, sources: unique(used)};
}

export async function withdrawCompactionCheckpoints(host: PetCoreHost, agent: Agent, turn: number, step: number,
  isBound: () => boolean) {
  const session = agent.session;
  const checkpoints = session.surface.nodes.flatMap(seq => {
    const event = session.eventAt(seq);
    return event?.type === 'user/message' && event.data.source.kind === 'compact-checkpoint' ? [event] : [];
  });
  if (!checkpoints.length) return;

  const binding = host.workspace.homeScope();
  const memory = host.native.memoryFor(session.id);
  let decisions: Record<string, Decision> = {};
  if (binding && memory && isBound()) {
    const history = new CompactionHistory(host.workspace.runtime.store, session, binding.storageId);
    const items = checkpoints.flatMap(event => {
      const sources = history.node(event);
      return sources ? [{key: String(event.seq), sources, memories: []}] : [];
    });
    if (items.length) decisions = await memory.connection.validateEach(items, binding.storageId);
  }
  const current = !!binding && sameHomeBinding(host.workspace.homeScope(), binding) && isBound() &&
    host.native.memoryFor(session.id) === memory;
  const visible = new Set(session.surface.nodes);
  for (const {seq} of checkpoints) {
    if (!visible.has(seq) || current && decisions[String(seq)] === 'eligible') continue;
    session.append('system/message', {turn, step, message: createSystemMessage('')}, {
      surfaceOp: {op: 'replace', startSeq: seq, endSeq: seq}, sourceEventSeqs: [seq],
    });
  }
}
