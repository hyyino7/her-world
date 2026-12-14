import { createRequire } from 'node:module';
import { AsyncLocalStorage } from 'node:async_hooks';
import { companionPresets } from '../../core/companion-presets.js';
import { formatLocalTime } from '#dsh-world/timeContext';
import { homeSpend } from '../../core/usage/totals.js';
import { fail, object, requiredText } from '../../core/tables/console.js';
import { reviewDiaryStatus } from './review-completion.js';
import { existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createLifeRuntime, createLifeStore } from '../../world/life.js';
import { durableWrite } from '../../world/life/lifeStore.js';
import { registerWorldPrompt } from '../../core/native/prompt.js';
import { ensureCompanionHomeSession, isCompanionHome, resolveCompanionHome, resolveHomeAgent } from '../../core/companion-foundation.js';
import { createHomeStore } from './home-store.js';
import { defaultLifePreferences, parseLifePreferences } from './library.js';
import { companionRecordPaths } from '../../core/record-paths.js';
import { REVIEW_ALARM_FILE } from './review.js';
import { PersistentLifePlan, canContinuePlan, expiredDispatchDeadline, parsePlanDraft } from './plan.js';
import { registerPlanTools, stalePlanMessage } from './plan-tools.js';
import { presentFacts } from '../../core/interaction-presentation.js';
import { FACT_DOMAIN_NAMES } from '../../contracts/interaction.js';
import { isCareAction } from '../../contracts/behavior.js';
import { integer, reject, text, unavailable } from '../../core/storage.js';
import { CONTRACT_VERSION } from '../../contracts/version.js';
import { readFactReferences } from './facts.js';
import { createLifeSourceAdapter } from './tool-policy.js';
import { recordGardenPause } from '../economy/garden-clock.js';
import { lifeDirectories, readLifeControl, readLifeSettings, safeLifeFile } from './control-file.js';
import { InFlight, LivingView, mountLivingArea, sameHomeBinding, settleCleanup, withLivingCaller } from '../index.js';
import { lookupLifeOutlet } from '../outlets.js';
import { registerConditionalTool } from '../../core/conditional-tool.js';
const { lifeTools } = createRequire(import.meta.url)('../../world/life/tools.js');
/** The upstream fact layer is the only state writer. World owns scheduling,
 * journal and native home recovery; Core owns every model step and Memory. */
export class CompanionLife {
    ctx;
    host;
    preset;
    binding;
    runtime;
    drainingRuntime;
    enabled = false;
    restoredClock = false;
    pauses;
    preferences = { ...defaultLifePreferences };
    closed = false;
    closing;
    living;
    inFlight = new InFlight();
    fault;
    serial = Promise.resolve();
    timer;
    tickGuards = [];
    subscriptions = [];
    sourceRegistration;
    ownerAlarm = new AsyncLocalStorage();
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    constructor(ctx, host, preset, ports = {}) {
        this.ctx = ctx;
        this.host = host;
        this.preset = preset;
        this.living = ports instanceof LivingView ? ports : new LivingView(ports);
        if (!(ports instanceof LivingView))
            this.activate();
    }
    activate() {
        const { ctx, host } = this;
        // 上游在与 home 同预设的会话上自行登记；当面复用相同定义和同一个运行实例。
        const alarmHost = (agent) => {
            if (!agent || !this.running() || host.workspace.currentPreset(agent.session) !== companionPresets.face.id
                || ctx.petWorld.sessionStatus(agent.session)?.state !== 'ready'
                || this.native().get('workspaceRegistry')?.archivedSessionIds.includes(agent.id))
                return;
            return this.runtime;
        };
        ctx.effect(() => ctx.tools.guard(({ name, agent }) => {
            if ((name !== 'plan_next' && name !== 'cancel_alarm') || !agent
                || host.workspace.currentPreset(agent.session) !== companionPresets.life.id)
                return;
            const attention = host.native.attention;
            const token = attention?.current(agent.id);
            if (token && attention.stale(token))
                return stalePlanMessage;
        }));
        const alarmTools = (runtime, current, checkFresh) => lifeTools({
            notifier: { outlets: [] },
            planNext: (input, note, validate) => runtime.planNext(input, note, () => { current(); validate?.(); checkFresh?.(); }),
            checkAlarm: () => runtime.checkAlarm(),
            cancelAlarm: validate => runtime.cancelAlarm(() => { current(); validate?.(); checkFresh?.(); }),
        }).filter(tool => tool.name !== 'reach_out');
        for (const [index, tool] of alarmTools().entries()) {
            registerConditionalTool(ctx, { ...tool, execute: (args, execution) => {
                    const runtime = alarmHost(execution.agent);
                    const validate = () => { if (!runtime || alarmHost(execution.agent) !== runtime)
                        throw Error('会话已离开生活工作区'); };
                    validate();
                    const checkFresh = tool.name === 'check_alarm' ? undefined : this.prepareAlarmChange(execution.agent, true);
                    const execute = () => alarmTools(runtime, validate, checkFresh)[index].execute(args, execution);
                    return tool.name === 'check_alarm' ? execute() : this.ownerAlarm.run(this.binding.scope, execute);
                } }, ({ agent }) => !!alarmHost(agent));
        }
        for (const dispose of registerPlanTools(ctx, host, this))
            ctx.effect(() => dispose);
        registerWorldPrompt(ctx, 'chatpet.life', 34, agent => {
            return this.isHome(agent.id) ?
                '这是你当前的自主规划投递会话，不是生活状态的存储位置。收到生活唤醒时先用 life_plan_read 读取持久计划及版本，然后实际保存本次考虑结果：需要改变意图用 life_plan_update；决定继续原活动或保持等待用 life_plan_keep，不重建活动；需要暂停或取消用 life_activity_control。没有计划时也由你决定，不必等主人逐项安排；想安静等待可保存有原因的空步骤计划并将 nextConsiderAt 设为 null。口头描述、读取状态或只设闹钟都不能代替保存生活意图。经济活动先用 pet_economy_state 查看真实目录、余额与库存；收菜、出售、补种和库存餐食都由你明确选择并写入计划，成熟不会自动处理。阅读步骤先取得该步原 operationId，再用 life_read_segment 接收实际文字，读到内容后用 life_read_confirm 确认原片段，动画或购买不能冒充阅读或读懂。根据兴趣和真实状态安排有原因的完整活动，不用密集动作清单替代生活。由程序持续执行已接受活动，模型回复结束或动画结束不代表活动结束。不必为了每个小动作再唤醒。允许长时间继续、休息或没有下一安排。hold、躺在床上和下次考虑时间都不会让身体入睡；决定睡觉时用 life_plan_update 明确安排 kind=body、action=sleep，再按需要接 hold 等待。入睡要以身体回执及 asleep 状态为准；失败时查看真实原因并修订或恢复原计划，不能用“睡了”的文字代替。有限活动全部完成后若未选下次考虑时间，会给你一次接续机会；你仍可明确选择等待，不会被反复催促。plan_next 设置同一计划下次考虑时间，check_alarm 查看。需要主动联系时用 reach_out，不必每轮发言；生活事件不是用户发言。普通主人聊天无需每轮重写计划。保持现有人设、自述和记忆。' : '';
        });
        const changed = () => this.scheduleTick();
        this.subscriptions.push(ctx.on('pet/core.changed', changed));
        this.scheduleTick();
    }
    registerSource() {
        this.sourceRegistration = this.host.native.sourceTable.register(createLifeSourceAdapter(this.ctx, this.host, (id, message) => this.isHome(id) && message.source.kind === 'dsh-world-life'
            && (!('facts' in message.source) || this.runtime?.acceptsFactMessage(id, message) === true)));
    }
    /** Domain changes and native alarms wake Life; an idle world needs no pump. */
    noticeDomainChange(scope, sourceCurrent) {
        this.scheduleTick(scope, sourceCurrent);
    }
    scheduleTick(scope = this.host.workspace.homeScope(), sourceCurrent = () => true) {
        const current = () => sourceCurrent() && sameHomeBinding(this.host.workspace.homeScope(), scope);
        if (!this.isOpen() || !current())
            return;
        this.tickGuards.push(current);
        if (this.timer)
            return;
        this.timer = setTimeout(() => {
            this.timer = undefined;
            const guards = this.tickGuards.splice(0);
            if (guards.some(guard => guard()))
                void this.enqueue(async () => { if (guards.some(guard => guard()))
                    await this.tick(); }).catch(error => { this.fault = String(error); });
        }, 0);
        this.timer.unref();
    }
    notifyLife(scope, synchronizeBody = true) {
        if (!this.isOpen() || !sameHomeBinding(this.host.workspace.homeScope(), scope))
            return;
        this.noticeDomainChange(scope, () => this.isOpen());
        if (!synchronizeBody)
            return;
        const body = this.living.lookup('body');
        if (body)
            void body.value.syncLifeClock(this, () => this.isOpen() && body.isCurrent() &&
                sameHomeBinding(this.host.workspace.homeScope(), scope));
    }
    native() { return this.ctx; }
    isOpen() { return !this.closed && this.living.isCurrent(); }
    assertOpen() { if (!this.isOpen())
        throw Error('生活组件已停止'); }
    guardArea(area, validate) {
        return () => {
            this.assertOpen();
            if (area && !area.isCurrent())
                throw Error('生活区已变化');
            validate?.();
        };
    }
    enqueue(work, { finishOnClose = false } = {}) {
        if (!this.isOpen())
            return Promise.reject(Error('生活组件已停止'));
        const scope = this.host.workspace.homeScope();
        const next = this.serial.then(() => {
            if (!finishOnClose)
                this.assertOpen();
            if (!sameHomeBinding(this.host.workspace.homeScope(), scope))
                reject('STALE_BINDING', '生活工作区已切换');
            return work();
        });
        this.serial = next.catch(() => { });
        return next;
    }
    current() {
        const status = this.host.workspace.status();
        if (status.state !== 'ready' || !status.target)
            return;
        const workspace = this.native().get('workspaceRegistry')?.get(status.target.id);
        return workspace?.path === status.target.path ? workspace : undefined;
    }
    isCurrentBinding(bound) {
        if (this.binding !== bound || !this.living.isLatestGeneration())
            return false;
        const current = this.current();
        return current?.id === bound.id && current.path === bound.path
            && sameHomeBinding(this.host.workspace.homeScope(), bound.scope)
            && this.host.workspace.storageId() === bound.plan.storageId
            && this.host.workspace.runtime.identity().companionId === bound.plan.companionId;
    }
    assertCurrentBinding(bound) {
        if (!this.isCurrentBinding(bound))
            throw Error('生活工作区已切换');
    }
    ownerEffect(scope) {
        return () => { this.host.native.attention?.markOwnerEffect(scope); };
    }
    prepareAlarmChange(agent, owner = false) {
        const attention = this.host.native.attention;
        if (!agent || !attention)
            return;
        const current = attention.current(agent.id);
        if (!current)
            return;
        // 固定本次工具看到的顺序号；同轮后续读计划只刷新后续请求。
        const token = { ...current };
        // 当面沿用主人指令在入口的效力，例如同轮连续设闹钟再取消。
        if (owner)
            token.observedSeq = Math.max(token.observedSeq, attention.latestOwnerEffect(token.binding));
        return () => { if (attention.stale(token))
            throw Error(stalePlanMessage); };
    }
    running() {
        return this.isOpen() && this.enabled && !!this.runtime && !!this.binding && this.isCurrentBinding(this.binding);
    }
    /** Saved clock intent is independent of native planner readiness. This read
     * never waits on Life's queue or initializes a missing control directory. */
    bodyClockState(workspaceId) {
        if (!this.isOpen())
            return;
        const current = this.current();
        if (!current || current.id !== workspaceId)
            return;
        if (this.binding?.id === current.id && this.binding.path === current.path
            && sameHomeBinding(this.host.workspace.homeScope(), this.binding.scope))
            return { enabled: this.enabled, restoreElapsed: this.enabled && this.restoredClock, ...(this.pauses && { pauses: this.pauses }) };
        const saved = readLifeControl(current.path);
        const enabled = saved?.enabled ?? false;
        return { enabled, restoreElapsed: enabled, ...(saved?.pauses && { pauses: saved.pauses }) };
    }
    isHome(id) { return this.running() && this.runtime?.isHome(id) === true && isCompanionHome(this.ctx, this.host, id); }
    homeSessionId() { return this.running() ? this.runtime?.snapshot().homeSessionId : undefined; }
    publishRest() { lookupLifeOutlet(this.ctx, this.host, 'desktop')?.restore(); }
    directory(root) {
        const directories = lifeDirectories(root);
        for (const dir of directories) {
            if (!existsSync(dir))
                mkdirSync(dir, { mode: 0o700 });
            const stat = lstatSync(dir);
            if (!stat.isDirectory() || stat.isSymbolicLink())
                throw Error('生活数据目录无效');
        }
        return directories[2];
    }
    async synchronize() {
        this.assertOpen();
        if (this.binding ? this.isCurrentBinding(this.binding) : !this.current())
            return;
        const scope = this.host.workspace.homeScope();
        await this.stopRuntime();
        this.assertOpen();
        if (!sameHomeBinding(this.host.workspace.homeScope(), scope))
            reject('STALE_BINDING', '生活工作区已切换');
        this.binding = undefined;
        this.enabled = false;
        this.restoredClock = false;
        this.pauses = undefined;
        this.fault = undefined;
        const current = this.current();
        if (!current || !scope)
            return;
        const directory = this.directory(current.path);
        for (const name of ['home.json', 'life.json'])
            safeLifeFile(join(directory, name));
        const settings = readLifeSettings(current.path);
        this.enabled = settings?.enabled ?? false;
        this.restoredClock = this.enabled;
        this.pauses = settings?.pauses;
        this.preferences = settings?.preferences ?? { ...defaultLifePreferences };
        const storageId = scope.storageId;
        const home = createHomeStore(createLifeStore(directory, this.timeZone), directory, this.host.workspace, scope, () => {
            this.living.changed(scope);
            this.notifyLife(scope);
        });
        const bound = { id: current.id, path: current.path, directory, library: this.host.records.getLibrary(current.id),
            plan: new PersistentLifePlan(directory, this.host.workspace.runtime.identity().companionId, storageId, this.timeZone, () => this.isCurrentBinding(bound), () => this.notifyWorld(bound)), scope, home };
        this.binding = bound;
        const record = this.host.workspace.readCompanionHome(scope);
        if (record?.arrivalPending)
            this.applyHomeArrival(scope, record.sessionId);
    }
    applyHomeArrival(scope, sessionId) {
        const bound = this.binding;
        if (!bound || !this.isOpen() || !this.isCurrentBinding(bound))
            return false;
        try {
            const record = this.host.workspace.readCompanionHome(scope);
            if (scope.generation !== bound.scope.generation || record?.sessionId !== sessionId)
                return false;
            if (record.arrivalPending && bound.home.applyArrival(sessionId))
                this.runtime?.reschedulePlan();
            return true;
        }
        catch (error) {
            this.fault = String(error);
            return false;
        }
    }
    notifyWorld(bound) {
        this.living.changed(bound.scope);
    }
    diaryWindow(scope, today) {
        const bound = this.binding;
        if (!bound || !this.isCurrentBinding(bound) || !sameHomeBinding(bound.scope, scope))
            return;
        if (this.runtime)
            return this.runtime.diaryWindow(today);
        const state = bound.home.readRaw();
        const open = new Set([today]);
        if (state.review && state.review.day < today)
            open.add(state.review.day);
        if (state.reviewWake)
            open.add(state.reviewWake.day);
        return { open, backfill: new Set(state.pendingReviews?.map(item => item.day)) };
    }
    async startRuntime(resumed = false) {
        if (this.runtime || !this.binding || !this.enabled || !this.isOpen())
            return;
        const bound = this.binding, native = this.native(), host = this.host;
        const canStart = () => this.isOpen() && this.enabled && this.isCurrentBinding(bound);
        const recordsReady = host.native.companionPorts.get('recordsReady');
        if (recordsReady?.(bound.scope) === false) {
            // An explicit enable returns after its home has started when records
            // become ready. Background ticks are woken by records.ready instead.
            if (!resumed || !await host.records.forWorkspace(bound.id).awaitWriteReady() ||
                !canStart() || !recordsReady(bound.scope))
                return;
        }
        lookupLifeOutlet(this.ctx, host, 'desktop')?.pause();
        await this.ctx.get('petTranscripts')?.restore();
        if (!canStart())
            return;
        // Foreground Room and Life share Core's single-flight opener. Its moveIn
        // records World's pending arrival, so reusing this home does not skip it.
        const opened = await resolveCompanionHome(this.ctx, this.host);
        if (!canStart())
            return;
        const { store } = bound.home;
        const active = () => this.runtime === runtime && canStart();
        const canWrite = () => (this.runtime === runtime || this.drainingRuntime === runtime) && this.isCurrentBinding(bound);
        const member = (id) => active() && this.current()?.sessionIds.includes(id) === true
            && !native.get('workspaceRegistry')?.archivedSessionIds.includes(id) && !host.native.isGuest(id);
        const currentPreset = () => {
            if (host.workspace.readCompanionHome(bound.scope, false))
                return companionPresets.life.id;
            const id = host.workspace.readCompanionHome(bound.scope)?.sessionId;
            const session = id && this.ctx.sessions.get(id);
            return session && host.workspace.currentPreset(session) || companionPresets.life.id;
        };
        const eligible = (id) => {
            const session = this.ctx.sessions.get(id) ?? (opened.id === id ? opened.session : undefined);
            return !!session && this.ctx.petWorld.sessionStatus(session)?.state === 'ready';
        };
        let recoveringAtStartup;
        const runtime = createLifeRuntime({
            ctx: this.ctx, store: { ...store,
                read: () => {
                    const state = store.read(), pending = state.delivering;
                    if (pending && !host.workspace.readCompanionHome(bound.scope, false)) {
                        const { job } = pending;
                        // 定时器在 start 返回后才打开 home。旧 home 负责结清尚待补投的任务。
                        if (('alarm' in job && job.alarm.source === 'plan') || 'review' in job)
                            recoveringAtStartup = id => id === pending.sessionId && (state.delivering === pending
                                || ('alarm' in job ? state.alarm === job.alarm
                                    : state.pendingReviews?.some(review => review.day === job.review.day && review.retryAt !== undefined) === true));
                    }
                    return state;
                },
                write: state => {
                    if (!canWrite())
                        throw Error('生活工作区或执行通道已变化');
                    store.write(state);
                },
                appendWake: wake => { if (canWrite())
                    store.appendWake(wake); },
            },
            config: { worldId: this.host.workspace.storageId(), get agentPreset() { return currentPreset(); }, timeZone: this.timeZone, companionName: this.host.workspace.runtime.identity().displayName },
            names: { get companion() { return host.workspace.runtime.identity().displayName; }, partner: '主人' },
            options: { worldDir: bound.directory, roomDir: bound.path, diaryDir: bound.library.paths.diaryDir, selfFile: bound.library.paths.selfFile, timeZone: this.timeZone,
                schedule: () => this.preferences, alarmFile: REVIEW_ALARM_FILE },
            dailyBudget: () => this.preferences.dailyBudget ?? undefined,
            spentToday: (id, day) => {
                if (!canWrite() || host.workspace.readCompanionHome(bound.scope)?.sessionId !== id)
                    return { unavailable: true };
                const spend = homeSpend(bound.scope, id, day);
                return spend.issue ? { unavailable: true } : { yuan: spend.yuan };
            },
            // The upstream runtime only forwards this store to photoTools.
            photos: () => bound.library.photoTools,
            selfSnapshot: day => host.records.forWorkspace(bound.id).snapshot(day, () => {
                if (!active())
                    throw Error('Review workspace changed');
            }),
            reviewDiaryStatus: (day, session, messageId) => {
                if (!active() || !member(session.id))
                    throw Error('Review workspace or home changed');
                return reviewDiaryStatus(host.records.forWorkspace(bound.id), bound.scope.storageId, day, session, messageId);
            },
            afterReview: day => {
                if (!active() || !this.preferences.compactAfterReview || !this.running())
                    return;
                const id = host.workspace.readCompanionHome(bound.scope)?.sessionId;
                if (id)
                    host.native.requestReviewCompaction(id, day);
            },
            inWorkspace: id => canWrite()
                && eligible(id) && !host.native.isGuest(id),
            appointments: host.native.memory && {
                due: async () => active() ? (await host.native.dueAppointments()).timely : [],
                delivered: (sessionId, appointment) => {
                    if (!active() || host.workspace.readCompanionHome(bound.scope)?.sessionId !== sessionId)
                        throw Error('约定提醒的生活会话已变化');
                    host.native.appointmentDelivered(appointment.rootId, appointment.when);
                },
            },
            faceBusyUntil: () => host.native.companionPorts.get('faceBusyUntil')?.(),
            alarmContext: () => [this.living.get('body')?.promptLine(bound.id), bound.plan.summary()].filter(Boolean).join('\n'),
            hasCurrentPlan: () => !!bound.plan.read().plan,
            requirePlanningDecision: true,
            planningRepairAttempts: () => this.preferences.planningRepairAttempts ?? 1,
            // Native alarm tools and failure retries must share the same intent
            // queue as plan replacement, body controls and the execution tick.
            // Keep the hooks below synchronous: the runtime queues the whole change.
            validatePlanChange: agent => this.prepareAlarmChange(agent),
            serializePlanChange: work => this.enqueue(async () => {
                if (!active())
                    throw Error('生活工作区或执行通道已变化，请刷新当前计划');
                return work();
            }),
            setNextConsideration: (at, note, reason) => {
                const owner = this.ownerAlarm.getStore();
                bound.plan.setNextConsideration(at, note, reason, owner && this.ownerEffect(owner));
            },
            onPlanningFailure: (at, reason) => bound.plan.retryAt(at, reason),
            facts: {
                pending: async () => (await this.pendingFacts(bound, active)).map(fact => ({ domain: fact.domain, id: fact.id })),
                read: async (refs) => {
                    const sources = new Map(FACT_DOMAIN_NAMES.map(domain => [domain, this.factSource(domain)]));
                    const validate = () => {
                        if (!active())
                            throw Error('互动事实工作区已切换');
                    };
                    const facts = await withLivingCaller(validate, () => readFactReferences(bound.id, refs, domain => {
                        const source = sources.get(domain);
                        return source?.isCurrent() ? source.value : undefined;
                    }, validate));
                    return { facts, text: presentFacts(facts) };
                },
                confirmAdmission: (sessionId, messageId, sourceDigest) => this.inFlight.run(async () => {
                    if (!active() || !this.current()?.sessionIds.includes(sessionId))
                        throw Error('原互动事实会话已离开绑定工作区');
                    const matches = (events) => events.some(event => event.type === 'user/message' && event.data.id === messageId
                        && createHash('sha256').update(JSON.stringify(event.data.source)).digest('hex') === sourceDigest);
                    const session = this.ctx.sessions.get(sessionId);
                    if (session) {
                        if (!await this.ctx.sessions.flush(session))
                            throw Error('原互动事实的原生记录尚未持久化');
                        if (!active())
                            throw Error('原互动事实工作区已切换');
                        return matches(session.snapshotEvents());
                    }
                    // An archived/disposed home need not be reactivated merely to finish
                    // acknowledgement. Read its original native log without another agent.
                    const reader = await native.get('sessionPersistence').open(sessionId, 'read');
                    try {
                        const events = (await reader.read()).events;
                        if (!active())
                            throw Error('原互动事实工作区已切换');
                        return matches(events);
                    }
                    finally {
                        await reader.close();
                    }
                }),
                acknowledge: async (refs) => {
                    for (const domain of FACT_DOMAIN_NAMES) {
                        const ids = refs.filter(ref => ref.domain === domain).map(ref => ref.id);
                        if (!ids.length)
                            continue;
                        if (!active())
                            throw Error('互动事实工作区已切换');
                        const source = this.factSource(domain);
                        if (!source)
                            throw Error('互动事实所属组件暂不可用');
                        const validate = () => { if (!active() || !source.isCurrent())
                            throw Error('互动事实所属组件已变化'); };
                        await withLivingCaller(validate, () => source.value.acknowledgeFacts(bound.id, ids));
                        validate();
                    }
                },
            },
            host: {
                workspace: async () => {
                    const current = this.current();
                    if (current?.id !== bound.id || current.path !== bound.path)
                        throw Error('生活工作区已切换');
                    return current;
                },
                createSession: async (_cwd, agentPreset, workspaceId) => {
                    if (!active() || workspaceId !== bound.id)
                        throw Error('生活工作区已切换');
                    const id = await ensureCompanionHomeSession(this.ctx, host, bound.scope, agentPreset);
                    if (!member(id))
                        throw Error('生活会话不属于当前工作区');
                    bound.home.refresh();
                    return id;
                },
                resolveAgent: async (id) => {
                    if (!active())
                        throw Error('生活工作区已切换');
                    if (!host.workspace.readCompanionHome(bound.scope, false) && !recoveringAtStartup?.(id)) {
                        const selected = await ensureCompanionHomeSession(this.ctx, host, bound.scope);
                        if (!active())
                            throw Error('生活工作区已切换');
                        // 交接后走上游新家分支，让它释放旧工具、迎接和命名。
                        if (selected !== id)
                            return;
                    }
                    const agent = await resolveHomeAgent(this.ctx, host, bound.scope, id);
                    if (!active() || agent && !member(id))
                        throw Error('生活工作区已切换');
                    return agent;
                },
                isArchived: id => native.get('workspaceRegistry')?.archivedSessionIds.includes(id) ?? false,
                rename: async (sessionId, title) => {
                    if (!member(sessionId))
                        throw Error('生活会话不属于当前工作区');
                    await native.get('sessionController').rename({ sessionId, title });
                    if (!active())
                        throw Error('生活工作区已切换');
                },
                origin: () => native.get('webServer')?.getOrigin() ?? '',
            },
            notifier: { outlets: [{ get name() { return host.workspace.runtime.identity().displayName || '伙伴'; }, kinds: ['reach'], send: async (push) => {
                            if (!active())
                                throw Error('生活已停止');
                            if (this.host.workspace.runtime.policy().quiet)
                                throw Error('安静模式中，主动消息未发送');
                            const desktop = lookupLifeOutlet(this.ctx, host, 'desktop');
                            let delivered = false;
                            try {
                                delivered = desktop?.present(push.text, push.image) ?? false;
                            }
                            catch (error) {
                                this.ctx.logger.warn('Life presentation delivery failed', error);
                            }
                            if (!delivered)
                                throw Error('桌宠没有打开或无法显示，主动消息没有送达');
                        } }] },
        });
        this.runtime = runtime;
        try {
            await runtime.start({ resumed });
        }
        catch (error) {
            runtime.stop();
            if (this.runtime === runtime) {
                this.runtime = undefined;
                this.notifyWorld(bound);
            }
            throw error;
        }
        if (active()) {
            this.notifyWorld(bound);
            this.notifyLife(bound.scope);
        }
    }
    async stopRuntime(pausing) {
        const runtime = this.runtime;
        let bodyError;
        try {
            if (pausing) {
                const body = this.living.lookup('body');
                const validate = () => {
                    this.assertCurrentBinding(pausing);
                    if (body && !body.isCurrent())
                        throw Error('生活区已变化');
                };
                try {
                    validate();
                    const saved = pausing.plan.read();
                    if (saved.plan && canContinuePlan(saved.plan.status)) {
                        await pausing.plan.control(saved.revision, 'pause', 'Autonomous life paused', body?.value, pausing.id, validate);
                        validate();
                        pausing.plan.markAutoResume(true);
                    }
                }
                catch (error) {
                    bodyError = error;
                }
                if (body)
                    await withLivingCaller(validate, () => body.value.setAutonomy(pausing.id, false));
            }
        }
        catch (error) {
            bodyError ??= error;
        }
        // A stale or unavailable optional body must never prevent cancellation of
        // the old native home after rebinding or during component disposal.
        if (runtime && this.runtime === runtime) {
            this.drainingRuntime = runtime;
            this.runtime = undefined;
            if (this.binding) {
                this.notifyWorld(this.binding);
                this.notifyLife(this.binding.scope);
            }
            const id = this.living.isLatestGeneration() ? this.binding?.home.sessionId() : undefined;
            await settleCleanup(() => runtime.stop(), async () => { if (id)
                await this.native().get('sessionController').cancel({ sessionId: id }); }, async () => {
                try {
                    await runtime.settled();
                }
                finally {
                    if (this.drainingRuntime === runtime)
                        this.drainingRuntime = undefined;
                }
            });
        }
        if (bodyError)
            throw bodyError;
    }
    async tick() {
        if (!this.isOpen())
            return;
        await this.synchronize();
        if (!this.enabled || !this.binding)
            return;
        const bound = this.binding;
        const body = this.living.lookup('body'), validate = this.guardArea(body, () => this.assertCurrentBinding(bound));
        let advanced = false;
        if (body) {
            const behavior = body.value;
            await this.resumeAcceptedPlan(bound, body);
            validate();
            const before = bound.plan.read().plan;
            advanced = await bound.plan.advance(bound.id, behavior, validate);
            validate();
            this.scheduleContinuation(before, bound.plan.read().plan);
            await withLivingCaller(validate, () => behavior.setReconsiderConditions(bound.id, bound.plan.read().plan?.reconsiderWhen ?? []));
            validate();
        }
        await this.startRuntime();
        validate();
        if (advanced)
            this.runtime?.reschedulePlan();
        this.runtime?.notifyFacts();
    }
    scheduleContinuation(before, after) {
        // A committed completion schedules the next accepted step even if a
        // later native startup or observer fails.
        if (before && after?.id === before.id && after.cursor > before.cursor && after.status === 'active' &&
            after.cursor < after.steps.length && !after.replanReason)
            this.scheduleTick();
    }
    async resumeAcceptedPlan(bound, body = this.living.lookup('body')) {
        if (!this.enabled || !this.isOpen() || !this.isCurrentBinding(bound))
            return;
        const saved = bound.plan.read();
        if (saved.plan?.resumeOnEnable && saved.plan.status === 'paused') {
            const validate = this.guardArea(body, () => this.assertCurrentBinding(bound));
            await bound.plan.control(saved.revision, 'resume', 'Autonomous life resumed', body?.value, bound.id, validate);
            validate();
            bound.plan.markAutoResume(false);
        }
    }
    factSource(domain) {
        return this.living.lookup(domain);
    }
    async pendingFacts(bound, active) {
        if (!active())
            throw Error('互动事实工作区已切换');
        const sources = FACT_DOMAIN_NAMES.map(domain => this.factSource(domain));
        const results = await Promise.all(sources.map(async (source) => {
            if (!source?.value.pendingFacts)
                return [];
            const validate = () => { if (!active() || !source.isCurrent())
                throw Error('互动事实所属组件已变化'); };
            const facts = await withLivingCaller(validate, () => source.value.pendingFacts(bound.id));
            validate();
            return facts;
        }));
        return results.flat().sort((a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.id.localeCompare(b.id));
    }
    snapshot(workspaceId) {
        return this.enqueue(async () => {
            await this.synchronize();
            if (this.binding?.id !== workspaceId)
                throw Error('生活工作区已切换');
            const store = createLifeStore(this.binding.directory, this.timeZone);
            const body = this.living.lookup('body'), validate = this.guardArea(body);
            const state = { workspaceId, enabled: this.enabled, running: this.running(), timeZone: this.timeZone, preferences: { ...this.preferences } };
            const home = await (body && withLivingCaller(validate, () => body.value.roomState(workspaceId)));
            validate();
            const life = this.runtime?.snapshot() ?? this.binding.home.store.read();
            const day = formatLocalTime(new Date(), this.timeZone).slice(0, 10);
            return { ...state, home: home ?? null, life, ledgerSpend: homeSpend(this.binding.scope, life.homeSessionId, day),
                activity: store.activityDays().slice(0, 2).reverse().flatMap(day => store.activity(day)).slice(-20),
                fault: this.fault ?? null };
        });
    }
    /** Synchronous, read-only prompt projection; no implicit scheduling or model calls. */
    currentPlanSummary(workspaceId) {
        const current = this.current(), bound = this.binding;
        if (!this.isOpen() || current?.id !== workspaceId)
            return '';
        let summary;
        if (bound?.id === workspaceId && bound.path === current.path)
            summary = bound.plan.summary();
        else {
            // Prompt assembly may occur inside native Life startup. Do not enqueue
            // behind startup or create files: read the already persisted record only.
            const file = join(current.path, '.chatpet', 'data', 'life', 'life.json');
            safeLifeFile(file);
            if (!existsSync(file))
                summary = JSON.stringify({ revision: 0, plan: null });
            else {
                if (lstatSync(file).size > 64 * 1024)
                    throw Error('生活状态超出可读取范围，原文件已保留');
                const state = JSON.parse(readFileSync(file, 'utf8'));
                summary = PersistentLifePlan.describe(PersistentLifePlan.decode(state, this.host.workspace.runtime.identity().companionId, this.host.workspace.storageId()));
            }
        }
        return `【当前生活计划】自主生活${this.running() ? '运行中' : '未运行'}。以下是持久计划与实际执行回执；意图不等于完成。\n${summary}`;
    }
    async checkedPlan(workspaceId) {
        await this.synchronize();
        this.assertOpen();
        if (!this.binding || this.binding.id !== workspaceId)
            throw Error('生活工作区已切换');
        return this.binding;
    }
    readPlan(workspaceId, validate = () => { }, observe) {
        return this.enqueue(async () => {
            const bound = await this.checkedPlan(workspaceId);
            validate();
            const result = { enabled: this.enabled, running: this.running(), ...bound.plan.read() };
            observe?.();
            return result;
        });
    }
    worldCommands = {
        executePlanStep: ({ expectedRevision, planId, stepId, ...request }, options) => this.living.command(this.host, request, options, ({ validate, effect }) => {
            integer(expectedRevision, 'plan revision');
            text(planId, 'plan id');
            text(stepId, 'step id');
            return this.enqueue(async () => {
                validate();
                const bound = await this.checkedPlan(request.workspaceId);
                validate();
                const { revision, plan } = bound.plan.read();
                if (revision !== expectedRevision || plan?.id !== planId || plan.steps[plan.cursor]?.id !== stepId)
                    reject('STALE_REVISION', '生活计划或当前步骤已变化，请重新读取');
                if (!this.enabled)
                    reject('DISABLED', '自主生活已暂停');
                if (!canContinuePlan(plan.status))
                    reject('INELIGIBLE', '当前计划不能执行步骤');
                const body = this.living.lookup('body');
                if (!body)
                    unavailable('共享身体组件尚未启用');
                const admit = () => { validate(); if (!body.isCurrent())
                    reject('STALE_BINDING', '共享身体组件已变化'); };
                const operationId = `life:${plan.id}:${stepId}`;
                effect('none', operationId);
                const advanced = await bound.plan.advance(bound.id, body.value, admit, effect);
                admit();
                const after = bound.plan.read().plan;
                const receipt = after?.execution;
                const execution = receipt?.operationId === operationId ? receipt : null;
                this.scheduleContinuation(plan, after);
                if (advanced)
                    this.runtime?.reschedulePlan();
                const awaitingReceipt = after?.status === 'waiting' && after.operationId === operationId &&
                    (!execution || execution.status === 'running');
                if (after?.replanReason && (!awaitingReceipt && !execution ||
                    after.triggeredConditions.some(condition => !plan.triggeredConditions.includes(condition)))) {
                    effect('none');
                    reject('STALE_REVISION', after.replanReason);
                }
                if (awaitingReceipt) {
                    // The existing recovery record preserves this specific refusal before dispatch.
                    if (after.pauseReason === `Error: ${expiredDispatchDeadline}`) {
                        effect('none');
                        reject('INELIGIBLE', expiredDispatchDeadline);
                    }
                    effect('unknown');
                    throw Error(after.replanReason ?? '原步骤的派工结果待核对');
                }
                return { operationId, execution };
            });
        }),
        confirmReading: ({ expectedRevision, operationId, receiptToken, ...request }, options) => this.living.command(this.host, request, options, async (admission) => {
            integer(expectedRevision, 'plan revision');
            text(operationId, 'reading operation', 160);
            text(receiptToken, 'reading receipt token', 160);
            const { execution } = await this.confirmPlannedReading(request.workspaceId, expectedRevision, operationId, receiptToken, admission.validate, admission);
            return execution;
        }),
    };
    updatePlan(workspaceId, expectedRevision, raw, validate = () => { }, owner = false, checkFresh) {
        const draft = parsePlanDraft(raw);
        return this.enqueue(async () => {
            const bound = await this.checkedPlan(workspaceId);
            validate();
            const body = this.living.lookup('body'), admit = this.guardArea(body, () => { validate(); this.assertCurrentBinding(bound); });
            const result = await bound.plan.commit(expectedRevision, draft, body?.value, workspaceId, admit, owner ? this.ownerEffect(bound.scope) : undefined, checkFresh);
            admit();
            this.runtime?.reschedulePlan();
            this.notifyLife(bound.scope);
            return { enabled: this.enabled, running: this.running(), ...result };
        });
    }
    keepPlan(workspaceId, expectedRevision, reason, nextConsiderAt, validate = () => { }, owner = false) {
        return this.enqueue(async () => {
            const bound = await this.checkedPlan(workspaceId);
            validate();
            const result = bound.plan.keep(expectedRevision, reason, nextConsiderAt, owner ? this.ownerEffect(bound.scope) : undefined);
            this.runtime?.reschedulePlan();
            this.notifyLife(bound.scope);
            return result;
        });
    }
    checkReadingPlan(bound, expectedRevision, operationId, allowCompleted = false, contract = false) {
        const current = bound.plan.read(), plan = current.plan;
        const active = plan?.operationId === operationId && plan.steps[plan.cursor]?.kind === 'read';
        const completed = allowCompleted && plan?.steps.slice(0, plan.cursor).some(step => step.kind === 'read' && operationId === `life:${plan.id}:${step.id}`);
        if (current.revision !== expectedRevision || !plan || !(active || completed) || !canContinuePlan(plan.status)) {
            const message = 'Reading requires the current plan revision and its active original reading operation';
            if (contract)
                reject('STALE_REVISION', message);
            throw Error(message);
        }
        if (!this.running()) {
            const message = 'Resume autonomous Life before progressing a planned reading activity';
            if (contract)
                reject('DISABLED', message);
            throw Error(message);
        }
        return plan;
    }
    readPlannedSegment(workspaceId, expectedRevision, operationId, validate = () => { }, checkFresh) {
        return this.enqueue(async () => {
            const bound = await this.checkedPlan(workspaceId);
            const body = this.behavior(), admit = this.guardArea(body, () => { validate(); this.assertCurrentBinding(bound); });
            const guard = () => { admit(); checkFresh?.(); this.checkReadingPlan(bound, expectedRevision, operationId); };
            guard();
            const segment = await withLivingCaller(admit, () => body.value.readPlannedSegment(workspaceId, operationId, guard));
            admit();
            return { ...segment, operationId, confirmation: 'Read this actual text before calling life_read_confirm with the returned receiptToken. Receiving an animation or owning the item does not advance the bookmark or establish understanding.' };
        });
    }
    confirmPlannedReading(workspaceId, expectedRevision, operationId, receiptToken, validate = () => { }, command, checkFresh) {
        return this.enqueue(async () => {
            command?.validate();
            const bound = await this.checkedPlan(workspaceId);
            const body = this.behavior(), admit = this.guardArea(body, () => { validate(); this.assertCurrentBinding(bound); });
            const guard = () => { admit(); checkFresh?.(); return this.checkReadingPlan(bound, expectedRevision, operationId, true, !!command); };
            const original = guard();
            const execution = await withLivingCaller(admit, () => body.value.confirmPlannedReading(workspaceId, operationId, receiptToken, guard, command?.effect));
            admit();
            if (command && original.operationId !== operationId)
                return { execution, ...bound.plan.read() };
            // Completion is still accounted by the same persistent-plan executor.
            // The tool's confirmation records actual text receipt, never comprehension.
            await bound.plan.advance(workspaceId, body.value, admit);
            admit();
            this.runtime?.reschedulePlan();
            this.notifyLife(bound.scope);
            return { execution, ...bound.plan.read() };
        });
    }
    controlPlan(workspaceId, expectedRevision, action, reason, validate = () => { }, owner = false, checkFresh) {
        if (!['pause', 'resume', 'cancel'].includes(action) || typeof reason !== 'string' || !reason.trim())
            throw Error('Invalid life activity control');
        return this.enqueue(async () => {
            const bound = await this.checkedPlan(workspaceId);
            validate();
            if (action === 'resume' && !this.running())
                throw Error('Enable autonomous Life before resuming; this tool does not change that setting');
            const body = this.living.lookup('body'), admit = this.guardArea(body, () => { validate(); this.assertCurrentBinding(bound); });
            const result = await bound.plan.control(expectedRevision, action, reason, body?.value, workspaceId, admit, owner ? this.ownerEffect(bound.scope) : undefined, checkFresh);
            admit();
            this.runtime?.reschedulePlan();
            this.notifyLife(bound.scope);
            return result;
        });
    }
    writeControl(bound, enabled, preferences, pauses) {
        const file = join(bound.directory, 'control.json');
        safeLifeFile(file);
        if (pauses?.some(pause => pause.to !== null)) {
            let committedAt;
            try {
                committedAt = this.living.get('economy')?.committedGardenAt(bound.id);
            }
            catch { /* An unavailable Economy leaves the interval history intact. */ }
            const at = committedAt;
            if (at !== undefined)
                pauses = pauses.filter(({ to }) => to === null || to > at);
        }
        this.assertCurrentBinding(bound);
        durableWrite(file, JSON.stringify({ version: 1, enabled, preferences, pauses }, null, 2));
        this.pauses = pauses;
    }
    control(workspaceId, enabled, validate) {
        return this.enqueue(async () => {
            // A queued pause may finish on its existing binding during disposal.
            if (this.isOpen())
                await this.synchronize();
            if (enabled)
                this.assertOpen();
            const bound = this.binding;
            if (bound?.id !== workspaceId)
                throw Error('生活工作区已切换');
            validate?.();
            const changed = enabled !== this.enabled;
            const pauses = changed ? recordGardenPause(this.pauses, enabled, Date.now()) : this.pauses;
            this.writeControl(bound, enabled, this.preferences, pauses);
            this.enabled = enabled;
            this.restoredClock = false;
            this.fault = undefined;
            if (changed) {
                this.host.native.attention?.markOwnerEffect(bound.scope);
                this.notifyWorld(bound);
            }
            // Body observes committed intent now, before native home/model startup.
            this.notifyLife(bound.scope, enabled);
            if (enabled) {
                await this.resumeAcceptedPlan(bound);
                await this.startRuntime(true);
            }
            else {
                if (this.isOpen())
                    this.publishRest();
                await this.stopRuntime(bound);
            }
            return { enabled, running: this.running() };
        }, { finishOnClose: !enabled });
    }
    act(workspaceId, action, requestId, channel = 'settings', validate) {
        if (!isCareAction(action))
            return Promise.reject(Error('未知的生活动作'));
        return this.forwardToBody(body => body.act(workspaceId, action, requestId, channel), validate);
    }
    behavior() {
        this.assertOpen();
        const behavior = this.living.lookup('body');
        if (!behavior)
            throw Error('共享身体组件尚未启用');
        return behavior;
    }
    forwardToBody(work, caller) {
        const body = this.behavior(), validate = this.guardArea(body, caller);
        return this.inFlight.run(async () => {
            const result = await withLivingCaller(validate, () => work(body.value));
            validate();
            return result;
        });
    }
    settings(workspaceId, expected, next, validate) {
        return this.enqueue(async () => {
            await this.synchronize();
            this.assertOpen();
            const bound = this.binding;
            if (!bound || bound.id !== workspaceId)
                throw { code: 'STALE_BINDING' };
            const preferences = parseLifePreferences(next);
            if (JSON.stringify(parseLifePreferences(expected)) !== JSON.stringify(this.preferences))
                throw { code: 'STALE_REVISION' };
            const before = this.preferences;
            validate?.();
            this.writeControl(bound, this.enabled, preferences, this.pauses);
            this.preferences = preferences;
            if (JSON.stringify(before) !== JSON.stringify(preferences))
                this.host.native.attention?.markOwnerEffect(bound.scope);
            if (before.wake !== preferences.wake || before.review !== preferences.review)
                this.runtime?.reschedule();
            return { preferences };
        });
    }
    close() {
        if (this.closing)
            return this.closing;
        this.closed = true;
        clearTimeout(this.timer);
        this.timer = undefined;
        this.tickGuards = [];
        const subscriptions = this.subscriptions.splice(0);
        return this.closing = settleCleanup(() => this.sourceRegistration?.revoke(), ...subscriptions, () => { if (subscriptions.length)
            this.publishRest(); }, () => this.stopRuntime(), async () => { await this.serial; }, () => this.inFlight.settled()).finally(() => { this.binding = undefined; });
    }
}
export const name = '40-Life';
export const inject = ['petCore', 'petWorld', 'agents', 'sessions', 'tools', 'systemPrompt'];
export function lifeConsoleOperations(life) {
    const lifeView = call => {
        const { workspaceId } = object(call.input, ['workspaceId']);
        call.checkBinding(workspaceId, true);
        return life.snapshot(workspaceId);
    };
    const lifeControl = call => {
        const { workspaceId, enabled } = object(call.input, ['workspaceId', 'enabled']);
        call.checkBinding(workspaceId, true);
        if (typeof enabled !== 'boolean')
            fail('INVALID_ARGUMENT');
        return life.control(workspaceId, enabled, call.validate);
    };
    const lifeAction = call => {
        const { workspaceId, action } = object(call.input, ['workspaceId', 'action']);
        call.checkBinding(workspaceId, true);
        if (!isCareAction(action))
            fail('INVALID_ARGUMENT');
        return life.act(workspaceId, action, call.requestId, 'settings', call.validate);
    };
    const lifePreferences = call => {
        const { workspaceId, expected, next } = object(call.input, ['workspaceId', 'expected', 'next']);
        const id = requiredText(workspaceId, 200);
        call.checkBinding(id);
        return life.settings(id, expected, next, call.validate);
    };
    return { operations: { lifeView, lifeControl, lifeAction, lifePreferences } };
}
export function apply(ctx, config = {}) {
    const host = ctx.petCore;
    return mountLivingArea(ctx, host, 'plan', view => new CompanionLife(ctx, host, companionPresets.life.id, view), (life, view) => {
        life.activate();
        ctx.provide('petLife', life);
        ctx.effect(() => host.native.consoleOperations.register('life', lifeConsoleOperations(life), ctx).revoke);
        life.registerSource();
        ctx.effect(() => host.workspace.runtime.capabilityTable.register({
            id: 'life.pursuits', owner: 'life', contractVersion: CONTRACT_VERSION, order: 3,
            status: () => {
                const bound = host.workspace.status().state === 'ready';
                const running = bound && life.running();
                return {
                    state: bound ? running ? 'ready' : 'disabled' : 'unavailable',
                    reason: bound ? running ? null : 'Life is paused' : 'Bind a workspace to start Life',
                    supportedOperations: ['start', 'stop', 'inspect', 'interact'],
                };
            },
        }).revoke);
        const ports = host.native.companionPorts;
        if (!ports.scopeFor(ctx, 'petLife'))
            return;
        const isHome = (id) => view.lookup('plan')?.value === life && life.isHome(id);
        const transactions = ports.register('lifeTransactionsBusy', scope => {
            if (view.lookup('plan')?.value !== life || !sameHomeBinding(host.workspace.homeScope(), scope))
                return true;
            const { lifeDirectory } = companionRecordPaths(scope.path);
            if (!safeLifeFile(join(lifeDirectory, 'life.json')))
                return false;
            const state = createLifeStore(lifeDirectory, life.timeZone).read();
            return state.version !== 1 || Boolean(state.delivering || state.planningWake || state.reviewWake || state.factAcknowledgement);
        });
        const album = ports.register('lifeOwnsAlbum', isHome);
        const review = ports.register('isRunningLifeHome', isHome);
        const arrival = ports.register('applyHomeArrival', (scope, sessionId) => view.lookup('plan')?.value === life && life.applyHomeArrival(scope, sessionId));
        const diary = ports.register('diaryWindow', (scope, today) => view.lookup('plan')?.value === life ? life.diaryWindow(scope, today) : undefined);
        return () => settleCleanup(transactions.revoke, album.revoke, review.revoke, arrival.revoke, diary.revoke);
    });
}
//# sourceMappingURL=plugin.js.map