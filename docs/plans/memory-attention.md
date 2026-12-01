# 四层记忆与注意力（日记压缩 + 想起 + 注意力）

- 级别：大改（跨 Core、Memory、Life；改压缩、上下文组装、工具；新增一个 Core kind）
- 状态：已确认（拍板点 1–8 按推荐，主人 2026-12-01）
- 节奏：[一口气做完](../decisions.md#one-go-stages-3-5)：挑刺一轮，Codex 在一个分支按 A→D 顺序执行，Claude 读 diff，跑受影响快测后合并；三个单位合并后统一发一个测试版
- 主人的方向（2026-12-01）：「日记是大肥鱼自己的感受，生活会话应该尽可能轻负荷」「记忆模块是相互呼应的，一点点做反而容易出问题」「阶段4阶段5一起做完」

## 0. 四层记忆

按上游 dsh-world 采用的四层（其 `NOTES.md`「她写过的认识」，依据 Anthropic《The components of agent memory》）对照本项目：

| 层 | 本项目 | 进不进上下文 |
| --- | --- | --- |
| 聊天原文：可以查找的记录 | 原话层（Core 来源记录 + Bank 观察） | 不放，靠 `pet_memory_browse` 查 |
| 日记：她自己的感受 | 日记记录（真源在 Bank） | 不放，靠 `pet_memory_browse` 查（本方案新增） |
| 认识：整理过的理解 | 情节、人物卡、事实、约定 | 不放，靠 `pet_memory_recall`、`pet_memory_people`、`pet_memory_browse` 查 |
| 开场目录：会话开头放进上下文的一小份 | 开场块：人物目录、她最近记下的、最近 20 轮原话（本方案 B 部分） | 开新段、压缩后、久未开口时放一次 |

四部分怎么呼应：A 压缩时只留一句说明；B 在压缩后、开新段、久未开口时放开场块（带回最近的原话，接续不断），主人每次说话前提醒她去查，别处的动静按未看条数报；C 让开场块里没有的东西都能用工具找到；D 让当面优先、约定按时提醒，错过的约定进开场块。

## 1. 外部能看到的变化

### A. 压缩：回顾后生活会话轻装重来

她晚上回顾写完日记后，生活会话的整理不再请模型写接续记录，也不放日记，只用一句固定说明替换之前的生活经过；随后 B 的开场块放回该看的东西。这次整理不调模型。

检查点正文（定稿）：

```text
{day} 的回顾已经做完，之前的生活经过不再留在这里，那天的事和感受已经写进日记，想回看时可以用翻看工具找。
```

当面的压缩不变，仍是现在的模型接续记录。

### B. 开场块（想起）

做法仿上游：她眼前放的是她自己记下的东西和最近的原话，不再按本轮输入检索。

每轮召回退役。只在三种时候往会话里追加一块开场块，平时不再追加、也不撤换旧块：

1. 这个会话里还没有开场块（新会话，或旧会话升级后第一轮）；
2. 压缩成功之后的第一轮；
3. 距离这个会话上一次请求模型已超过「想起的闲置刷新时长」（24 小时，[数值表](../product.md#数值表)）。

DSH 重启不触发：会话里已有开场块就照旧用。

开场块正文（定稿，空的段整段不出现）：

```text
【开场】
上次和主人说话是{相对时间}。
人物：
{人物卡目录行，每张一行}
错过的约定：
- {约定内容}（约在 {时间}）
我最近记下的：
- {记下的时间} {内容}
最近的对话（{起} 到 {止}，更早的不在这里）：
{时间} {说话人}（{场合}）：{原话}
这里没有的，用回想和翻看工具去更早的记忆里找；没找到不代表没发生过。
```

- 「上次和主人说话」只在超过 24 小时时出现；`{相对时间}` 写成「3 天前」「昨天晚上」这类。
- 「我最近记下的」：她自己写的事实、约定、情节（不含人物卡），按记下的时间从旧到新，最多 40 条（新设置项，默认 40）。
- 「最近的对话」：这个受众获准看到的最近 20 轮原话原样（新设置项，默认 20），说话人写「主人」或她的名字，场合写当面、Room、桌宠、生活。

**每轮提醒**：主人每次说话，那一轮第一步在主人的话前面追加一句（定稿）：

```text
开场里没有的，就用回想和翻看工具去更早的记忆里找。
```

生活自己的闹钟、回顾、计划轮次不放。只往后追加，不进记忆，压缩时随历史清掉。

**别处的动静**（已经开着的会话怎么知道别处的事）：每一步的动态尾部按来源报她在这边还没看过的条数，不带正文（定稿）：

```text
别处的动静（只是让我知道，不是对我说的话，看不看由我决定）：
- {场合} 有 {n} 条我在这边没看到，最后是{说话人}（{相对时间}）。要看就用 pet_memory_browse 按这个场合翻。
```

一个场合一行；没有未看的不出现。从这个会话开始听的那一刻算起（DSH 重启后从重启时算，以前的不补）；她在这个会话里用 `pet_memory_browse` 按那个场合翻过原话，那个场合清零，之后的再算。

### C. 都能用工具找到

- `pet_memory_browse` 的 `what` 新增 `日记`：按 `day` 或 `from`/`to` 翻日记，按日期从新到旧分页，一次一篇。
- 工具零命中时，返回里加一句（定稿）：`没找到。可以换个说法，或者按人、按日期用 pet_memory_browse 翻原话和日记；没找到不代表没发生过。` 适用于 `pet_memory_recall`、`pet_memory_browse`、`pet_memory_people`。

工具描述 `pet_memory_browse` 改为（定稿）：`按日期、说话人和场合翻看原话，翻看我写过的情节，或翻看我的日记，按时间顺序分页返回，原话每行带引用号。要记下某件事时，引用号和逐字引文就从这里取。找不到某件事时也可以用它去找；没有结果不代表没发生过。`

### D. 注意力

- **当面优先**：主人在当面（DSH 原生伙伴会话、Room、桌宠）找她时，生活不再开始新的投递（闹钟、计划考虑、问候、回顾），等当面这一轮结束、且安静满 5 分钟后再继续。正在进行的生活轮次不打断，已经开始的身体动作照常做完、只结算一次。
- **约定提醒**：她用 `pet_memory_remember` 记下的约定（`when` 有值、状态为「约定中」或「已改期」）到点时，生活收到一条提醒（定稿）：`约定到点了：{内容}（约在 {时间}）。` 每条约定每个时间只提醒一次。到点时生活没在运行或当面正忙，就等能投递时补；超过 24 小时还没提醒上的，不再补，改成出现在下一次开场块的「错过的约定」里。已取消、已完成的不提醒。

**Console、命令**：不变。

## 2. 怎么做

### A. 压缩

1. 回顾把日期交给整理请求：
   - `src/world/life/runtime.js:705` 改为 `deps.afterReview?.(wake.day)`；`runtime.js:742`（旧宿主入口）不传。`src/world/life/runtime.d.ts:28` 的 `afterReview` 改为 `(day?: string) => void`。
   - `src/living/plan/plugin.ts:366-370` 把 `day` 交给 `host.native.requestReviewCompaction(id, day)`；`src/core/native/conversation.ts:144-146,192-196` 的登记与请求签名加可选 `day`，`src/memory/batch.ts:132` 的登记回调收下它。
   - `src/memory/batch.ts:17`：`ReviewRequest` 加可选 `day`，保存时写入，`version` 不变。
2. `src/core/companion-compaction.ts`：仿照待落材料的 `landing`（`:114`，取用 `:181-189`）新增按会话的一次性替换文本，入口 `useReplacement(session, text)`；`summarize()` 优先取用，返回 `{summary:[{type:'text',text}], provider, model}`，`provider`、`model` 的取法复用 `:208-219`，不调 `generateSummary`；仍调 `recordSummary`，`sources` 为 `[]`，`region` 用 `summarizationNodes(agent.session, input.messages)`。`batch.ts:20` 的 `Engine` 类型加这个可选方法。
3. `src/memory/batch.ts` 的 `run()`（`:334` 起）：生活预设、请求带 `day`、没有 `recovered`、将调 `compactNow`（`:351-352`）时，拼好第 1 节文本交给引擎，`try … finally` 清掉。历史太短时 `compactNow` 可能返回 `null`，也可能抛 `ManualCompactionError`、`cause` 为 `summary is not smaller than the shadowed content`（`node_modules/@deepseek-ai/dsh-compaction-basic/lib/index.js:524,601`）；两种都按 `empty = true` 处理，请求照常结清。这一轮不调 Memory `summary`、不调 `validate`，`lastSummary` 记 `{seq, state:'withheld', reason:'review_reset', at}`。结清沿用 `batch.ts:405-414`。

### B. 开场块

1. **何时放**：`src/core/native/agent.ts:422-478` 现在每轮首步都 `memory.recall` 并插入、撤换。改为只在第 1 节三种时候组装并插入；首步里的 `memory.prepare`、`syncArchives`、`useTranscript` 和延后采集（`agent.ts:428-458`）照常每轮做，它们负责原话入库。
   - 「还没有开场块」：会话可见面（`session.surface.nodes`）上没有 `chatpet-recall` 来源、`form:'opening'` 的消息。
   - 「压缩后」：沿用 `recall.compacted(session)`（`agent.ts:486-487` 的 `compaction/end` 钩子）。
   - 「久未开口」：这个会话上一次模型请求的开始时间（用量账本按 `session_id` 记的 `started_at`，`src/core/usage/listener.ts:28-55`）距现在超过设置值。
   - 新增设置项（挂在 `src/core/companion-settings.ts:29-30,57-58` 旁）：`memoryIdleRefreshHours` 默认 24、范围 1–720；`memoryOpeningTurns` 默认 20、范围 0–100；`memoryOpeningNotes` 默认 40、范围 0–100。现有 `memoryRecallCount`、`memoryRecallBlockChars` 仍供 `pet_memory_recall` 工具用。
2. **只追加，逐块撤回**：`src/core/native/recall.ts` 的 `request()` 不再因插入新块撤下旧块。每块开场块在消息来源上记下绑定和依赖（原话来源、记忆 ID 与版本、人物卡依赖）；每次请求前逐块用现有 `validateEach`（`src/core/native/memory.ts:300` 附近）校验，只把失效的块换成空系统消息，做法同 `withdrawCompactionCheckpoints`（`src/core/companion-sources.ts:247-276`）。`verifyRecall` 的会话内存校验不再用于开场块。压缩区间里的旧块由 DSH 照常遮住（`index.js:650`）。
3. **内容**：
   - Memory 新增只读 RPC `opening(notes, turns)`（`src/memory/provider.py`，路由登记在 `src/memory/main.py:25-32`，`src/memory/client.ts:21` 列入需要资格的调用），一次返回：
     - `notes`：复用 `authored_rows`（`provider.py:830`），取她写的事实、约定、情节，按创建时间取最新 `notes` 条再按时间从旧到新排，每条带 `memory_dependencies`（`:959`）并用 `validate` 排除失效的；
     - `dialogue`：最近 `turns` 轮原话，复用 `recall()` 里按时间取近期对话的那段（`provider.py:1240-1250`，`pet_context` 的两路），抽成共用函数；每句带来源依赖、说话人、场合和时间，同样 `validate`；
     - `people`：`written_people`（`:970-1000`）的结构化版本，只要名字和目录行及依赖；工具 `pet_memory_people` 仍用现有字符串。
   - 错过的约定：由 Memory 在组装时取（见 D.2），实际放进开场块后再标记。
   - 上次和主人说话：取主人在当面会话和 home 里**本次输入之前**最后一条原话的时间（Core 来源记录，`src/core/native/conversation.ts:219-262`；首步在组装前已写入本次输入，`agent.ts:398,435`，要排除）。超过 24 小时才出现。
   - `src/core/native/memory.ts` 按第 1 节模板拼成一条 `chatpet-recall` 消息（来源类型 `recall.ts:4-6`，新增 `form:'opening'` 和依赖字段）。不再调用 `context` 组装开场块；`context` 只留给 `pet_memory_recall` 工具。
4. **每轮提醒**：在 `agent.ts` 首步插入开场块的同一处（`agent.ts:471-478` 附近），当本轮输入来自主人前台（与 D.1 的判定同一处）时，在新输入前追加一条来源为新类型 `chatpet-hint` 的用户消息，正文为第 1 节定稿。不撤换，压缩时随历史清掉；`chatpet-hint` 不算开场块，也不进记忆采集。
5. **别处的动静**：用 `registerWorldContext` 注册一段动态尾部（注册方式同 `src/living/prompt-context.ts:43-90`），只给已绑定、非 guest 的伙伴会话（当面、home）。
   - 数据取 Core 的 `native-session-sources`（`conversation.ts:238,285`），只算本工作区内**其他**伙伴会话里的主人原话和她已完成的回复，按场合归并；排除 Room 电视、生活信封、互动事实和派生记录。Memory 关闭时照常统计（数据在 Core）。
   - 未看计数：Core 在内存里按「本会话 × 场合」记一个起点（会话第一次组装动态尾部时为当时；DSH 重启后重新从当时算）。本会话调用 `pet_memory_browse`、`what` 为原话且带 `occasion` 时，把该场合的起点移到现在（`conversation.ts:424-427` 的 `browse` 分支）。

### C. 工具

1. `src/memory/browse.ts:10-12` 的 `browseKinds` 加 `日记`。`BrowseReader`（`browse.ts:29-39`）加日记读取入口，`NativeMemory.browse()`（`memory.ts:142` 附近）从已准入会话的 `scope.workspaceId` 取绑定的 `MemoryRecords`，复用 `recordDiaryDates(records)`（`src/memory/records/journal.ts:31`）和 `records.read({record:'diary', key})`，不用 `core/records.ts:169-171`（它混入活动日期）。每页一篇，从新到旧，`cursor` 指向下一个更早的日期；`日记` 的 `day`、`from`、`to` 接受 `YYYY-MM-DD`。
2. `src/core/native/conversation.ts:500` 的描述换成第 1 节定稿。
3. 零命中提示在渲染前按条数判定：`browse` 在 `browse.ts:215` 拼文字前；`recall` 看 `context` 实际入包条数（`conversation.ts:441-450`、`provider.py:1415`）；`people` 在 `rows.join()` 前。保留翻看「部分内容无法校验」的现有提示。

### D. 注意力

1. **当面优先**：
   - Core 记「当面忙」：在 `agent/pre-step`（`agent.ts:379,411` 附近）里，已通过来源准入的主人前台输入（首步和中途接管都算）开始计数，按同一 `sessionId + turn` 在 `turn/end`（`agent.ts:488` 附近）结束，会话销毁时清掉。Room 电视等非主人输入不算（来源准入已区分，`src/room/chat.ts:89`）。主人在共享 home 里直接说话也算当面。
   - 查询口：`src/core/tables/companion-ports.ts` 的 `Ports` 和 `slots`（`:21-33,41`）加 `faceBusyUntil(): number | undefined`：有进行中的当面轮次返回 `Infinity`，否则返回最后结束时间 + 5 分钟，过了返回 `undefined`。Core 安装时登记、卸载时撤销。Life 通过 `host.native.companionPorts.get()` 读（`src/living/plan/plugin.ts:297` 附近的现有用法），`arch/layers.json:55` 已允许 Living 读 `petCore`。
   - Life 运行时：`src/world/life/runtime.js` 的计时器（`:332`，`src/world/life/alarmTimer.js:22`）在 `nextJob()` 之外单独接一个「忙碌复查时间」：当面忙时不派发闹钟、计划考虑、问候、回顾和 `facts`，到 `faceBusyUntil` 时（进行中时每分钟）再查；`fact-ack`、`fact-reconcile` 的结清不受影响。`deliver()` 在 `await home.open()` 之后、消费任务和 `steer` 之前再查一次（`runtime.js:455-530`）。`LifeDeps` 类型同步（`runtime.d.ts`、`types.d.ts:38`）。
   - 不打断正在进行的生活轮次和 Body 动作。
2. **约定提醒**：
   - Memory RPC：`src/memory/provider.py` 新增 `due_appointments(before)`，复用 `authored_rows(PROMISE)`（`:476`）取约定，过滤 `pet_status` 为「约定中」或「已改期」，`pet_when` 转成同一时刻后不晚于 `before`；每条带当前版本的依赖并用 `validate`（`:830`）排除撤回的；返回 `{id, rootId, version, text, when}`，`rootId` 沿 `pet_supersedes`（`:904,924`）找到最早一版。`src/memory/main.py:25-32` 登记路由（沿用 Bearer 和 scope 校验），`src/memory/client.ts:21` 列入需要资格的调用。
   - 账本：新 Core kind `appointment-reminder`（Memory 拥有、Memory 写），键 `digest([rootId, 规范化 when])`，值 `{rootId, when, state:'delivered'|'missed', at}`。登记 `arch/storage.json` 和架构第 4 节。
   - 宿主接口：`host.native` 上加两个绑定当前 home、尊重 Memory 开关的方法：`dueAppointments()`（返回到点且账本里没有的，分成 24 小时内和超过 24 小时两组）和 `appointmentDelivered(rootId, when)`。
   - Life 投递：仿照 `discoverFacts`（`runtime.js:253` 附近）先异步取到点约定，再交给计时器；`appointment` 作为单独的任务类，用自己的回执分支（不附生活规划修订号），提醒在原生 `user/message` 出现后才算投递（复用 `expect`、`reconcile`，`runtime.js:290,490`），再调 `appointmentDelivered`。当面优先同样适用。
   - 错过的约定：Memory 组装开场块时调用 `due_appointments`，取超过 24 小时、账本里没有的，按当前版本正文放进「错过的约定」，开场块实际进入请求后记 `missed`。这样 Life 暂停或一直被当面压住时也不会漏。
3. **被取代的旧实现**：每轮召回与原位撤块（`agent.ts:273,442,475-478`）在 B 中退役；执行结果里逐条核对架构文档登记的被取代实现（`docs/architecture.md:859-864,889-893,930,1035-1036`）已退役。

### 文档

- `docs/architecture.md`：10.5 开头加第 0 节的四层对照；「想起」一段改成 B 的做法（只在三种时候放、只追加、别处的动静只报事实）；第 4 节加 `appointment-reminder`、改 `review-compaction-request` 说明；注意力一节写当面优先和约定提醒；检查清单 C12 去掉日记压缩，C14、C15 标为不做（拍板点 7）。
- `docs/product.md`：阶段 3「日记压缩」、阶段 4、阶段 5 的内容、完成标准和检查表改成本方案；「新增机制」表同步。
- `arch/storage.json`：两处登记。

**复用**：回顾后整理请求和结清；待落材料的一次性取用模式；现有 `context` 召回和 `written_people`；`MemoryRecords` 日期列表；Life 计时器和投递链；`companionPorts`；`registerWorldContext`。

**这次不做**：认识页（上游效果最好，工作量大，记进 ideas inbox）；上游的「笔记」层（她写的事实、约定、情节承担这个作用）；当面改用日记和情节；C14 盲评、C15 回环抓取、一周试用和回退演练（拍板点 7）；拍板点 16、17 的积压补做与久别重逢话术之外的部分（只做开场块里那一行）；约定提醒的改期交互；新界面。

**允许修改**

- A：`src/world/life/runtime.js`、`src/world/life/runtime.d.ts`、`src/living/plan/plugin.ts`、`src/core/native/conversation.ts`、`src/memory/batch.ts`、`src/core/companion-compaction.ts`
- B：`src/core/native/agent.ts`、`src/core/native/recall.ts`、`src/core/native/memory.ts`、`src/core/companion-settings.ts`、`src/memory/provider.py`、`src/memory/main.py`、`src/memory/client.ts`、`src/living/prompt-context.ts`（只在复用注册方式需要时）
- C：`src/memory/browse.ts`、`src/memory/records/journal.ts`（只读接口）
- D：`src/core/tables/companion-ports.ts`、`src/world/life/alarmTimer.js`、`src/world/life/types.d.ts`、`src/memory/main.py`、`src/memory/client.ts`、`src/memory/kinds.json`（只在需要时）
- 对应 `dist/src/**`；`arch/layers.json`（新 port、新服务读取）、`arch/storage.json`
- 测试：`tests/behavior-list/memory-attention.test.mjs`（新增）、`tests/behavior-list/index.json`、`tests/memory/*.test.ts`、`tests/world/world-recall.test.ts`、`tests/core/dynamic-context.test.ts`、`tests/core/context-contracts.test.ts`、`tests/behavior-list/old-session-memory.test.mjs`、`tests/life/*.test.*`、`tests/behavior-list/review-driver.test.mjs`、`tests/behavior-list/fixture.mjs`、`tests/behavior-list/native.test.mjs`、`tests/behavior-list/attention-sequence.test.mjs`（只在签名变化需要时）
- 文档：`docs/architecture.md`、`docs/product.md`、本方案

## 3. 特殊情况

| 情况 | 处理 |
| --- | --- |
| 关了「回顾后整理」 | 不整理生活会话；开场块照常按三种时候放 |
| 要替换的历史太短 | 当作无需整理，请求结清 |
| 回顾后先发生了普通压缩 | 请求被现有对账结清，这天不做轻装替换；压缩后照常放开场块。已知限制 |
| Memory 关闭或 Bank 故障 | 开场块里「最近的事」「人物」为空就不出现；「上次和主人说话」来自 Core 照常；约定提醒暂停，恢复后按 24 小时规则补或记错过 |
| 开场块依赖的来源被撤回 | 下一次请求前撤下（现有校验），下一个触发时机再放新的 |
| 旧会话升级后第一轮 | 视为「还没有开场块」，放一次；之后不再每轮召回 |
| 当面一直很忙 | 生活一直不开始新投递；超过 24 小时未提醒的约定进下一次开场块 |
| 生活关着（主人暂停生活） | 不投递提醒；恢复后按 24 小时规则 |
| 同一约定改了时间 | 新时间是新键，会再提醒一次；只改正文不重复提醒 |
| 降级到旧版本 | 旧版忽略 `day`、不认 `appointment-reminder`；会恢复每轮召回。前期从简，不做换包验证 |

## 4. 需要拍板的点

主人已选「按混合改」（2026-12-01）：记忆库真源、撤回核验、回顾后不调模型的压缩、当面优先、翻日记和零命中提示保留本方案；开场块内容、每轮提醒、别处动静的未看计数改用上游做法；约定保留程序提醒；认识页记进 ideas inbox。

1. **压缩：回顾后生活会话轻装重来**，固定说明如第 1 节。推荐：**按方案做**。
2. **当面不改用日记和情节**。推荐：**不做**，产品文档删掉那半句。
3. **开场块**：人物目录、错过的约定、她最近记下的（最多 40 条）、最近 20 轮原话、找记忆的提示；久别时加一行上次说话时间。推荐：**按方案做**。
4. **每轮提醒和别处的动静**：主人每次说话前一句提醒；开着的会话按场合报未看条数，她翻过清零。推荐：**按方案做**。阶段 4 完成标准里「本来就开着的 Room 不提示关键词也能接上」改为「看到动静后自己去翻、接上」。
5. **当面优先**：当面进行中及结束后 5 分钟内，生活不开始新的投递。推荐：**按方案做，5 分钟**。
6. **约定提醒**：到点提醒一次，24 小时内补，超过就进开场块的「错过的约定」。推荐：**按方案做**。
7. **砍掉的检查**：C14 盲评、C15 回环抓取、一周试用和回退演练不做，改为你实测第 5 节的场景。推荐：**砍掉**。
8. **执行方式**：一个分支 `codex/memory-attention`，Codex 按 A→B→C→D 顺序一次跑完，每部分各自提交；Claude 最后读一遍 diff、跑受影响快测后合并。推荐：**按方案做**。

**决定**：1–8 全部按推荐（主人「定稿并执行」，2026-12-01）。

## 5. 验收

**快测**（Codex 每个提交后跑受影响的）：

```sh
pnpm run build
node --test dist/tests/memory/memory-batch.test.js dist/tests/world/world-recall.test.js dist/tests/core/dynamic-context.test.js dist/tests/core/context-contracts.test.js
node --test tests/behavior-list/memory-attention.test.mjs tests/behavior-list/review-driver.test.mjs tests/behavior-list/attention-sequence.test.mjs tests/behavior-list/old-session-memory.test.mjs
pnpm run check:arch
```

**新增行为清单** `tests/behavior-list/memory-attention.test.mjs`（`index.json` 加条目）：

- MA-A1：生活会话带日期的整理请求 → `compaction/summary` 的 `data.summary` 等于模板文本，整理期间无模型请求，请求结清一次；再扫描不再整理。MA-A2：历史太短 → 结清不重试。MA-A3：请求无 `day` → 模型接续记录。
- MA-B1：新会话第一轮带开场块，内容含她最近记下的条目（从旧到新、最多 40 条）和最近 20 轮原话；第二轮不再追加、不撤换。MA-B2：压缩后第一轮追加新开场块，压缩区间外的旧块保留。MA-B3：上一次请求超过 24 小时 → 追加开场块并带「上次和主人说话」；不到 24 小时不追加。MA-B4：模拟重启（新的 `WorldRecall` 实例）后，会话里已有开场块就不追加。MA-B5：开场块依赖的原话撤回 → 下一次请求前只撤下那一块，重启后也撤。MA-B7：久别时「上次和主人说话」不会算成本次这句。MA-B6：别的会话有新原话 → 本会话动态尾部出现「别处的动静」，条数和说话人对；Room 电视、生活信封不计；她按该场合翻过后清零，之后的新原话重新计。MA-B8：主人说话的轮次第一步带每轮提醒，生活闹钟和回顾轮次不带；提醒不进记忆采集。
- MA-C1：`pet_memory_browse` 的 `日记` 按日期翻到日记正文并分页。MA-C2：三个工具零命中时带提示。
- MA-D1：当面轮次进行中，到点的生活闹钟不投递；结束 5 分钟后投递一次。MA-D2：约定到点提醒一次，重启后不重复；只改正文、时间不变的更新不再提醒。MA-D3：约定超过 24 小时未提醒（包括生活暂停期间）→ 下一次开场块出现一次，再下一次不出现。MA-D4：已取消的约定不提醒。

行为清单全量和全量门禁在统一发测试版时由发布工作流跑；C4、C5 不跑。

**主人实测**（统一测试版发布后）：

1. 生活跑过一次晚上回顾后，第二天生活照常、回得不慢。
2. 在 DSH「当面」说一件事 → 新打开一个 Room，不提示关键词也能接上；本来开着的 Room 看到「别处的动静」后自己去翻、接上。
3. 当面聊天时，生活不插话；聊完 5 分钟后生活继续。
4. 让她记一个几分钟后的约定 → 到点生活里收到一次提醒。
5. 问她某天的日记写了什么，她能翻出来。

## 范围变化

- 合并：阶段 3「日记压缩」、阶段 4「想起」、阶段 5「注意力」合成一份方案、一次执行（主人要求）。
- 缩小：当面改用日记和情节；C12 的日记替换部分；C14、C15；一周试用和回退演练；积压补做与久别重逢的完整话术（只留开场块一行）。开着的会话改为只报动静（拍板点 4）。
- 原完成标准：阶段 3–5 的「真实流程」改为第 5 节的主人实测；「C14 达到止损线」「主人试用一周」不再适用。
- 对应场景：6（换窗口接续）、1/14（当面优先）、23（约定提醒）、25（久别重逢的一行）。

## 概念与扩展检查

- 新 Core kind `appointment-reminder`；`review-compaction-request` 加可选 `day`；新设置项 `memoryIdleRefreshHours`、`memoryOpeningTurns`、`memoryOpeningNotes`；新消息来源类型 `chatpet-hint`；新 Bank 只读 RPC `opening`；新 `companionPorts` 查询口 `faceBusyUntil`；新 Bank 只读 RPC `due_appointments`。均登记 `arch/storage.json` / `arch/layers.json`。
- 新的模型可见文本：A 的检查点、B 的开场块、每轮提醒和动静行、C 的工具描述和零命中提示、D 的约定提醒，均在第 1 节定稿。

## 执行结果

- A `4b482dd`：回顾日期随原请求落盘。生活回顾整理用固定检查点，短历史直接结清。无日期的旧请求仍走伙伴摘要。
- B `48c58ea`、`4670321`、`326e037`：用量账本判定闲置，会话可见面判定沿用和压缩后刷新，Bank 按原生轮次取近期原话。开场只追加并逐块复核，主人首步有提醒，别处动静按场合计数及清零。
- C `04bb6c8`：用 `MemoryRecords` 读取日记与日期索引，每页一篇。回想、翻看、人物工具按实际结果数给定稿提示，翻看的部分核验提示保留。
- D `bf8f915`、`611e9cc`：按原生前台轮次和结束后的安静期推迟新投递。Life 每分钟发现到点约定，投递前再查当前版本。提醒见原生输入后记 `delivered`，错过的约定见实际模型请求后记 `missed`。
- 旧实现核对 `326e037`：原架构 930 行的逐轮查询、`verifyRecall` 和按新块原位退休已删除，旧测量值仅保留解析兼容。859–864 行的伙伴准入和旧 home 交接、889–893 行的记录真源和回顾恢复、1035–1036 行的 C2/C3 继续适用。已将旧的自动取回互动事实测试切到主动回想，保留送达证据和重启验证。
- 文档 `37a6461`：同步四层记忆、存储拥有者、上下文契约、场景和检查表。新增链接与锚点检查通过。
- 实现调整：上游近期搜索固定最多 50 条，开场使用同作用域的时间查询并按回复的来源根归并轮次，支持设置到 100 轮。依主人确认补登记 `chatpet-hint`，更新旧测量、Memory 作用域和跨窗事实测试，并补计时器类型、Memory 台账模块及原生压缩夹具。定稿文案原样使用，持久格式在方案范围内。认识页后置，工作区外的收件箱未修改。
- 新增行为条目：MA-A1–A3、MA-B1–B8、MA-C1–C2、MA-D1–D4。筛选这 17 条运行索引，17 通过、0 失败。
- 第 5 节快测：`pnpm run build` 和 `pnpm run check:arch` 通过，两组 `node --test` 分别为 27 通过、0 失败和 60 通过、0 失败。另有 Memory provider 41 项通过。
- 本次快测使用合成数据和假模型。行为清单全量、`pnpm run verify`、C4、C5 留到统一测试版流程。主人实测待统一测试版。
- 审查返工 `dc6a850`、`3b9ed21`：核实原话和完成回复在同步采集时按本机时间追加，共享事实可晚挂，跳过后才用原话时间早停。动静逐会话尾扫到最早起点，上次发言逐会话取首条未排除的主人原话。MA-B9 用 1,000 条旧来源验证只逐条读取近期项、晚挂事实和一条截止边界。开场人物改为 `- 名字：目录`，MA-B1 同时验证 `pet_memory_people` 仍返回原格式。构建、架构检查、18 条 MA 行为、17 项上下文和旧会话测试及 41 项 provider 测试通过。

## 审查结论
