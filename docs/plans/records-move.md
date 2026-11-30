# 记录库搬家（独立个体阶段 3 第一单位）

- 级别：大改（跨 core、memory、living 三处导入；改 `arch/layers.json` 和基线；动 C4 脚本）
- 状态：已确认

依据：[产品阶段 3「记录库搬家」](../product.md#阶段-3记忆合一)、[每个单位必须通过的检查](../product.md#每个单位必须通过的检查)、[架构 10.5 范围和真源](../architecture.md#105-记忆系统一个模块)、[10.7 边界](../architecture.md#individual-boundary)、[10.8 拥有者](../architecture.md#individual-ownership)、[纯搬家改基线的决定](../decisions.md#2026-11-20-纯搬家可以用工具改基线的键)。

## 目标与外部变化

主人在 Console、当面、生活、Room 和桌宠里看不到任何变化：日记、自述的路径、内容、保存规则、报错文字都不变，持久数据一个字节都不改。

变化只在仓库内部：读日记、自述和守卫这两类文件的代码从 Core 记录库搬到 `src/memory/records/`（新增目录），归 Memory 模块。这是阶段 3 后面「回顾驱动」「真源切换」的落脚点：到时日记、自述改由 Memory 写进 Bank，改的是 Memory 自己的文件。

拆分边界（定稿）：

| 职责 | 现在 | 搬家后 | 归属 |
| --- | --- | --- | --- |
| 日记、自述、历史三类文件的路径守卫、稳定读取、自述提示词，原生文件工具读写这三类文件时的路径检查 | `src/core/companion-writing.ts` 整个文件（`:11-68`） | `src/memory/records/companion-writing.ts` | memory |
| Console 读自述（取正文和 `revision`）、读日记目录的日期、检查单日日记文件 | `src/core/records.ts:37-45,73-78` | `src/memory/records/journal.ts`（新增） | memory |
| Console 保存自述（64 KiB 字节上限、异步快照后同步重比、复核绑定、落盘） | `src/core/records.ts:79-113` | 原地不动 | core |
| 相册、相册工具、记录库实例缓存、活动日期合并、记录搜索、Console 操作分派 | `src/core/records.ts`、`src/core/album-tools.ts` | 原地不动，日记、自述部分改为调用 `journal.ts` | core |
| `.chatpet/` 路径表、建目录和空 `self.md`、相册初始化 | `src/core/record-paths.ts` | 原地不动；末尾追加从 `records.ts:14-18` 挪来的路径检查函数，供相册和日记共用 | core |
| 自主回顾的通用文件守卫 | `src/core/life-review-files.ts` | 原地不动 | core |

`CoreRecords.readSelf`、`saveSelf`、`library` 和 `CompanionRecordLibrary` 的公开签名不变，Console 端点（`src/core/console-operations.ts:36-38,66-67`）和 Life（`src/living/plan/plugin.ts:258`）照旧调用。`src/core/workspace.ts:9,361,450` 一行都不改（高风险文件不碰）。

## 范围变化

与[产品原文](../product.md#阶段-3记忆合一)相比有三处不同，都要主人确认：

1. **路径表、初始化和保存自述留在 Core，`workspace.ts` 不改**（拍板点 2、3）。原文写「`workspace.ts` 的导入跟着改」。路径表被用量账本（`src/core/usage/ledger.ts:6,49` 用 `prepareRecordDirectory`）、工作区清单（`workspace.ts:361-369`）和相册共用，搬走只会让这些 Core 代码反过来导入 Memory，还要碰高风险文件。保存自述是 `self.md` 的写入点；[10.8](../architecture.md#individual-ownership) 规定日记、自述的写入在「真源切换」才改归 Memory，现在搬写入会让 `arch/storage.json:53` 的写入者登记和实际不符。
2. **前面加一个只加测试的提交**（提交 1）。把完成标准里「Console 保存自述 → 重启 → 逐字读回」固定成行为清单。
3. **本单位不实做 C4，改附代码证据**（拍板点 5）。产品检查表里本单位两列都是 ✓；按[往返条件](../product.md#每个单位必须通过的检查)和[测试定量决定](../decisions.md#test-scope-solo)，没改旧版会读到的数据就不实做。

四问：没有替换或延期别的目标，写入搬家顺延到「真源切换」，那里本来就要重写写入；闭环按本方案「验收」走；原完成标准（行为清单全绿、断言不改、Console 保存自述重启后逐字读回）照算，C4 口径按第 3 条；对应[独立个体核心场景](../product.md#核心场景-1) 9、10（日记、自述在回顾和 Console 是同一份），换绑保护对应场景 16。

## 改动范围

三个提交，合成一个发行单位：

**提交 1 —— 新增行为清单（只加测试）**

- 新增 `tests/behavior-list/records-move.test.mjs`，在 `tests/behavior-list/index.json` 加两条，级别 L2，`title` 与顶层测试名逐字一致（`scripts/checks/run-behavior-list.mjs:17` 按标题匹配）：
  - `REC-1`：用共用夹具 `tests/behavior-list/fixture.mjs` 的 `settings()` 经 Console `self` 端点保存一段自述 → `restart()` 完整重建插件 → 再经 `self` 端点读回，正文逐字一致、`revision` 一致；用旧 `revision` 再保存返回 `STALE_REVISION`。现有覆盖在 `tests/regressions/audit-r2-memory-self.test.mjs:98-154`（ABA、取消、卸载），不在行为清单里，且部分用例 mock 了 `readSelf`。
  - `REC-2`：复用「当面」原话夹具（参照 `tests/behavior-list/companion-preset.test.mjs:124`），经 Console `lifeSearch` 搜一个同时出现在原话和日记里的词，两边都命中；日记正文足够长，核对摘录是命中点前 50、起 150 个字符（`src/core/records.ts:140-141`）。日期和单日日记已由 `2A1A-17`（`tests/behavior-list/entries-lifecycle.test.mjs:931-980`）覆盖，只登记不重写。
- 先在现行代码上通过；后两个提交里原样再跑，`tests/behavior-list/` 不再改动。

**提交 2 —— 在 Core 里把读日记、自述拆成独立文件（只搬家，行为不变）**

- `records.ts:14-18` 的 `checked()` 挪到 `src/core/record-paths.ts` **末尾**并导出（追加在末尾，`arch/storage.json:53` 引用的 `record-paths.ts:5,14,24` 行号不变），相册和日记都从这里导入，不拆成两份。
- 新增 `src/core/companion-journal.ts`，放三样：读自述（`records.ts:73-78` 的算法，作用域由调用方传入）、读日记目录日期（`createDiaryReader(diaryDir).dates()`，不含活动日期合并）、检查单日日记（日期格式和文件检查）。
- 改 `src/core/records.ts`：类、方法、导出全部保留，上述三处改为调用新文件。
  - `saveSelf` 不动，仍先调实例的 `this.readSelf()` 取异步快照（测试在这里插暂停点），同步重比和落盘之间不加 `await`。
  - 绑定检查（`STALE_BINDING`）的位置和次数、文件检查的先后、异常文字都保持原样。
  - 日记目录只检查不创建，不改用 `prepareRecordDirectory`（它会建缺失目录，`record-paths.ts:18-22`）。
- `companion-journal.ts` 只导入 `node:fs`、`node:path`、`companion-writing.ts`、`record-paths.ts`、`storage.ts`、`#dsh-world/life/diary` 和类型，不导入 `records.ts`。
- 同提交把 `arch/storage.json:54` 里因挪行变化的 `records.ts:29` 证据行号改对；`owner`、`writers` 不动。

**提交 3 —— 整文件搬到 `src/memory/records/`（纯搬家）**

- 两个文件原样改名（`git mv`，内容只改相对导入路径）：
  - `src/core/companion-writing.ts` → `src/memory/records/companion-writing.ts`
  - `src/core/companion-journal.ts` → `src/memory/records/journal.ts`
- 只改导入路径：`src/core/records.ts`、`src/core/companion-foundation.ts:12`、`src/living/plan/review-files.ts:4`、`src/living/plan/review-completion.ts:5`、`tests/core/companion-foundation.test.ts:12`。
- `arch/layers.json:21`：`memory.subscribes` 加 `tools/pre-execute`。`trackCompanionWriting` 在 `companion-writing.ts:59-68` 订阅它，R3 按文件所在模块核对订阅（`scripts/arch/lib/rules.mjs:80`）。守卫仍由 Core 在 `src/core/companion-foundation.ts:216` 安装和撤销。依赖方向不用改（`arch/layers.json:8,18,60`）。
- 基线：`pnpm run check:arch -- --write-baseline --move <对照>` 改键。对照是临时目录里的 JSON 对象，不提交（格式见 `scripts/arch/lib/move.mjs:12-33`）：

  ```json
  {"src/core/companion-writing.ts": "src/memory/records/companion-writing.ts",
   "src/core/companion-journal.ts": "src/memory/records/journal.ts"}
  ```

  受影响的是 `arch/baseline/vocabulary.json:1765-1842` 的四条 R8 关系，身份不含 `target`，改键后应一一对上（只读模拟已验证规则 8 条、R8 391 条增减各 0）。对不上就停下回报，不手改基线。
- 构建产物：`pnpm run build` 先清空 `dist`（`scripts/build/clean-build.mjs:1-6`），提交里应是 `dist/src/memory/records/*` 新增、`dist/src/core/companion-writing.*` 删除。`package.json` 的 `files` 已含 `dist/src`（`package.json:37`），不用改。
- 脚本：
  - `scripts/lib/check-life-review.mjs:9` 改导入路径（`:1` 的 `record-paths.js` 不动）。
  - `scripts/checks/lib/c4-data.mjs:44`：这段只在降级阶段读**基线包**（`scripts/checks/lib/c4-worker.mjs:59,138`），现有基线 0.10.0–0.12.0 都是旧路径，所以眼下不改也能跑；等基线升到 0.13.0 以后会读不到。现在就改：按当前隔离包 `dist/src/` 下实际存在的文件，给 `fromPackage()` 传 `memory/records/companion-writing.js` 或 `core/companion-writing.js`（拍板点 4）。
- 文档 `docs/architecture.md`：指向搬走代码的行号改到新位置（`:272,274,610,843,844,1005`）；顺手修正已过期的引用：`:551,606,607,610` 的 `companion-foundation.ts:191` 类行号（实际在 `:236-250`），`:843` 的 `arch/storage.json:45-46`（实际是 `:53`）；2.1 模块清单的「记录库」一行写明：读和守卫日记、自述的代码归 Memory，保存自述、路径表和数据到「真源切换」前仍归 Core。

**允许修改**

- `tests/behavior-list/records-move.test.mjs`（新增）、`tests/behavior-list/index.json`（只在提交 1）
- `src/core/records.ts`、`src/core/record-paths.ts`（只在末尾追加路径检查函数）、`src/core/companion-foundation.ts`（只改导入）、`src/core/companion-journal.ts`（提交 2 新增、提交 3 搬走）、`src/core/companion-writing.ts`（搬走）
- `src/memory/records/**`（新增）
- `src/living/plan/review-files.ts`、`src/living/plan/review-completion.ts`（只改导入）
- `tests/core/companion-foundation.test.ts`（只改导入）
- `arch/layers.json`、`arch/baseline/**`（只经 `--write-baseline --move`）、`arch/storage.json`（只改证据行号）
- `dist/src/**`
- `scripts/lib/check-life-review.mjs`、`scripts/checks/lib/c4-data.mjs`
- `docs/architecture.md`；`docs/product.md`（「当前状态」一段，以及按拍板结果改阶段 3「记录库搬家」和检查表的对应行）

**必须复用**

- `scripts/arch/lib/move.mjs` 的 `--move` 改键，不手改基线。
- `tests/behavior-list/fixture.mjs` 的 `settings()`、`restart()` 和现有「当面」原话夹具。
- 搬过去的代码照旧从原处导入 `src/core/storage.ts` 的 `check`、`bytesDigest`，`src/core/record-paths.ts` 的 `companionRecordPaths` 和路径检查，`#dsh-world/memoryFiles` 的 `readStable`，`#dsh-world/life/diary` 的 `createDiaryReader`，不复制。

**不做**

- 不改 `src/core/workspace.ts`、`src/core/storage.ts`、`saveSelf` 和任何持久格式、路径、存储版本表。
- 不改 `arch/storage.json` 的 `owner`、`writers`、`disposition`。
- 不把日记、自述接进 Bank，不改 Console 端点和回顾提示词。
- 不动相册、活动日期和搜索的逻辑。

**提交阈值**：提交 3 约 11 个计数文件（两个改名、四个源码导入、一个测试、两份脚本、`layers.json`、`architecture.md`）；`docs/product.md` 的更新另起一个文档提交。基线和 `dist/src/**` 照常不计。任一提交超过 15 个文件或 600 行，停下回报。

## 特殊情况

- **旧数据**：路径、文件格式、存储清单都不变，旧工作区直接可用，无需迁移。
- **并发**：保存自述原地不动，现有的同进程两表单、外部编辑、ABA、取消、卸载保护（`tests/regressions/audit-r2-memory-self.test.mjs:98-154`）原样生效。Console 和夜间回顾同时写 `self.md` 只能一边成功，仍是「真源切换」的验收项，本单位不改变现状。
- **降级往返的代码证据**（拍板点 5），写进「执行结果」：
  - `git diff <0.12.0 正式版标签>..HEAD -- src/core/workspace.ts src/core/storage.ts` 为空；`src/core/record-paths.ts` 只有末尾追加的函数，路径常量逐字未变；`arch/storage.json` 只有证据行号变化。
  - `git diff -M --color-moved=dimmed-zebra <提交 1>..HEAD -- src/` 显示被搬代码只是挪动，加上导入路径改动。
  - REC-1、`2A1A-17` 和工作区初始化测试（`tests/core/workspace.test.ts:165-179`）通过，证明正式路径、绑定检查和旧文件读取不变。
- **打包**：包检查确认包里有 `dist/src/memory/records/*.js`、没有残留的 `dist/src/core/companion-writing.js`（检查脚本会拒绝没有源码对应的旧构建文件，`scripts/checks/check-runtime-package.mjs:71`）。
- **Memory 缺席**：搬过去的是普通模块函数，由 Core 和 Life 直接导入，不经 `petMemory` 服务；Memory 插件没装载时 Core 照样安装守卫、读写日记和自述。
- **并行线**：空间重做阶段 0（`codex/room-stage0-c`）不改 `src/**` 和 `arch/`，和本方案共同的文件是 `docs/product.md`（章节不同）。合并前 rebase 到最新 main。

## 概念与扩展检查

- 概念不变：日记、自述、历史仍是 `.chatpet/` 下的三类文件；数据拥有者和写入点按 [10.8](../architecture.md#individual-ownership) 在「真源切换」前仍是 Core，本单位只把读和守卫的代码先放进 Memory。`docs/architecture.md` 2.1 写清这个过渡状态。
- 层间依赖：core → memory、living → memory 已允许；新增的只有 `memory.subscribes` 的 `tools/pre-execute`，是已有宿主事件。
- 不新增词表、kind、服务、事件、设置。

## 拍板记录

1. 原生文件工具读写日记、自述、历史时的路径检查（`trackCompanionWriting`）跟着搬进 Memory 吗？ — 推荐：**跟着搬，`memory.subscribes` 加 `tools/pre-execute`**。它只管这三类文件的路径；另一种做法是把订阅留在 Core、只搬检查函数，要改代码结构，不算纯搬家。决定：按推荐（主人 2026-11-30）。
2. 路径表和初始化留在 Core、`workspace.ts` 不改？ — 推荐：**留在 Core，不改**。搬走只会让用量账本、工作区清单这些 Core 代码反过来依赖 Memory，还要碰高风险文件。决定：按推荐（主人 2026-11-30）。
3. 保存自述（`self.md` 的写入点）这次搬不搬？ — 推荐：**不搬，留在 Core**。写入归属按 10.8 在「真源切换」时改，那时保存会整个改成写 Bank；现在搬过去要么登记和实际不符，要么提前改 `arch/storage.json` 的写入者，还会动到有并发测试保护的接缝。另一种做法是一起搬、把 `memory` 加进 `records.writers`。决定：按推荐（主人 2026-11-30）。
4. C4 脚本现在就改成能读新旧两种包吗？ — 推荐：**现在改，按包里实际有的文件选路径**。旧包里文件确实在旧位置，这是读旧版本的需要，不是给新代码留兜底；不改的话，等 C4 基线升到 0.13.0 以后会突然读不到。验证见「验收」。决定：按推荐（主人 2026-11-30）。
5. 本单位跑不跑 C4 降级往返？ — 推荐：**不跑，附代码证据**（见「特殊情况」），产品检查表里本单位的两个 ✓ 改为「—（附代码证据）」。持久数据一个字节没改。决定：按推荐（主人 2026-11-30）。
6. 什么时候合并、怎么发？ — 推荐：**现在交 Codex 在 `codex/records-move` 上做；0.12.0 正式版发出后再合并进 main，发 `0.13.0-rc.1`**。阶段 3 每个单位各发一个测试版，阶段完成再发 0.13.0 正式版。0.12.0 的 C9 补做如果低于止损线要发补丁，补丁不和搬家混在一个版本里。决定：按推荐（主人 2026-11-30）。

## 验收

- 快测（每个提交后）：`pnpm run build`，然后 `node --test tests/behavior-list/records-move.test.mjs tests/regressions/audit-r2-memory-self.test.mjs tests/life/life-review-runtime.test.mjs dist/tests/core/companion-foundation.test.js dist/tests/core/workspace.test.js dist/tests/life/life-review-files.test.js dist/tests/life/life-core-integration.test.js dist/tests/life/voice-and-life-library.test.js`（`.ts` 测试由 `tsconfig.build.json:2-4` 编译到 `dist/tests/`）。
- 提交 3 另跑：`pnpm run check:arch`（基线无新增、无消失），`node --test tests/arch/storage-locations.test.mjs tests/arch/known-violations.test.mjs`。
- C4 脚本：分别拿本次构建的 `dist/src/`（新布局）和本机 C4 缓存里的一个基线包（旧布局）调用改过的选路径逻辑，都能加载到 `readCompanionWriting`。
- 合并前：
  - `pnpm run build && pnpm run test:behavior-list` 全绿；`git diff <提交 1>..HEAD -- tests/behavior-list/` 为空。
  - 包检查沿用 `scripts/checks/verify.mjs:18` 的顺序：构建 → `pnpm pack --pack-destination <临时目录>` → `ARCHIVE=<本次 .tgz> pnpm run check:package`。
  - 「特殊情况」里的代码证据写进「执行结果」。
- 发 rc 前：本机 `pnpm run check:release` 和包检查（`AGENTS.md` 开发约定）。
- 手动（发 rc 后主人在隔离机上）：在 Console「自述」页改一句保存 → 退出并重开 DSH → 回到「自述」页，内容逐字一致；打开任一天的日记，照常显示。

## 执行结果

- 提交 1 `d5a0574` 新增 REC-1、REC-2，验证 Console 重启逐字读回、拒绝旧版本保存及原话与日记联合搜索。索引的 `"l1Stage": "阶段 3"` 已并回本提交。
- 提交 2 `de5c53f` 将日记和自述读取提取到 `companion-journal.ts`，由 `records.ts` 调用，`record-paths.ts` 追加共用检查，`arch/storage.json` 更新相册证据行号。
- 提交 3 `22e13bc` 将两个模块移入 `src/memory/records/`，更新 Core、Life、测试与回顾脚本的导入，以及 C4 选路径、架构声明、基线和 `dist/src/`。
- 产品文档提交 `468047d` 更新当前状态、阶段 3「记录库搬家」及两个往返列。
- 前四个提交及本次 rebase 后的 `pnpm run build` 和「验收」所列八文件 `node --test` 均通过，每次 58 通过、0 失败，含工作区初始化。
- 上轮 `pnpm run check:arch -- --write-baseline --move .cache/records-move/arch-move.json` 与 `pnpm run check:arch` 均通过，规则 8 条、R8 391 条，均无新增或消失，4 条 R8 关系逐一改键。`node --test tests/arch/storage-locations.test.mjs tests/arch/known-violations.test.mjs` 通过 22 项。
- 本机正式标签 `v0.12.0` 缺失，代码证据采用 `v0.12.0-rc.1`。`git diff v0.12.0-rc.1..HEAD -- src/core/workspace.ts src/core/storage.ts` 为空，`record-paths.ts` 只在末尾追加检查函数，存储声明只改证据行号。
- `git diff -M --color-moved=dimmed-zebra d5a0574..HEAD -- src/` 核对了提取和改名，`saveSelf`、相册与记录分派原样。`git diff d5a0574..HEAD -- tests/behavior-list/` 为空。
- `pnpm run build && pnpm run test:behavior-list` 全部通过，索引自检 11 项、行为清单 234 项，含 REC-1、REC-2、2A1A-17。
- `COPYFILE_DISABLE=1 pnpm pack --pack-destination .cache/records-move/pack.4AT30C` 和 `ARCHIVE="$archive" pnpm run check:package "$archive"` 均通过，`archive` 指向本次生成的 `.tgz`。`tar -tzf` 确认包内有 Memory 的 `companion-writing.js`、`journal.js`，两个旧 Core 路径均无残留。
- `C4_BASELINE=<本地缓存的 0.11.0 .tgz> node --input-type=module -` 调用 `c4-data.mjs` 的 `dataChecks` 中 `exports` 检查，新布局 `dist/src/` 与缓存的 `run-zA8h3B/baseline-0.tgz` 分别加载 `readCompanionWriting`，各读回 3 份合成文件。
- 待验证包括 `pnpm run check:release` 和主人在隔离机上的 Console 自述重启读回及日记显示。完整 C4 降级往返按拍板点 5 采用代码证据。临时文案无。

## 审查结论

两层审查（Codex 只读审查 + Claude 核实，2026-11-30）通过，没有需要 Codex 返工的问题。

核实过的事实：

- 提交 2、3 只搬家：`saveSelf`（`src/core/records.ts:68-102`）与 main 逐字一致；两个搬走的文件除导入行外不变；提交 2 抽出的三个函数与原 `records.ts:37-45,73-78` 逐行对应，绑定检查和文件检查的先后不变。
- `tests/` 在提交 1 之后只改了 `tests/core/companion-foundation.test.ts:12` 的导入；`tests/behavior-list/` 无改动。
- `arch/layers.json` 只加 `memory.subscribes` 的 `tools/pre-execute`；`arch/storage.json` 只把 `records.ts:29` 改为 `:23`（指向同一行代码）；基线去掉行列号后与 main 按对照改键逐条一致（391 对 391）。基线里另有 183 组行列号变化，来自 `bbea1d8` 改了 `room.ts`、`plugin.ts` 后基线没刷新，`--write-baseline` 按实时扫描顺带刷新，身份零增减。
- `scripts/checks/lib/c4-data.mjs:44-47` 探测的目录与 `fromPackage()`（`scripts/checks/lib/c4-profile.mjs:39,101`）是同一个包目录，新旧布局都能选对。
- `docs/architecture.md` 新写的行号逐条对过代码；`docs/product.md` 检查表两列已按拍板点 5 改为「—（附代码证据）」。
- 复跑：`pnpm run build` 后八文件快测 58/58、`check:arch`（8 / 391，增减 0）、两个 arch 测试 22/22，构建后工作区无改动。行为清单全量沿用执行结果（同一提交已通过，不重跑）。

合并时由 Claude 处理（不交回 Codex）：

1. `docs/product.md:208` 写的是「已在本分支实现」，合并进 main 后不成立。合并时按届时状态改成「已实现，随 `0.13.0-rc.1` 待主人验收」一类的现状句。
2. 降级往返的代码证据现用 `v0.12.0-rc.1`。目前 `v0.12.0-rc.1..main` 在 `src/`、`arch/`、`scripts/`、`package.json` 上没有差异；0.12.0 正式版打标签后，用正式标签重跑 `git diff v0.12.0..HEAD -- src/core/workspace.ts src/core/storage.ts` 和 `record-paths.ts`、`arch/storage.json` 的对照，再合并。
3. 提交 `430dc37` 标题写着「验收阻塞」，阻塞已在 `0b487f3` 解决。两个提交只改本方案文件，合并时整份删除。建议合并前 rebase 到最新 main 时（「特殊情况·并行线」本来就要求），把 `0b487f3` 并进 `430dc37`，标题改为「记录记录库搬家的执行结果」。

建议修（不影响合并）：

- `scripts/checks/lib/c4-data.mjs:45` 自己拼了一遍 `node_modules/her-world/dist/src`，与 `c4-profile.mjs:39,101` 重复。可以让 `c4-profile.mjs` 提供与 `fromPackage()` 同根的存在性检查，以后包目录只改一处。
