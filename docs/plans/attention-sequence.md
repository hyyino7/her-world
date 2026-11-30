# 独立个体阶段 2 · 顺序号

- 级别：大改（新增 Core 记录 kind；跨 Core、Emotion、Life、Body 四个模块；改轮次准入路径）
- 状态：已确认

依据：[阶段 2 顺序号](../product.md#阶段-2可信写入)、冲突场景 14 和核心场景 1（[核心场景](../product.md#核心场景)）、[架构 10.4](../architecture.md#individual-attention)、[10.8](../architecture.md#individual-ownership)、[10.9 C10](../architecture.md#individual-checks)、[合成一次发布的决定](../decisions.md#stage2-single-release)。

## 目标与外部变化

主人能感到的变化：**她不会被「晚到的旧想法」改回去。** 两处：

1. **心情**：生活轮比当面轮先开始、后结束时，生活轮结尾带回的心情不再盖掉当面刚写下的心情；主人在 Console 或她用情绪工具刚改过的心情，同样不会被更早开始的轮次盖掉。被拦下的那一轮不再发出表情动作，回复照常记进她的情绪经历。
2. **生活计划和闹钟**：主人刚让她换了事做（当面、Room 按钮、桌宠、Console 都算），或者当面、Console 刚改过计划和闹钟之后，她在这之前读到的状态就过时了。生活轮拿过时的判断去改计划、设或取消闹钟，会被拦下，并收到下面这条工具错误；她重读一次计划就能在同一轮里重新决定。已经接纳的活动按原回执继续，「聊完接着种」不受影响。

工具错误文案（发给模型，定稿）：

| 场景 | 文案 |
| --- | --- |
| 生活轮在主人动作之后、没有重读就改计划或闹钟 | `主人在你上次读计划之后又做了安排，你手上的判断已经过时。请先用 life_plan_read 读当前计划和状态，再决定要不要调整。` |

这条错误以普通工具错误的文字交给模型（DSH 只为宿主自己的错误类型提取结构化错误码，`app.asar!/dsh/node_modules/@deepseek-ai/dsh-tools/lib/pipeline.js:834-839,868-879`），内部记为 `STALE_REVISION`。

主人看不到的：Core 给每个绑定维护一个持久的、只增不减的顺序号。「当面」「生活」每一轮准入时领一个，主人的每次生效动作也领一个，以后的体验块和注意力状态也用这个号判断新旧（阶段 4、5）。

本单位不单独发版，随阶段 2 合成一次发布。

## 范围变化

产品原文要「晚到的旧结果不能覆盖新状态」。本方案只守心情和生活计划（含闹钟）两处，这是一个范围决定（拍板点 1）：其余会被跨轮写入的状态已有各自的保护，或者属于后面的单位，逐项写在「不需要守的状态」。场景 14 的「一个说完再接另一个」是阶段 5 注意力裁决的事，本单位只保证倒序完成时不被改回。

四问：没有替换或延期其他目标；闭环按「验收」走；原完成标准照算；对应冲突场景 14、核心场景 1。

## 现状（经挑刺核对）

- **没有顺序号**：源码和存储登记里没有按绑定计、跨重启的单调计数。绑定代次 `HomeBinding.generation` 只在进程内递增（`src/core/workspace.ts:81,144-155`）；Core 的 `stateRevision` 是经 `mutate` 写入的全库计数，只用于变更广播（`src/core/runtime.ts:129-135`）。
- **当面和生活是两个会话**（`src/core/companion-presets.ts:7-10`），共享身体、心情、计划和闹钟；生活 home 还能在步边界被主人输入接管（`src/core/native/agent.ts:270`、`vendor/dsh-world/lib/life/runtime.js:1038`）。
- **缺口 1 成立**：回合正常完成后，Emotion 在自己的队列里读**写入时**最新的心情，用那份快照的 revision 和 hash 写入本轮意图（`src/emotion/plugin.ts:116-153`、`src/emotion/state.ts:81`）。CAS 凭证是新的，内容却是旧轮的；现有测试明确断言「后完成的回复留下心情」（`tests/emotion/emotion-state.test.ts:106`）。
- **缺口 2 成立，且有旁路**：身体打断时写回执用 `intentChange=false`，计划修订号不推进（`src/living/plan/plan.ts:202-214,471-479`），旧 `expectedRevision` 仍能过 `update`/`control` 的检查（`src/living/plan/plan.ts:228,318`）。已有的局部保护：身体仍被主人占用时旧的 `resume` 被挡（`src/living/body/room.ts:920-923`），但占用一解除就挡不住；`plan_next`、`cancel_alarm` 会推进修订号（`src/living/plan/plan.ts:256-297`），但它们自己不带 `expectedRevision`，生活轮调用它们可以直接重设或取消主人刚改过的闹钟（`vendor/dsh-world/lib/life/runtime.js:361,383,995`，进 Her World 的写队列在 `src/living/plan/plugin.ts:349-355`）。旧 `life_plan_update` 还会经 `cancelPlanned` 清掉身体的返回点（`src/living/plan/plan.ts:249`、`src/living/body/room.ts:931`）。
- **轮次身份**：DSH 先写 `turn/start`，再走提示组装和 `agent/pre-step`，最后才到 Core 的 `observeInputs`（`src/core/native/agent.ts:247-274`、`src/core/native/conversation.ts:152-202`）。同一轮后续步骤还会再调 `observeInputs`，`NativeTurn` 按会话和原生轮号复用（`src/core/native/conversation.ts:151`）。Emotion 在 `turn/end` 按 `(sessionId, turn)` 调 `captureEmotionFooter`（`src/emotion/plugin.ts:236,266`）；计划工具在执行时有 `exec.agent`（`src/living/plan/plan-tools.ts:114-159`）。
- **主人动作的入口**：Room 模型工具 `room_action`/`room_garden`（`src/room/plugin.ts:156-175`）、Room 按钮（`src/room/plugin.ts:113-127`）、桌宠 `act`、睡眠和吃饭动画（`src/desktop/features.ts:170`、`src/desktop/platform/plugin.ts:613,756`）、Console 库存投喂 `consumeFood`（`src/living/economy/plugin.ts:458` → `src/living/body/room.ts:726-731`）、Console 的 `lifeAction`/`lifeControl`/`lifePreferences`（`src/living/plan/plugin.ts:775-817`）。它们最终都进 Body 或 Life 的写入口。顺手动作 `talk`、`lamp`、`visit`、`pet`、`poke`、`feed`、`water`、`play` 不打断计划（`src/living/body/room.ts:1079`）；菜园 `careNow`/`defer` 保留原活（`:1127-1146`）；库存投喂保存返回点、聊完回原活（`:374-385,726-731`）。
- **绑定比较**：Life、Body 用 `sameHomeBinding` 比较代次；Core 的 `NativeScope` 和 footer 校验只比 workspace、path、storageId、guest，区分不了 A→B→A 的两次 A（`src/core/native/conversation.ts:25,120`、`src/contracts/living.ts:30`）。

## 设计

### 1. 顺序号和凭证（Core）

- 新增 Core kind `companion-attention`，键 `storageId`，值 `{version:1, next}`。所有领号都在一个 Core 事务里读 `next`、写 `next+1`。
- **轮次领号**：「当面」「生活」伙伴会话的轮次，第一次进 `observeInputs` 并有输入被接受时领一个号，记在这一轮的 `NativeTurn` 上；同一轮后续步骤不再领。领了号但这一轮随后被拒或取消，号作废，不回收。Room 电视（当面预设但来源受限）和普通会话、guest 不领号。
- **凭证**：每个领了号的轮次在 Core 进程内有一张凭证 `{binding（含 generation）, sessionId, turn, admittedSeq, observedSeq}`，`observedSeq` 起始等于 `admittedSeq`。凭证按 `(sessionId, turn)` 保存，到这个会话再往后两轮时清掉（Emotion 的完成队列可能在下一轮开始后才处理上一轮）。换绑后仅保留在途旧轮的凭证给工具拒绝过期写入，轮次结束时清掉。
- **主人生效领号**：新增 `markOwnerEffect(binding)`，在主人动作**实际生效**时领一个新号，并把这个绑定的「最近主人生效号」更新为它（只增不减）。
- Core 新增公开接口（都在 `host.native.attention` 下，**新增**）：
  - `token(sessionId, turn)`：取那一轮的凭证；
  - `current(sessionId)`：取这个会话在途轮次的凭证（只给工具执行时用，工具在轮内执行）；
  - `observe(token)`：把凭证的 `observedSeq` 更新为当前已发出的最大号（重读状态时用）；
  - `markOwnerEffect(binding)`、`latestOwnerEffect(binding)`；
  - `issueSequence(binding)`：只发号，供心情守卫使用，最近主人生效号保持原值；
  - `stale(token)`：绑定（含代次）不同，或 `latestOwnerEffect > observedSeq`，返回 true。
- 重启后从持久的 `next` 接着发；内存里的凭证和「最近主人生效号」清空——重启前的在途轮次已随 DSH 结束，不会晚到。

### 2. 心情守卫（Emotion）

- Emotion 按工作区在内存里记「最后写心情的号」。
- 回合 footer：在 `turn/end` 调 `captureEmotionFooter` 的那一刻用 `token(sessionId, turn)` 取凭证，随意图一起进完成队列。出队写入时：凭证的 `admittedSeq` 小于「最后写心情的号」，且凭证与最后一次显式修改的凭证不同，就只记 `ledger.reply`。放行时照常写心情和发表情，心情写入号取原记录与 `admittedSeq` 的较大值。没有凭证（普通会话、领号失败）照原流程写，保留现有写入号。
- 显式修改（`pet_emotion_update` 工具、Console）：保留现有 revision 和 hash 校验。写成功后用 `issueSequence` 更新「最后写心情的号」，最近主人生效号保持原值。工具写入同时记录该轮凭证，供同轮 footer 通过守卫；Console 写入没有轮次凭证。

### 3. 计划和闹钟守卫（Life）

- **哪些写入要检查**：来自生活会话轮次的所有改计划或闹钟的入口——`life_plan_update`、`life_plan_keep`、`life_plan_control`、`life_read_segment`、`life_read_confirm`，以及上游的 `plan_next`、`cancel_alarm`。
- **怎么检查**：工具入口用 `current(exec.agent.id)` 取凭证，调用 `stale(token)`，并在 Life 写队列的第一个副作用前复核。过期就返回定稿文案，保留原计划和身体返回点。Body 生效后，`validate` 继续复核绑定、工作区和取消状态，再按回执保存或结算。
- **重读刷新**：`life_plan_read` 成功返回时调 `observe(token)`，所以她重读之后可以在同一轮里重新决定。
- **上游两件工具**（2026-11-30 Claude 调整）：上游给生活会话登记的 `plan_next`、`cancel_alarm` 在提交点只调用 Her World 的 `serializePlanChange(work)` 和 `host.isArchived(id)`，前者拿不到调用会话，后者在别处也被调用、不能借来抛错（`vendor/dsh-world/lib/life/runtime.js:147,379,404,529,998-1010`）。改为在**调用入口**拦：用 DSH 的工具守卫 `ctx.tools.guard`（现有写法见 `src/living/plan/plugin.ts:95`），对生活会话的这两件工具，`stale(current(agent.id))` 为 true 时返回定稿文案，工具不执行。残留窗口：入口通过之后、在 Life 写队列里排队期间主人恰好生效的那一次不会被拦（一般只有毫秒级），记进执行结果和架构 10.8，不改 vendor。当面会话的这两件工具走 Her World 自己的包装（`src/living/plan/plugin.ts:105-117`），按设计 4 记主人生效。
- **不检查的**：读计划；Life 自己的定时推进 `advance`、身体回执、唤醒结算（都是事实，不是旧判断）；当面会话和 Console 自己的计划写入（它们本身就是主人生效）。

### 4. 记录主人生效（Body、Life）

在动作**实际提交**、且不是拒绝、不是同请求重放、不是无变化时，调 `markOwnerEffect`：

| 入口 | 什么时候算主人生效 |
| --- | --- |
| Body：所有不是 Life 派工（`startPlanned`/`plannedCall`）的状态改变 | 非顺手动作的 `roomAction`/`act`、睡眠、库存投喂 `consumeFood`、菜园 `force` 和直接 `act`。顺手动作、菜园 `careNow`/`defer`、查询不算 |
| Life：当面会话的计划和闹钟写入 | `update`、`keep`、`control`、设或取消闹钟成功 |
| Life：Console 的 `lifeAction`、`lifeControl`、`lifePreferences` | 提交成功 |

集中在 Body 和 Life 的写入口记录，Room、桌宠、Console 的入口不用各自改（执行时先确认都经这两处；有绕过的就停下）。

### 5. 不需要守的状态

| 状态 | 理由 |
| --- | --- |
| 身体当前动作、已接纳的活动续做 | 主人占用期间生活派工被拒或等待（`src/living/body/room.ts:580-581,613-634`）；续做按原操作号和回执推进（`:367-385`），不是新决定。正是场景 1 的「聊完接着种」 |
| 钱包、菜园、读物 | 经济请求幂等、菜园 CAS 和不倒退、书签按内容版本取最大进度（`src/living/economy/store.ts:189-196,379,504-505`） |
| 生活状态段的互动事实确认 | 按事实 ID 单向确认，刷盘后才设已确认，重复确认幂等，旧轮写不回新事实（`src/living/prompt-context.ts:43,103`、`tests/core/interaction-context.test.ts:26`） |
| Life 唤醒结算 | 按消息、会话、轮号和 revision 核对原投递（`vendor/dsh-world/lib/life/runtime.js:75,789,839`）。过期规划的重试只可能投影一个新的「再考虑时间」，到时她会重读，不改计划内容 |
| 自述、日记的并发 | 回顾和 Console 同写自述属于场景 18，在阶段 3「真源切换」交付（记录写入改走 Memory、Console 保留并发版本检查） |
| 相册 | 收藏按附件去重，不覆盖描述；Life 删除后旧收藏可能重新插入，但生活系统消息一般没有可收藏的用户图片。跨轮删除优先不在本单位范围 |
| 绑定切换后的旧任务 | Life、Body 已用绑定代次守卫；本单位的凭证带代次，不扩大 Core 现有 `NativeScope` 的比较 |

## 改动范围

- 允许修改：
  - `src/core/attention.ts`（**新增**：计数、凭证、主人生效记录）、`src/core/native/conversation.ts`（领号、挂接口）、`src/core/native/agent.ts`（只在需要时传轮次信息）
  - `src/emotion/plugin.ts`、`src/emotion/index.ts`（显式修改路径）
  - `src/living/plan/{plugin.ts,plan.ts,plan-tools.ts}`、`src/living/body/{plugin.ts,room.ts}`
  - `arch/storage.json`（登记 `companion-attention`：`selector.table: records`、`owner`/`containerOwner: core`、`writers: ["core"]`）、R8 报告里需要的登记
  - `docs/architecture.md`（第 4 节拥有者表、10.4、10.8、10.9 C10 改成现行写法）、`docs/product.md`（当前状态一句；「每个单位必须通过的检查」里顺序号一行的往返口径，见「验收」）
  - 测试：`tests/behavior-list/attention-sequence.test.mjs`（**新增**）、`tests/behavior-list/index.json`、`tests/emotion/emotion-state.test.ts`（「后完成留下心情」改为按号判断，`decision` 写「经拍板改变」）、受影响的 `tests/core/*`、`tests/life/*`
  - `dist/src/**` 中对应的构建产物（照常提交，不计阈值）；本方案「执行结果」
- 不改：`src/core/storage-migration.ts`、`src/core/storage.ts`、`src/core/workspace.ts`、`scripts/lib/offline-backup.mjs`、`vendor/**`；`life.json`、`control.json`、情绪 `state.json` 的格式。Room、桌宠、Console 的入口文件原则上不改（见设计 4）。
- 必须复用：`CoreStore.transaction`、`put`；Life 的写队列和 `validate` 贯穿；Emotion 的 `turn/end` 捕获点和完成队列；Body 的顺手动作名单；`sameHomeBinding`。
- 这次不做：体验块、注意力裁决、步骤边界暂停（阶段 4、5）；场景 18 的自述并发（阶段 3）；号不进模型请求。

## 特殊情况

- **两个当面输入同时到达**：各自领号；心情按准入先后取后准入那一轮的。谁先回应由阶段 5 决定。
- **领号或记生效时写库失败**：这一轮或这次动作不领号，照常运行；守卫对没有凭证的写入放行（等于现状），记一条警告日志 `Companion attention sequence unavailable`。
- **被拦的生活轮**：工具返回定稿文案；她重读后同一轮可以再提交，再被拦（主人又动了）就再读。
- **取消、拒绝的轮**：号作废，凭证在 Emotion 那边因为不是 `completed` 本来就不提交；计划工具检查 Abort。
- **重启**：计数接着发，内存记录清空。
- **换绑、A→B→A**：号按 `storageId` 分开；凭证带代次，换绑后旧凭证一律算过期。
- **离线恢复**：`companion-attention` 不在恢复保留名单里。恢复到较早的备份时，计数回到备份时的值，备份里没有这条记录时从头开始。所以「只增不减」只在一条连续的存储历史里成立。恢复要求先停 DSH，内存记录清空，本单位的两处守卫不受影响；阶段 4、5 用这个号时要在各自方案里写明恢复后的处理。
- **降级到 0.11.0**：0.11.0 按 kind 精确查询、`put` 只动指定行（`v0.11.0:src/core/storage.ts:169-187`），不读不删 `companion-attention`，守卫消失、行为回到现状；升回来接着原来的 `next`。旧版离线盘点会把它列进未知 kind（`v0.11.0:scripts/migrate/inventory.mjs:12,26-29`），只是报告。

## 概念与扩展检查

- 新增概念：顺序号、轮次凭证、主人生效。沿用架构 10.4、10.8 的「注意力顺序号」说法；新 kind `companion-attention` 执行前查 R8 报告并登记。
- 拥有者：`companion-attention` 归 Core，只有 Core 写；凭证和「最近主人生效号」归 Core，只在内存；「最后写心情的号」归 Emotion，只在内存。
- 层间接口：第一层 Core 新增 `host.native.attention`；Emotion（第一层）、Life 和 Body（第二层）向下调用，方向合规；不新增服务、事件和依赖，`arch/layers.json` 不变。不经 `world.changed` 传递生效信息。
- 以后的消费者：体验块（阶段 4）、注意力状态（阶段 5）。
- 对应用户场景：冲突场景 14、核心场景 1。

## 批次

| 批 | 内容 | 快测 |
| --- | --- | --- |
| 1 | Core：计数、领号、凭证、主人生效、存储登记 | `pnpm run build`；受影响 `dist/tests/core/*`；`node --test tests/arch/storage-locations.test.mjs`；`pnpm run check:arch` |
| 2 | 心情守卫 | `dist/tests/emotion/*` |
| 3 | Body、Life 记主人生效；计划和闹钟守卫 | 受影响 `dist/tests/life/*`；`pnpm run test:native-life`（已知夹具问题，失败须与 main 一致） |
| 4 | 行为清单和文档 | `pnpm run build && pnpm run test:behavior-list` |

## 拍板记录

主人 2026-11-30 拍板：**全部按推荐**。以下各条均按推荐项执行。

1. **守哪些状态**：推荐**心情、生活计划和闹钟**。其余状态已有保护或属于后面的单位，见「不需要守的状态」。备选：再加自述并发（场景 18，和阶段 3 重复）、相册删除优先。
2. **什么算「过时」**：推荐**主人在她上次读计划之后又做了生效的安排**——主人动作在生效那一刻领号，生活轮的号从准入或最后一次 `life_plan_read` 算起。她重读一次就能在同一轮里重新决定。备选：按整轮开始算（被拦的那一轮只能放弃，要等下一轮）。
3. **什么算主人生效**：推荐**改变身体安排的动作、库存投喂、当面和 Console 的计划闹钟修改**；聊天、顺手动作（摸摸、戳戳、免费投喂等）、菜园「顺手照看」不算。备选：所有主人动作都算（更保守，但被拦的生活决定更多）。
4. **被拦的心情轮**：推荐**不写心情、不发表情动作，回复照常记进情绪经历**。备选：心情不写，表情照发。
5. **「最后的号」和凭证放哪**：推荐**内存**，只有计数持久。重启后没有重启前的在途轮次。备选：持久化（要改情绪或计划文件格式，旧版会读到）。
6. **领号失败**：推荐**照常运行、守卫放行**。备选：拦下这一轮。

## 验收

**快测**：见「批次」。

**合并前**：`pnpm run build && pnpm run test:behavior-list`；`pnpm run check:arch`。

**新增行为清单条目**（`tests/behavior-list/attention-sequence.test.mjs`，`l1Stage` 用「阶段 2」）：

- SEQ-1 计数跨重启递增，A→B→A 回到 A 接着发；领了号又被拒的轮，号不回收。
- SEQ-2 心情不被晚到的生活轮盖掉：生活轮先开始 → 当面轮以「开心」结束 → 生活轮以「无聊」结束 → 心情仍是「开心」，生活轮的回复进了情绪经历，没有发表情事件。
- SEQ-3 显式修改不被更早的轮盖掉：生活轮开始 → Console 把心情改成「平静」→ 生活轮以「兴奋」结束 → 仍是「平静」。
- SEQ-4 两个当面轮倒序完成：心情取后准入的那一轮。
- SEQ-5 计划不被旧判断改回：生活轮读计划 → Room 按钮让她去沙发（非顺手动作），计划被打断置为暂停，主人占用随后解除 → 生活轮不重读、用旧修订号 `life_plan_control` 恢复 → 被拒，工具结果是定稿文案；计划仍暂停，身体返回点没被清掉。
- SEQ-6 重读后同一轮可以决定：接 SEQ-5，生活轮 `life_plan_read` 后再提交 → 成功。
- SEQ-7 闹钟旁路：当面设了闹钟 → 更早读过计划的生活轮调 `plan_next` 或 `cancel_alarm` → 被拒，闹钟保持当面设的。
- SEQ-8 场景 1：生活派工种地 → 主人当面聊天、摸摸、库存投喂 → 聊完同一操作号接着种，作物只结算一次；期间没有生活决定被拦。
- SEQ-9 领号失败放行：模拟 Core 写失败，聊天照常，守卫不拦。

`tests/emotion/emotion-state.test.ts:106` 的「后完成的回复留下心情」改为按号判断。

**C10**：SEQ-2 到 SEQ-7 即架构 C10 的「顺序号部分」，在 10.9 指向这些条目。

**往返**：本单位只新增 kind，旧版会读的数据都不改，按[往返条件](../product.md#每个单位必须通过的检查)不实做往返，执行结果附 `git diff v0.11.0..HEAD -- src/core/storage.ts src/core/storage-migration.ts src/core/workspace.ts` 为空的证据；产品检查表里顺序号一行的两个 ✓ 改成这个口径。阶段 2 合成候选仍按决定跑一次 C4，覆盖全部改动。

**真实流程**（阶段末合成实测时由主人走）：她正在做一件生活安排的事 → 主人在 Room 让她坐到沙发上、聊两句 → 当面先聊完，生活那一轮后返回 → 她仍坐在沙发上、心情是聊完后的心情 → 重启 DSH 后问她现在在做什么、心情怎样，回答和刚才一致。计数继续递增由 SEQ-1 覆盖。

## 执行结果

- 已按 4b58e70 调整。上游 `plan_next`、`cancel_alarm` 通过 `ctx.tools.guard` 在入口检查。若主人恰好在入口放行后、队列执行前生效，该次上游写入仍可能执行，已记入架构 10.8。
- 第 1 批 `bf58ece`。Core 事务发号、保存轮次凭证、登记新 kind。`pnpm run build`、`node --test dist/tests/core/*.test.js`（94 项）、`node --test tests/arch/storage-locations.test.mjs`（8 项）、`pnpm run check:arch` 均通过。
- 第 2 批 `247b421`。Emotion 按准入顺序保护心情，显式修改发号，旧回复照常记入近期经历。改断言先复现覆盖。`pnpm run build`、`node --test dist/tests/emotion/*.test.js`（3 项）、`pnpm run check:arch` 在修复后通过。
- 第 3 批 `8a816d1`。Body、Life 在动作提交时发号，生活写入口复核，读计划刷新凭证，Core 按同会话实际轮次保留凭证。`pnpm run build`、`node --test dist/tests/life/*.test.js tests/life/*.test.mjs dist/tests/core/attention.test.js`（158 项）、`pnpm run check:arch` 均通过。
- 第 4 批 `bc3d41b`。新增 SEQ-1 至 SEQ-9，更新架构的拥有者、守卫和 C10，更新产品的当前状态及往返口径。定向 `node --test tests/behavior-list/attention-sequence.test.mjs` 通过 9 项。`pnpm run build && pnpm run test:behavior-list` 首轮通过 208 条、两条夹具缺接口，补齐后索引 11 项和行为清单 210 条全通过。架构检查仍为新增 0、消失 0。
- SEQ-4 的 `decision` 记下经拍板改变的断言。`tests/emotion/emotion-state.test.ts` 由后完成的回复留下心情改为后准入的轮次留下心情，并核对晚到旧轮的经历。
- 计划控制守卫沿用仓库里的工具名 `life_activity_control`，对应方案所写的 `life_plan_control`。定稿文案已由 SEQ-5、SEQ-6、SEQ-7 核对。
- 清单外机械改动一。`tests/regressions/audit-r6-memory-scope.test.mjs` 的合成宿主补 `homeScope`，用夹具自己的绑定版本返回代次，M2A-26 原断言通过。
- 清单外机械改动二。`tests/room/room-garden-tool.test.mjs` 的合成宿主补 `markOwnerEffect` 接口，3-ROOM-GARDEN-01 原断言通过。同样的接线补在范围内的 `tests/life/` 的 body、clock-intent、desktop-integration 和 domain-integration 夹具。
- 往返代码证据。`git diff --exit-code v0.11.0..HEAD -- src/core/storage.ts src/core/storage-migration.ts src/core/workspace.ts` 无输出，退出码 0。0.11.0 按 kind 精确查询，忽略新记录。
- `pnpm run test:native-life` 构建通过，隔离夹具退出 1，原因是仅登记 `standard`，报 `agent-preset/not-found`、缺 `chatpet-companion-life`。与 main 已知失败形态一致，夹具及预设入口与 main 的 diff 为空。
- 本单位按上述口径免做实际换包往返。阶段 2 合成候选再跑 C4 和主人真实流程，发行全量门禁留到发行工作流。
- 临时文案无。

### 返工记录

- `b17d881`：Core 和 Emotion 分开记录心情写入与主人生效。同轮 footer 保留显式写入号，照常写心情和发表情。SEQ-3、SEQ-10、SEQ-11 通过。
- `b90f625`：Life 把过期检查放在首个副作用前，Body 生效后只复核绑定、工作区与取消，按回执保存或结算。SEQ-12 至 SEQ-16 覆盖替换、暂停、恢复、取消、片段和书签。
- `6696e4b`：Body 按菜园任务状态及实际打断记录「直接去」，同请求纯重放保持生效号。SEQ-17、SEQ-18 通过。
- `2e068c5`：Core 保留在途旧凭证供写入口判过期，SEQ-1 覆盖 A→B→A 后拒绝计划写入及两种闹钟写入，SEQ-9 继续覆盖领号失败时放行。
- `4c1ee4a`：`host.native.attention` 只暴露七个公开方法，由 Core 快测核对。SEQ-5 用真实库存投喂建立非空身体返回点并比较拦截前后。
- `feb15f5`：首轮快测发现结束未领号轮次时也查了绑定，五条 Life／Memory 集成测试失败。改为仅持有在途凭证的轮次在结束时查询绑定。
- `pnpm run build` 通过。Core、Emotion、Life 和 Room 指定快测复跑 255 项通过，0 失败。 `pnpm run check:arch` 两份基线通过，均为新增 0、消失 0。
- `pnpm run build && pnpm run test:behavior-list` 通过。索引检查 11 项、行为清单 219 条均通过，0 失败。
- 上游闹钟仍在入口复核，队列窗口沿用已记录的约束。未运行全量门禁、C4 和主人真实流程。临时文案无。

## 审查结论

第一层 Codex 只读审查 + 第二层 Claude 核实（2026-11-30，`2f11d14`）。快测 192 项、`check:arch`（新增 0、消失 0）、行为清单 210 条全部通过；`test:native-life` 失败形态与 main 一致（`agent-preset/not-found`，只有 `standard`）。两份清单外夹具（`audit-r6-memory-scope`、`room-garden-tool`）核对为只补合成宿主接口、原断言未动，验收认可，不用返工。

### 必须修

1. **情绪显式修改被当成「主人生效」，她会被自己的动作拦下，还收到不实的原因。** `src/emotion/plugin.ts:105-110`（`:108`） 在 `pet_emotion_update` 和 Console 写心情成功后调 `markOwnerEffect`。生活轮也能用这个工具（`src/living/plan/tool-policy.ts:71,82` 给 life 分支 `emotionUpdate.tool:true`）。触发：生活轮读计划 → 自己调 `pet_emotion_update` → 再 `life_plan_update`，`stale()` 为 true，返回「主人在你上次读计划之后又做了安排」，但主人什么都没做。同一轮如果先用工具、末尾又写 footer，footer 的 `admittedSeq` 小于工具领的号（`src/emotion/plugin.ts:137-141`，判断在 `:138`），她这一轮的表情动作也被静默丢掉。这违背拍板点 3（情绪修改不在「主人生效」里）和「被拦要如实告诉原因」的设计。改法：情绪显式修改只领一个**不计入**「最近主人生效号」的号（Core 增加只发号的方法，或让 `markOwnerEffect` 之外另有入口），只用于心情守卫；同一轮自己的工具写入不挡同一轮的 footer（例如记下写入的凭证，同一凭证的 footer 放行）。Console 改心情同样不计主人生效。补行为测试：生活轮调情绪工具后同轮提交计划成功；同轮工具 + footer 时表情照发。架构 10.4「显式修改成功也领号」一句同步改。

2. **Body 已经生效后，Life 仍可能报 `STALE_REVISION`，并声称没有任何影响。** `src/living/plan/plan.ts:250-257`（`commit`：`cancelPlanned` 之后又 `validate()`）、`plan.ts:339-346`（`control`：`pausePlanned`/`resumePlanned`/`cancelPlanned` 之后又 `validate()`）、`src/living/plan/plugin.ts:716-719`（`life_read_confirm`：书签提交后 `admit();guard()` 再次检查过期）。拦截时 `reject('STALE_REVISION',…)` 带 `effect:'none'`（`tests/behavior-list/attention-sequence.test.mjs:132` 断言的就是这个契约）。触发：Body 已取消原执行、清掉返回点（或已推进书签），随后主人生效号在 Life 保存计划前推进，她收到「判断已过时、没有影响」，实际身体或书签已经改了，计划却没跟上。改法：过期检查只放在第一个副作用之前（进入 Body 调用前判一次）；Body 生效之后的 `validate` 只查绑定和取消，不再查过期。补测试：Body 提交后主人生效，计划照常保存（或如实结算），不出现 `effect:'none'` 的过期错误。

3. **菜园「直接去」复用延后任务时，计划被打断却没记主人生效。** `src/living/body/room.ts:1158-1163,1186-1188` 只用本次请求号查旧回执判断是否「重放」。新的 Room 请求选「直接去菜园」时，上游复用原任务、撤掉延后并提升优先级，结果带 `reused:true`（`vendor/feiyu-room-template/src/garden-autonomy.js:418-430`）；`prior` 查不到、`reused` 为 true，`ownerEffect` 不调用。而 `room.ts:1177-1180` 在这条路径上已经 `interruptPlanned` 打断了生活计划。较早读过计划的生活轮之后仍能用旧判断改计划。改法：按任务实际是否改变（优先级提升、或本次打断了计划）判定生效，不靠请求号推断；`interruptPlanned` 发生的分支一律记生效。补测试覆盖「延后后用新请求号强制」。

4. **A→B→A 后，旧轮在工具入口取不到凭证，按「领号失败」放行。** `src/core/attention.ts:32-39` 换绑时清空全部凭证；`current()`（`attention.ts:95-99`）先 `refreshBinding()` 再查，返回 `undefined`。计划工具（`src/living/plan/plan-tools.ts:131-139`）和上游闹钟守卫（`src/living/plan/plugin.ts:107-112`）只在拿到凭证时查 `stale()`；原生会话资格只比工作区、路径、`storageId`、访客（`src/core/native/conversation.ts:118-125`），不比代次。触发：生活轮在 A 开始 → 换到 B → 换回 A，旧轮仍在途时调计划工具，写入不被拦。方案「特殊情况」写的是「换绑后旧凭证一律算过期」，现实现做不到。改法：区分「从没领到号」和「凭证因换绑作废」——例如 `NativeTurn` 上保留该轮凭证、`current()` 返回它而不是清掉后返回空，由 `stale()` 按代次判过期；或在凭证作废时记下该会话轮次，入口按过期拒绝。补测试：SEQ-1 补「旧轮回到工具入口被拒」。

### 建议修（不阻塞）

- `host.native.attention` 直接暴露了 `CompanionAttention` 实例（`conversation.ts:104`），`admit`、`beginTurn`、`dropSession`、`clear`、`bindingCurrent` 都可被其他层调用。建议对外只给方案列的 `token`、`current`、`observe`、`markOwnerEffect`、`latestOwnerEffect`、`stale`（加上第 1 条新增的只发号方法）。
- SEQ-5 的 `interactionReturn` 相等比较可能是两个 `null` 相比（沙发指令本身会清返回点，`room.ts:1083`）。修第 2 条时先断言返回点存在再比较；电视不领号、领号后取消也补直接断言。
- 领号失败只有一条统一警告。可以保留定稿文案，附一个有限的原因码（计数损坏 / 写入失败），便于诊断。

### 复查

Claude 复查返工 `b17d881`…`00dbfa0`（2026-11-30）：4 条必须修和 2 条指定的建议修逐条核对已修好，对应测试是 SEQ-1、SEQ-3、SEQ-5、SEQ-10 到 SEQ-18；没有放宽断言，单个提交都在阈值内。复跑快测 285 项、`check:arch`（新增 0、消失 0）、行为清单 219 条全部通过。复查通过，可以合并。
