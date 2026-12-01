import { checkCompanionComposition, companionPresetIds, recordedPreset } from '../companion-presets.js';
import { nativeResult } from './result.js';
import { registerWorldContext, registerWorldPrompt, retireLegacyPrompt, retireDynamicContext } from './prompt.js';
import { dayMs, memoryHint, WorldRecall } from './recall.js';
import { formatOpening, NativeMemory } from './memory.js';
import { appointmentKey } from '../../memory/appointment-reminders.js';
import { coldRecordStart, migrateRecords } from '../../memory/records/migrate.js';
import { sameHomeBinding } from '../home-binding.js';
import { formatLocalTime } from '#dsh-world/timeContext';
import { closedDiaryMessage, diaryPermission, validDiaryDay } from '../../world/life/diary.js';
import { diaryRequestPrefix, RECORDS_MIGRATING, RECORDS_UNAVAILABLE, RECORDS_UNKNOWN } from '../../memory/records/store.js';
import { protectRecordExport } from '../../memory/records/companion-writing.js';
import { Rejection } from '../storage.js';
import { companionRecordTools, matchesNativeScope } from './conversation.js';
import { installCompanionFoundation } from '../companion-foundation.js';
import { withdrawCompactionCheckpoints } from '../companion-sources.js';
import { installSourceFileGuard } from '../life-review-files.js';
import { installUsageListener } from '../usage/listener.js';
import { readLedger } from '../usage/ledger.js';
import { prepareLifeHistory, applyLifeHistory } from './history-maintenance.js';
const faceQuietMs = 5 * 60_000;
export const name = 'chatpet-agent';
export const inject = ['petCore', 'petWorld', 'agents', 'systemPrompt', 'tools'];
/** DSH owns ordinary turn execution and permissions. Core supplies scoped services. */
export function apply(ctx, host = ctx.petCore, world = ctx.petWorld) {
    const native = ctx;
    const agents = new Map();
    const inputs = new Map();
    const turns = new Map();
    const lifePolicies = new Map();
    const continuations = new Map();
    const pending = new Set();
    const historyReady = new Map();
    const historyPrepared = new Map();
    let historyClosing = false;
    const recall = new WorldRecall();
    const missedOpenings = new Map();
    const stopOpeningReceipts = ctx.on('llm/stream', async function* (options, next) {
        const id = options.sessionId, pending = id && missedOpenings.get(id);
        if (id && pending && options.purpose !== 'compaction' && !options.signal?.aborted &&
            host.native.memoryFor(id) === pending.memory && sameHomeBinding(host.workspace.homeScope(), pending.binding) &&
            options.messages?.some(message => message.role === 'user' && message.id === pending.messageId)) {
            try {
                for (const appointment of pending.appointments)
                    pending.memory.recordAppointment(appointment, 'missed');
                missedOpenings.delete(id);
            }
            catch (error) {
                pending.memory.unavailable(error);
            }
        }
        yield* next();
    }, { global: true });
    const faceTurns = new Map();
    let lastFaceEnd;
    const faceBusy = host.native.companionPorts.register('faceBusyUntil', () => {
        const binding = host.workspace.homeScope();
        if (!binding)
            return;
        if ([...faceTurns.values()].some(active => sameHomeBinding(active.binding, binding)))
            return Infinity;
        if (lastFaceEnd && sameHomeBinding(lastFaceEnd.binding, binding) && lastFaceEnd.at + faceQuietMs > Date.now())
            return lastFaceEnd.at + faceQuietMs;
    });
    const agentFor = (id) => ctx.agents.get(id) ?? agents.get(id);
    const nativeScopeFor = (id) => {
        const status = host.workspace.status();
        if (status.state !== 'ready' || !status.target)
            return;
        const agent = agentFor(id);
        const guest = host.native.isGuest(id);
        if (!guest && (!agent || world.sessionStatus(agent.session)?.state !== 'ready'))
            return;
        return { workspaceId: status.target.id, path: status.target.path, storageId: host.workspace.storageId(), guest };
    };
    host.native.resolveNativeScope = nativeScopeFor;
    const coldRecords = coldRecordStart(ctx, host.workspace.runtime.config.dataDir);
    const recordMemory = host.native.memory;
    const readiness = host.native.companionPorts.register('recordsReady', scope => {
        try {
            return sameHomeBinding(host.workspace.homeScope(), scope) && host.records.forWorkspace(scope.workspaceId).ready;
        }
        catch {
            return false;
        }
    });
    host.records.activate = async (records, binding) => {
        try {
            if (recordMemory) {
                records.mode = 'readonly';
                records.bank = await recordMemory.openRecordBank(binding, records.assertCurrent);
                records.bankOnline = () => recordMemory.connection.lifecycle === 'ready';
                await migrateRecords(records, coldRecords);
                await records.reconcile();
            }
            await records.loadDiaryIndex();
        }
        catch (error) {
            if (!host.records.isCurrent(records))
                return;
            records.pause(error);
            try {
                await records.loadDiaryIndex();
            }
            catch (indexError) {
                if (host.records.isCurrent(records))
                    records.pause(indexError);
            }
        }
        if (host.records.isCurrent(records))
            ctx.emit('pet/core.changed', 'records.ready', binding);
    };
    const startRecords = () => {
        const binding = host.workspace.homeScope();
        if (binding)
            host.records.forWorkspace(binding.workspaceId);
    };
    startRecords();
    const stopRecordBinding = ctx.on('pet/core.changed', operation => {
        if (operation === 'preferences.save' || operation === 'workspace.initialize')
            startRecords();
    });
    host.native.warnAttentionUnavailable = () => ctx.logger('chatpet-agent').warn('Companion attention sequence unavailable');
    const stopUsage = installUsageListener(ctx, host, agentFor);
    const freshOwnerInbox = new WeakMap();
    const knownBrowseSessions = (scope) => {
        const workspace = native.get('workspaceRegistry')?.get(scope.workspaceId);
        return workspace?.path === scope.path ? workspace.sessionIds : undefined;
    };
    host.native.browseSessions = knownBrowseSessions;
    const browseDiaryRecords = (scope) => host.records.forWorkspace(scope.workspaceId);
    host.native.browseDiaryRecords = browseDiaryRecords;
    const sameNativeScope = (id, expected) => matchesNativeScope(nativeScopeFor(id), expected);
    const currentExtensions = (saved) => [...saved.extensionAdmissions].every(lease => lease.isCurrent());
    const currentTurn = (id, saved) => sameNativeScope(id, saved.scope)
        && currentExtensions(saved)
        && (!saved.background || !saved.lifePolicy || saved.lifePolicy.lease.isCurrent())
        && (!saved.persistentToolGuard || saved.persistentToolGuard.lease.isCurrent());
    const clearContinuation = (id) => {
        const clear = continuations.get(id);
        continuations.delete(id);
        clear?.();
    };
    const releaseLifePolicy = (agent) => {
        const policy = lifePolicies.get(agent);
        lifePolicies.delete(agent);
        policy?.release();
    };
    const selectSource = (agent, message) => {
        const decision = host.native.sourceTable.admit({ sessionId: agent.id, message });
        switch (decision.kind) {
            case 'accepted': return decision;
            case 'unclaimed':
                ctx.logger('chatpet-agent').debug?.('Native source denied', decision.kind);
                return;
            case 'rejected':
                ctx.logger('chatpet-agent').debug?.('Native source denied', decision.kind, decision.reason);
                return;
            case 'failed':
                ctx.logger('chatpet-agent').warn('Native source denied', decision.kind, decision.error);
                return;
        }
    };
    const constrainLife = (agent, selection) => {
        // New inbox facts do not replace capabilities already admitted for the
        // running native turn. Owner input lifts its mask before the next assembly.
        if (turns.get(agent.id)?.lifePolicy && agent.status === 'running')
            return;
        const saved = lifePolicies.get(agent)?.selection;
        const binding = host.workspace.homeScope();
        if (saved?.lease.generation === selection.lease.generation && saved.context.policyKey === selection.context.policyKey &&
            sameHomeBinding(binding, lifePolicies.get(agent)?.binding))
            return;
        releaseLifePolicy(agent);
        const release = selection.branch.toolPolicy?.install?.(agent);
        lifePolicies.set(agent, { selection, binding, release: () => release?.() });
    };
    // A denied interactive envelope rejects the step even without a registered branch.
    const interactiveEnvelope = (message) => message.source.kind === 'user' || message.source.kind === 'dsh-world-reply-nudge';
    const selectStepSources = (agent, messages) => {
        const interactive = new Map();
        for (const message of messages) {
            if (!interactiveEnvelope(message))
                continue;
            const selection = selectSource(agent, message);
            if (!selection)
                return;
            interactive.set(message, selection);
        }
        return messages.flatMap(message => {
            const selection = interactive.get(message) ?? selectSource(agent, message);
            return selection ? [{ message, selection }] : [];
        });
    };
    const trackExtensions = (saved, accepted) => {
        for (const { selection } of accepted)
            if (selection.toolSourceLease)
                saved.extensionAdmissions.add(selection.lease);
        return currentExtensions(saved);
    };
    // DSH resolves schemas before pre-step. Install the native mask while its
    // trusted inbox input is queued, and recheck at step admission below.
    const stopSourceInbox = ctx.on('agent/inbox/inserted', ({ agent, message }) => {
        if (!nativeScopeFor(agent.id))
            return;
        const selection = selectSource(agent, message);
        if (!selection)
            return;
        if (selection.branch.turnKind === 'foreground') {
            const pending = freshOwnerInbox.get(agent) ?? new Set();
            pending.add(message.id);
            freshOwnerInbox.set(agent, pending);
            clearContinuation(agent.id);
            releaseLifePolicy(agent);
        }
        else if (selection.branch.toolPolicy?.install && turns.get(agent.id)?.background !== false) {
            constrainLife(agent, selection);
        }
    });
    const ownerForeground = (accepted) => !!accepted?.some(({ selection }) => selection.branch.toolSource === 'owner' && selection.branch.turnKind === 'foreground');
    const admitFace = (agent, saved, accepted) => {
        if (!saved.binding || saved.scope.guest || !ownerForeground(accepted) || faceTurns.get(agent.id)?.turn === saved.turn)
            return;
        faceTurns.set(agent.id, { turn: saved.turn, binding: saved.binding });
    };
    const observe = ({ agent, turn }, accepted, scope, companionPreset) => {
        const pending = freshOwnerInbox.get(agent);
        const messages = accepted.map(({ message }) => message);
        const result = host.native.observeInputs(agent.id, turn, messages, scope, companionPreset, pending);
        for (const message of messages)
            pending?.delete(message.id);
        return result;
    };
    const stopReviewFiles = installSourceFileGuard(ctx, (agent, tool) => {
        const turn = turns.get(agent.id), policy = turn?.lifePolicy;
        // The admitted television policy denies every tool before file checks.
        if (turn?.persistentToolGuard?.branch.toolSource === 'tv')
            return;
        if (tool === 'write' || tool === 'edit') {
            const status = host.workspace.status(), target = status.target;
            if (!target)
                return;
            const key = () => {
                const selected = host.workspace.status().target;
                return selected && JSON.stringify([selected.id, selected.path, host.workspace.homeScope()]);
            };
            return { key: () => key() ?? undefined, check: (name, path, displayPath) => {
                    protectRecordExport(target.path, path, displayPath);
                    if (turn?.background && policy?.branch.fileAccess)
                        policy.branch.fileAccess(name, path);
                } };
        }
        if (!turn?.background || !policy?.branch.fileAccess)
            return;
        return { lease: policy.lease, key: () => policy.context.fileAccessKey?.(), check: policy.branch.fileAccess };
    });
    const watch = (work) => {
        pending.add(work);
        void work.finally(() => pending.delete(work)).catch(() => { });
        return work;
    };
    const drainHistory = (agent) => {
        const scope = historyReady.get(agent);
        if (historyClosing || !scope || agent.status !== 'idle')
            return;
        historyReady.delete(agent);
        if (!sameNativeScope(agent.id, scope) || scope.guest)
            return;
        void watch(prepareLifeHistory(agent, () => !historyClosing && sameNativeScope(agent.id, scope), message => host.native.sourceTable.classify(message), host.native.toolTable).then(changes => {
            if (changes.length && !historyClosing && sameNativeScope(agent.id, scope))
                historyPrepared.set(agent, { scope, changes });
        }).catch(error => {
            ctx.logger('chatpet-context').warn('History maintenance pending; original events retained', error);
        }));
    };
    const stopHistoryStatus = ctx.on('agent/status', ({ agent, status }) => {
        if (status === 'idle')
            queueMicrotask(() => drainHistory(agent));
    }, { global: true });
    let archiveTail = Promise.resolve();
    function syncArchives(publishedIds) {
        const memory = host.native.memoryFor('');
        if (!memory)
            return Promise.resolve();
        const run = archiveTail.then(async () => {
            const status = host.workspace.status(), target = status.state === 'ready' ? status.target : undefined;
            const registry = native.get('workspaceRegistry'), view = target && registry?.get(target.id);
            if (!target || !view || view.path !== target.path)
                return;
            for (const id of publishedIds ?? registry?.archivedSessionIds ?? []) {
                if (!view.sessionIds.includes(id) || ctx.agents.get(id)?.status === 'running' || !memory.needsArchive(id, target.id, target.path))
                    continue;
                const live = ctx.sessions.get(id);
                if (live && !await ctx.sessions.flush(live))
                    throw Error('Cannot archive an unflushed native session');
                const reader = await native.sessionPersistence.open(id, 'read');
                try {
                    const { events } = await reader.read();
                    if (host.workspace.sessionStatus({ id, header: reader.header }, registry, recordedPreset(reader.header, events))?.state === 'ready')
                        await memory.archive(id, target.id, target.path, events);
                }
                finally {
                    await reader.close();
                }
            }
        });
        archiveTail = run.catch(error => ctx.logger('chatpet-memory').warn('Native archive pending; will retry', error));
        return run;
    }
    native.on('domain/changed', change => {
        if (change.domain === 'workspace' && change.table === '' && change.value?.archivedSessionIds?.length)
            void syncArchives(change.value.archivedSessionIds).catch(() => { });
    });
    const profiles = new WeakMap();
    const disposePrompt = registerWorldPrompt(ctx, 'chatpet.profile', 10, agent => {
        const scope = nativeScopeFor(agent.id);
        if (!scope)
            return '';
        const events = agent.session.snapshotEvents();
        const turn = [...events].reverse().find(event => event.type === 'turn/start')?.data.turn ?? -1;
        const saved = profiles.get(agent);
        if (saved?.turn === turn)
            return saved.text;
        const { identity, user } = host.native.context();
        const text = [identity, scope.guest ? '' : user].filter(Boolean).join('\n\n');
        profiles.set(agent, { turn, text });
        return text;
    });
    const stopActivity = registerWorldContext(ctx, 'chatpet.other-activity', 16, agent => {
        const scope = nativeScopeFor(agent.id);
        return scope && !scope.guest ? host.native.activityContext(agent.id, scope, host.records.timeZone) : '';
    });
    const disposeFoundation = installCompanionFoundation(ctx, host, world);
    const scanned = new WeakMap();
    const lastRequest = (scope, id) => {
        try {
            const row = readLedger(scope.path, db => db.prepare('SELECT MAX(started_at) AS at FROM calls WHERE session_id = ?').get(id));
            return typeof row?.at === 'number' ? row.at : undefined;
        }
        catch (error) {
            ctx.logger('chatpet-usage').warn('读取上次模型请求时间失败', error);
        }
    };
    const onRequest = async ({ agent, turn, step }, next) => {
        const bound = !!nativeScopeFor(agent.id);
        if (scanned.get(agent) !== bound) {
            retireLegacyPrompt(agent.session, turn, step, bound);
            scanned.set(agent, bound);
        }
        const prepared = historyPrepared.get(agent);
        historyPrepared.delete(agent);
        if (!host.native.measureOff.has('slim') && prepared && sameNativeScope(agent.id, prepared.scope)) {
            const meter = ctx.get('tokenMeter');
            if (meter)
                applyLifeHistory(agent, prepared.changes, meter);
        }
        if (!host.native.measureOff.has('retire'))
            retireDynamicContext(agent, turn, step);
        const preset = host.workspace.currentPreset(agent.session);
        if (companionPresetIds.some(id => id === preset))
            await withdrawCompactionCheckpoints(host, agent, turn, step, () => !!nativeScopeFor(agent.id));
        const admitted = nativeScopeFor(agent.id), memory = admitted && host.native.memoryFor(agent.id);
        await recall.request(agent.session, turn, step, admitted?.storageId, async (items) => {
            if (!memory || !admitted)
                return {};
            try {
                return await memory.connection.validateEach(items, admitted.storageId);
            }
            catch (error) {
                memory.unavailable(error);
                return {};
            }
        }, () => !!admitted && sameNativeScope(agent.id, admitted) && host.native.memoryFor(agent.id) === memory);
        return next();
    };
    ctx.on('agent/request', onRequest);
    const tools = ctx.tools;
    for (const tool of host.native.tools()) {
        tools.register(tool, {
            when: context => {
                const scope = context.agent && nativeScopeFor(context.agent.id);
                return Boolean(scope && !scope.guest && (!tool.name.startsWith('pet_memory_') || host.native.memoryFor(context.agent.id)));
            },
        });
        ctx.effect(() => host.native.toolTable.register({ name: tool.name, sources: tool.sources }).revoke);
    }
    const writingPreset = (agent) => companionPresetIds.some(id => id === host.workspace.currentPreset(agent.session));
    const legacyReview = (agent) => {
        const policy = lifePolicies.get(agent);
        if (policy?.binding && policy.selection.branch.toolSource === 'review' && policy.selection.lease.isCurrent() &&
            validDiaryDay(policy.selection.context.reviewDay) && sameHomeBinding(host.workspace.homeScope(), policy.binding) &&
            host.workspace.currentPreset(agent.session) === 'standard' && host.native.companionPorts.get('isRunningLifeHome')?.(agent.id))
            return policy.selection;
    };
    const recordTools = companionRecordTools(async (record, args, exec) => {
        const agent = exec.agent, saved = agent && turns.get(agent.id), binding = saved?.binding;
        const source = saved?.recordSource;
        if (!agent || !saved || saved.scope.guest || !binding || !source ||
            host.native.companionPorts.get('watchingTelevision')?.(agent.id))
            throw Error('当前会话不能写日记和自述。');
        const canWrite = () => writingPreset(agent) || (record === 'diary' && saved.background && saved.recordSource === 'review' &&
            !!saved.lifePolicy && legacyReview(agent) === saved.lifePolicy);
        const validate = () => {
            exec.signal.throwIfAborted();
            if (turns.get(agent.id) !== saved || !currentTurn(agent.id, saved) || !sameHomeBinding(host.workspace.homeScope(), binding))
                throw Error('会话已离开原绑定工作区');
            if (!canWrite())
                throw Error('当前会话不能写日记和自述。');
        };
        validate();
        const key = record === 'self' ? 'self' : args.day;
        const today = formatLocalTime(new Date(), host.records.timeZone).slice(0, 10);
        let openDays, missingDays;
        if (record === 'diary') {
            if (!validDiaryDay(key))
                throw Error('日期无效');
            const window = host.native.companionPorts.get('diaryWindow')?.(binding, today);
            const permission = diaryPermission(key, window?.open ?? new Set([today]), today, window?.backfill);
            if (permission === 'closed' || (source === 'review' && key !== saved.reviewDay))
                return closedDiaryMessage(key, today);
            if (permission === 'open')
                openDays = [key];
            else
                missingDays = [key];
        }
        const requestId = diaryRequestPrefix(binding.storageId, agent.id, saved.turn) + JSON.stringify(String(exec.callId)) + ']';
        const records = host.records.forWorkspace(binding.workspaceId);
        const result = await records.write({ record, key: key, bytes: Buffer.from(args.text), expected: args.expected_version,
            source, requestId, openDays, missingDays, validate });
        const object = record === 'diary' ? `${key} 的日记` : '自述';
        const version = result.entry?.version ?? '0';
        const text = result.entry?.textError ?? result.entry?.text ?? '';
        if (result.status === 'written')
            return `已保存：${object}第 ${version} 版。`;
        if (result.status === 'stale')
            return `${object}刚被改过，现在是第 ${version} 版，最新内容如下：\n${text}`;
        if (result.status === 'expected-version')
            return `${key} 已经有日记（第 ${version} 版），内容如下；要重写就带上 expected_version。\n${text}`;
        if (result.status === 'closed')
            return closedDiaryMessage(key, today);
        if (result.status === 'unavailable')
            return RECORDS_UNAVAILABLE;
        if (result.status === 'migrating')
            return RECORDS_MIGRATING;
        return RECORDS_UNKNOWN;
    });
    for (const tool of recordTools) {
        tools.register(tool, { when: ({ agent }) => {
                const scope = agent && nativeScopeFor(agent.id);
                return Boolean(agent && scope && !scope.guest && !host.native.companionPorts.get('watchingTelevision')?.(agent.id) &&
                    (writingPreset(agent) || (tool.name === 'pet_diary_write' && legacyReview(agent))));
            } });
        ctx.effect(() => host.native.toolTable.register({ name: tool.name, sources: tool.sources }).revoke);
    }
    // Background allowances stay on autonomous input only. DSH enforces native
    // permissions/cancellation for ordinary user work, without a second counter.
    ctx.tools.guard(exec => {
        if (!exec.agent || !turns.has(exec.agent.id))
            return;
        const saved = turns.get(exec.agent.id);
        if (!sameNativeScope(exec.agent.id, saved.scope))
            return '会话已离开原绑定工作区';
        if (!currentExtensions(saved))
            return '自主轮次的来源登记已撤销';
        for (const policy of [saved.persistentToolGuard, saved.background && saved.lifePolicy]) {
            if (!policy)
                continue;
            const { branch, lease } = policy;
            if (!lease.isCurrent())
                return '自主轮次的来源登记已撤销';
            if (branch.toolPolicy?.allows?.(exec) === false)
                return branch.toolPolicy.denial;
        }
        if (saved.background)
            try {
                host.native.guardTool(exec.agent.id);
            }
            catch {
                return '自主轮次已结束或超过限额';
            }
    });
    const onStep = async (payload, next) => {
        const preset = host.workspace.currentPreset(payload.agent.session);
        const companion = companionPresetIds.find(id => id === preset);
        if (companion)
            checkCompanionComposition(ctx, payload.agent, companion);
        const scope = nativeScopeFor(payload.agent.id);
        if (!scope) {
            if (turns.has(payload.agent.id))
                return { kind: 'reject' };
            // 工作区内的普通主人消息也记入口，只提交本步的用量凭证。
            const { agent, messages } = payload, bound = host.workspace.homeScope();
            if (!bound || !messages.length || !messages.every(message => message.source.kind === 'user' && !('identity' in message.source))
                || agent.session.header.cwd !== bound.path || !native.get('workspaceRegistry')?.get(bound.workspaceId)?.sessionIds.includes(agent.id))
                return next();
            const finish = host.native.usageEvidence.beginStep(agent.id, selectStepSources(agent, messages) ?? [], payload.signal);
            let entered = false;
            try {
                const decision = await next();
                entered = decision.kind === 'enter';
                return decision;
            }
            finally {
                finish?.(entered);
            }
        }
        agents.set(payload.agent.id, payload.agent);
        let saved = turns.get(payload.agent.id);
        const first = !saved || saved.turn !== payload.turn;
        let stepInputs;
        let firstInputs = [];
        if (first) {
            const accepted = selectStepSources(payload.agent, payload.messages);
            if (!accepted?.length)
                return { kind: 'reject' };
            stepInputs = accepted;
            const selections = accepted.map(({ selection }) => selection);
            const foreground = selections.some(selection => selection.branch.turnKind === 'foreground');
            const recordReview = selections.find(selection => selection.branch.toolSource === 'review');
            saved = { turn: payload.turn, scope, background: !foreground, extensionAdmissions: new Set(),
                binding: host.workspace.homeScope(),
                recordSource: selections.some(selection => selection.branch.toolSource === 'owner') ? 'owner' : recordReview ? 'review' : undefined,
                reviewDay: recordReview?.context.reviewDay,
                persistentToolGuard: selections.find(selection => selection.context.guardDuringTakeover) };
            if (!trackExtensions(saved, accepted))
                return { kind: 'reject' };
            turns.set(payload.agent.id, saved);
            admitFace(payload.agent, saved, accepted);
            if (foreground) {
                clearContinuation(payload.agent.id);
                releaseLifePolicy(payload.agent);
            }
            else {
                for (const selection of selections)
                    if (!selection.context.guardDuringTakeover)
                        constrainLife(payload.agent, selection);
                saved.lifePolicy = lifePolicies.get(payload.agent)?.selection;
            }
            inputs.set(payload.agent.id, accepted[0].message.id);
            if (!scope.guest) {
                if (companion && !await host.records.forWorkspace(scope.workspaceId).awaitWriteReady())
                    return { kind: 'reject' };
                if (!await host.native.sourceTable.beforeFirstStep(() => currentTurn(payload.agent.id, saved)))
                    return { kind: 'reject' };
                await ctx.get('petTranscripts')?.restore();
                if (!currentTurn(payload.agent.id, saved))
                    return { kind: 'reject' };
            }
            firstInputs = observe(payload, accepted, scope, !!companion);
        }
        if (!sameNativeScope(payload.agent.id, saved.scope) || !currentExtensions(saved))
            return { kind: 'reject' };
        if (!first) {
            const admitted = selectStepSources(payload.agent, payload.messages);
            if (!admitted || !trackExtensions(saved, admitted))
                return { kind: 'reject' };
            stepInputs = admitted;
            admitFace(payload.agent, saved, admitted);
            if (admitted.length)
                observe(payload, admitted, saved.scope, !!companion);
            if (admitted.some(({ selection }) => selection.branch.toolSource === 'owner'))
                saved.recordSource = 'owner';
            if (saved.background && admitted.some(({ selection }) => selection.branch.turnKind === 'foreground')) {
                // A real owner input takes over this native turn; autonomous limits do
                // not become a hidden cap on the owner's subsequent tool work.
                host.native.finish(payload.agent.id);
                saved.background = false;
                clearContinuation(payload.agent.id);
                releaseLifePolicy(payload.agent);
            }
        }
        const memory = first ? host.native.memoryFor(payload.agent.id) : undefined;
        const deferred = memory && NativeMemory.deferStatements(memory, scope.storageId, firstInputs);
        const canContinue = () => !payload.signal.aborted && currentTurn(payload.agent.id, saved);
        let binding;
        const finishEntry = host.native.usageEvidence.beginStep(payload.agent.id, stepInputs ?? [], payload.signal);
        let entered = false;
        try {
            if (saved.background) {
                if (first ? !canContinue() : !currentTurn(payload.agent.id, saved))
                    return { kind: 'reject' };
                await host.native.begin(payload.agent.id, payload.turn, payload.messages, payload.signal, {
                    cancel: () => payload.agent.cancel({ kind: 'user' }),
                });
                if (first ? !canContinue() : !currentTurn(payload.agent.id, saved))
                    return { kind: 'reject' };
            }
            if (memory)
                try {
                    binding = await memory.prepare(payload.agent.id, saved.scope);
                    if (!canContinue())
                        return { kind: 'reject' };
                    await syncArchives();
                    if (!canContinue())
                        return { kind: 'reject' };
                    host.native.useTranscript(payload.agent.id, [...payload.agent.session.surface.nodes], payload.agent.session.snapshotEvents());
                }
                catch (error) {
                    binding = undefined;
                    memory.unavailable(error);
                    ctx.logger('chatpet-memory').warn('Memory unavailable; native chat continues', error);
                }
            if (first ? !canContinue() : payload.signal.aborted)
                return { kind: 'reject' };
            const decision = await next();
            if (decision.kind !== 'enter')
                return decision;
            if (!canContinue())
                return { kind: 'reject' };
            if (!first) {
                entered = true;
                return decision;
            }
            const { agent } = payload, { session } = agent;
            const injections = [];
            const companionOpening = !scope.guest && (companion || host.native.companionPorts.get('isRunningLifeHome')?.(agent.id) ||
                saved.binding && host.workspace.readCompanionHome(saved.binding)?.sessionId === agent.id);
            if (companionOpening) {
                const now = Date.now();
                const { memoryIdleRefreshHours } = host.workspace.companionSettings();
                if (recall.refresh(session, scope.storageId, lastRequest(scope, agent.id), memoryIdleRefreshHours * dayMs / 24, now)) {
                    let projection;
                    let missed = [];
                    if (memory && binding)
                        try {
                            projection = await memory.opening(binding);
                            memory.assertBinding(binding);
                        }
                        catch (error) {
                            memory.unavailable(error);
                        }
                    if (memory && binding && saved.binding)
                        try {
                            ({ missed } = await memory.dueAppointments(binding, now));
                        }
                        catch (error) {
                            memory.unavailable(error);
                        }
                    if (!canContinue())
                        return { kind: 'reject' };
                    if (host.native.memoryFor(agent.id) !== memory) {
                        projection = undefined;
                        missed = [];
                    }
                    const homeBinding = saved.binding;
                    const reserved = new Set([...missedOpenings.values()].flatMap(pending => sameHomeBinding(pending.binding, homeBinding)
                        ? pending.appointments.map(appointmentKey) : []));
                    missed = missed.filter(row => !reserved.has(appointmentKey(row)) && !memory?.appointmentSettled(row));
                    const ownerAt = host.native.lastOwnerDialogue(scope, firstInputs);
                    const { text, dependencies } = formatOpening(projection, ownerAt, now, host.records.timeZone, host.workspace.runtime.identity().displayName, missed);
                    const opening = recall.prepare(session, scope.storageId, text, dependencies);
                    injections.push(opening);
                    if (missed.length && memory && homeBinding)
                        missedOpenings.set(agent.id, {
                            messageId: opening.id, turn: payload.turn, binding: homeBinding, memory, appointments: missed,
                        });
                }
                if (ownerForeground(stepInputs))
                    injections.push(memoryHint());
            }
            if (memory && binding && deferred)
                try {
                    await memory.capture(deferred.sourceIds, binding);
                }
                catch (error) {
                    const code = error instanceof Rejection ? error.detail.code
                        : error && typeof error === 'object' && 'code' in error ? error.code : undefined;
                    if (code === 'STALE_BINDING')
                        return { kind: 'reject' };
                    memory.unavailable(error);
                    ctx.logger('chatpet-memory').warn('Conversation retained; Memory write pending', error);
                }
            if (!canContinue())
                return { kind: 'reject' };
            entered = true;
            return { ...decision, ...(host.native.measureOff.has('series') ? {} : { startsRequestSeries: true }),
                messages: [...injections, ...decision.messages] };
        }
        finally {
            if (!entered && missedOpenings.get(payload.agent.id)?.turn === payload.turn)
                missedOpenings.delete(payload.agent.id);
            deferred?.release();
            finishEntry?.(entered);
        }
    };
    // Basic compaction uses a normal listener and may already be mounted by the preset.
    ctx.on('agent/pre-step', async (payload, next) => {
        const previous = faceTurns.get(payload.agent.id);
        let entered = false;
        try {
            const decision = await onStep(payload, next);
            entered = decision.kind === 'enter';
            return decision;
        }
        finally {
            const active = faceTurns.get(payload.agent.id);
            if (!entered && active?.turn === payload.turn && active !== previous)
                faceTurns.delete(payload.agent.id);
        }
    }, { prepend: true });
    ctx.on('session/event', (session, event) => {
        if (String(event.type) === 'compaction/end' && !event.data.error)
            recall.compacted(session);
        if (event.type !== 'turn/end')
            return;
        if (missedOpenings.get(session.id)?.turn === event.data.turn)
            missedOpenings.delete(session.id);
        const activeFace = faceTurns.get(session.id);
        if (activeFace?.turn === event.data.turn) {
            faceTurns.delete(session.id);
            if (sameHomeBinding(activeFace.binding, host.workspace.homeScope()))
                lastFaceEnd = { at: Date.now(), binding: activeFace.binding };
        }
        host.native.usageEvidence.end(session.id);
        const saved = turns.get(session.id);
        if (!saved)
            return;
        const result = nativeResult(session.snapshotEvents(), inputs.get(session.id) ?? '');
        clearContinuation(session.id);
        const selection = saved.lifePolicy;
        if (saved.background && selection?.lease.isCurrent() && result.state !== 'completed') {
            const clear = selection.context.continueAfterInterrupt?.(saved.scope);
            if (clear)
                continuations.set(session.id, clear);
        }
        if (saved.background)
            host.native.finish(session.id);
        const agent = agents.get(session.id);
        if (agent)
            releaseLifePolicy(agent);
        const done = host.native.finishTurn(session.id, saved.turn, result).then(() => {
            if (agent && saved.background && selection?.lease.isCurrent() && selection.branch.historyProjection?.participates && result.state === 'completed' && !historyClosing) {
                historyReady.set(agent, saved.scope);
                queueMicrotask(() => drainHistory(agent));
            }
        }).catch(error => {
            host.native.memory?.unavailable(error);
            ctx.logger('chatpet-memory').warn('Conversation retained; Memory write pending', error);
        }).finally(() => { if (turns.get(session.id) === saved) {
            turns.delete(session.id);
            inputs.delete(session.id);
        } if (native.get('workspaceRegistry')?.archivedSessionIds?.includes(session.id))
            void syncArchives([session.id]).catch(() => { }); });
        return watch(done);
    }, { global: true });
    ctx.on('agent/disposed', ({ agent }) => {
        host.native.usageEvidence.end(agent.id);
        host.native.forgetActivity(agent.id);
        faceTurns.delete(agent.id);
        missedOpenings.delete(agent.id);
        void host.native.end(agent.id).catch(() => { });
        host.native.memory?.clear(agent.id);
        agents.delete(agent.id);
        turns.delete(agent.id);
        inputs.delete(agent.id);
        clearContinuation(agent.id);
        historyReady.delete(agent);
        historyPrepared.delete(agent);
        releaseLifePolicy(agent);
    }, { global: true });
    let stopped;
    const stop = () => stopped ??= (async () => {
        stopRecordBinding();
        readiness.revoke();
        faceBusy.revoke();
        faceTurns.clear();
        stopUsage();
        stopOpeningReceipts();
        missedOpenings.clear();
        historyClosing = true;
        historyReady.clear();
        historyPrepared.clear();
        stopHistoryStatus();
        await Promise.allSettled([...pending]);
        await archiveTail;
        disposePrompt();
        disposeFoundation();
        stopActivity();
        for (const id of agents.keys())
            host.native.forgetActivity(id);
        stopSourceInbox();
        stopReviewFiles();
        for (const agent of [...lifePolicies.keys()])
            releaseLifePolicy(agent);
        if (host.native.resolveNativeScope === nativeScopeFor)
            host.native.resolveNativeScope = undefined;
        if (host.native.browseSessions === knownBrowseSessions)
            host.native.browseSessions = undefined;
        if (host.native.browseDiaryRecords === browseDiaryRecords)
            host.native.browseDiaryRecords = undefined;
        agents.clear();
        turns.clear();
        inputs.clear();
        for (const id of continuations.keys())
            clearContinuation(id);
    })();
    ctx.effect(() => stop);
    return stop;
}
//# sourceMappingURL=agent.js.map