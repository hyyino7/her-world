import type { Agent } from '@deepseek-ai/dsh-agent';
import { type Message } from '@deepseek-ai/dsh-llm';
import type { SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session';
import type { SourceDependency } from '../memory/client.js';
import type { PetCoreHost } from './index.js';
import { type CoreStore } from './storage.js';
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
export declare function recordCompactionSources(store: CoreStore, session: Session, compactionId: string, receipt: SourceReceipt): void;
/** Both replay and material recovery must prove the exact replacement that DSH
 * appended directly after this summary. A close event is independent. */
export declare function checkpointSummary(session: Session, event: Checkpoint): Summary | undefined;
export declare function readCompactionSources(store: CoreStore, session: Session, summary: Summary, storageId: string): Sources | undefined;
/** Match the positional prefix after the optional system head. DSH excludes
 * null projections from the input, so the durable range decides which of the
 * already-empty tail nodes it actually shadowed. */
export declare function summarizationNodes(session: Session, messages: readonly Message[]): {
    seqs: SessionSeq[];
    emptyTail: SessionSeq[];
} | undefined;
export declare function filterCompactionInput(host: PetCoreHost, session: Session, messages: readonly Message[], seqs?: readonly SessionSeq[], frozen?: {
    head: Message | null;
    region: readonly (Message | null)[];
}): Promise<{
    messages: Message[];
    sources: Sources;
}>;
export declare function withdrawCompactionCheckpoints(host: PetCoreHost, agent: Agent, turn: number, step: number, isBound: () => boolean): Promise<void>;
export {};
