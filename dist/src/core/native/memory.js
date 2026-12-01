import { formatLocalTime } from '#dsh-world/timeContext';
import { dayMs, relativeTime } from './recall.js';
import { MemoryConnection } from '../../memory/client.js';
import { canonical, check, digest, reject } from '../storage.js';
import { finalReply } from '../upstream/messages.js';
import { sameHomeBinding } from '../home-binding.js';
import { preferences } from '../preferences.js';
import { appointmentSettled, appointmentTime, recordAppointment } from '../../memory/appointment-reminders.js';
import { recordDiaryDates } from '../../memory/records/journal.js';
import { replayWithdrawalLog, takeWithdrawalMessages } from '../../memory/withdrawal-log.js';
import { browseMemory, memoryNotFound, searchArchiveDialogue, unavailableBrowse } from '../../memory/browse.js';
export function formatOpening(projection, ownerAt, now, zone, name, missed = []) {
    const { people, notes, dialogue } = projection ?? { people: [], notes: [], dialogue: [] };
    const time = (at) => formatLocalTime(new Date(at), zone).slice(0, 16).replace('T', ' ');
    const lines = ['【开场】'];
    if (ownerAt !== undefined && now - ownerAt > dayMs)
        lines.push(`上次和主人说话是${relativeTime(ownerAt, now, zone)}。`);
    if (people.length)
        lines.push('人物：', ...people.map(row => `- ${row.name}：${row.directory}`));
    if (missed.length)
        lines.push('错过的约定：', ...missed.map(row => `- ${row.text}（约在 ${appointmentTime(row.when, zone)}）`));
    if (notes.length)
        lines.push('我最近记下的：', ...notes.map(row => `- ${time(row.at)} ${row.text}`));
    if (dialogue.length)
        lines.push(`最近的对话（${time(dialogue[0].at)} 到 ${time(dialogue.at(-1).at)}，更早的不在这里）：`, ...dialogue.map(row => `${time(row.at)} ${row.role === 'user' ? '主人' : name}（${row.occasion}）：${row.text}`));
    lines.push('这里没有的，用回想和翻看工具去更早的记忆里找；没找到不代表没发生过。');
    const rows = [...people, ...missed, ...notes, ...dialogue];
    const unique = (key) => [...new Map(rows.flatMap(row => row.dependencies[key])
            .map(dep => [JSON.stringify([dep.id, dep.revision]), dep])).values()];
    return { text: lines.join('\n'), dependencies: { sources: unique('sources'), memories: unique('memories') } };
}
/** Core-owned durable acknowledgement/source join. Provider owns all decisions. */
export class NativeMemory {
    runtime;
    connection;
    contextBySession = new Map();
    deferredStatements = new Set();
    closed = false;
    lastError;
    clear(sessionId) { this.contextBySession.delete(sessionId); }
    unavailable(error) { this.lastError = error instanceof Error ? error.message : String(error); }
    constructor(runtime, config) {
        this.runtime = runtime;
        this.connection = new MemoryConnection(config, (scope, assertConnection) => {
            const home = this.runtime.files?.homeScope();
            return replayWithdrawalLog(this.runtime.store, this.connection, scope, () => {
                assertConnection();
                check(home && scope.bankId === home.storageId && sameHomeBinding(home, this.runtime.files?.homeScope()), 'Memory workspace changed');
            });
        });
    }
    takeWithdrawalMessages(bankId) {
        return this.connection.eligibilityEpoch(bankId) ? takeWithdrawalMessages(this.runtime.store, bankId) : [];
    }
    context(sessionId) {
        const saved = this.contextBySession.get(sessionId);
        if (!saved)
            return '';
        try {
            this.assertBinding(saved.binding);
            return this.connection.eligibilityEpoch(saved.binding.storageId) === saved.epoch ? saved.text : '';
        }
        catch {
            return '';
        }
    }
    binding(expected) {
        const status = this.runtime.files?.status(), workspace = status?.state === 'ready' ? status.target : undefined;
        check(workspace, 'Memory requires the bound native workspace');
        const storageId = this.runtime.files.storageId();
        check(!expected || expected.workspaceId === workspace.id && expected.path === workspace.path && expected.storageId === storageId, 'Memory workspace changed');
        const binding = Object.freeze({ workspaceId: workspace.id, path: workspace.path, storageId, preferencesRevision: preferences(this.runtime).revision });
        this.assertBinding(binding);
        return binding;
    }
    assertBinding(binding) {
        this.assertWorkspaceBinding(binding);
        if (preferences(this.runtime).revision !== binding.preferencesRevision)
            reject('STALE_BINDING', 'Memory Bank changed during the operation');
    }
    assertWorkspaceBinding(binding) {
        if (this.closed)
            reject('STALE_BINDING', 'Memory has closed');
        const files = this.runtime.files, status = files?.status();
        if (!binding || status?.state !== 'ready' || status.target?.id !== binding.workspaceId
            || status.target.path !== binding.path || files?.storageId() !== binding.storageId)
            reject('STALE_BINDING', 'Memory Bank changed during the operation');
    }
    connect(workspace, binding) {
        this.assertBinding(binding);
        const owner = this.runtime.store.meta('memory-configured-directory-owner');
        if (!owner)
            this.runtime.store.setMeta('memory-configured-directory-owner', { id: binding.storageId, path: workspace.path });
        // The explicit directory can be a legacy Bank below the original workspace.
        // Binding an ancestor of that workspace must never select the descendant's Bank.
        return this.connection.start({ companionId: this.runtime.config.companionId, scopeId: this.runtime.config.scopeId, bankId: binding.storageId }, workspace.path, !owner || owner.id === binding.storageId);
    }
    async ownerBank(workspaceId) {
        const files = this.runtime.files;
        const bound = files?.status();
        if (!files || bound?.state !== 'ready' || bound.target?.id !== workspaceId)
            reject('STALE_BINDING', 'Open the archive in the current workspace');
        const binding = this.binding(), bankId = binding.storageId;
        const settings = files.companionSettings();
        await this.connect(bound.target, binding);
        this.assertBinding(binding);
        return { bankId, settings, binding };
    }
    async openRecordBank(expected, assertHome) {
        const binding = this.binding(expected), connection = this.connection;
        assertHome();
        await this.connect({ id: binding.workspaceId, path: binding.path }, binding);
        const checkBank = () => { assertHome(); this.assertWorkspaceBinding(binding); };
        checkBank();
        return async (operation, args = {}, validate) => {
            checkBank();
            validate?.();
            const result = await connection.call(operation, args, binding.storageId);
            checkBank();
            return result;
        };
    }
    /** Owner archive reads use the same Bank and eligibility rules as chat.
     * Browsing has no chat session and does not record conversation dependencies. */
    async findForOwner(workspaceId, query) {
        const { bankId, settings, binding } = await this.ownerBank(workspaceId);
        const limit = settings.memoryRecallCount;
        const { records } = await this.connection.call('recall', { query, limit }, bankId);
        this.assertBinding(binding);
        const dependencies = { sources: records.flatMap(row => row.dependencies.sources),
            memories: records.flatMap(row => row.dependencies.memories) };
        if (records.length && await this.connection.validate(dependencies, bankId) !== 'eligible')
            reject('INELIGIBLE', 'Archive results changed during retrieval');
        this.assertBinding(binding);
        return { items: records.map(({ memory }) => ({
                id: memory.id, excerpt: memory.content.slice(0, settings.memoryRecallBlockChars),
            })), limit };
    }
    async readForOwner(workspaceId, memoryId) {
        const { bankId, binding } = await this.ownerBank(workspaceId);
        const row = await this.connection.call('read', { memory_id: memoryId }, bankId);
        this.assertBinding(binding);
        if (await this.connection.validate(row.dependencies, bankId) !== 'eligible')
            reject('INELIGIBLE', 'This archive record is no longer available');
        this.assertBinding(binding);
        return { id: row.memory.id, content: row.memory.content, dialogue: (row.conversation ?? []).map(({ role, text }) => ({
                role: role === 'user_statement' ? 'user' : role === 'agent_inference' ? 'assistant' : 'source', text,
            })), ...(row.evidence_quotes?.length ? { evidenceQuotes: row.evidence_quotes.map(({ speaker, text }) => ({ speaker, text })) } : {}) };
    }
    async browse(input, expected, sessions, diaries) {
        const binding = this.binding(expected), bank = binding.storageId, connection = this.connection;
        try {
            await this.connect({ id: binding.workspaceId, path: binding.path }, binding);
        }
        catch {
            this.assertBinding(binding);
            return unavailableBrowse;
        }
        this.assertBinding(binding);
        if (!connection.eligibilityEpoch(bank))
            return unavailableBrowse;
        const result = await browseMemory(this.runtime, bank, input, Intl.DateTimeFormat().resolvedOptions().timeZone, {
            sessions,
            capture: ids => this.capture(ids, binding),
            async validate(items) { return connection.validateEach(items, bank); },
            episodes: () => connection.call('written_episodes', {}, bank),
            diaryDates: diaries && (() => recordDiaryDates(diaries())),
            diary: diaries && (async (day) => {
                const entry = await diaries().read({ record: 'diary', key: day });
                return entry?.textError ?? entry?.text ?? undefined;
            }),
        });
        this.assertBinding(binding);
        return result;
    }
    async dialogueForDay(workspaceId, sessionIds, input) {
        const { bankId, binding } = await this.ownerBank(workspaceId);
        if (!this.connection.eligibilityEpoch(bankId))
            return { items: [], nextOffset: undefined, coverage: 'partial' };
        const page = await searchArchiveDialogue(this.runtime, bankId, sessionIds, input, async (ids) => {
            this.assertBinding(binding);
            const decision = await this.connection.validate({ sources: ids.map(id => ({ id, revision: '1' })), memories: [] }, bankId);
            this.assertBinding(binding);
            return decision;
        }, ids => this.capture(ids, binding));
        this.assertBinding(binding);
        return page;
    }
    async materialize(sources, binding) {
        this.assertBinding(binding);
        const missing = sources.filter(source => !this.runtime.store.get('source', source.id));
        const excerpts = await this.connection.call('materialize', { sources: missing }, binding.storageId);
        this.assertBinding(binding);
        for (const excerpt of excerpts) {
            const existing = this.runtime.store.get('source', excerpt.sourceId);
            check(!existing || existing.text === excerpt.text, 'Provider source identity changed content');
            // This is validated provider-owned source text, not an independently authored
            // source/version. Its full evidence ancestry stays with the Memory port.
            if (!existing)
                this.runtime.store.put('source', excerpt.sourceId, { sourceId: excerpt.sourceId,
                    text: excerpt.text, actorId: excerpt.actorId, recordedAt: new Date().toISOString(),
                    origin: 'external_content', rootSourceIds: [] });
            this.runtime.store.put('memory-provider-source', excerpt.sourceId, { revision: excerpt.revision });
            this.runtime.store.put('memory-ack', excerpt.sourceId, { sourceId: excerpt.sourceId, observationId: excerpt.observationId });
        }
    }
    async contextFor(query, binding, includeRecent = false, excludeSources = [], excludeMemories = []) {
        this.assertBinding(binding);
        const identity = this.runtime.identity();
        const user = this.runtime.store.get('profile', 'current')?.text ?? '';
        const allowance = this.runtime.conversation.maxContextChars - identity.displayName.length - identity.character.length - user.length;
        check(allowance > 0, 'No Memory context allowance remains');
        const context = await this.connection.call('context', {
            query, max_chars: allowance, limit: this.runtime.files.companionSettings().memoryRecallCount, include_recent: includeRecent,
            exclude_sources: excludeSources, exclude_memories: excludeMemories, block_chars: this.runtime.files.companionSettings().memoryRecallBlockChars,
        }, binding.storageId);
        this.assertBinding(binding);
        // The original provider packs its own candidates. This is only the Core's
        // exact JavaScript character boundary, not another selection/budget engine.
        check(context.text.length <= allowance, 'Provider Memory context exceeds the configured character allowance');
        return context;
    }
    async capture(sourceIds, binding) {
        this.assertBinding(binding);
        const bankId = binding.storageId;
        for (const sourceId of sourceIds) {
            const provider = this.runtime.store.get('memory-provider-source', sourceId);
            if (provider) {
                await this.connection.validate({ sources: [{ id: sourceId, revision: provider.revision }], memories: [] }, bankId);
                this.assertBinding(binding);
                continue;
            }
            if (this.runtime.store.get('memory-ack', sourceId)) {
                // A durable acknowledgement already joins this exact immutable source.
                // Revalidate it through the provider; replaying observe here would
                // re-run consolidation and mutate a just-recalled episode's version.
                await this.connection.validate({ sources: [{ id: sourceId, revision: '1' }], memories: [] }, bankId);
                this.assertBinding(binding);
                continue;
            }
            const work = this.runtime.store.get('memory-source-work', sourceId);
            if (!work || work.workspaceId !== bankId) {
                // Enabling Memory must not silently backfill pre-install personal logs.
                // Original native records remain in DSH; records without observed-source work are not silently backfilled.
                continue;
            }
            const source = this.runtime.store.require('source', sourceId);
            // The source itself is durable pending work until this ack is persisted.
            // Replays after either side restarts use the same provider source key.
            const ack = await this.connection.call('observe', {
                source_id: sourceId, revision: '1', content: source.text, actor_id: source.actorId,
                source_kind: work.sourceKind ?? (source.origin === 'owner_statement' ? 'user_statement' : source.origin === 'model_interpretation' ? 'agent_inference' : 'system'),
                attribution: work.attribution,
                ...(source.occasion ? { occasion: source.occasion, occurred_at: source.recordedAt }
                    : source.eventTime?.from ? { occurred_at: source.eventTime.from } : {}),
                conversation_context: work.sourceKind === 'user_statement' || source.origin === 'model_interpretation' || source.origin === 'owner_statement',
                roots: source.rootSourceIds.map(id => ({ id, revision: '1' })),
            }, bankId);
            this.assertBinding(binding);
            this.runtime.store.put('memory-ack', sourceId, { sourceId, observationId: ack.observationId });
            const pending = this.runtime.store.get('memory-source-work', sourceId);
            if (pending)
                this.runtime.store.put('memory-source-work', sourceId, { ...pending, state: 'acknowledged', observationId: ack.observationId });
        }
    }
    /** Only native turn admission may hold queued inputs across the first recall. */
    static deferStatements(memory, storageId, inputs) {
        const store = memory.runtime.store;
        const sourceIds = inputs.filter(id => {
            const work = store.get('memory-source-work', id);
            return work?.workspaceId === storageId && work.state === 'queued' && work.sourceKind === 'user_statement'
                && !store.get('memory-ack', id) && !!store.get('source', id)?.text.trim();
        });
        if (!sourceIds.length)
            return;
        const hold = { storageId, sourceIds: new Set(sourceIds) };
        memory.deferredStatements.add(hold);
        return { sourceIds, release: () => { memory.deferredStatements.delete(hold); } };
    }
    async prepare(sessionId, expected) {
        const binding = this.binding(expected), bankId = binding.storageId;
        await this.connect({ id: binding.workspaceId, path: binding.path }, binding);
        this.assertBinding(binding);
        this.runtime.store.put('memory-session', sessionId, { workspaceId: bankId, path: binding.path, archived: false });
        const holds = [...this.deferredStatements].filter(hold => hold.storageId === bankId);
        const pending = this.runtime.store.all('memory-source-work')
            .filter(work => work.workspaceId === bankId && work.state === 'queued' && !holds.some(hold => hold.sourceIds.has(work.sourceId)));
        await this.capture(pending.map(work => work.sourceId), binding);
        this.assertBinding(binding);
        this.lastError = undefined;
        return binding;
    }
    needsArchive(sessionId, workspaceId, path) {
        const record = this.runtime.store.get('memory-session', sessionId);
        const target = this.runtime.files?.status().target;
        return !!record && target?.id === workspaceId && target.path === path && record.workspaceId === this.runtime.files.storageId() && !record.archived;
    }
    async archive(sessionId, workspaceId, path, events) {
        const belongs = () => {
            const status = this.runtime.files?.status();
            return status?.state === 'ready' && status.target?.id === workspaceId && status.target.path === path;
        };
        if (!belongs() || !this.needsArchive(sessionId, workspaceId, path))
            return;
        const binding = this.binding(), bankId = binding.storageId;
        const sources = [];
        let turnStart = 0;
        for (const [index, event] of events.entries()) {
            if (event.type === 'turn/start')
                turnStart = index;
            let sourceId;
            if (event.type === 'user/message' && event.data.source.kind === 'user')
                sourceId = this.runtime.store.get('native-user-source', digest([sessionId, event.data.id]));
            else if (event.type === 'turn/end' && event.data.reason.kind === 'completed') {
                const candidate = 'result:native:' + digest([sessionId, event.data.turn]);
                if (this.runtime.store.get('source', candidate)?.text === finalReply(events.slice(turnStart, index + 1), event.data.turn))
                    sourceId = candidate;
            }
            if (sourceId && this.runtime.store.get('memory-source-work', sourceId)?.workspaceId === this.runtime.files.storageId())
                sources.push(sourceId);
        }
        await this.connect({ id: workspaceId, path }, binding);
        this.assertBinding(binding);
        await this.capture(sources, binding);
        this.assertBinding(binding);
        await this.connection.call('archive', { session_id: sessionId, sources }, bankId);
        this.assertBinding(binding);
        this.runtime.store.put('memory-session', sessionId, { workspaceId: bankId, path, archived: true });
    }
    async opening(binding) {
        this.assertBinding(binding);
        const { memoryOpeningNotes, memoryOpeningTurns } = this.runtime.files.companionSettings();
        const projection = await this.connection.call('opening', { notes: memoryOpeningNotes, turns: memoryOpeningTurns }, binding.storageId);
        this.assertBinding(binding);
        return projection;
    }
    async dueAppointments(binding, at = Date.now()) {
        this.assertBinding(binding);
        const rows = await this.connection.call('due_appointments', { before: new Date(at).toISOString() }, binding.storageId);
        this.assertBinding(binding);
        const timely = [], missed = [];
        for (const appointment of rows) {
            if (this.appointmentSettled(appointment))
                continue;
            (at - Date.parse(appointment.when) > dayMs ? missed : timely).push(appointment);
        }
        return { timely, missed };
    }
    appointmentSettled(appointment) {
        return appointmentSettled(this.runtime.store, appointment);
    }
    recordAppointment(appointment, state) {
        recordAppointment(this.runtime.store, appointment, state);
    }
    async recall(sessionId, query, includeRecent, binding) {
        this.assertBinding(binding);
        this.clear(sessionId);
        const epoch = this.connection.eligibilityEpoch(binding.storageId);
        this.connection.assertEligibility(binding.storageId);
        const projected = await this.contextFor(query, binding, includeRecent, includeRecent ? this.runtime.store.get('native-visible-sources', sessionId) ?? [] : [], includeRecent ? this.runtime.store.get('native-visible-memories', sessionId) ?? [] : []);
        const sources = projected.records.flatMap(record => record.dependencies.sources);
        await this.materialize(sources, binding);
        this.assertBinding(binding);
        check(epoch && this.connection.eligibilityEpoch(binding.storageId) === epoch, 'Memory recall changed before publication');
        const dependencies = { sources, memories: projected.records.flatMap(record => record.dependencies.memories) };
        this.contextBySession.set(sessionId, { text: projected.records.length ? projected.text : memoryNotFound, binding, epoch: epoch, dependencies });
        return sources.map(source => source.id);
    }
    async detail(memoryId, binding) {
        this.assertBinding(binding);
        const result = await this.connection.call('read', { memory_id: memoryId }, binding.storageId);
        this.assertBinding(binding);
        check(await this.connection.validate(result.dependencies, binding.storageId) === 'eligible', 'Memory detail is stale');
        this.assertBinding(binding);
        await this.materialize(result.dependencies.sources, binding);
        // The owning Bank returns and validates its actual versioned sources. Core
        // does not build another eligibility graph over those provider records.
        const sources = [...new Set(result.dependencies.sources.map(source => source.id))];
        await this.capture(sources, binding);
        this.assertBinding(binding);
        const { evidence_quotes: quotes, ...detail } = result;
        if (detail.memory.metadata?.pet_version !== undefined)
            detail.memory.version = detail.memory.metadata.pet_version;
        return { text: canonical(quotes?.length ? { ...detail,
                原话引文: quotes.map(({ ref, speaker, text }) => `#${ref} ${speaker}：「${text}」`) } : detail), sources };
    }
    async close() { this.closed = true; this.deferredStatements.clear(); this.contextBySession.clear(); await this.connection.close(); }
}
//# sourceMappingURL=memory.js.map