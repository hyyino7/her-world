import { randomUUID } from 'node:crypto';
import { digest } from '../core/storage.js';
import { COMPANION_TEMPLATE, companionSummaryText, freezeCompactionPrefix, readCompanionTemplate } from '../core/companion-compaction.js';
import { checkpointSummary, readCompactionSources } from '../core/companion-sources.js';
import { companionPresets } from '../core/companion-presets.js';
import { sameHomeBinding } from '../core/home-binding.js';
const reviewRequestKind = 'review-compaction-request';
const retainedTurns = 4;
function turnBoundary(events) {
    let start;
    let firstNode, lastNode;
    return events.flatMap(event => {
        if (event.type === 'turn/start') {
            start = event;
            firstNode = lastNode = undefined;
        }
        if (event.surfaceOp === 'append' && event.type !== 'system/message') {
            firstNode ??= event.seq;
            lastNode = event.seq;
        }
        if (event.type !== 'turn/end' || event.data.reason.kind !== 'completed' || start?.data.turn !== event.data.turn)
            return [];
        return [{ start: start.seq, end: event.seq, time: event.time, firstNode, lastNode }];
    });
}
function originalPosition(session, seq, edge) {
    let event = session.eventAt(seq);
    while (event && typeof event.surfaceOp === 'object') {
        seq = event.surfaceOp[edge];
        event = session.eventAt(seq);
    }
    return seq;
}
function recoveredTurns(session, events, checkpoint, row) {
    // The inclusive range uses surface positions, which can contain replacements
    // with newer seqs. Compare their original positions with each turn's nodes.
    const { start, end } = checkpoint.data.shadowedRange;
    const from = originalPosition(session, start, 'startSeq');
    const through = originalPosition(session, end, 'endSeq');
    return turnBoundary(events).filter(({ time }) => time <= row.lastActivity).slice(-row.turns)
        .filter(({ firstNode, lastNode }) => firstNode !== undefined && lastNode !== undefined && from <= firstNode && lastNode <= through).length;
}
function freeze(agent, pendingTurns) {
    const { session } = agent;
    const completed = turnBoundary(session.snapshotEvents());
    const keepFrom = completed.at(-retainedTurns)?.start;
    if (keepFrom === undefined || pendingTurns <= retainedTurns)
        return;
    const nodes = [...session.surface.nodes];
    const position = nodes[0] !== undefined && session.eventAt(nodes[0])?.type === 'system/message' ? 1 : 0;
    const through = nodes.findIndex((seq, index) => {
        if (index < position)
            return false;
        // A replacement can be newer than the tail but still occupy an old slot.
        return originalPosition(session, seq, 'endSeq') >= keepFrom;
    });
    if (through <= position)
        return;
    const seqs = nodes.slice(position, through);
    const firstNew = seqs.find(seq => {
        const event = session.eventAt(seq);
        return event?.surfaceOp === 'append' && (event.type === 'user/message' || event.type === 'assistant/message');
    });
    if (firstNew === undefined)
        return;
    const turns = Math.min(pendingTurns - retainedTurns, completed.filter(({ end }) => firstNew < end && end < keepFrom).length);
    if (turns)
        return { ...freezeCompactionPrefix(session, position, seqs), turns };
}
function landedSummary(session, material, events = session.snapshotEvents()) {
    const { compactionId, span, contentDigest } = material;
    if (!compactionId)
        return;
    const index = events.findIndex(event => event.type === 'compaction/summary' && event.data.compactionId === compactionId);
    const event = events[index], replacement = events[index + 1];
    if (event?.type === 'compaction/summary' && replacement?.type === 'user/message' &&
        checkpointSummary(session, replacement)?.seq === event.seq &&
        event.data.shadowedSeqs.length === span.seqs.length && event.data.shadowedSeqs.every((seq, i) => seq === span.seqs[i]) &&
        digest(companionSummaryText(event.data.summary)) === contentDigest)
        return event;
}
// DSH appends the replacement immediately after its summary. A successful close
// from another transaction cannot authorize either event.
function committedSummary(events, matches) {
    const closed = new Set();
    for (let i = events.length - 1; i >= 0; i--) {
        const event = events[i];
        if (event.type === 'compaction/end' && event.data.error === undefined) {
            closed.add(event.data.compactionId);
        }
        else if (event.type === 'compaction/summary' && closed.has(event.data.compactionId) && matches(event)) {
            const next = events[i + 1];
            if (next?.type === 'user/message' && typeof next.surfaceOp === 'object' && next.surfaceOp.op === 'replace' &&
                next.data.source.kind === 'compact-checkpoint' && next.data.source.compactionId === event.data.compactionId &&
                next.sourceEventSeqs?.includes(event.seq))
                return event;
        }
    }
}
/** dsh-chatbot's turn/idle/minimum-interval policy over DSH's existing
 * compaction maintenance transaction. Original events remain in the native log. */
export function installMemoryBatch(ctx, host) {
    const store = host.workspace.runtime.store;
    const native = ctx;
    const running = new Map();
    const generations = new Map();
    function reportStorageFault(message, error) {
        host.native.memory?.unavailable(error);
        ctx.logger('chatpet-memory').warn(message, error);
    }
    const requests = host.native.registerReviewCompaction((id, day) => {
        const session = ctx.agents.get(id)?.session;
        if (!session || !host.native.memoryFor(id))
            return;
        const request = { version: 1, sessionId: id, requestedAt: new Date().toISOString(), afterSeq: session.seq - 1, ...(day === undefined ? {} : { day }) };
        try {
            store.put(reviewRequestKind, id, request);
        }
        catch (error) {
            reportStorageFault('Could not save review compaction request', error);
        }
    });
    const deleteRequest = (request) => store.deleteIf(reviewRequestKind, request.sessionId, request);
    function clearSatisfiedRequests() {
        const requests = store.all(reviewRequestKind);
        if (!requests.length)
            return;
        const binding = host.workspace.homeScope();
        if (!binding)
            return;
        const homeId = host.workspace.readCompanionHome(binding)?.sessionId;
        const workspace = native.get('workspaceRegistry')?.get(binding.workspaceId);
        for (const request of requests) {
            if (running.has(request.sessionId))
                continue;
            const id = request.sessionId, scope = host.native.nativeScopeFor(id);
            const inScope = scope && !scope.guest && scope.workspaceId === binding.workspaceId
                && scope.path === binding.path && scope.storageId === binding.storageId;
            const session = ctx.agents.get(id)?.session ?? ctx.sessions?.get(id);
            if (homeId && homeId !== id) {
                // The previous home can lose its NativeScope as soon as the pointer moves.
                const row = !session && store.get('memory-batch', id);
                const sameWorkspace = workspace?.path === binding.path && workspace.sessionIds.includes(id)
                    && (session ? session.header.cwd === binding.path : row && row.workspaceId === binding.workspaceId && row.path === binding.path);
                if (inScope || sameWorkspace) {
                    store.transaction(() => deleteRequest(request));
                    continue;
                }
            }
            if (!inScope || !session)
                continue;
            const events = session.snapshotEvents();
            if (request.afterSeq >= events.length) {
                // A restart may recover a shorter native log than the one seen at turn end.
                store.put(reviewRequestKind, id, { ...request, afterSeq: events.length - 1 });
            }
            else if (committedSummary(events, event => event.seq > request.afterSeq)) {
                store.transaction(() => deleteRequest(request));
            }
        }
    }
    function reconcileReviewRequests() {
        try {
            clearSatisfiedRequests();
            return true;
        }
        catch (error) {
            reportStorageFault('Could not reconcile review compaction requests', error);
            return false;
        }
    }
    reconcileReviewRequests();
    for (const material of store.all('companion-compaction-material')) {
        if (material.state !== 'ready' && material.state !== 'pending')
            continue;
        const binding = host.workspace.homeScope();
        if (binding && binding.path === material.binding.path && binding.workspaceId === material.binding.workspaceId &&
            binding.storageId === material.binding.storageId) {
            generations.set(material.sessionId, { id: material.id, binding });
        }
    }
    const matches = (row) => {
        const status = host.workspace.status();
        return !!host.native.nativeScopeFor(row.sessionId) && status.state === 'ready' && status.target?.id === row.workspaceId && status.target.path === row.path;
    };
    const registry = () => ctx.get('agentPresets');
    const engineFor = (agent) => registry()?.serviceFor?.(agent, 'compaction');
    const presetFor = (agent) => registry()?.composedPreset?.(agent.ctx);
    const materialFor = (sessionId) => store.get('companion-compaction-material', sessionId);
    function saveMaterial(material) {
        store.put('companion-compaction-material', material.sessionId, material);
        if (material.state !== 'ready' && material.state !== 'pending')
            generations.delete(material.sessionId);
    }
    function qualify(agent, material) {
        const scope = host.native.nativeScopeFor(agent.id);
        const binding = host.workspace.homeScope();
        const previous = generations.get(agent.id);
        if (presetFor(agent) !== companionPresets.face.id || !scope || scope.guest || !binding ||
            binding.path !== material.binding.path || binding.workspaceId !== material.binding.workspaceId ||
            binding.storageId !== material.binding.storageId ||
            previous?.id === material.id && !sameHomeBinding(binding, previous.binding) ||
            material.template !== COMPANION_TEMPLATE || material.contentDigest !== digest(companionSummaryText(material.summary)))
            return;
        generations.set(agent.id, { id: material.id, binding });
        return binding;
    }
    function retryLanding(material) {
        const { compactionId: _attempt, ...ready } = material;
        saveMaterial(ready);
        return ready;
    }
    const ports = host.native.companionPorts;
    const readMaterial = ports.register('readyCompactionMaterial', agent => {
        let material = materialFor(agent.id);
        if (material?.state !== 'ready')
            return;
        if (landedSummary(agent.session, material))
            return;
        if (!material.memoryId || !qualify(agent, material) || !host.native.memoryFor(agent.id)) {
            saveMaterial({ ...material, state: 'discarded' });
            return;
        }
        if (material.compactionId)
            material = retryLanding(material);
        return material;
    });
    const reportLanding = ports.register('reportCompactionLanding', (agent, id, compactionId) => {
        const material = materialFor(agent.id);
        if (material?.id !== id || material.state !== 'ready')
            return;
        if (compactionId)
            saveMaterial({ ...material, compactionId });
        else if (!landedSummary(agent.session, material)) {
            saveMaterial({ ...material, state: 'discarded' });
        }
    });
    async function settleMaterial(agent, material) {
        const event = landedSummary(agent.session, material);
        if (!event || !material.memoryId)
            return;
        // A Core receipt alone cannot commit a log append. Finish both Core writes
        // together once the host has made the replacement durable.
        if (!await ctx.sessions.flush(agent.session))
            throw Error('伙伴压缩替换日志未刷盘');
        if (materialFor(agent.id)?.id !== material.id || !matches({ sessionId: agent.id, ...material.binding }) ||
            host.workspace.homeScope()?.storageId !== material.binding.storageId)
            return;
        store.transaction(() => {
            const row = store.require('memory-batch', agent.id);
            store.put('native-summary-memory', digest([agent.id, event.seq]), material.memoryId);
            store.put('memory-batch', agent.id, { ...row, turns: Math.max(0, row.turns - material.turns),
                lastSummary: { seq: event.seq, state: 'joined', reason: null, at: Date.now() }, failures: 0, retryAt: 0 });
            saveMaterial({ ...material, state: 'landed' });
        });
    }
    function withholdMaterial(material) {
        store.transaction(() => {
            const row = store.require('memory-batch', material.sessionId);
            store.put('memory-batch', material.sessionId, { ...row, turns: Math.max(0, row.turns - material.turns), failures: 0, retryAt: 0 });
            saveMaterial({ ...material, state: 'withheld' });
        });
    }
    async function runMaterial(row, agent, engine, signal) {
        let material = materialFor(agent.id);
        if (material?.state === 'ready' && landedSummary(agent.session, material)) {
            await settleMaterial(agent, material);
            return true;
        }
        const memory = host.native.memoryFor(agent.id);
        const binding = host.workspace.homeScope();
        if (!memory || !binding || !engine?.prepareMaterial)
            return false;
        const current = () => !signal.aborted && matches(row) && host.native.memoryFor(agent.id) === memory &&
            sameHomeBinding(host.workspace.homeScope(), binding) && presetFor(agent) === companionPresets.face.id;
        if (material?.state === 'ready' || material?.state === 'pending') {
            if (!qualify(agent, material)) {
                saveMaterial({ ...material, state: 'discarded' });
                return false;
            }
            if (material.state === 'ready') {
                if (material.compactionId)
                    retryLanding(material);
                return false;
            }
        }
        else {
            const frozen = await agent.runMaintenance(async (maintenance) => {
                maintenance.throwIfAborted();
                return freeze(agent, row.turns);
            });
            if (!frozen || !current())
                return false;
            const memoryBinding = await memory.prepare(agent.id, binding);
            if (!current())
                return false;
            const prepared = await engine.prepareMaterial(agent, frozen, signal);
            memory.assertBinding(memoryBinding);
            if (!current())
                return false;
            const { workspaceId, path, storageId } = binding;
            material = { ...prepared, sessionId: agent.id, id: randomUUID(), state: 'pending', span: frozen.span, turns: frozen.turns,
                binding: { workspaceId, path, storageId }, template: COMPANION_TEMPLATE, contentDigest: digest(companionSummaryText(prepared.summary)) };
            generations.set(agent.id, { id: material.id, binding });
            saveMaterial(material);
        }
        if (!material.sources.length) {
            withholdMaterial(material);
            return true;
        }
        const memoryBinding = await memory.prepare(agent.id, binding);
        if (!current())
            return false;
        try {
            const saved = await memory.connection.call('summary', { session_id: agent.id,
                material_id: material.id, content: companionSummaryText(material.summary), sources: material.sources,
                template: material.template }, binding.storageId);
            if (!current())
                return false;
            memory.assertBinding(memoryBinding);
            if (!saved.id)
                throw Error('Memory 未返回伙伴压缩材料的条目 ID');
            saveMaterial({ ...material, memoryId: saved.id, state: 'ready' });
        }
        catch (error) {
            if (error?.status !== 409 || !current())
                throw error;
            withholdMaterial(material);
        }
        return true;
    }
    ctx.on('session/event', (session, event) => {
        if (!host.native.memoryFor(session.id) || event.type !== 'turn/end' || event.data.reason.kind !== 'completed')
            return;
        const bound = host.workspace.sessionStatus(session, native.get('workspaceRegistry'));
        const scope = host.native.nativeScopeFor(session.id);
        if (!scope || (!scope.guest && (bound?.state !== 'ready' || !bound.target)))
            return;
        const agent = ctx.agents.get(session.id);
        if (!agent || !engineFor(agent))
            return;
        const old = store.get('memory-batch', session.id);
        store.put('memory-batch', session.id, { sessionId: session.id, workspaceId: scope.workspaceId, path: scope.path,
            turns: (old?.turns ?? 0) + 1, lastActivity: event.time, lastAttempt: old?.lastAttempt ?? 0, retryAt: old?.retryAt ?? 0, failures: old?.failures ?? 0, ...(old?.summary ? { summary: old.summary } : {}), ...(old?.lastSummary ? { lastSummary: old.lastSummary } : {}) });
    }, { global: true });
    async function run(row, agent, compaction, recovered, events, request, signal) {
        const memory = host.native.memoryFor(row.sessionId);
        if (!memory)
            throw Error('Memory service is unavailable');
        const binding = await memory.prepare(row.sessionId);
        if (!matches(row) || signal.aborted)
            return false;
        memory.assertBinding(binding);
        const preset = presetFor(agent);
        const companion = preset === companionPresets.face.id || preset === companionPresets.life.id;
        let checkpointEvent = recovered;
        const legacySources = () => companion ? [] : store.get('native-session-sources', row.sessionId) ?? [];
        let pending;
        let empty = false;
        if (recovered) {
            pending = row.summary ?? { seq: recovered.seq, content: companionSummaryText(recovered.data.summary),
                sources: legacySources(), turns: companion ? recoveredTurns(agent.session, events, recovered, row) : row.turns };
        }
        const reviewDay = !recovered && preset === companionPresets.life.id ? request?.day : undefined;
        if (!pending && compaction) {
            if (reviewDay) {
                if (!compaction.useReplacement)
                    throw Error('生活回顾整理缺少伙伴压缩引擎');
                compaction.useReplacement(agent.session, `${reviewDay} 的回顾已经做完，之前的生活经过不再留在这里，那天的事和感受已经写进日记，想回看时可以用翻看工具找。`);
            }
            let result;
            try {
                result = await compaction.compactNow(agent, signal);
            }
            catch (error) {
                if (!reviewDay || !(error instanceof Error) || error.name !== 'ManualCompactionError' ||
                    !(error.cause instanceof Error) || !error.cause.message.startsWith('summary is not smaller than the shadowed content'))
                    throw error;
                result = null;
            }
            finally {
                if (reviewDay)
                    compaction.useReplacement?.(agent.session);
            }
            if (!matches(row) || signal.aborted)
                return false;
            memory.assertBinding(binding);
            empty = result === null;
            if (result) {
                const event = agent.session.snapshotEvents().find(event => event.seq === result.summarySeq);
                if (event?.type === 'compaction/summary')
                    checkpointEvent = event;
                pending = { seq: result.summarySeq,
                    content: companionSummaryText(result.summary),
                    sources: legacySources(), turns: row.turns };
                if (!reviewDay) {
                    const latest = store.require('memory-batch', row.sessionId);
                    store.put('memory-batch', row.sessionId, { ...latest, summary: pending });
                }
            }
        }
        const consumedTurns = pending?.turns ?? row.turns;
        let lastSummary, summaryMemory;
        if (reviewDay) {
            lastSummary = { seq: pending?.seq ?? request.afterSeq, state: 'withheld', reason: 'review_reset', at: Date.now() };
        }
        else if (pending) {
            const checkpoint = pending.seq;
            let withheld = null;
            memory.assertBinding(binding);
            const bank = binding.storageId;
            const sources = companion
                ? checkpointEvent && readCompactionSources(store, agent.session, checkpointEvent, bank)
                : pending.sources.map(id => ({ id, revision: '1' }));
            const tracked = sources && (companion || sources.every(({ id }) => store.get('memory-source-work', id)?.workspaceId === bank));
            // A native checkpoint can still contain original text from a Memory-off
            // period. Keep it in DSH, but do not silently backfill it into the Bank.
            if (!tracked) {
                pending = undefined;
                withheld = companion ? 'checkpoint_sources_unproven' : 'memory_off_sources_not_observed';
            }
            if (pending && !companion)
                await memory.capture(pending.sources, binding);
            // Withhold a checkpoint containing withdrawn material without rejecting
            // the native chat or retrying the same unusable summary indefinitely.
            if (!matches(row) || signal.aborted)
                return false;
            const decision = pending && sources?.length ? await memory.connection.validate({ sources, memories: [] }, bank) : 'ineligible';
            memory.assertBinding(binding);
            if (!matches(row) || signal.aborted)
                return false;
            if (decision === 'unknown')
                throw Error('Memory summary source status unavailable');
            if (decision === 'ineligible' && pending) {
                pending = undefined;
                withheld = sources?.length ? 'source_withdrawn_or_corrected' : 'no_observed_sources';
            }
            const event = checkpointEvent;
            const template = pending && event?.type === 'compaction/summary' && companionSummaryText(event.data.summary) === pending.content
                ? readCompanionTemplate(store, row.sessionId, event.data.compactionId, pending.content) : undefined;
            let saved;
            if (pending && sources?.length)
                try {
                    saved = await memory.connection.call('summary', { session_id: row.sessionId, summary_seq: pending.seq,
                        content: pending.content, sources, ...(template ? { template } : {}) }, bank);
                }
                catch (error) {
                    if (!companion || error?.status !== 409)
                        throw error;
                    withheld = 'source_withdrawn_or_corrected';
                }
            memory.assertBinding(binding);
            if (!matches(row) || signal.aborted)
                return false;
            if (saved?.id && pending)
                summaryMemory = { seq: pending.seq, id: saved.id };
            lastSummary = { seq: checkpoint, state: saved?.id ? 'joined' : 'withheld', reason: saved?.id ? null : withheld ?? 'no_observed_sources', at: Date.now() };
        }
        memory.assertBinding(binding);
        const satisfied = request && (empty || committedSummary(agent.session.snapshotEvents(), event => event.seq > request.afterSeq));
        store.transaction(() => {
            const latest = store.require('memory-batch', row.sessionId);
            // Maintenance serializes waking input; preserve any newly completed turns.
            const { summary: _summary, error: _error, ...clean } = latest;
            if (summaryMemory)
                store.put('native-summary-memory', digest([row.sessionId, summaryMemory.seq]), summaryMemory.id);
            store.put('memory-batch', row.sessionId, { ...clean, ...(lastSummary && { lastSummary }),
                turns: Math.max(0, latest.turns - consumedTurns), failures: 0, retryAt: 0 });
            if (satisfied)
                deleteRequest(request);
        });
        return true;
    }
    const interval = setInterval(() => {
        if (!reconcileReviewRequests())
            return;
        for (const row of store.all('memory-batch')) {
            if (!row.turns || !matches(row) || running.has(row.sessionId))
                continue;
            const agent = ctx.agents.get(row.sessionId);
            if (!agent || agent.status !== 'idle')
                continue;
            const compaction = engineFor(agent);
            const preset = presetFor(agent);
            const face = preset === companionPresets.face.id;
            const companion = face || preset === companionPresets.life.id;
            const material = face ? materialFor(row.sessionId) : undefined;
            const configured = host.workspace.companionConfiguration(), now = Date.now();
            const request = store.get(reviewRequestKind, row.sessionId);
            const review = request && host.native.companionPorts.get('isRunningLifeHome')?.(row.sessionId);
            const dueTurns = configured.memorySummaryTurns != null && row.turns >= configured.memorySummaryTurns;
            const dueIdle = configured.memorySummaryIdleMinutes != null && now - row.lastActivity >= configured.memorySummaryIdleMinutes * 60_000;
            const due = (review || dueTurns || dueIdle || material?.state === 'pending') && !(row.retryAt && now < row.retryAt) &&
                !(row.lastAttempt && now - row.lastAttempt < Math.max(1000, (configured.memorySummaryMinimumMinutes ?? 0) * 60_000));
            const events = agent.session.snapshotEvents();
            const settle = material?.state === 'ready' && landedSummary(agent.session, material, events);
            if (material?.state === 'ready' && !settle) {
                if (!qualify(agent, material))
                    saveMaterial({ ...material, state: 'discarded' });
                continue;
            }
            if (!settle && !host.native.memoryFor(row.sessionId))
                continue;
            if ((!due && compaction && !settle) || (settle && row.retryAt && now < row.retryAt))
                continue;
            const recovered = committedSummary(events, event => row.summary
                ? event.seq === row.summary.seq && companionSummaryText(event.data.summary) === row.summary.content
                : (companion || event.time >= row.lastActivity) && event.seq > (row.lastSummary?.seq ?? -1));
            if (!compaction && !recovered) {
                const { summary: _invalid, ...rest } = row;
                try {
                    store.transaction(() => {
                        store.put('memory-batch', row.sessionId, { ...rest, turns: 0, failures: 0, retryAt: 0, error: 'no_compaction_service' });
                        if (request)
                            deleteRequest(request);
                    });
                }
                catch (error) {
                    reportStorageFault('Could not settle batch without a compaction service', error);
                    return;
                }
                continue;
            }
            if (!due && !settle)
                continue;
            const useMaterial = face && (settle || material?.state === 'pending' || !recovered);
            if (useMaterial && !settle && material?.state !== 'pending' && row.turns <= retainedTurns)
                continue;
            const abort = new AbortController();
            store.put('memory-batch', row.sessionId, { ...row, lastAttempt: now });
            const job = useMaterial ? runMaterial(row, agent, compaction, abort.signal) : run(row, agent, compaction, recovered, events, request, abort.signal);
            const done = job.catch(error => {
                const latest = store.get('memory-batch', row.sessionId);
                if (latest && matches(row)) {
                    const messages = [];
                    for (let e = error; e instanceof Error; e = e.cause)
                        messages.push(e.message);
                    const failures = (latest.failures ?? 0) + 1;
                    // dsh-chatbot native-chat.ts: failed work backs off, retaining originals.
                    const delay = [60_000, 300_000, 900_000, 3_600_000][Math.min(failures - 1, 3)];
                    store.put('memory-batch', row.sessionId, { ...latest, failures, retryAt: Date.now() + delay, error: messages.join(': ') || 'Summary failed' });
                }
                ctx.logger('chatpet-memory').warn('Batch summary pending; original conversation retained', error);
            }).finally(() => running.delete(row.sessionId));
            running.set(row.sessionId, { abort, done });
        }
    }, 1000);
    interval.unref();
    const stop = async () => {
        clearInterval(interval);
        const revoke = [requests.revoke(), readMaterial.revoke(), reportLanding.revoke()];
        for (const job of running.values())
            job.abort.abort();
        await Promise.all([...running.values()].map(job => job.done).concat(revoke));
    };
    ctx.effect(() => stop);
    return stop;
}
//# sourceMappingURL=batch.js.map