# 回顾驱动（独立个体阶段 3 第二单位）

- 级别：大改（第一次接管 vendor 模块；改架构检查工具、构建和打包检查；之后改回顾的发起、快照和完成判定）
- 状态：第一段和 B1 已验收。第二段 B2–B7 已实现并按审查返工，待复核和 C4 降级往返。

依据：[产品阶段 3「回顾驱动」](../product.md#阶段-3记忆合一)、[架构 10.7 边界](../architecture.md#individual-boundary)、[10.8 拥有者](../architecture.md#individual-ownership)、[10.9 C6](../architecture.md#individual-checks)、[10.12 上游代码的边界](../architecture.md#1012-上游代码的边界)、[要改就先接管](../decisions.md#vendor-takeover)。

前置：[记录库搬家](records-move.md)（`codex/records-move`，两层审查通过，0.12.0 已发布，待合并）。

## 目标与外部变化

这个单位做完后：

1. **回顾写到一半重启，不会重做也不会漏做。** 回顾进行到哪一步已经持久记在 `life.json`（投递前先落盘，`src/world/life/runtime.js:285-305`；启动时对账，`:1114-1143`），但回顾后的压缩请求只在内存里（`src/memory/batch.ts:127-131`），重启就丢。改完后压缩请求也落盘，重启后照样只做一次。
2. **回顾送不进去时不再卡住生活线。** 现在回顾投递在送入 DSH 前失败，`reviewWake` 会留着不删，`nextJob()` 见到它就不再排闹钟、问候和回顾（`runtime.js:317`，只有互动事实还能走），一直停到重启（原因见第二段 B2）。改完后闹钟按时响，回顾自己隔一会儿重试。
3. **自述快照不再被覆盖。** 现在每次投递回顾（包括重试）都把 `self.md` 复制到 `self.history/<日期>.md`，覆盖同一天已有的快照（`vendor/dsh-world/lib/self.js:27-36`，调用在 `vendor/dsh-world/lib/life/runtime.js:701`）。改完后同一天只留第一次的快照。
4. **闹钟工具在真正写入前复核顺序号。** `plan_next`、`cancel_alarm` 排队期间主人刚好生效了别的操作，这次写入会被拒绝，回复沿用现有的 `stalePlanMessage`（`src/living/plan/plugin.ts:112`）。

设置页的「每日回顾」时间、回顾页、报错文字都不变；没设时间就不发起新的自主回顾（`src/living/plan/library.ts:11-13`）。

## 分段

| 段 | 内容 | 现在的状态 |
| --- | --- | --- |
| 第一段 | A0–A3：复制接管 `vendor/dsh-world/lib/life/` 到 `src/world/life/`，只搬家 | 本方案定稿，拍板后执行 |
| B1 | 闹钟工具在提交点复核顺序号 | 本方案定稿，接在第一段后执行 |
| 第二段 | B2–B7：投递失败不卡住、快照只写一次、压缩请求落盘、C6 行为清单、C4 场景、文档 | 已按 Codex 摸底和挑刺修订（见下），已确认（拍板点 9–13），待执行 |

第二段拆出来的原因：挑刺发现运行时里回顾相关的写回和恢复路径比初稿列的多（`neverRan`、`putBack`、主人补写结算、打断标记、`recoveringAtStartup`、`lifeTransactionsBusy` 等），要先在接管后的代码上摸清。摸底后的结论见「第二段」开头。

## 范围变化

与[产品原文](../product.md#阶段-3记忆合一)相比：

1. **接管放第一层 `src/world/life/`**（拍板点 1）。原文写「接管进 `src/`」。Core（`src/core/records.ts:3-4`、`record-paths.ts:3`、`companion-foundation.ts:4`）、World 门面（`src/world/life.ts:1-5` 等）和 Memory（记录库搬家后的 `src/memory/records/journal.ts:2`）都在用它；放第二层会新增 18 条 R1 方向违规（内存模拟）。
2. **复制接管，vendor 原样保留**（拍板点 1）。vendor 里另有 7 个 JS、7 个 `.d.ts` 导入 `life/`，例如 `vendor/dsh-world/lib/worldSwitch.js:3-5`、`persona.js:2-3`、`console/snapshot.js:3`，其中前三个会经 `src/world/service.ts:1-12` 在运行时加载，不能原地改。
3. **接管提交可以用工具把上游已有的违规收进基线**（拍板点 2）。现行规则只允许删基线条目和纯搬家改键。
4. **闹钟工具的修法**（拍板点 3）：原文说「接管后顺带改」。当面路径的漏洞在 Her World 传进去的检查只核身份（`plugin.ts:114-127`），可以直接修；生活 home 那条注册路径在运行时内部（`runtime.js:998-1010`），要等接管后才能接进去。
5. **不另起回顾驱动，回顾凭证沿用 `life.json` 的回顾字段**（拍板点 9，取代拍板点 4、6、7）。原文要「停掉上游的回顾入口、由 Her World 发起回顾、回顾凭证持久化」。接管后运行时已是 Her World 自己的代码，不再有「上游」这个第二写者；`life.json` 里的 `review`、`pendingReviews`、`reviewWake` 三个回顾字段的唯一写者是 Living 的运行时（`life.json` 整个文件另有计划和 home 镜像的写入，`src/living/plan/home-store.ts:43-76`，不涉及回顾字段）。
6. **自述快照改为每天只写一次，不是不写**（拍板点 5）。原文完成标准写「`keepSelfCopy` 没有再写文件」。回顾提示词会引用这份快照（`locale/life/review-alarm.md:6`、`runtime.js:711-714` 传给 `reviewText`），停写会让她回顾时看不到开始前的自述。边界：快照是这个回顾日期**第一次尝试投递时**（`take()`，消息送出之前）的自述；那次投递失败、之后重试，沿用这份快照，不重写。两次尝试之间她改了自述，回顾看到的是第一次尝试前的版本，这符合「回顾开始前的自述」的本意。跨日补写时不一定是当晚的；降级期间旧版重投同日回顾仍会覆盖（旧版原样行为）。
7. **回顾后压缩的请求由 Memory 持久化，放新的 Core 记录 kind**（拍板点 10）。原文写「用一份持久的回顾凭证续做导出和压缩」，归 Life。不能放进已有的 `memory-batch` 行：0.13.0-rc.1、0.12.0、0.6.0 在每个合格轮次结束时都按白名单重建整行（`src/memory/batch.ts:272-283`，0.6.0 在 `:22-31`），新字段降级聊一轮就丢。
8. **C6 里「已入库、还没导出时中断，重启后只补导出」移到「真源切换」**（拍板点 11）：导出是真源切换才有的步骤，本单位没有可测的对象。
9. **加修一个现有漏洞，核对一个疑似漏洞**（拍板点 12）：回顾投递失败卡住生活线（B2，已复现）；凌晨回顾在重启补待办时日期算错（B5 先写测试核对，复现了就修）。都属于本单位「回顾写到一半不出错、按原日期完成」的范围。

四问：没有替换别的目标，「只补导出」延到真源切换（第 8 条）；闭环按本方案「验收」走；原完成标准（重启后按原日期只完成一次、历史日记不被覆盖）照算，「`keepSelfCopy` 不再写文件」按第 6 条改为「同一天的快照只写一次」；对应[独立个体核心场景](../product.md#核心场景-1) 9（每晚回顾）、16（换绑后旧回顾不替新伙伴写日记）、19（日记写失败或断电后按原日期补、同一天只有一篇、历史不被覆盖；其中「只续做导出」到真源切换）。

## 改动范围

### 第一段：接管生活运行时（只搬家）

接管对象：`vendor/dsh-world/lib/life/` 整个目录，29 个文件、2813 行，其中 15 个 JS（`runtime.js` 1192 行），以及手写声明 `.d.ts`。复制的是**本仓库当前的字节**（vendor 里已有登记过的本地改动，见 `vendor/dsh-world/origin.json:162-227` 的 `adaptations`）。

**提交 A0 —— 架构检查支持接管（改工具）**

- 现状：复制到 `src/world/life/` 后，R1–R4 新增 0，R8 新增 22 条（11 组双向重复定义，涉及 `runtime.js`、`runtime.d.ts`、`alarm.d.ts`、`photos.js`、`types.d.ts` 与 Her World 现有的计划、照片、行为、互动词表）。`--write-baseline` 拒绝任何新增（`scripts/arch/lib/ratchet.mjs:35`），`--move` 只能给已有条目改键（`scripts/arch/lib/move.mjs:63-87`）。
- 新增 `pnpm run check:arch -- --write-baseline --adopt <对照>`。对照是 JSON 对象，一项「vendor 目录 → src 目录」，路径约束沿用 `move.mjs:6-20`。工具做三件事：
  1. 核对 src 目录和 vendor 目录的文件一一对应，内容逐字节相同，只允许三类差异：跨目录的相对导入改成 `#dsh-world/<名>`、`messages.js` 的模板定位那一行、无其他。多文件、少文件、其他改动都拒绝。
  2. 只放行「把 vendor 目录的文件放到 src 目录」这一变化引起的 R8 新增；R1–R4 的任何新增、和接管目录无关的任何新增照旧拒绝。
  3. 和棘轮一样整组比较后才写盘（`ratchet.mjs:22-39`）。
- 新增 `tests/arch/baseline-adopt.test.mjs`：放行接管产生的 R8；拒绝 R1–R4 新增；拒绝无关新增；拒绝内容改过、多出或缺少的接管文件。
- `docs/decisions.md` 新增决定「接管 vendor 模块时用 `--adopt` 把它已有的违规收进基线」；`AGENTS.md` 禁改条目的基线一行加上 `--adopt`（用在接管提交）。

**提交 A1 —— 复制进 `src/world/life/`（只搬家）**

- 新增 `src/world/life/`：29 个文件原样复制，只改：
  - 跨目录相对导入改为 `#dsh-world/<同名，不带后缀>`：`runtime.js:6-12` 的 `hostContract`、`faults`、`self`、`timeContext`、`sourceArchive`、`worldPrompt`、`worldScope`，`alarm.js:1`、`messages.js:3-4`、`home.js:2-3`、`journal.js:1`、`toolRegistry.js:1-2`、`tools.js:3`、`lifeStore.js:4`，以及 `.d.ts` 里的 `../types.ts`、`../faults.ts` 等（`runtime.d.ts:3-5`、`notify.d.ts:2`）。
  - `messages.js:6` 的默认模板：`new URL('../templates/alarm.md', import.meta.resolve('#dsh-world/faults'))`。原来的相对路径搬走后会指错，`src/` 和 `dist/src/` 的层级也不同；新写法在两处都已验证能找到 `vendor/dsh-world/templates/alarm.md`。
- 新增 `src/world/life/origin.json`：上游仓库、提交号、版本、许可，每个文件对应的 vendor 路径、vendor 当前 sha256 和改过的行。`THIRD_PARTY_NOTICES.md:91-101` 的 dsh-world 一条补「`lib/life/` 已接管到 `src/world/life/`，来源记录见包内 `dist/src/world/life/origin.json`」。
- **构建**：不开 `allowJs`（开了会从 JS 重新生成 `.d.ts`，丢掉手写的 `LifeDeps` 等类型，还会把 `sourceArchive.js` 和 Room 的 vendor JS 输出到 `dist/vendor`）。改为新增 `scripts/build/copy-taken-over.mjs`：把 `src/world/life/` 下的 `.js`、`.d.ts` 和 `origin.json` 原样复制到 `dist/src/world/life/`；`package.json` 的 `scripts.build`（`package.json:88`）在 `tsc` 之后调用它。TS 代码导入时继续用手写声明，`tsconfig.json`、`tsconfig.build.json` 不改。
- **打包检查** `scripts/checks/check-runtime-package.mjs:72-76`：现在要求每个构建产物（含 `.d.ts`）都有同名 `.ts` 源文件；改为接管目录下按同名同后缀的源文件判定。另加一条：包里能加载 `dist/src/world/life/messages.js` 并读到默认模板（现有静态检查只认 `import.meta.url` 写法，`:80-97,147-172`）。
- 基线：`pnpm run check:arch -- --write-baseline --adopt <对照>`，收进 22 条 R8。
- 这一步还没有任何地方导入新副本。

**提交 A2a、A2b —— 源码导入改指向副本（只改导入）**

16 个源码文件，按目录拆成两个提交（每个不超过 15 个文件）。能用 World 门面的改用门面（`src/world/life.ts`、`photos.ts`、`reflection.ts` 已有的导出），不再扩大对接管目录的直接依赖：

- A2a（第一层）：`src/world/life.ts:1-5`、`src/world/photos.ts:1`、`src/world/reflection.ts:2`、`src/world/usage.ts:1,2,4`（门面本身改指向 `./life/<名>.js`）；`src/core/tables/companion-ports.ts:3`、`src/core/companion-foundation.ts:4`、`src/core/record-paths.ts:3`、`src/core/records.ts:3-4`、`src/core/album-tools.ts:9`；`src/memory/records/journal.ts:2`、`src/memory/records/companion-writing.ts:4`。
- A2b（第二层）：`src/living/economy/adoption.ts:4`、`src/living/plan/home-store.ts:2-4`、`src/living/plan/plugin.ts:5,16,17,46`、`src/living/plan/library.ts:1`、`src/living/plan/plan.ts:3`。

**提交 A3 —— 脚本和测试导入改指向副本（只改导入）**

- 3 个脚本：`scripts/checks/lib/c4-scenario-life.mjs:11`、`scripts/lib/check-life-review.mjs:7`、`scripts/fixtures/synthetic-companion.mjs:18`。
- 9 个测试：`tests/behavior-list/entries-lifecycle.test.mjs:16`、`tests/behavior-list/companion-preset.test.mjs:158,185,317`、`tests/room-migration/harness.mjs:3`、`tests/core/usage-coverage.test.ts:5-6`、`tests/living/living-lifecycle.test.mjs:14`、`tests/life/life-fact-runtime.test.mjs:6-7`、`tests/life/life-source-adapter.test.mjs:9`、`tests/life/life-review-runtime.test.mjs:1,7-10`、`tests/regressions/audit-r2-life-files.test.mjs:6`。
- 和构建后插件交互的 `.mjs` 测试、脚本一律从 `dist/src/world/life/` 导入：`lifeStore.js` 用模块级 `WeakMap` 记录读到的字段（`vendor/dsh-world/lib/life/lifeStore.js:12-22,153-190`），一份模块读出的对象交给另一份写回，删字段可能不生效。
- C4 的 `c4-scenario-life.mjs` 按安装包实际有的路径选（旧包 `vendor/dsh-world/lib/life/`，新包 `dist/src/world/life/`），写法与记录库搬家的 `c4-data.mjs` 一致。

**第一段完成标准**：行为清单全绿，`tests/behavior-list/*.test.mjs` 只有导入行变化；`grep -rnE "#dsh-world/life/|vendor/dsh-world/lib/life/" src scripts tests` 只剩 C4 旧包分支和说明注释；运行时只有 vendor 的 `worldSwitch`、`persona`、`console/snapshot` 仍加载 vendor 的 `life/`，它们和 Her World 的 Life 之间不互传 `lifeStore` 读出的对象（执行时核对并写进执行结果）。

### B1 —— 闹钟工具在提交点复核顺序号（改逻辑）

- 两条注册路径都要接：
  - 当面路径 `src/living/plan/plugin.ts:114-127`：入口取到的注意力凭证带进排队的 `validate`，提交点再调 `attention.stale(token)`。
  - 生活 home 路径在接管后的 `src/world/life/runtime.js:998-1010`：运行时的 `deps` 新增可选的 `validatePlanChange(agent)`，在队列内的 `validate` 里调用（`runtime.js:363,385` 是队列内执行点）；Her World 在 `plugin.ts` 创建运行时的地方（`:308-366`）传入，同样捕获入口凭证、提交点复核。
- 写法复用 `src/living/plan/plan-tools.ts:131-145` 的 `checkFresh`；保留现有的取消信号和归档检查。
- 行为清单新增两条（编号取 `tests/behavior-list/index.json` 现有 SEQ 之后的空号，`SEQ-8` 已占用）：当面、生活 home 各一条，`plan_next` 排在主人队列里时主人生效一次操作 → 不写入、回复过期提示。复用 `tests/behavior-list/attention-sequence.test.mjs:53,65-67` 的夹具。
- `docs/architecture.md` 10.8「入口放行后……仍可能执行」一句改为现状。

### 第二段：回顾驱动（修订版）

**摸底结论。** 接管后的运行时已经把回顾做成了一套落盘安全的流程，不需要另起一套：

- `life.json` 里的 `review`（下一次日程）、`pendingReviews`（按日期的待办，含重试次数和故障）、`reviewWake`（在途回顾的日期、会话和消息）、`delivering`（通用投递回执）就是回顾凭证（`src/world/life/types.d.ts:40-62,86-96`）。写入走临时文件、`fsync`、改名（`src/world/life/lifeStore.js:60-92,169-177`），投递前先落盘（`runtime.js:285-305`），原生消息确认后才追加 `wakes.jsonl`（`:207-214`），轮次结束按原消息核对日记（`finishReview`，`:637-685`），启动时对账、补回已投递但日记缺失的日期（`:1114-1143`）。
- `life.json` 就在被绑定的工作区里（`.chatpet/data/life/`），天然按绑定隔离；换绑后旧工作区的回顾状态留在旧目录，换回后由 `start()` 对账续做（`src/living/plan/plugin.ts:248-276`、`runtime.js:249-284`）。
- 完成判定本来就是 Her World 的：`reviewDiaryStatus`（`src/living/plan/review-completion.ts:9-33`）按原生 `write` 调用和文件内容判定。
- 「上游自己发起回顾」在接管后已不存在：Her World 运行时用的是 `src/world/life/` 副本；vendor 里仍被加载的 `worldSwitch`、`persona`、`console/snapshot` 都不创建运行时、不发起回顾（第一段验收已核实）。

真正的缺口有三个：回顾后压缩请求只在内存；自述快照会覆盖；投递失败会卡住生活线。另有一个疑似：凌晨回顾在重启补待办时日期可能算错。第二段修这些，加上检查和文档。

**提交 B2 —— 回顾投递失败不再卡住生活线（修 bug，先写失败测试）**

- 现象（Codex 已用实际运行时、内存 store 和假时钟复现）：Her World 开着 `requirePlanningDecision`（`src/living/plan/plugin.ts:366`），并注入了 `reviewDiaryStatus`（`:352`）。回顾投递的回执不带规划版本（`expect` 只给非回顾、非事实任务记 `planRevision`，`runtime.js:293-296`）。所以 `say()` 在 `expect` 之后抛错时，`undefined` 和任何数值版本比较都不相等，总走「投递确认失败」分支（`runtime.js:578-584`）：清了 `delivering`，`reviewWake` 留着。`nextJob()` 见到 `reviewWake` 就不再排闹钟、问候和回顾（`:317`），直到重启由 `finishReview(..., 'aborted')` 清掉（`:1120-1125`），原日期留为待补。
- 先在 `tests/life/life-review-runtime.test.mjs` 写会失败的测试，覆盖三种情况，都用 Her World 的配置（`requirePlanningDecision: true`、注入 `reviewDiaryStatus`）：
  1. 消息**没送入** DSH（`steer` 之前抛错）→ 之后到点的闹钟按时投递；回顾按自己的重试时间再投一次，原日期不变；连续失败和跨日时日程不丢。
  2. 消息**已入队、还没准入**（`steer` 成功、`flush` 在原生 `user/message` 之前抛错）→ 不重投，只出现一条同日回顾，准入后正常结算。
  3. 消息**已准入**（原生 `user/message` 已有、`flush` 抛错）→ 保留 `reviewWake`，轮次结束按原消息结算（现有行为，作为回归）。
- 修法：
  - `sayOwn` 的失败分支（`runtime.js:575-596`）改为直接调用 `reconcile(agent)`（`:249-284`），不另写一套判断。`reconcile` 已经覆盖全部去向：原生日志里有这条消息 → `confirmed()`（已准入）；还在队列（`queued()`，`:155`）**或会话仍在运行**（`agent.status === 'running'`，一轮可能已把消息取出、还没开始第一步）→ 保留 `delivering` 并 `watchStall`，之后由轮次事件结清：原生 `user/message` 到达走 `confirmed()`，轮次结束时消息不在队列走 `neverRan()`（`:1082-1088`）；两者都不是 → `neverRan()`，删掉同一消息的 `reviewWake` 再放回（`:217-243`）。具体做法：
    - 失败点按「消息是否已交给 `say()`」一分为二，用局部标记 `steering`（`expect()` 正常返回之后、调用 `say()` 之前置真）区分；`agent` 和 `messageId` 提到 `try` 外。
    - **`steering` 为假**（`home.open()`、`take()`、建消息或 `expect()` 中途失败，包括 `expect()` 里登记回执之前 `prunePlanningRecovery()` 的写盘 `:287` 和登记之后的落盘 `:304`）：消息从没送出，一律「确认没送入」——内存里的 `delivering` 若是这条就 `settle()`，同一消息的 `reviewWake` 删掉，按下一条的放回规则放回，`record(() => store.write(state))`。不调 `reconcile`。
    - **`steering` 为真且 `state.delivering?.messageId === messageId`**：`await reconcile(agent)`，由它分「已准入 / 仍在队列或会话在运行 / 没送入」。
    - **`steering` 为真且 `delivering` 已不是这条**：事件回调已经 `confirmed()` 或 `neverRan()` 结清过，不再放回，保留 `reviewWake`（若还在），`timer.arm()`。
    - 原来按规划版本判断的分支删掉：版本变化的处理已在 `neverRan` 里（`:223-229`，只对带 `planRevision` 的任务比较），问候的语义不变；修后问候在「仍在队列」时也不再重投（原来同样会重复，顺带修正，B2 测试加一条问候的回归）。
  - 回顾「确认没送入」的放回（`sayOwn` 的放回闭包 `:711` 和 `neverRan` 的回顾分支 `:236-237` 两处，抽成同一个函数）在 Her World 配置下（注入了 `reviewDiaryStatus`）改用 `pendingReviews[].retryAt`（`nextJob()` 已按到期时间和闹钟比较，`:318-322`）：不再调用和闹钟共用的投递退避 `timer.failed()`（`alarmTimer.js:9`），也不再把放回的回顾写进 `state.review`（会覆盖下一次日程）。重试间隔沿用日记补救的 60 秒（`runtime.js:668`），次数沿用 `planningRepairAttempts` 并累加该日期的 `attempts`；次数用完就删 `retryAt`、写 `failure`，等下一次日程（和 `finishReview` 的技术失败分支 `:672-680` 同口径）。没注入 `reviewDiaryStatus` 时保持原行为（写回 `state.review` 加 `timer.failed()`）。
  - 规划闹钟走独立的 `send()`，语义不变（Codex 已模拟带版本的失败，修改前后一致）。
- 两处现有代码依赖旧的放回写法（`state.review = job.review`），随 B2 一起改：
  - `src/living/plan/plugin.ts:325-327` 启动恢复判断 `recoveringAtStartup` 的回顾分支，从 `state.review === job.review` 改为「`pendingReviews` 里有 `job.review.day` 这一天且带 `retryAt`」。闹钟分支不变。
  - 行为清单 `C1-PRESET-20`（`tests/behavior-list/companion-preset.test.mjs:203-204`）的行为不变（未准入的旧回顾在旧 home 补投结清，下一次生活唤醒换家），只改回顾分支中间那条断言：从「`state.review` 等于旧回顾」改为「旧日期在 `pendingReviews` 里带 `retryAt`，`state.review` 不是旧回顾」。闹钟分支和其余断言不动；60 秒后补投的 `tick` 正好等于新的重试间隔。
- 不变量（B2 测试和实现都按它判断）：**交给过 `say()` 的消息不重投；没交给 `say()` 的消息不留 `delivering` 和 `reviewWake`。** 失败路径里遇到方案没写到的细节，按这条取舍，写进执行结果后继续，不用停下。
- 故障家族：按[换家安全点复盘](../product.md#换家安全点的-g3-复盘)的检查点，先列出 `reviewWake` 从写下到结清的每一步和每一步的改写者，写进 `docs/product.md`「故障家族」，记为新的一族「回顾在途凭证与实际投递一致」，注明和换家安全点同属「在途凭证」，换家判断依赖它（`plugin.ts:888-897`）。

**提交 B3 —— 自述快照同一天只写一次**

- `src/world/life/runtime.js:698-714` 的 `take()` 不再调用 `keepSelfCopy`，改为调用运行时 `deps` 的新可选钩子 `selfSnapshot(day)`，返回快照路径或 `undefined`；异常照旧记快照故障后继续投递（`:701-703`）。删掉运行时对 `keepSelfCopy` 的导入；`vendor/dsh-world/lib/self.js` 不动。
- 新增 `src/living/plan/review-snapshot.ts`，`plugin.ts` 创建运行时时传入：
  - 先清理上次留下的半成品：固定名的临时文件 `self.history/.<日期>.md.partial` 若存在——目标已存在就只删临时文件（目标是在临时文件 `fsync` 之后才链接的，内容完整；删掉后目标恢复为单链接）；目标不存在就删掉重来。
  - `self.md` 不存在 → 返回 `undefined`（与原来一致）。
  - 目标已存在 → 不写，返回原路径，回顾提示词照旧引用（`runtime.js:711-714`）。
  - 目标不存在 → 写临时文件并 `fsync`，硬链接到目标（目标已存在就返回 `EEXIST`，不覆盖），删除临时文件，同步目录。
  - 读写前后用 `companionWritingFile`（`src/memory/records/companion-writing.ts:15-30`，允许 `self.history/YYYY-MM-DD.md`、要求单链接普通文件）核对路径；绑定沿用 `active()`。独占临时文件和 inode 复核参照 `src/world/life/lifeStore.js:60-92` 的写法。
- 快照时点按第 40 行：第一次尝试投递时写下，投递失败不删、重试沿用（B3 单元测试覆盖「首次 `expect()` 失败 → 重试 → 快照仍是第一次的内容」）。
- `scripts/lib/check-life-review.mjs`：去掉手动调用 `keepSelfCopy`（`:90-92`）；第一次回顾前放一段可辨认的合成自述，回顾改写自述后，核对快照仍是那段初值（`:92`、`:139` 改预期），再重投同日一次，核对路径和内容不变。

**提交 B4 —— 回顾后压缩请求落盘（Memory 的新 Core kind）**

- 新增 Core 记录 kind `review-compaction-request`，键是会话 ID，拥有者和唯一写入者 Memory，物理容器 Core records；登记 `arch/storage.json`（Core 容器、Memory 写入者、`原位例外`，写法同 `companion-compaction-material`，`arch/storage.json:20-29,45-52`），跑 `pnpm run check:arch`。值：

  ```json
  {"version": 1, "sessionId": "…", "requestedAt": "…", "afterSeq": 123}
  ```

  `afterSeq` 是请求时该会话最后一个事件的序号，由 Memory 在回调里取 `ctx.agents.get(id)?.session.seq - 1`；拿不到会话就不写记录（没有会话也压不了）。不存回顾日期和消息 ID：现有接口 `afterReview()` 无参、`requestReviewCompaction(sessionId)` 只给会话 ID（`src/world/life/runtime.d.ts:28`、`src/core/native/conversation.ts:169-174`），这两个值只用于排查，不值得为它改 Core 接口。旧版按 kind 精确查询（`src/core/storage.ts:169-181`），不读不删，降级期间原样保留。
- `src/memory/batch.ts`：
  - `requestReviewCompaction` 收到请求时写这条记录（同一会话新请求覆盖旧请求）；内存 `reviews` 集合（`:127-131`）删掉，`due` 判定（`:358-394`）改读记录，`isRunningLifeHome` 条件和「有待处理轮次才整理」的现有契约不变，所以不建零轮行，`M2A-17` 的「无待处理轮次时不建行」照旧成立。
  - **满足的判定**按宿主事件，不比时钟：该会话日志里在 `afterSeq` 之后有一组已提交的原生压缩（复用 `committedSummary` 的核对：同 `compactionId` 的成功 `compaction/end`、摘要和紧邻的替换检查点，`:103-120`）。Bank 摘要 `withheld` 也算满足——目标是生活会话已整理。
  - **清除**：压缩提交后，在同一个 Core 事务里扣轮次、写 `lastSummary`、删请求（`store.transaction`，`src/core/storage.ts:183-188`）；装载时和每轮扫描时，已满足的请求直接删（覆盖降级期间旧版已压过的情况）；引擎返回空（没有可安全替换的区间，`:351-356`）或无压缩服务（`:380-381`）时删，与现在删集合项一致。异常、取消、换绑时保留。
- Life 侧不改顺序：`finishReview` 仍是先写 `life.json`、再调 `afterReview`（`runtime.js:665-671`）；`existing` 分支照旧请求、主人补写结算照旧不请求。写盘和请求之间退出会丢这一次「回顾后提前整理」，后果是这次回顾不提前整理，之后仍按轮数和闲置阈值整理；方案接受这个窄窗口，不做跨层交接。
- 已知待验证：宿主只刷下摘要和替换、没写成功 `compaction/end` 就崩溃时，`committedSummary` 不认这组事件（`docs/architecture.md:949` 已记），本单位不改这条，C4 场景里记录实际结果。

**提交 B5 —— C6 行为清单和受影响的测试**

- 新增 `tests/behavior-list/review-driver.test.mjs`，`tests/behavior-list/index.json` 登记 `C6-1` 到 `C6-6`（L1）。B2、B3、B4 各自的单元测试在各自提交里；这里只放跨部件的行为：
  1. 日记已写好、轮次还没结束时重启 → 原日期只完成一次，不重新投递。
  2. 日记已落盘、原生输入还没持久化时重启 → 历史日记不被覆盖，同一天最多再投一次。
  3. 凌晨回顾（例如 00:05，写前一天的日记）投递后重启 → 启动补待办时用和 `nextReview` 相同的日期规则（`src/world/life/alarm.js:89-95`），不会凭空补出当天的待办。现在 `runtime.js:1129-1139` 按 `scheduledAt` 的当地日期推算；测试先确认是否复现，复现了就在本提交改为复用同一规则。
  4. 换绑到 B 再换回 A → A 没写完的回顾日在 A 的 home 续做，B 的工作区不出现 A 的回顾。
  5. 回顾后压缩请求发出后重启 → 原生压缩只落一次；请求之后已有压缩的不再压。
  6. 同一天回顾重投两次 → 快照保持第一次的内容。
- 已有条目原样通过：`B07`、`M2A-16`、`M2A-17`、`M2A-22`、`M2A-28`、`2A1A-14/15/16`、`C1-PRESET-17`、`EX-1`、`EX-11`；`C1-PRESET-20` 按 B2 改一条中间断言后通过。

**提交 B6 —— C4 场景**

- `scripts/checks/lib/c4-compaction.mjs` 新增压缩请求场景，在 `scripts/checks/lib/c4-scenarios.mjs` 注册独立的 `run`（复用该文件已有的原 home、正常对话、阈值控制和原生日志检查，`c4-compaction.mjs:67,272,314`）：
  - `baseline` 建原 home；`candidate` 用真实回顾收尾留下请求；
  - `downgrade` 先正常聊一轮，再分两支：旧版没压、旧版已压；
  - `settle` 第一次升回新版：共享 home 仍用原会话，旧版没压的支路整理一次，已压的支路沿用原替换，两支都清掉请求。0.6.0 的原 home 由新版 home 接替，Memory 按 D1 清掉旧请求，旧会话仅保留降级期间已有的替换。
  - `rollback` 旧版续聊；`reupgrade` 新版复用上次升级的 home，已结清的请求不复发。
  - 每个阶段同时断言请求记录的去向，和按原会话、事务号统计的原生替换次数。
- `scripts/checks/lib/c4-scenario-life.mjs` 的回顾场景照旧（`life.json` 格式不变）。

**提交 B7 —— 文档**

- `docs/architecture.md`：10.7 Life 一行、10.8「回顾凭证」一行改为「`life.json` 的回顾字段，唯一写者是 Living 运行时；回顾后压缩请求是 Memory 的 Core kind `review-compaction-request`」；第 4 节和 5.8.2 补这个 kind；10.7「回顾时间设成无效值」的说法删去；B1 措辞写准（`validatePlanChange` 是 `LifeDeps` 的可选回调，提交点用 `attention.stale` 加 `stalePlanMessage`，`src/living/plan/plugin.ts:210-221`）；修正 `batch.ts:12-16` 的旧引用（`docs/architecture.md`、`docs/product.md` 两处）。
- `docs/decisions.md` 新增一条：回顾凭证沿用接管后运行时的 `life.json`，不另起驱动；压缩请求由 Memory 的新 kind 落盘，满足按宿主事件判定。
- `docs/product.md`：阶段 3「回顾驱动」和 C6 的口径按拍板点 9–11 改；当前状态。

**不做**：不改 `life.json` 的格式和已有字段；不改 `memory-batch` 的格式；不改 `alarm.js` 的回顾默认值和校验（vendor `worldSwitch.js:5` 仍读 vendor 的同名定义，两份保持一致）；不改回顾提示词；不改 `committedSummary` 对缺 `compaction/end` 的处理。

### 允许修改

- A0：`scripts/arch/check.mjs`、`scripts/arch/lib/*.mjs`、`tests/arch/baseline-adopt.test.mjs`（新增）、`docs/decisions.md`、`AGENTS.md`（只改基线一行）
- A1：`src/world/life/**`（新增）、`scripts/build/copy-taken-over.mjs`（新增）、`package.json`（只改 `scripts.build`）、`scripts/checks/check-runtime-package.mjs`、`THIRD_PARTY_NOTICES.md`、`arch/baseline/**`（只经 `--adopt`）
- A2a、A2b、A3：上文列出的 16 个源码、3 个脚本、9 个测试文件里的导入行
- B1：`src/living/plan/plugin.ts`、`src/world/life/runtime.js`、`src/world/life/runtime.d.ts`、`tests/behavior-list/attention-sequence.test.mjs`、`tests/behavior-list/index.json`、`docs/architecture.md`
- B2–B7：`src/world/life/runtime.js`、`src/world/life/runtime.d.ts`、`src/world/life/types.d.ts`、`src/living/plan/plugin.ts`、`src/living/plan/review-snapshot.ts`（新增）、`src/memory/batch.ts`、`arch/storage.json`（只登记 `review-compaction-request`）、`tests/life/life-review-runtime.test.mjs`、`tests/memory/memory-batch.test.ts`、`tests/behavior-list/review-driver.test.mjs`（新增）、`tests/behavior-list/index.json`、`tests/behavior-list/companion-preset.test.mjs`（只改 `C1-PRESET-20` 回顾分支一条断言）、`scripts/lib/check-life-review.mjs`、`scripts/checks/lib/c4-compaction.mjs`、`scripts/checks/lib/c4-scenarios.mjs`、`docs/architecture.md`、`docs/decisions.md`、`docs/product.md`
- 各提交：`dist/src/**`

### 必须复用

- `scripts/arch/lib/move.mjs` 的路径约束、`ratchet.mjs` 的整组比较。
- World 门面 `src/world/life.ts`、`photos.ts`、`reflection.ts`、`usage.ts` 的现有导出。
- `plan-tools.ts` 的 `checkFresh`、`host.native.attention`。

### 不做

- 不改 vendor 里的任何文件，包括 `vendor/dsh-world/lib/life/` 和 `vendor/dsh-world/origin.json`。
- 不改 `package.json` 的 `exports`、`files`、`imports`（高风险）；`dist/src` 已在 `files` 里（`package.json:37`）。
- 不消除接管带进来的 22 条 R8 重复（只减不增，以后改到相关代码时顺手收）。
- 第一段和 B1 不动回顾逻辑、`life.json` 格式和任何持久数据。

### 提交阈值

A1 约 34 个文件、2813 行以上的复制内容，超过 15 个文件、600 行的上限。本方案预先声明 A1 例外：复制进来的上游原件按「抄录」同类处理，逐字节一致由 `--adopt` 核对；A1 里非复制的改动（构建脚本、包检查、`origin.json`、署名、基线）单独计数，仍不超过 15 个文件、600 行。其余提交不超过上限，超过就停下回报。

## 特殊情况

- **两份 `life/` 同时加载**：vendor 的 `worldSwitch`、`persona`、`console/snapshot` 经 World 服务加载 vendor 原件；Her World 的 Life、Core、Memory 用接管副本。`photos` 的数据库句柄、`alarmTimer` 的定时器都在各自的工厂实例里，不互相影响；`lifeStore` 的模块级 `WeakMap` 要求同一个对象由同一份模块读写，执行时核对没有跨份传递。
- **打包**：`dist/src/world/life/` 由复制脚本产出；包检查同时核对 JS、手写声明和 `origin.json` 都在包里、能加载、能读到默认模板。
- **降级往返**：第一段和 B1 不改任何持久数据。第二段不改 `life.json` 和 `memory-batch` 的格式，只新增 Core kind `review-compaction-request`，旧版不读不删；旧版自己的回顾照常带内存里的提前整理（三版都有 `afterReview`）。再升级时按会话日志里 `afterSeq` 之后有没有已提交的原生压缩判断请求是否已满足。B2 改了投递失败后的状态写法，旧版读到的仍是同样的字段；按往返条件，C4 两条往返（0.13.0-rc.1、0.6.0）都实做。
- **投递失败与重启交错**：B2 修好后，确认没送入 → 放回待办、删 `reviewWake`、60 秒后重试；仍在队列 → 保留，等准入；已准入但刷盘失败 → 保留 `reviewWake`，轮次结束或重启时按原消息结算（现有行为）。
- **换绑**：`life.json`、快照、压缩请求都按绑定的工作区和会话存放；换绑后旧伙伴的回顾不在新伙伴的工作区投递（场景 16，现有绑定检查 `plugin.ts:190-205,294-363`）。
- **存储版本表**：不升。

## 概念与扩展检查

- 新工具能力：架构检查的 `--adopt`，只用在接管提交，写进决定和 `AGENTS.md`。
- 新目录：`src/world/life/`，归第一层 `world` 模块；Core、Memory、Living 都允许依赖 `world`（`arch/layers.json:4-60`）。
- B1 给运行时 `deps` 加一个可选钩子 `validatePlanChange`，不改层间接口。
- 第二段沿用 `life.json` 的三个回顾字段作为回顾凭证（拥有者 Living，已登记在 `arch/storage.json` 的 `life` 条目）。新增 Core kind `review-compaction-request`（拥有者 Memory，Core 容器，见 `arch/storage.json` 和 architecture 第 4 节、5.8.2）。`selfSnapshot` 是第二层通过 `LifeDeps` 注入第一层 Life 运行时的可选回调。
- D2 新增 `CoreStore.deleteIf(kind, key, expected)`。Core 比对已保存的规范化值，匹配时删除，并返回是否删到记录。
- 不新增词表、服务、事件、设置。

## 拍板记录

1. 接管怎么做、放哪里？ — 推荐：**原样复制到第一层 `src/world/life/`，vendor 不动**。放第二层会新增 18 条依赖方向违规；从 vendor 移走会让 vendor 里另外 7 个导入它的文件坏掉。决定：按推荐（主人 2026-11-30）。
2. 接管带进来的 22 条重复定义怎么处理？ — 推荐：**给架构检查加 `--adopt`，接管提交里由工具核对逐字节一致后收进基线**，写进决定和 `AGENTS.md`。另两种做法：手改基线（违反现行规则）；搬家时顺手消掉重复（搬家就不再是只搬家）。决定：按推荐（主人 2026-11-30）。
3. 闹钟工具的排队窗口怎么堵？ — 推荐：**两条注册路径都在提交点复核顺序号**，当面路径改 `plugin.ts`，生活 home 路径给接管后的运行时加一个可选钩子。决定：按推荐（主人 2026-11-30）。
4. 怎么停上游自己发起回顾？ — 推荐：**接管后直接改运行时向回顾驱动要任务**，不用「回顾时间设成无效值」的绕法。决定：按推荐（主人 2026-11-30）。**已由拍板点 9 取代。**
5. 自述快照怎么处理？ — 推荐：**回顾驱动每天只写一次，已有就不覆盖**。回顾提示词会引用这份快照，完全不写会让她回顾时看不到当天开始前的自述。决定：按推荐（主人 2026-11-30）。
6. 降级到 0.12.0 期间的回顾，接受什么口径？ — 推荐：**接受「旧版继续以后的回顾，只在新版凭证里记着、还没投递的日期，旧版找不回」**；再升级时按日记文件是否存在归并，不重复补写。要做到降级期间也一天不漏，就得让新版继续维护旧字段，等于两个写者，违背「只有一个写者」。决定：按推荐（主人 2026-11-30）。**修订后不再适用：第二段不改 `life.json` 格式，降级不丢日期。**
7. 换绑到 B 再换回 A，A 没写完的回顾日怎么办？ — 推荐：**旧的投递作废，换回后对没写完的日期重新投递一次**。旧任务不重新获得权限（场景 16），但那一天是 A 自己的日记，不该丢。决定：按推荐（主人 2026-11-30）。**修订后由现有行为满足：A 的待办留在 A 的 `life.json`，换回后 `start()` 对账续做。**
8. 怎么执行？ — 推荐：**先合并记录库搬家；然后第一段和 B1 交给 Codex，在 `codex/review-driver`（从合并后的 main 切出）上执行，Claude 验收；之后由 Codex 摸清接管后运行时的回顾状态流转，Claude 修订第二段，再请你确认。** 整个单位做完才发 `0.13.0-rc.2`；记录库搬家先单独发 `0.13.0-rc.1`。决定：按推荐（主人 2026-11-30）。
9. 第二段要不要另起回顾驱动和新的 Core 记录？ — 推荐：**不另起**。接管后运行时就是 Her World 的回顾驱动，`life.json` 现有回顾字段就是持久凭证，唯一写者是它；只修三个缺口（压缩请求落盘、快照只写一次、投递失败不卡住）。原方向（新 Core kind `life-review` 加第二层驱动）要处理两个落盘点之间的迁移、按绑定分键、降级丢日期，还要改写运行时里十几处读写点，换来的只是把同样的状态搬个地方。决定：按推荐（主人 2026-12-01）。
10. 回顾后压缩请求落盘放哪里？ — 推荐：**Memory 新增 Core kind `review-compaction-request`**，压缩提交后和扣轮次在同一个事务里删掉；「已满足」按会话日志里有没有已提交的原生压缩判断，不比时钟。重启不丢、不会压两次，旧版不读不删。另两种做法：放进已有的 `memory-batch` 行（旧版每轮重建整行，降级就丢）；放 Life 的凭证、由 Memory 回调（要跨层回调，「压完了」和「Life 记下」之间仍有落盘缝）。决定：按推荐（主人 2026-12-01）。
11. C6 里「已入库、还没导出时中断，重启后只补导出」怎么办？ — 推荐：**移到「真源切换」**，那时才有导出这一步。决定：按推荐（主人 2026-12-01）。
12. 回顾投递失败卡住生活线（已复现）和凌晨回顾补待办日期算错（疑似），放在本单位修吗？ — 推荐：**都放在本单位**：B2 先写失败测试再修，回顾改用自己的重试时间、不再拖住闹钟；凌晨那条先写测试核对，复现了就修。记进故障家族，新开一族「回顾在途凭证与实际投递一致」。决定：按推荐（主人 2026-12-01）。
13. 执行方式？ — 推荐：**交 Codex 在同一分支 `codex/review-driver` 上执行 B2–B7，Claude 验收；验收通过后在分支提交上跑 C4 两条往返，通过再合并进 main、发 `0.13.0-rc.2`。** 决定：按推荐（主人 2026-12-01）。

## 验收

第一段和 B1：

- 快测：
  - A0：`node --test tests/arch/baseline-adopt.test.mjs tests/arch/baseline-move.test.mjs tests/arch/ratchet.test.mjs`、`pnpm run check:arch`。
  - A1 起每个提交后：`pnpm run build`、`pnpm run check:arch`，然后 `node --test tests/life/life-review-runtime.test.mjs tests/life/life-fact-runtime.test.mjs tests/living/living-lifecycle.test.mjs tests/regressions/audit-r2-life-files.test.mjs tests/life/life-source-adapter.test.mjs`。
  - B1：上面这些，加 `node --test tests/behavior-list/attention-sequence.test.mjs`。
- 合并前：
  - `pnpm run build && pnpm run test:behavior-list` 全绿；第一段的 `tests/behavior-list/*.test.mjs` 只有导入行变化。
  - 包检查：构建 → `pnpm pack --pack-destination <临时目录>` → `pnpm run check:package <本次 .tgz>`（归档是位置参数，`scripts/checks/check-runtime-package.mjs:13-14`）。
  - `pnpm run test:native-life`。
  - 代码证据：`git diff v0.12.0..HEAD` 不涉及持久格式。
- 手动：无（第一段和 B1 没有可见变化，随第二段一起发 rc）。

第二段：

- 快测：B2 起每个提交后 `pnpm run build`，然后 `node --test tests/life/life-review-runtime.test.mjs tests/behavior-list/attention-sequence.test.mjs dist/tests/memory/memory-batch.test.js dist/tests/life/life-review-files.test.js`；B4 加 `pnpm run check:arch`；B5 起加 `node --test tests/behavior-list/review-driver.test.mjs tests/behavior-list/policy-life.test.mjs`。
- 合并前：
  - `pnpm run build && pnpm run test:behavior-list` 全绿；`pnpm run test:native-life`；包检查（同上）。
  - C4（分支已提交的候选，在允许 `sandbox-exec`、Electron 和回环的终端）：`pnpm run check:downgrade --baseline v0.13.0-rc.1 --baseline v0.6.0 --official-v060 <0.6.0 正式原包.tgz> --candidate HEAD`。
- 发 rc 前：`pnpm run check:release`。
- 手动（发 `0.13.0-rc.2` 后主人在隔离机上；程序核对由 Claude 在隔离副本上跑，只输出计数和通过与否）：
  1. 回顾前在 Console「我是谁」存一段可辨认的合成自述。设置页把「每日回顾」设成几分钟后（不要跨午夜），「晚间回顾后整理生活会话」选开 → 到点她开始回顾 → 写日记的过程中退出 DSH → 重开。
  2. Claude 核对：这个回顾日期的日记只成功写入一次、已有历史日记的散列不变；`.chatpet/self.history/<回顾日期>.md` 是第 1 步存的那段自述。
  3. Claude 核对：回顾结束后，生活 home 会话里这次回顾之后只有一组已提交的原生压缩；再退出重开一次，仍只有一组。

## 执行结果

- A0 `1ccf806` 的 `--adopt` 从接管前的 Git `HEAD` 核对目录外定义。新增或改动的定义即使只和副本重复，也会拒绝且两份基线均不写盘。闹钟模板例外绑定到行首的真实声明，新增和扩充的回归用例修前失败、修后通过。
- A1 `44f87c3` 复制 29 份 Life 原件并记录来源。构建复制 JS、手写声明和 `origin.json`，包检查验证副本和默认模板。
- A2a `c8e768a`、A2b `0eadd04` 分别切换 11 个第一层和 5 个第二层文件。A3 `824bba2` 切换 3 个脚本和 9 个测试，C4 按安装包选择 Life 导入。
- B1 `76a94f1` 在当面和生活 home 的闹钟工具提交点复核顺序号。`SEQ-21` 复用 `SEQ-19`、`SEQ-20` 的队列夹具，核对过期 `cancel_alarm` 被拒、新闹钟和计划修订号正确。
- 修前复现：临时归档仅将 `plugin.ts`、`runtime.js`、`runtime.d.ts` 回退到 `824bba2` 对应的 B1 前源码。构建后用 `node --test --test-name-pattern='cancel_alarm 排队期间' tests/behavior-list/attention-sequence.test.mjs` 验证修前 1 项失败（取消成功，缺少过期提示）、修后 1 项通过。
- 重放：用 `git archive 44f87c3` 解包，临时 Git `HEAD` 指向 `1ccf806` 并换回该提交的词表基线。`node scripts/arch/check.mjs --write-baseline --adopt adopt.json` 收录 22 条 R8，共 413 条。`cmp` 确认两份基线均与 A1 逐字节一致。
- `pnpm run build` 通过。`pnpm run check:arch` 通过，规则 8 条、词表 413 条，新增和消失均为 0。
- `node --test tests/arch/baseline-adopt.test.mjs tests/arch/baseline-move.test.mjs tests/arch/ratchet.test.mjs` 30 通过、0 失败。
- `node --test tests/behavior-list/attention-sequence.test.mjs` 21 通过、0 失败。
- `pnpm run build && pnpm run test:behavior-list` 通过，索引 11 项、行为清单 237 项全部通过。
- `pnpm pack --pack-destination .cache/review-driver-pack.0IDVFc` 和 `pnpm run check:package .cache/review-driver-pack.0IDVFc/her-world-0.13.0-rc.1.tgz` 通过。
- 旧 Life 导入只余 C4 旧包分支和来源注释。第一段核对未见 `lifeStore.read()` 对象跨副本传递，持久格式沿用代码证据，C4 未做实机往返。
- `pnpm run test:native-life` 本次跳过，main 的 `agent-preset/not-found` 夹具缺口仍使原生 home 创建和闹钟接线待验。L3、真实模型和主人验收未做。架构措辞及 `worldSwitch.js` 与副本 `alarm.js` 的一致性按原分工留待 Claude。临时产品文案无。
- 合并前单独修复原生夹具：Life 和 Room 共用「当面」「生活」预设的挂载、解析和宿主模块加载；Life 初始化临时宿主配置，回顾场景改用「当面」采集原话，并核对纠正和撤回保留独立原话。`pnpm run test:native-life` 通过（含闹钟、原生历史和回顾）；`node scripts/checks/check-native-room.mjs` 通过，`pnpm run test:native-room` 的拍照需独立 Electron 窗口进程，待验。`node --test tests/behavior-list/attention-sequence.test.mjs` 21 项通过。

**第二段 B2–B7 已实现。**

- 原有 B2 `7b4da0d`「回顾投递失败后按原会话确认并独立补投」；本轮起点 `eb29100`。B3 `631a08d`「保留回顾第一次投递尝试的自述快照」。
- B4 `6b08daf`「持久化回顾后的生活会话整理请求」；B5 `7db15b5`「用 C6 行为清单验证回顾恢复并修正凌晨归日」。
- B6 `e15ec90`「为回顾整理请求加入两条降级往返场景」；B7 `a03f3aa`「更新回顾驱动的架构、决定和验收说明」。
- B2 修前证据沿用 `9940722`。构建通过，`node --test tests/life/life-review-runtime.test.mjs` 13 通过、5 失败。未入队及 `expect()` 写盘失败遗留 `reviewWake`，仍入队及仍运行的回顾丢 `delivering`，已入队问候发送 3 次（预期 1 次）。修后 `node --test --test-name-pattern='C1 启动时未准入' tests/behavior-list/companion-preset.test.mjs` 3 通过。
- B2 打开 home 失败会推进到期日程并保留原日补投，`take()` 在打开旧 home 后才清 `retryAt`。B3 快照复核用既有路径守卫，新校验诊断见 `src/living/plan/review-snapshot.ts:11,23,26,33,48,51,66`、`src/living/plan/plugin.ts:355`，复用既有快照故障提示。
- B4 使用 CoreStore 现有 SQLite 连接在同一事务删行并扣轮次，按已读取的请求值删除以保留较新的请求。C6-2 确认未刷盘时日记保留，下一次日程只补投一次。凌晨日期已复现，00:05 的前一日日记已写却多出当天待办，C6-3 修前失败、修后通过。
- 每步 `pnpm run build` 通过。`node --test tests/life/life-review-runtime.test.mjs tests/behavior-list/attention-sequence.test.mjs dist/tests/memory/memory-batch.test.js dist/tests/life/life-review-files.test.js`，B2 47 项、B3 51 项、B4–B7 各 60 项全部通过。
- B4–B7 `pnpm run check:arch` 通过，规则 8 条、词表 413 条，基线新增和消失均为 0。B5–B7 `node --test tests/behavior-list/review-driver.test.mjs tests/behavior-list/policy-life.test.mjs` 各 28 项通过。
- B6 两种旧版结果用独立隔离场景覆盖。两份脚本分别 `node --check` 通过。`node --input-type=module` 用合成日志校验两场景登记、按事务号及序号区分已提交和未闭合替换，通过。B7 文档新增或更新行的 10 个链接目标通过。
- `pnpm run build && pnpm run test:behavior-list` 通过，索引 11 项、行为清单 243 条。`pnpm run test:native-life` 通过，含真实宿主中的合成回顾、同日重投以及快照路径和内容核对，付费调用 0。
- `pnpm pack --pack-destination .cache/review-driver-final-pack.iCOfyn` 与 `pnpm run check:package .cache/review-driver-final-pack.iCOfyn/her-world-0.13.0-rc.1.tgz` 通过。`git diff eb29100..HEAD --stat`、`git diff --check` 和允许范围、每提交阈值核对通过。
- 待验：C4 两条实机往返（主人终端 `pnpm run check:downgrade`）、L3、隔离机上的真实模型及主人验收。
- C6-4 在换绑前已中止原回顾，覆盖待办隔离和换回续做。C6-5 由夹具拼装压缩事件，覆盖 Memory 对宿主压缩证据的处理。

### 第二段返工

- `b60f0e7` 单独提交审查结论与 D1、D2 拍板。构建及六文件快测 88 项通过。
- M1 `1f5b819` 已修。修前第一个用例派发 11 月 13 日（预期 14 日），第二个用例推进日程后缺少 15 日待办。修后验证按触发日期派发、闹钟按时、两日期都保留，六文件快测 90 项通过。
- M2 `359a7aa` 已修。修前注入的 SQLite 写入异常从回顾轮次结束抛出。修后日记结清、故障可见、闹钟按时，六文件快测 91 项通过。额外合成探针验证装载及扫描的清理失败，以及无压缩服务的事务失败，均保留请求并在下一轮扫描处理成功。
- M4 `0fa768e` 已修。修前装载时 `afterSeq` 留在 6（应为 0），扫描时等于日志长度的边界留在 6（应为 5）。修后校正并验证后续扫描保持整理一次，六文件快测 93 项通过。
- D2 `e78bdbe` 已修。修前调用 `deleteIf` 报方法不存在。修后核对规范化比较、保留更新值、事务可回滚和返回值，六文件快测 93 项、SQLite 测试 3 项通过。
- D1 `c761b06` 已修。修前换绑时请求保留，回到原绑定换家后旧请求仍遗留。修后两种情况分别保留和删除，旧会话 0 次整理，六文件快测 94 项通过。换家导致旧会话失去原生作用域时，使用宿主工作区成员关系及会话目录或持久化批次核对归属。证据不足时等下一轮核对。
- M3 `944619c` 已修。修前合成探针检测到非共享分支在启动 Life 前打开 `lifeStore` 伪造回执。修后共享与非共享、旧版已整理与未整理的 4 种组合均通过升回及再次升回断言，六文件快测 94 项通过。探针验证脚本分支和断言。
- 各提交构建及六文件快测均通过。修改 `batch.ts` 或 `storage.ts` 后架构检查均通过，两份基线新增与消失均为 0。没有匹配的 `dist/tests/core/*storage*.test.js`，M4 跑相邻的 SQLite 测试 2 项，D2 和 D1 各跑 3 项。
- `pnpm run build && pnpm run test:behavior-list` 通过，索引 11 项、行为清单 244 条。`pnpm run test:native-life` 通过，覆盖隔离宿主的闹钟、原生历史和回顾，付费调用 0。B6 两个脚本的 `node --check` 均通过。
- 待验为 C4 实包降级往返（主人在终端执行）、返工后的包检查、L3 和隔离机真实模型及主人验收。
- C4 回退按原会话是否已有替换比较，0.6.0 换家且旧版未整理时预期为空。`node --check scripts/checks/lib/c4-compaction.mjs`、B6 合成日志断言和降级及回退共 6 组离线断言均通过，实包往返待主人复跑。

## 审查结论

第一段（A0–A3）和 B1 两层审查（Codex 只读审查，Claude 核实，2026-12-01）。

### 必须修

1. **`--adopt` 会把同一次改动新增的词表算成接管引入的**（`scripts/arch/lib/ratchet.mjs:23-28`）。现在的判定是：R8 条目只要有一端落在副本目录里就放行，再要求「排除副本目录后的扫描」没有新增。如果同一次改动在副本目录外新增或改了一个词表定义，而这个定义只和副本里的定义重复，那么排除副本后这条 R8 就不出现，完整扫描里它又有一端落在副本里，于是会被写进基线。这违背了方案 A0 第 2 条「和接管目录无关的任何新增照旧拒绝」。`tests/arch/baseline-adopt.test.mjs:63` 那条无关新增用例里，新定义同时也和一个目录外的已有定义重复，所以没覆盖到这种情况。`--adopt` 已经写进决定和 `AGENTS.md`，以后接管 Room 模板组等也会用，所以要修。改法：被放行的 R8 条目，目录外那一端的定义必须在接管前就已经存在而且没改过（比如拿排除副本后的扫描去对照，或者按 `git` 的 `HEAD` 核对目录外那个文件没变），二选一或者更简单的写法都行。再补一条测试：目录外新增一个只和副本重复的定义时，必须被拒绝，而且基线不写盘。修完后在 A1 的树上重放 `--adopt`，得到的基线要和 `8054d30` 的逐字节相同（核实时的重放方法：用 `git archive 8054d30` 解到临时目录，把 `arch/baseline/vocabulary.json` 换回 `0a141ca` 的版本，再跑 `node scripts/arch/check.mjs --write-baseline --adopt <对照>`）。

### 建议修（不影响合并）

- `scripts/arch/lib/adopt.mjs:53`：模板例外先用 `includes` 判断整行存在，再用 `indexOf` 取第一次出现的位置。如果上游在声明之前有一行注释里含着同样的文字，例外就会落到注释上。因为改写本来就是可选的，这只会让一处无害的改动通过，不会放过别的改动。可以把例外绑定到以 `export const DEFAULT_ALARM_FILE` 开头的那一行。
- 给**排队中的 `cancel_alarm`** 补一条和 `SEQ-19`、`SEQ-20` 同夹具的用例（`tests/behavior-list/attention-sequence.test.mjs:303`）。现有的取消用例只覆盖了入口拒绝。
- 方案「概念与扩展检查」里写「`validatePlanChange` 不改层间接口」，「必须复用」里写 `checkFresh`。实际情况是：第二层通过 `LifeDeps` 传进第一层一个可选回调，提交点用 `attention.stale` 加 `stalePlanMessage` 自己写了一个闭包（`src/living/plan/plugin.ts:210-221`），没有直接调 `plan-tools.ts` 的 `checkFresh`。合并时并入 architecture 的措辞要写准。
- 第二段修订时要注意：vendor 的 `worldSwitch.js:5` 还从 vendor 的 `alarm.js` 读 `DEFAULT_REVIEW_TIME` 和 `validClockTime`。第二段如果改了副本里 `alarm.js` 的回顾默认值或校验，两份就会不一致。

### 剔除的审查意见

- 「包检查可能把目录或链接当成声明文件」（`scripts/checks/check-runtime-package.mjs:61`）：这个归档是 `pnpm pack` 从 `dist` 打出来的普通文件，同名目录或链接的前提在实际流程里不会出现。接管目录里每个文件都已经和源文件逐字节比对过（`:81-82`）。
- 「原生 Life 验收没走到实际场景」：`agent-preset/not-found` 在 main 上就失败，`docs/product.md:194` 早已登记为「待单独修复」，不是本分支引入的。这条会留下一个缺口：home 创建和闹钟工具在原生 DSH 里的接线还没验过。是否在合并前单独修夹具，由主人决定。

### Claude 核实记录

- 范围：`git diff --stat main...HEAD` 和「允许修改」一致，`vendor/` 没有改动，`package.json` 只改了 `scripts.build`。
- A0：在 `8054d30` 的树上重放 `--adopt`，从 `0a141ca` 的基线出发得到 413 条（新增 22 条），和提交里的基线逐字节相同。`rules.json` 没变。22 条 R8 一端在副本里，另一端都是 Her World 原有的词表（计划状态、模型结束原因、日记结果、图片类型、行为领域）。B1 之后基线没有变化。
- A1：在 `8054d30` 上，29 个文件和 vendor 原件的差异只有跨目录导入改写，外加 `messages.js:6` 的模板定位那一行。`origin.json` 记的 29 个 sha256 和 vendor 当前字节全部一致。上游提交、版本、许可和 `vendor/dsh-world/origin.json` 一致。构建用 `scripts/build/copy-taken-over.mjs` 复制，没开 `allowJs`。新构建出的 `dist/src`（不算 `.map`）和提交里的逐字节相同。
- A2a、A2b、A3：只改了导入行。`tests/behavior-list/*.test.mjs` 在第一段只改导入行。旧导入扫描只剩 `src/world/usage.ts:7` 的来源注释和 C4 旧包分支。
- 两份 `life/` 并存：Her World 会加载的 vendor 模块里，`worldSwitch.js` 和 `persona.js` 只用 `durableWrite`、`parseSections`、`alarm.js` 的常量和校验；`console/snapshot.js` 在自己内部用 `createDiaryReader`，`consoleSources` 在 Her World 里只被 `src/world/health.ts:2` 重导出，没有别的使用方。没有发现 `lifeStore` 读出的对象在两份之间传递。
- B1：当面路径在入口固定凭证，并把 `observedSeq` 抬到入口时的主人生效号。所以同一轮里依次设、查、取消照常可用（`tests/behavior-list/companion-preset.test.mjs:260` C1 通过）。只有在入口之后、提交之前又有主人操作生效时才拒绝。这是本次有意收紧的部分：同一条消息里并发的两个当面闹钟写入，后提交的那个会被拒，主人在闹钟排队期间做的其他生效操作（投喂、摸摸等）也会让排队中的当面闹钟被拒，回复的是「刷新计划」提示。生活 home 路径按入口时的观察号复核，和 DSH 入口守卫口径一致。取消信号和归档检查都保留了。把 `plugin.ts`、`runtime.js`、`runtime.d.ts` 回退到 `61bd1ab` 后，`SEQ-19`、`SEQ-20` 两条都失败（断言停在过期拒绝），恢复后两条都通过。
- 快测（临时目录里解出 HEAD 构建）：架构三件套 29 通过；五文件 101 通过；`attention-sequence` 20 通过；`check:arch` 通过。C12 `companion-compaction.test.mjs` 连跑 3 次都是 4/4 通过。本分支没碰压缩和 Memory 运行时，判断首轮那次 Electron 子进程失败是偶发，不是本次引入的。完整行为清单和包检查没有重跑，沿用执行结果。
- 用户能看到的变化：只有已有的 `stalePlanMessage`。工具诊断文字只给维护者看，照用。
- 没有手动验证（第一段和 B1 没有可见变化）。

### 复查（2026-12-01，分支 rebase 后 `4cc62b5..283ad5c`）

结论：必须修的一条已经修好，native-life 夹具也修好了，没有新增必须修的问题。

- rebase：`git range-diff` 显示新旧提交里只有 A0（`1ccf806`）和 B1（`76a94f1`）有变化，A1、A2a、A2b、A3 和执行结果的提交内容与上一轮验收时一致。
- A0：在 `44f87c3` 的树上重放（`HEAD` 停在 `1ccf806`，基线从 A0 的版本出发），得到 413 条（新增 22 条），和 A1 提交里的基线逐字节相同。另外手造了两个反例。一是在副本目录外新增一个只和副本词表重复的定义（`'arrival' | 'return'`，只有 `alarm.d.ts` 和 `types.d.ts` 里有），检查以退出码 1 拒绝，基线没有写盘。二是新增一个同时和已有定义重复的定义，同样被拒绝。模板例外现在只匹配顶层声明，而且声明必须从行首开始，测试里加了一行内容相同的注释作为干扰，照样通过。还有一处要知道：判定依赖「接管前的 `HEAD`」，所以必须在接管提交之前跑。工具会检查 `HEAD` 是否存在，但不会检查 `HEAD` 是不是接管前的提交。决定里已经写明要求，可以接受。
- B1：这次只改了测试，源码没动。把源码回退到 `824bba2` 后，`SEQ-21` 失败；恢复后通过，排队中的 `cancel_alarm` 被拒绝，主人设的闹钟保留了下来。
- native-life 夹具（`283ad5c`）：伙伴预设的挂载抽成了共用函数，Room 和 Life 都调用它。Life 检查现在也把 `DSH_HOME` 和 `DSH_AGENTS_HOME` 指到临时目录，以前它读的是本机的真实 profile，这一改动顺带把隔离补上了。两处断言的改写都成立：
  - 进记忆的对话改用「当面」预设：按架构 5.8 的记忆观察表，只有伙伴会话进记忆，私聊那句仍用标准预设来验证不进记忆。
  - 纠正后「原话和修订句都可翻看」：和 `docs/architecture.md:902`「新版纠正只替换本条记忆的证据，原话和同句上的其他条目仍可用」、C11（`:1038`）、`docs/decisions.md:623`「纠正和撤回都只作用于这一条」一致。旧断言「旧原话不可读」是阶段 2 之前的规则，因为夹具一直坏着才没被发现。新加的 `read` 核对（纠正后的正文、引文只有修订句）比原来更严。撤回后两句都能读到，也符合「撤回只作用于这一条」。
- 复跑（临时目录里解出 `283ad5c` 构建）：新构建出的 `dist/src`（不算 `.map`）和提交里的一致；`check:arch` 通过；架构测试 30 通过；五文件快测加 `attention-sequence` 共 122 通过（`attention-sequence` 是 21 条）；`check-native-life.mjs` 通过（home 复用、闹钟、原生历史、回顾、补写、越界拒绝，`paidCalls` 为 0）；`check-native-room.mjs` 不带 `--photo` 通过。完整行为清单、包检查和 Room 拍照子检查没有重跑，沿用执行结果。
- 上一轮的两条建议（架构文档措辞、`worldSwitch.js` 和副本 `alarm.js` 的一致性）按协调会话的安排，放到合并和第二段修订时处理。

### 第二段 B2–B7 审查（2026-12-01，`9c95f03..ddfa9be`）

Codex 只读审查，Claude 核实。结论：**暂不通过**，4 条必须修，2 个拍板点（D1 决定 M3 的写法）。

#### 必须修

1. **B2｜回顾重试按 A 日期的 `retryAt` 唤醒，实际派发的却是队首的 B 日期；推进每日时点时会丢掉已到期的日程**（`src/world/life/runtime.js:323-326`、`:713-719`、`:610-615`）。`nextJob()` 取第一条带 `retryAt` 的待办，`lookBack()` 却总派发 `pendingReviews[0]`。启动补待办后会按日期排序（`:1170`），补出来的更早日期没有 `retryAt`，却排到了队首。队首日期次数用完（`finishReview` 删了它的 `retryAt`）以后，后一条过期的 `retryAt` 还留着，于是每轮回顾一结束就零延迟再派发一次队首日期。每次都是一轮真实的模型调用，而且过期的重试时间总排在闹钟前面，闹钟一直轮不到。这正是 B2 要消除的「卡住生活线」。另外，休眠后补投和当天的每日回顾同时到期时，`take()` 和 `putBackReview()` 调用的 `advanceReviewSchedule()` 会直接把 `state.review` 推到下一次，到期的那一天没进待办就丢了。改法：派发触发计时的那条待办（`nextJob` 返回的 `day`），只有没有指定日期的每日机会才取队首；`advanceReviewSchedule()` 推进前，把已到期、还不在待办里的 `state.review` 放进 `pendingReviews`。补两条测试：队首日期次数用完、后一条带过期 `retryAt` 时，闹钟按时投递，队首日期不再重投；重试和每日回顾同时到期时，两个日期都留在待办里。
2. **B4｜Memory 新增的 SQLite 写入失败会打断 Life 的轮次收尾，也可能从定时器里抛出去**（`src/memory/batch.ts:127-132`、`:146`、`:388`、`:415-420`）。`afterReview()` 原来只往内存集合里加一项，现在改成同步 `store.put`。这次写入一旦抛错，会经 `requestReviewCompaction` 一路传进 `finishReview()`（`runtime.js:690-691`）。这时 `life.json` 已经写完，但 `timer.arm()` 被跳过，轮次结束监听里后面的 `home.turnEnded`、`retryFailedPlanning`、`fallbackAlarm`、`askIfDoneEarly`（`:1116-1122`）也都被跳过。同样，`clearSatisfiedRequests()` 在安装时和每秒的定时器里跑事务，无压缩服务分支的事务也没有捕获异常，失败会成为插件安装失败或未捕获异常。改法：请求的写入和清理各自捕获异常，记日志和故障，不往 Life 抛；定时器里出错时，跳过这一次扫描，等下一次再试。补一条测试：请求写入抛错时，回顾照样结清，Life 计时继续。
3. **B6｜0.6.0 往返夹具伪造了一张在途闹钟回执，替生产代码保住了旧 home**（`scripts/checks/lib/c4-compaction.mjs:348-360`、`:458`）。0.6.0 没有共享的「生活」预设，升回新版后，换家判断（`src/living/plan/plugin.ts:898-903`）只看在途凭证，不看整理请求。没有在途凭证时，Life 会换到新 home。Memory 又只为正在运行的 Life home 催办请求（`batch.ts:398`），所以旧 home 上的请求不会触发提前整理。夹具用伪造的 `delivering` 挡住换家，测到的不是真实流程。改法：去掉 `holdOriginalHome`，按真实流程断言，期望值按 D1 定。
4. **B4｜`afterSeq` 可能大于重启后落盘日志的长度**（`batch.ts:130`）。创建请求时取的是内存中的 `session.seq - 1`。如果回顾轮次的尾部还没刷盘就崩溃，重启后的日志比 `afterSeq` 短，接下来那一两次压缩的摘要序号会小于等于 `afterSeq`，不算满足。于是每轮都会再压一次，直到序号超过 `afterSeq` 为止，违背「重启后只压一次」。改法：装载时和扫描时，如果 `afterSeq` 大于等于当前日志长度，就把请求改写成以当前日志末尾为边界（Memory 改写自己的记录），再补一条测试。

#### 需要主人拍板

- **D1　旧 home 被换掉后，留在它上面的整理请求怎么处理？**推荐：**同一绑定的 home 指针已经指向别的会话时，Memory 删除旧会话的请求**。旧 home 不再承载她的生活，提前整理没有意义；不删的话，这行请求会一直留着，Memory 每秒都要扫一遍旧会话的日志。另一种做法：保留不动，C4 只断言旧 home 不被压、请求原样保留。换绑仍按方案保留请求：换回原工作区后，home 还是原来那个会话。决定：按推荐（主人 2026-12-01）。
- **D2　删除请求时，Memory 直接对 Core 的 `records` 表执行 SQL**（`batch.ts:133-136`：`store.db.prepare('DELETE FROM records WHERE kind=? AND id=? AND value=?')`）。外层用的是公开的 `store.transaction()`，也没有改 `src/core/storage.ts`。但 `CoreStore` 没有删除接口（`src/core/storage.ts:169-188` 只有 `get`、`put`、`all`、`transaction`），所以 Memory 自己写了 SQL，依赖 Core 的表结构和 `canonical` 编码。这是仓库里第一处在 Core 之外写 `records` 表的 SQL。现在的写法是对的：`canonical` 和 `put` 是同一套编码，同一个连接、同一个事务。推荐：**在 `CoreStore` 加一个按值比较后删除的方法 `deleteIf(kind, key, expected)`**（约 3 行，不改格式，`storage.ts` 是高风险文件，要你同意），`batch.ts` 改为调用它，单独一个提交。另一种做法：保留现在的写法，在 architecture 第 4 节这个 kind 那一行注明「Memory 按值比较后直接删除」。决定：按推荐（主人 2026-12-01），本次返工可以改 `src/core/storage.ts`，只加这一个方法。

#### 建议修（不影响合并）

- B5｜改过回顾时间后，「立即执行」的回顾（`alarm.js:100-105` 的 `reviewOf` 返回 `{at: now}`）补待办时可能归到另一天。例如 15 日的回顾逾期未发，Life 暂停期间 16 日 17:00 改了时间，启动扫描会从 17:00 推出 16 日。这要同时满足「逾期」和「暂停期间改时间」，比较少见，后果是 16 日多一次提前回顾。`wakes.jsonl` 没有 `reviewDay`，要彻底修就得改它的格式或者读原生输入，留到以后。
- B4｜宿主压缩的 `compaction/end` 已经在内存里、刷盘失败时，`clearSatisfiedRequests()` 按内存里的事件删了请求。之后再崩溃，就会少这一次提前整理，仍然按轮数和闲置阈值整理，和方案第 157 行已接受的窄窗口同一类。可以在删除前先 `flush` 会话，刷盘成功再删。
- B4｜`run()` 在 `await memory.prepare()` 期间，宿主刚好手动压缩了一次，之后仍会调 `compactNow()`（`batch.ts:307,321`）。正常情况下会返回空，可以在调用引擎前复核一次请求和检查点。
- B3｜祖先目录在复核和写入之间被替换时，快照仍可能写到绑定之外（`review-snapshot.ts:34,54,58`）。`EEXIST` 时胜出的文件如果在最终复核前消失，会返回一个不存在的路径。按现在伙伴的工具面，这种情况不会发生，留作加固。
- 快照同步读取整个文件，没有上限；Memory 每秒为未满足的请求扫一遍整段日志，可以只看 `afterSeq` 之后的部分。`putBackReview()` 和 `finishReview()` 的 60 秒和次数计算可以合并成一处。
- 方案第 4 行的状态还写着「待执行」；「概念与扩展检查」里的 `selfSnapshot` 写明是第二层注入第一层的可选回调。
- 执行结果补两条证据边界：C6-5 的压缩事件是夹具拼装的，验证的是 Memory 如何消费宿主证据；C6-4 在换绑前已中止原回顾，验证的是待办隔离和换回续做。

#### 合并时由 Claude 处理

- B1 的架构措辞已在 B7 写准（`docs/architecture.md:1002`），不用再改。
- `vendor/dsh-world/lib/worldSwitch.js` 和副本 `src/world/life/alarm.js` 一致：两份 `alarm.js` 只有 `timeContext` 的导入行不同，`DEFAULT_REVIEW_TIME`、`validClockTime` 没有改。
- 故障家族：B5 凌晨归日的修复属于「日记与回顾链路」（原日期归属），要登记为第 5 批。这个家族已超过 3 批，按规则要补一次复盘；B2 已登记新的一族。
- `docs/product.md:658` 还说 vendor 里的 `lookBack`、`keepSelfCopy` 等着接管，已经过期，删掉这句。

#### Claude 核实记录

- 范围：`git diff --stat 9c95f03..HEAD` 共 18 个源码和文档文件，加上 `dist/src` 的 6 个文件，都在 B2–B7 的允许清单里；`vendor/` 和 `src/core/storage.ts` 没有改动。
- 测试：没有删除、跳过或放宽断言；`C1-PRESET-20` 只按方案改了回顾分支的一条断言。
- B2：`steering` 在 `expect()` 返回后、`say()` 之前置真；`messageId` 在 `expect()` 之前取到，所以 `expect()` 写盘失败时能清掉这条消息的 `delivering` 和 `reviewWake`。已交给 `say()` 的消息走 `reconcile()`，三个去向都对。`recoveringAtStartup` 只换了回顾的判断依据。`neverRan` 新加的 `earlyStop.ownTurnFailed()` 只是清标记，不配对调用也没有副作用。
- B3：半成品清理、硬链接 `EEXIST`、`companionWritingFile` 前后复核都按方案实现。
- B4：kind 和值的字段与方案一致：`{"version":1,"sessionId","requestedAt","afterSeq"}`，`afterSeq = session.seq - 1`；`arch/storage.json` 按 `companion-compaction-material` 的写法登记为「原位例外」。正常完成时，在同一个 `store.transaction` 里写 `native-summary-memory`、扣轮次、写 `lastSummary`、删请求；按读到的值删除，保留更新的请求。
- B5：凌晨归日改成和 `nextReview` 同一条日期规则；C6-1..6 已在 `tests/behavior-list/index.json` 登记，都用真实插件夹具，没有只断言 mock 的。
- 快测（在 worktree 里，构建后 `dist` 没有变化）：`pnpm run build` 通过；方案列的四个文件，加上 `review-driver`、`policy-life`，共 88 项通过、0 失败；`pnpm run check:arch` 通过，基线新增和消失都是 0。完整行为清单、`test:native-life` 和包检查没有重跑，沿用执行结果；C4 由主人在终端跑。
- 用户能看到的变化：回顾投递失败时，故障从「每日回顾没送到，N 分钟后重试」改为沿用 `finishReview` 现有的「日记 X 尚无成功写入回执（原因）；保留补写任务」；快照故障沿用原来的文案。照用。
- 未手动验证：这一段没有界面，真实回顾流程留给发 rc 后在隔离机上验收。

### 第二段复查（2026-12-01，`ddfa9be..fb2efb0`）

结论：4 条必须修和 D1、D2 都已修好，没有新增必须修的问题。代码侧可以进入 C4 实包往返。

- M1：`nextJob()` 带出 `retry`，`lookBack(review, retry)` 派发触发计时的那条待办，每日机会仍取队首。`advanceReviewSchedule()` 推进前，把已到期的 `state.review` 放进待办。放进去的日期没有 `retryAt`，要等下一次每日机会或前一天结清后才派发，不会丢。两条新测试覆盖了次数用完后闹钟按时，以及两个日期都保留。
- M2：请求写入、装载和扫描清理、无压缩服务的事务都各自捕获异常，经 `memory.unavailable` 记下错误（`src/core/native/memory.ts:25` 只记 `lastError`），不往 Life 抛。新测试覆盖写入失败时日记照样结清、闹钟按时。
- M4：装载和扫描时，如果 `afterSeq` 大于等于日志长度，就把边界改到日志末尾。新测试覆盖装载时和扫描时两种截断，后续只整理一次。
- D2：`src/core/storage.ts` 只加了 `deleteIf`（3 行，同一个 `canonical` 编码，返回是否删了），其余一行没动；`batch.ts` 里已经没有直接写的 SQL。`tests/core/sqlite.test.ts` 加了一条，覆盖按值删除、保留较新的值、事务回滚。
- D1：同一绑定的 home 指针指向别的会话时，删除旧会话的请求；切换工作区绑定时保留，换回原 home 也保留。旧 home 失去原生作用域后，改按工作区成员关系加会话目录或批次行核对归属，证据不足就留到下一轮。测试覆盖了这三步。
- M3：去掉了 `holdOriginalHome`。非共享 home 的分支断言升回后换到新 home、指针一致，旧 home 不被提前整理，旧请求按 D1 删除；再次升级时 home 不变。共享 home 的分支照旧。
- 测试：只有扩展，没有删除或放宽断言（`memory-batch.test.ts` 的场景从 8 个增加到 11 个）；新增 `C6-7`。
- 每个提交都不超过 3 个文件、63 行。
- 复跑（在 worktree 里，构建后 `dist` 没有变化）：七个文件 97 项通过（包括 SQLite 测试）；`check:arch` 通过；`c4-compaction.mjs` 语法检查通过；包检查（`pnpm pack` 后跑 `check:package`）通过，`realModelCalls` 为 0、`personalDataAccess` 为 false。完整行为清单 244 条和 `test:native-life` 没有重跑，沿用 `fb2efb0` 的执行结果。
- 待验：C4 两条实包往返（主人在终端跑）、L3、在隔离机上用真实模型验收。
