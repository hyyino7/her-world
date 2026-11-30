# 回顾驱动（独立个体阶段 3 第二单位）

- 级别：大改（第一次接管 vendor 模块；改架构检查工具、构建和打包检查；之后改回顾的发起、快照和完成判定）
- 状态：第一段和 B1 已确认；第二段 B2 以后执行前另行修订拍板

依据：[产品阶段 3「回顾驱动」](../product.md#阶段-3记忆合一)、[架构 10.7 边界](../architecture.md#individual-boundary)、[10.8 拥有者](../architecture.md#individual-ownership)、[10.9 C6](../architecture.md#individual-checks)、[10.12 上游代码的边界](../architecture.md#1012-上游代码的边界)、[要改就先接管](../decisions.md#vendor-takeover)。

前置：[记录库搬家](records-move.md)（`codex/records-move`，两层审查通过，0.12.0 已发布，待合并）。

## 目标与外部变化

这个单位做完后：

1. **回顾写到一半重启，不会重做也不会漏做。** 现在回顾进行到哪一步只记在上游的 `life.json`，回顾后的压缩请求只在内存里（`src/memory/batch.ts:127`），重启就丢。改完后每个回顾日有一份持久的「回顾凭证」，重启后按凭证续做，同一天只完成一次。
2. **自述快照不再被覆盖。** 现在每次投递回顾（包括重试）都把 `self.md` 复制到 `self.history/<日期>.md`，覆盖同一天已有的快照（`vendor/dsh-world/lib/self.js:27-36`，调用在 `vendor/dsh-world/lib/life/runtime.js:701`）。改完后同一天只留第一次的快照。
3. **闹钟工具在真正写入前复核顺序号。** `plan_next`、`cancel_alarm` 排队期间主人刚好生效了别的操作，这次写入会被拒绝，回复沿用现有的 `stalePlanMessage`（`src/living/plan/plugin.ts:112`）。

设置页的「每日回顾」时间、回顾页、报错文字都不变；没设时间就不发起新的自主回顾（`src/living/plan/library.ts:11-13`）。

## 分段

| 段 | 内容 | 现在的状态 |
| --- | --- | --- |
| 第一段 | A0–A3：复制接管 `vendor/dsh-world/lib/life/` 到 `src/world/life/`，只搬家 | 本方案定稿，拍板后执行 |
| B1 | 闹钟工具在提交点复核顺序号 | 本方案定稿，接在第一段后执行 |
| 第二段 | B2 以后：回顾凭证、运行时改向回顾驱动要任务、快照只写一次、压缩可续做、C6 和 C4 | 只定方向和主人拍板的取舍；技术设计在第一段验收后，由 Codex 摸清运行时状态流转、Claude 修订本方案，再交主人确认 |

第二段拆出来的原因：挑刺发现运行时里回顾相关的写回和恢复路径比初稿列的多（`neverRan`、`putBack`、主人补写结算、打断标记、`recoveringAtStartup`、`lifeTransactionsBusy` 等），凭证的键、迁移的崩溃点、压缩完成的证据都要先在接管后的代码上逐条定清，现在写死会出错。

## 范围变化

与[产品原文](../product.md#阶段-3记忆合一)相比：

1. **接管放第一层 `src/world/life/`**（拍板点 1）。原文写「接管进 `src/`」。Core（`src/core/records.ts:3-4`、`record-paths.ts:3`、`companion-foundation.ts:4`）、World 门面（`src/world/life.ts:1-5` 等）和 Memory（记录库搬家后的 `src/memory/records/journal.ts:2`）都在用它；放第二层会新增 18 条 R1 方向违规（内存模拟）。
2. **复制接管，vendor 原样保留**（拍板点 1）。vendor 里另有 7 个 JS、7 个 `.d.ts` 导入 `life/`，例如 `vendor/dsh-world/lib/worldSwitch.js:3-5`、`persona.js:2-3`、`console/snapshot.js:3`，其中前三个会经 `src/world/service.ts:1-12` 在运行时加载，不能原地改。
3. **接管提交可以用工具把上游已有的违规收进基线**（拍板点 2）。现行规则只允许删基线条目和纯搬家改键。
4. **闹钟工具的修法**（拍板点 3）：原文说「接管后顺带改」。当面路径的漏洞在 Her World 传进去的检查只核身份（`plugin.ts:114-127`），可以直接修；生活 home 那条注册路径在运行时内部（`runtime.js:998-1010`），要等接管后才能接进去。
5. **怎么停上游发起回顾**（拍板点 4）：不用原文「回顾时间设成无效值」的绕法，接管后直接改运行时向回顾驱动要任务。
6. **自述快照改为每天只写一次，不是不写**（拍板点 5）。原文完成标准写「`keepSelfCopy` 没有再写文件」。回顾提示词会引用这份快照（`locale/life/review-alarm.md:6`、`runtime.js:711-714` 传给 `reviewText`），停写会让她回顾时看不到当天开始前的自述。
7. **降级期间的回顾口径**（拍板点 6）：退回 0.12.0 期间，旧版按设置时间继续以后的回顾，但只在新版凭证里记着、还没投递过的日期，旧版找不回。
8. **换回原伙伴后**（拍板点 7）：旧的投递作废，凭证上没写完的日期重新投递一次。

四问：没有替换或延期别的目标；闭环按本方案「验收」走，第二段的验收在修订时补全；原完成标准（重启后按原日期只完成一次、历史日记不被覆盖）照算，「`keepSelfCopy` 不再写文件」按第 6 条改为「上游不再写，回顾驱动每天只写一次」；对应[独立个体核心场景](../product.md#核心场景-1) 9（每晚回顾）、16（换绑后旧回顾不替新伙伴写日记）。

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

### 第二段：回顾驱动（方向，执行前修订）

已定的方向（主人在拍板点 4–7 确认）：

- 新增 Living 拥有的 Core 记录 kind `life-review`（物理容器 Core records，`containerOwner: core`，按 R5 登记原位例外，参照 `arch/storage.json:21,28`）。键必须区分存储身份和日期（参照 `companion-life-home` 以 `storageId` 隔离、每次访问复核 `HomeBinding` 的做法，`src/core/workspace.ts:144-173,339-347`），不能只用日期。
- 运行时保留投递机制（问候、闹钟、回顾的先后，home 会话，主人打断，`wakes.jsonl`），发起、快照、完成判定交给第二层的回顾驱动（新增 `src/living/plan/review-driver.ts`），经 `deps` 注入，第一层不反向依赖 Life。
- 快照：`self.history/<日期>.md` 不存在时才写，写入要原子（临时文件加改名，不留半份），已存在时返回原路径，让回顾提示词照旧引用；路径检查复用 `companionWritingFile`。
- 压缩：以宿主落下的压缩事务为完成证据（复用 `src/memory/batch.ts` 的 `committedSummary`、`settleMaterial` 核对方式），不以批任务返回 `true` 为准（`batch.ts:313,351-356` 没有摘要也可能返回 `true`）；Memory 关闭或没有可压缩内容时记「跳过」。
- 降级：旧版按设置时间继续以后的回顾；再升级时以日记文件是否存在为准归并凭证、旧字段和原生日志，已写好的标为完成，不重复补写。

第二段修订时必须逐条定清（来自挑刺，见本方案的审查记录）：

1. 运行时里所有读写 `review`、`pendingReviews`、`reviewWake`、`delivering.job.review` 的位置，含 `neverRan`、`putBack`、`confirmed`、主人补写结算、打断标记、启动故障恢复（`runtime.js:207-243,285-328,556-594,607-714,1047-1094,1117-1143`），以及 Her World 侧的 `recoveringAtStartup`（`plugin.ts:309-319`）、`lifeTransactionsBusy`（`:563-576`）、当面文件守卫（`:97-105`）、home 交接（`src/core/companion-foundation.ts:99-107`）。
2. 旧数据接管、切换唯一写者、清旧字段放在同一个可续做的启动步骤里，SQLite 和 `life.json` 两个落盘点之间每个退出点怎么续做。
3. 凭证状态和日记结果分开定义：日记结果只有 `written | existing | missing`（`review-completion.ts:9-34`），异常由运行时转为 `unknown`（`runtime.js:619-622`）。
4. 重试口径：技术补救 60 秒、取消、主人打断、无法判定各自的处理（`runtime.js:637-686`）。
5. C4：迁移场景改为旧包造数据、新包验证接管，覆盖「降级期间写好了日记」「降级期间只留下待办」两条；`0.13.0-rc.1` 进入相邻版本验收口径。
6. 要同步改的测试和脚本：`scripts/lib/check-life-review.mjs:90-113`（现在手动调用 `keepSelfCopy` 并直接造旧积压）、`tests/behavior-list/companion-preset.test.mjs:208-241,325`、`entries-lifecycle.test.mjs:893-900`、`families.test.mjs:63-89`。行为断言和对应逻辑切换放在同一提交，防止删字段后可选链断言空通过。
7. 提交拆分和每个提交的快测。

### 允许修改（第一段和 B1）

- A0：`scripts/arch/check.mjs`、`scripts/arch/lib/*.mjs`、`tests/arch/baseline-adopt.test.mjs`（新增）、`docs/decisions.md`、`AGENTS.md`（只改基线一行）
- A1：`src/world/life/**`（新增）、`scripts/build/copy-taken-over.mjs`（新增）、`package.json`（只改 `scripts.build`）、`scripts/checks/check-runtime-package.mjs`、`THIRD_PARTY_NOTICES.md`、`arch/baseline/**`（只经 `--adopt`）
- A2a、A2b、A3：上文列出的 16 个源码、3 个脚本、9 个测试文件里的导入行
- B1：`src/living/plan/plugin.ts`、`src/world/life/runtime.js`、`src/world/life/runtime.d.ts`、`tests/behavior-list/attention-sequence.test.mjs`、`tests/behavior-list/index.json`、`docs/architecture.md`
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
- **降级往返**：第一段和 B1 不改任何持久数据，按往返条件不实做 C4，附代码证据（`git diff v0.12.0..HEAD` 不涉及存储格式；行为清单全绿）。第二段改了 `life.json`，C4 两条往返都实做。
- **存储版本表**：不升。

## 概念与扩展检查

- 新工具能力：架构检查的 `--adopt`，只用在接管提交，写进决定和 `AGENTS.md`。
- 新目录：`src/world/life/`，归第一层 `world` 模块；Core、Memory、Living 都允许依赖 `world`（`arch/layers.json:4-60`）。
- B1 给运行时 `deps` 加一个可选钩子 `validatePlanChange`，不改层间接口。
- 第二段的新概念「回顾凭证」在修订时登记。
- 不新增词表、服务、事件、设置。

## 拍板记录

1. 接管怎么做、放哪里？ — 推荐：**原样复制到第一层 `src/world/life/`，vendor 不动**。放第二层会新增 18 条依赖方向违规；从 vendor 移走会让 vendor 里另外 7 个导入它的文件坏掉。决定：按推荐（主人 2026-11-30）。
2. 接管带进来的 22 条重复定义怎么处理？ — 推荐：**给架构检查加 `--adopt`，接管提交里由工具核对逐字节一致后收进基线**，写进决定和 `AGENTS.md`。另两种做法：手改基线（违反现行规则）；搬家时顺手消掉重复（搬家就不再是只搬家）。决定：按推荐（主人 2026-11-30）。
3. 闹钟工具的排队窗口怎么堵？ — 推荐：**两条注册路径都在提交点复核顺序号**，当面路径改 `plugin.ts`，生活 home 路径给接管后的运行时加一个可选钩子。决定：按推荐（主人 2026-11-30）。
4. 怎么停上游自己发起回顾？ — 推荐：**接管后直接改运行时向回顾驱动要任务**，不用「回顾时间设成无效值」的绕法。决定：按推荐（主人 2026-11-30）。
5. 自述快照怎么处理？ — 推荐：**回顾驱动每天只写一次，已有就不覆盖**。回顾提示词会引用这份快照，完全不写会让她回顾时看不到当天开始前的自述。决定：按推荐（主人 2026-11-30）。
6. 降级到 0.12.0 期间的回顾，接受什么口径？ — 推荐：**接受「旧版继续以后的回顾，只在新版凭证里记着、还没投递的日期，旧版找不回」**；再升级时按日记文件是否存在归并，不重复补写。要做到降级期间也一天不漏，就得让新版继续维护旧字段，等于两个写者，违背「只有一个写者」。决定：按推荐（主人 2026-11-30）。
7. 换绑到 B 再换回 A，A 没写完的回顾日怎么办？ — 推荐：**旧的投递作废，换回后对没写完的日期重新投递一次**。旧任务不重新获得权限（场景 16），但那一天是 A 自己的日记，不该丢。决定：按推荐（主人 2026-11-30）。
8. 怎么执行？ — 推荐：**先合并记录库搬家；然后第一段和 B1 交给 Codex，在 `codex/review-driver`（从合并后的 main 切出）上执行，Claude 验收；之后由 Codex 摸清接管后运行时的回顾状态流转，Claude 修订第二段，再请你确认。** 整个单位做完才发 `0.13.0-rc.2`；记录库搬家先单独发 `0.13.0-rc.1`。决定：按推荐（主人 2026-11-30）。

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

第二段的验收在修订时补全；手动验收届时核对隔离工作区里的 `self.history/<日期>.md` 文件（Console 没有自述历史页）。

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
