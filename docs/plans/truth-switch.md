# 真源切换（独立个体阶段 3 第三单位）

- 级别：大改（改持久数据的真源和写入方；在记忆库数据库里新增 Her World 自己的表；新增迁移器；第二段碰离线恢复器和换包脚本两处高风险文件）
- 状态：已确认（拍板点 1–11、12–20，主人 2026-12-01）；第一段已验收（复查通过 `2fbc829`）；第二段已执行，审查有 4 条必须修，返工中

依据：[产品阶段 3「真源切换」](../product.md#阶段-3记忆合一)、[架构 10.5 记忆系统](../architecture.md#individual-memory)、[10.8 拥有者](../architecture.md#individual-ownership)、[10.9 C4、C5](../architecture.md#individual-checks)、[10.10 迁移与回退](../architecture.md#individual-migration)、[第 7 节存储准入与回退](../architecture.md#7-存储准入与回退)、既有个体决定 4、5、13、14、18、19（[decisions.md:423-438](../decisions.md#individual-decisions)）。

前置：记录库搬家、回顾驱动在 main（`e203e3c`）。`0.13.0-rc.2` 的发布工作流（run `46583563780`，源提交 `a8b89da`）在全量检查里卡在 C6-5「Memory 结清原 home 的回顾整理请求」，npm 和 GitHub 发布步骤都跳过；`codex/fix-c6-5`（`a39c462`）只改测试和故障批次记录，等主人同意合并后重发，以复跑结果为准。C5 的旧包矩阵以实际发布的版本为准（见「验收」）。

## 目标与外部变化

做完后，日记、自述和同日自述快照的唯一真源是记忆库数据库（Mnemosyne 的 `memory.db`，路径由 `src/memory/client.ts:6-9` 和 `vendor/mnemosyne/service/src/cognitive_memory/storage/paths.py:47-56` 决定），`.chatpet/diary/*.md`、`self.md`、`self.history/*.md` 变成只读的导出副本，逐字节保持 0.6.0 的格式。

主人能看到的变化：

1. **Console「我是谁」和「翻日记和活动」照常用，界面、报错和搜索结果不变。** 保存自述仍是两份旧表单只有一份成功，过期报原来的错误（`src/core/records.ts:69-102`）；「查找聊天原文和日记」仍首屏搜全部日期（含今天）、合并活动日期、按日期倒序、摘录窗口不变（`src/core/records.ts:104-133`）。
2. **「我是谁」多一个「恢复上一版」按钮**（新增，真实流程 2 的撤销入口）。把上一版的原始内容保存为新的一版，提示「已恢复为第 {from} 版的内容，保存为第 {to} 版。」；没有上一版时按钮不可点，旁注「还没有更早的版本。」；没配置记忆库时旁注「没有配置记忆库时不保留旧版本。」
3. **配置了记忆库的工作区，在新版第一次冷启动 DSH 时自动迁移**现有日记、自述和快照。迁移在第一轮对话开始前完成；这期间写日记、改自述会先等迁移完成（最多 30 秒，超时提示「正在把日记和自述迁进记忆库，稍后再写。」，新增）。状态行显示「日记和自述：正在迁入记忆库（{done}/{total}）」，失败时「日记和自述：迁移暂停：{原因}」（新增）。从 DSH 版本页热更新到新版、还没重启 DSH 时，状态行显示「日记和自述：重启 DSH 后迁入记忆库」（新增），这段时间照旧写文件。
4. **降级回旧版、再升回来不丢东西。** 旧版读导出文件；旧版新建或改过的日记、自述，升回来时作为新版本导入一次；旧版删掉的导出文件不当作撤回，重新导出并提示一次「降级期间删掉了 {n} 个日记或自述文件，记忆库里的版本保留，已重新导出。」（新增）；旧版改过的内容和新版之后的修改冲突时，旧版的内容另存为不生效的草稿，提示一次「降级期间改过的 {path} 和新版的修改冲突，旧版改的内容另存了，没有生效。」（新增）。正常退出或在版本页换包时导出一定是最新的；强行退出后直接装旧包，旧版可能看到上一版，升回来自动补齐。
5. **记忆库配置了但起不来时，日记和自述只读。** 「我是谁」显示「记忆库暂时不可用，现在只能查看，内容可能不是最新的。」（新增），保存和「恢复上一版」不可点；她写日记、改自述返回「记忆库暂时不可用，稍后再写。」（新增）。
6. **没配置记忆库的工作区照旧写文件。** 由 Memory 的文件回退写入器直接写；以后配置了记忆库，在那之后第一次冷启动时导入一次（真实流程 3）。
7. **Console「资料与会话」多一个「准备换包」按钮**（第二段）。

她这边的变化（模型看到的）：

8. **写日记、改自述改用两个新工具**，原生 `write`、`edit` 写这三类路径一律被拒；原生 `read` 照常能读导出文件和其他文件。版本号对她是一串不透明的文字（有记忆库时是数字，没记忆库时是正文散列的前 12 位，还没有内容时是 `0`）。定稿：

   | 工具 | 说明（定稿） | 参数 |
   | --- | --- | --- |
   | `pet_diary_write`（新增） | 写某一天的日记，整篇写入。日期只能是今天、正在回顾的那天，或正在补写的缺页日期；已经合上的日期不能改。那天已经有日记时要带上 expected_version；不知道版本就先不带，返回里会给出当前内容和版本。重写会把旧的那篇留成上一个版本。用第一人称写。 | `day`（`YYYY-MM-DD`）、`text`、`expected_version`（那天已有日记时必填） |
   | `pet_self_write`（新增） | 改写我的自述（「我是谁」），整篇写入。先看提示词里自述标的版本号，填进 expected_version；还没有自述时填 0。对不上说明刚被改过，返回里会给出最新内容和版本，按最新的重新改。 | `text`、`expected_version` |

   返回文案（新增）：成功「已保存：{day} 的日记第 {version} 版。」或「已保存：自述第 {version} 版。」；版本过期「{对象}刚被改过，现在是第 {current} 版，最新内容如下：」加正文；那天已有日记却没带版本「{day} 已经有日记（第 {current} 版），内容如下；要重写就带上 expected_version。」加正文；结果未知「这次写入结果未知，先读一下当前版本再决定。」；合上的日记沿用原文（`src/world/life/diary.js:31`）；原生写导出路径「这是记忆库导出的副本，不能直接改。写日记用 pet_diary_write，改自述用 pet_self_write。」
9. **「核心记录位置」提示段**（`src/core/companion-foundation.ts:236-240`）定稿改为：
   > 【核心记录位置】\n自述：{self.md 路径}\n日记目录：{diary 路径}\n它们是你的自述与真实经历原文的只读副本，可以用原生 read 阅读；写日记用 pet_diary_write，改自述用 pet_self_write。没有内容时保持空白，不编造经历。关闭自主生活或长期记忆不影响它们。
10. **自述提示词块**（`chatpet.self`，`:241-250`）从记录服务一次读出正文和版本，在开头标签加 `version="{n}"`（新增），截断和包裹规则不变（`vendor/dsh-world/lib/self.js:19-24`）；没有自述时不渲染（现行为）。
11. **回顾提示词**（`locale/life/review-alarm.md:3`）第 3 行定稿改为：
    > 读日记和自述用原生 read：可读日记目录、日记、自述和本次回顾素材。写日记用 pet_diary_write，改自述用 pet_self_write（填提示词里自述的版本号）；不要用 write、edit、bash 或编程工具。先用 read 看 {{diaryDir}}/{{date}}.md，缺失就是还没写。若 {{date}} 已经过去，只补写缺失的日记，并在正文注明实际补写日期；已有的历史日记不能改。只有工具返回了版本号才表示写好了，失败就按提示改，不能只口头说已经写好。

    其余段落不动。

## 分段

| 段 | 内容 | 状态 |
| --- | --- | --- |
| 第一段 | T1–T9：记录表和协议、记录服务和导出、迁移、读取方、回顾结算、导出核对和导入、写入方、Console、行为清单和 C5「直接换旧包」、文档 | 本方案定稿，拍板后执行 |
| 第二段 | S1–S8：换包核对、撤回凭据和恢复后补做、C5「恢复旧备份」、C4、真实副本检查点 | 已按两轮 Codex 挑刺修订，拍板 12–18 已确认，待执行 |

两段同在 `codex/truth-switch`，整个单位做完才发 `0.13.0-rc.3`（拍板点 1）。

## 范围变化

扩范围四问：

1. **替换或延期了什么。** 和产品原文相比的实质变化，都是按源码事实落地原目标：
   - **记录放 Her World 自己在记忆库数据库里的表，不进 Mnemosyne 的记忆表**（拍板点 2，取代架构 10.5「自述＝语义记忆」）。进记忆表会被巩固、索引、晋升，挤占语义召回候选，落进纠正和撤回链；0.6.0、0.12.0、rc.1 的语义候选查询更宽，降级期间看得见（`src/memory/provider.py:436-455,846-864`，`vendor/mnemosyne/service/src/cognitive_memory/core/service.py:230-237,424-501`，`v0.6.0:src/memory/provider.py:445-505`）。Mnemosyne 只按迁移编号核对库结构，适配层和引擎共用同一个 `Database`、WAL 连接和锁（`vendor/mnemosyne/service/src/cognitive_memory/bootstrap.py:50-73`，`storage/db.py:17-55,66-90`，`src/memory/provider.py:47-57`，`src/memory/initialize.py:18-35`），多出来的表新旧版都不碰，整库备份和搬迁原样带走。代价：既有决定 13 里「旧日记可以作为日记被想起」推迟到「想起」阶段（现在日记本来就不在记忆库里，想不起来，不是倒退）。
   - **生活预设不去掉文件工具**（拍板点 3）。两个伙伴预设的 `@deepseek-ai/dsh-tool-fs`（`cordis.patch.yml:22-35,46-59`）还用于主人前台读文件；改它是高风险，还会改变 C4 里旧会话的预设定义。改由共同守卫拒绝原生写导出路径，回顾工具策略只放行 `read` 和两个新工具。
   - **换包安全点挡不住 DSH 自带的版本页**（拍板点 4）。主人日常走 DSH 的「插件 → Her World → 版本」（[github-updates.md](../github-updates.md) 第 16-18 行）；本机 DSH `0.2.2-rc.5` 的插件管理换包时不调 Her World 的 setup，也没有插件可用的否决接口，有热重载时先停用插件、核对插件已停再删包，正常退出等后端关闭、10 秒后可强制结束。所以保证分两档：正常退出和版本页换包时，Core 卸载先排空导出；强行退出后直接装旧包，旧版可能看到上一版，升回来补齐。`dafeiyu-setup` 那条路径照原文强制核对（第二段）。
   - **首次迁移只在冷启动做**（拍板点 5）。热重载时旧插件实例已经越过守卫的原生写入还会异步落盘（DSH `dsh-tool-fs`、`dsh-fs-local` 的写入路径），新实例无法证明它们已结清；冷启动时进程里没有旧写入。
   - **记忆库起不来时由「文件可写」改为「只读」**（拍板点 6），改变了架构 10.5 记忆故障时的现行口径（`docs/architecture.md:915-924`）。
   - **既有决定 14 的「每天一版只约束她自己」重新拍板**（拍板点 11）。
   - **「回顾改成读情节」不在本单位**：回顾现在读原话（`pet_memory_browse` 默认原话，`src/memory/browse.ts:139-142`），改读情节属于「日记压缩」和「想起」。
   - 第二段的恢复旧备份路线、C4、真实副本检查点按分段延后，不删除。
2. **当前闭环怎么验收。** 第一段：迁移、导出、回退写入、重升级导入、并发、换绑、崩溃窗口和强退直降级的行为清单全绿；C5 四类演练「直接换旧包」路线对旧包矩阵全过。整个单位发版前：C5 两条路线、C4、真实副本迁移和回退各一次、三条真实流程。
3. **原完成标准还算不算数。** 算数，并补上原文已有、初稿漏掉的：C11 加导出核对；真实流程 2 的撤销入口；C5 第一次失败挡发版、第二次复盘；任何一类演练连续两轮失败就不发版。C5 和 C4 一样是本机发版前必跑项（需要 Electron 和回环，发布工作流的 `verify` 不跑它，`.github/workflows/release.yml:53`），写进 `docs/development.md` 的发布前清单。
4. **对应哪些已确认的场景。** 场景 14（主人改自述立即生效）、16（换绑后旧任务不重新获得权限）、18（Console 和回顾并发改自述）、19（日记写成未导出只续做导出）；真实流程 1、2、3。

## 改动范围

### 第一段：真源切到记忆库

**T1 —— 记录表和记录协议（Python 适配层）**

- `src/memory/provider.py` 的 `MemoryPort` 建七张 Her World 自己的表，建表和写入都走 `service.db.transaction()`，跨语句读走 `exclusive()`，DDL 逐条执行（不用 `executescript()`）；不写进 Mnemosyne 的 `schema_migrations`。每张表都带 `workspace_id`：
  - `pet_record`：`(workspace_id, record, key)` 唯一；`record` 取 `diary`（键是日期）、`self`（键固定 `self`）、`self-snapshot`（键是日期）；当前版本号、当前原始字节（BLOB）、`sha256`、`nonempty`（解码后去空白不为空）、最后写入的请求号、来源（`migrated`、`review`、`owner`、`console`、`restore`、`reupgrade`）、时间。
  - `pet_record_version`：每个版本一行，原始字节、散列、请求号、来源，只增不改。
  - `pet_record_request`：请求号 → 输入摘要和结果；同号同载荷重放返回原结果，同号不同载荷拒绝（语义参照 Core `mutate` 的请求摘要，`src/core/storage.ts:169-203`）。
  - `pet_record_export`：导出账本，每个正式路径一行：`confirmed`（最后确认已发布的版本和散列）、`target`（正在发布的版本和散列，可空）。
  - `pet_record_migration`：迁移清单和阶段（见 T3）。
  - `pet_record_notice`、`pet_record_draft`：一次性提示和冲突草稿，按事件号去重。
- 写入规则，判定都在写事务里做（和请求号、版本号同一个事务）：
  - `self`、今天和开放回顾日的 `diary`：按 `expected_version` 线性比较，第一次写为 `0`。
  - 待补缺页日期的 `diary`：只允许从无到有。
  - `self-snapshot`：只建不改，同一天已有就返回原条目（首份快照保留）。
  - 允许写的日期集合由调用方传入（来自运行时），适配层只核对。
  - `reupgrade` 和 `migrated` 来源不受日期规则限制（它们记录的是旧版当时合法写下的内容），但 `self-snapshot` 仍只建不改。
- 新增操作 `record_write`、`record_read`（当前或指定版本，返回原始字节、正文和版本）、`record_list`（键、版本、散列、大小、`nonempty`、最后写入请求号，不带正文）、`record_versions`、`record_export_begin`、`record_export_confirm`、`record_migration_*`、`record_notice_*`、`record_draft_put`，登记在 `src/memory/main.py:25`；字节用 base64 传。单条上限 2 MiB（旧读取器的上限，`vendor/dsh-world/lib/memoryFiles.js:6-35`），超限拒写；不是有效 UTF-8 的照原字节存，读正文时返回「这一份不是有效的文字，只能按原样导出。」（新增）。
- 测试写进 `tests/memory/memory_provider_test.py`（门禁直接跑，`scripts/checks/verify.mjs:17`）：版本冲突、重放和不同载荷、读历史版本、BOM/CRLF/末尾空行/空文件/非 UTF-8 逐字节往返、补写日只建、首份快照、记录不出现在召回、`pet_memory_browse`、纠正和撤回的候选里。

**T2 —— 记录服务、导出器、文件回退写入器**

- 新增 `src/memory/records/store.ts`，对外接口 `MemoryRecords`：读、列、写、读版本、恢复上一版，以及给回顾结算用的同步索引（T5）。后端按模式选：
  - **记忆库模式**（已迁移）：写进记录表，提交后在同一调用里导出（下一条）。回执分开：记录已提交（带版本）、导出完成或待补；导出失败不把已提交的写入当成失败。
  - **文件模式**（没 Bank，或已配置 Bank 但还没在冷启动迁移）：文件回退写入器直接写正式路径，写法复用 `review-snapshot.ts:7-14,54-77`（独占临时文件、`fsync`、发布、同步父目录）；版本号是正文散列前 12 位，自述并发检查沿用正文散列（`src/core/records.ts:69-102`）；没有版本历史。
  - **只读**（Bank 配置了但起不来）：拒写，读导出文件，不给可写的版本号。
  - Memory 组件关闭（`src/memory/plugin.ts:10-15` 只关后续轮次的召回和提炼）不影响记录读写。
- 新增 `src/memory/records/export.ts`，导出协议：
  1. 记录提交时，同一事务把该路径账本的 `target` 设为新版本。
  2. 同一进程里每个正式路径一把锁；拿锁后读**当前**版本（不是刚提交的那版），写临时文件、`fsync`、`rename`、同步父目录，再 `record_export_confirm`：`confirmed` 只在新版本不小于现值时前移，`target` 等于本次版本时清空。
  3. 放锁前再读一次当前版本，比刚发布的新就再导一轮。这样晚到的旧版本不会在新版本之后发布，文件不会倒退。
  4. 启动、迁移完成后、Core 卸载时各跑一遍 T6 的核对。卸载接在 Core disposer 里、关闭记忆库之前（`src/core/plugin.ts:87-92`）：先封写、等已提交的写入、排空导出。
- 改为转调 `MemoryRecords` 的现有代码：`CoreRecords.saveSelf`（`src/core/records.ts:69-102`），Console 端点不变，`src/core/console-operations.ts:61-67` 把已有的 `requestId` 传下去当请求号；`review-snapshot.ts` 建快照。初始化（`src/core/record-paths.ts:25-31`、`src/core/workspace.ts:448-452`）照旧建目录和空 `self.md`（0.6.0、0.12.0 的工作区准入要求它存在），迁移把空 `self.md` 认作「还没有自述」。`src/core/workspace.ts` 是高风险文件，本单位不改。
- `arch/storage.json`：`records` 一条（`:54`）里三个正式路径的拥有者改 `memory`、写入者只有 `memory`，旧 Life 留档行不动；记忆库容器（`:43`）登记新表；迁移副本目录 `.chatpet/data/memory/records-migration/**` 登记为 Memory 写入、完成后只留档。

**T3 —— 迁移器**

- 新增 `src/memory/records/migrate.ts`。只在冷启动做首次迁移：进程级标记判断这是本进程第一次装载 Her World（热重载再装载时标记已在，不迁，按外部变化第 3 条提示重启）。在第一轮对话准入之前、记录服务从文件模式切到记忆库模式之前运行，期间记录写入排队等待（最多 30 秒）。
- 步骤，每步进度持久化在 `pet_record_migration`：
  1. **清点和副本**：遗留的快照临时文件按回顾驱动的规则先处理（`review-snapshot.ts:16-40`）；把三类文件原样复制到 `.chatpet/data/memory/records-migration/<开始时间>/`，清单（相对路径、类型、散列、大小）存进迁移表，阶段 `copied`。
  2. **逐项入库**：按清单从**副本**入库（不再读正式路径），请求号 `migrate:<相对路径>:<散列>`，每项记处置结果（`written`、`empty-self`、`too-large`、`skipped`），阶段 `imported`。超过 2 MiB 的不迁、留在原地，状态行报「{path} 超过 2 MiB，没有迁入，保持原样。」（新增），之后不进日期列表和搜索。不认识的文件名不迁。
  3. **导出并核对**：逐项导出，核对导出散列等于清单散列，阶段 `exported`。
  4. **切换**：写阶段 `switched`，记录服务换到记忆库模式，排队的写入继续。
- 中途退出，下次冷启动从记下的阶段接着做；同一项不会建第二个版本。
- 没 Bank 的工作区以后配置了 Bank：同一个迁移器在那之后第一次冷启动时导入一次。

**T4 —— 读取方**

- Console：`lifeDates`、`lifeJournal`、`self` 读 `MemoryRecords`（`src/core/records.ts:32-38,104-122`，`src/memory/records/journal.ts:8-22`）；`lifeSearch` 的日记部分读记录表，匹配规则、范围和结果形状照旧。
- 提示词：`chatpet.self` 一次读出正文和版本；`chatpet.records` 换成外部变化第 9 条的定稿。
- 读取保留稳定读取规则（严格 UTF-8、去 BOM、2 MiB，`src/memory/records/companion-writing.ts:35-54`）和自述 5,000 字截断。

**T5 —— 回顾结算（拆三个提交：就绪和启动对账、原消息结算、快照）**

- **就绪**：新增 `companionPorts` 判定 `recordsReady(scope)`（`src/core/tables/companion-ports.ts:20-48` 加类型和槽位），由 Memory 在记录索引加载完成后登记（记忆库模式读记录表、文件模式和只读读导出文件，三种都会就绪）。Living 在 `recordsReady` 之前不调用运行时的 `start()`（`src/living/plan/plugin.ts:321-333`），所以启动对账、`finishReview`、历史扫描都在索引就绪后才跑，不会把没核实的一天判成 `unknown` 清掉 `reviewWake`。代价是冷启动迁移期间（通常几秒）生活线晚开几秒；运行中不会再变成未就绪（只读也算就绪）。
- **原消息结算**：`pet_diary_write` 的请求号带工作区、home 会话 ID、轮号和工具调用号；记录服务的同步索引按日期保存当前版本、`nonempty`、最后写入请求号，每次写成功后按记忆库的回执刷新。`reviewDiaryStatus` 保持同步接口，改为：该日期在原 home、原回顾轮内有成功写入（按索引里的请求号匹配原会话和轮号，原生日志里的工具回执丢失时也成立）→ `written`；有非空日记、不是本轮写的 → `existing`；没有 → `missing`；索引里该日期读失败 → `unknown`。主人同轮接管后写的日记也属于这一轮（现行为：原输入到 `turn/end` 之间的成功写入都算，`src/living/plan/review-completion.ts:9-33`）。四种结果和运行时的处理不变，结算只认原工作区、原 home、原消息（`src/world/life/runtime.js:625-741`）。
- **快照**：`sayOwn` 在组装回顾正文前等待建快照完成（`runtime.js:561-595,720-741`），成功就把导出路径交给提示词；失败照旧只记 `snapshot` 故障、回顾继续。
- C6-1～C6-7 每条保住的行为逐条复核，测试驱动换新工具，另加：记录已提交但导出或回执缺失（C6-1/2）；原日期和原 home（C6-3/4）；整理请求沿原 home 结清（C6-5/7）；首份快照先固定（C6-6）。

**T6 —— 导出核对和升回来时的导入（拆两个提交：核对、导入和提示）**

每个正式路径先判路径类型：不是普通单链接文件（链接、目录、硬链接、父目录被替换）→ 不动它，状态行报「{path} 不是普通文件，没有处理。」（新增），不导入。是普通文件或不存在时：

| 情况 | 处理 |
| --- | --- |
| 文件散列等于当前版本 | `confirmed` 不是当前版本就补标（`rename` 后、确认前退出） |
| 文件散列等于 `confirmed` 或 `target` 的散列，当前版本更新 | 重新导出当前版本（入库后导出前退出、或卸载时没排空，场景 19） |
| 文件不存在，`confirmed` 为空 | 首次还没导出：导出 |
| 文件不存在，`confirmed` 有值 | 旧版删掉：记「删掉」提示，重新导出，不当撤回 |
| 文件和三个散列都不同，当前版本等于 `confirmed` | 旧版改过：请求号 `reupgrade:<路径>:<confirmed 版本>:<文件散列>`，导入为新版本，再导出 |
| 文件和三个散列都不同，当前版本比 `confirmed` 新 | 冲突：文件内容存草稿，记「冲突」提示，导出当前版本 |
| 文件存在，账本和记录都没有 | 旧版新建（补写的日记、快照）：请求号 `reupgrade:<路径>:0:<文件散列>`，导入为新记录 |
| 同日快照被旧版覆盖（三个旧版的 `keepSelfCopy` 都会覆盖） | 首份保留：重新导出首份，覆盖稿存草稿，不提示 |
| 记录存在、账本缺行 | 补账本行，按第一、二行处理 |
| 账本有行、记录缺失 | 账本异常：不动文件，状态行报「{path} 的导出记录和记忆库对不上，没有处理。」（新增） |

- 散列按原始字节算：显示正文相同、只是 BOM 或换行不同也算改过，会生成新版本；「恢复上一版」恢复原始字节。
- 提示在 Console 状态行显示，主人下一次读取状态行后结清；崩溃重来按事件号去重，不重复提示。草稿本单位只保存不展示，查看和恢复界面记进想法收件箱（拍板点 7）。
- `self.md` 或日记目录被删、工作区准入先失败时，记忆库还没机会导出：主人用现有的「检查并初始化资料目录」（`src/console/client.js:840-850`）重建目录和空 `self.md`，准入通过后核对按上表补回内容。不新增修复入口，演练单列一条核对。

**T7 —— 写入方：两个新工具、共同守卫、回顾策略（拆三个提交）**

- 两个新工具在 Core 原生适配器里独立注册（`ctx.tools.register(...,{when})` 加 `host.native.toolTable.register`，`src/core/native/agent.ts:218-252`），不放进只在有 Bank 时才有内容的 `CoreNative.tools()`，不受记忆召回开关影响。来源声明 `['owner','review']`，执行时复核已准入来源、绑定代次和回顾日期（`toolTable` 登记只是声明，执行侧由 Life 遮罩和执行守卫消费，`src/living/plan/tool-policy.ts:20-41,55-64,87-92`）。当面、生活 home 主人轮次、Room 私聊、桌宠的主人消息都是 `owner`；Room 电视（`chatpet-room-tv` → `tv`，`src/room/chat.ts:83-93,180-192`）和普通自主生活不可用。挂载范围是伙伴预设，外加一个例外：Life 认定的生活 home 若还是旧的 `standard` 预设会话（尚未换家，`C1-PRESET-20` 的情形，`tests/behavior-list/companion-preset.test.mjs:183`），只在已准入的回顾轮开放 `pet_diary_write`，只限原回顾日期，照常核对绑定代次，这一轮结清后收回；`pet_self_write` 和主人轮次不在例外里。
- 日期规则从 `closedDiaryRefusal`（`src/world/life/diary.js:19-33`）提成纯函数（`diary.d.ts` 一并改），开放日期和待补集合仍由运行时提供；回顾只能写本次回顾日期（`src/living/plan/review-files.ts:12-40`）。
- 共同守卫：复用 `installSourceFileGuard` 的宿主路径解析和执行令牌（`src/core/life-review-files.ts:16-61`），扩到 `edit`，注册范围从后台回顾扩到所有能写到正式路径的会话（伙伴预设和普通原生会话），拒绝三类导出路径的 `write`、`edit`；回顾专用的读路径限制保留。现有当面守卫、生活 home 运行时守卫、回顾路径守卫里放行这三类路径写入的部分删掉（`src/living/plan/plugin.ts:92-108`，`src/world/life/runtime.js:1024-1033`，`src/memory/records/companion-writing.ts:59-68`）。普通文件的 `write`、`edit` 和所有 `read` 不受影响。
- 回顾工具策略（`src/living/plan/tool-policy.ts:11-17,55-79`）放行 `read` 和两个新工具，不再放行 `write`。
- 回顾提示词按外部变化第 11 条改。

**T8 —— Console**

- 「我是谁」加「恢复上一版」和只读状态（外部变化第 2、5 条）：`src/console/client.js:633-659` 的 `FoundationEditor`；端点 `self` 加 `restorePrevious` 动作，由 `src/core/console-operations.ts:61-67` 接，复用同一并发检查。
- 状态行：迁移进度、迁移暂停、需要重启、删掉、冲突、不是普通文件、账本异常，用 `host.workspace.runtime.capabilityTable` 登记；能力 ID 写进 `CapabilityId` 和运行时白名单（`src/contracts/common.ts:6-9`，`src/core/tables/capabilities.ts:5-36`）；Memory 卡现在只显示提供方标签（`src/console/client.js:962-966`），改为同时显示记录状态行，并在读取后结清一次性提示。

**T9 —— 行为清单、C5、文档（拆四个提交）**

- 现有条目逐条处理：

  | 条目 | 处理 |
  | --- | --- |
  | `C6-1`～`C6-7`、`B07`、`M2A-16`、`M2A-17`、`2A1A-14`、`2A1A-15` | 保住的行为不变，写日记换成 `pet_diary_write`，另核对记录已提交和导出 |
  | `M2A-22`、`M2A-28` | 跨重启日记换新工具；原生路径和令牌安全断言保留，改为「原生写导出路径被拒」 |
  | `C1-PRESET-17` | 当面日期守卫改为新工具的日期规则 |
  | `C1-PRESET-20` | 旧 home 补投后再换家，补投的日记换新工具 |
  | `2A1A-16`、`2A1A-17` | 暂停时的授权、三入口卸载后日记仍可读，读取改走记录服务 |
  | `M2A-19` | 核对前台文件工具 schema，原样保留 |
  | `M2A-30` | 原断言保留，另加「有 Bank、关闭提炼时跨入口自述一致」 |
  | `REC-1` | 默认无 Bank，保住文件模式；另加有 Bank 的同名场景 |
  | `REC-2` | 改为经记录服务写日记后搜索 |

  同步改 `tests/life/life-review-files.test.ts:28-59`、`review-continuation.test.ts:44-59`、`life-tool-policy.test.ts:43-58`、`tool-declarations.test.mjs:25,130`、`life-review-runtime.test.mjs:249-382`、`tests/arch/**` 里受新声明影响的测试（至少 `storage-locations.test.mjs:26-40`）、`scripts/lib/check-life-review.mjs:55-90`。C4 驱动（`scripts/checks/lib/c4-scenario-life.mjs:146-217`）按**正在运行的包**选旧版原生 `write` 或新工具，不全局换名。
- 新增 `tests/behavior-list/truth-switch.test.mjs`，登记 `TS-1` 起（L1）：迁移逐字节往返；迁移中途退出续做不重做；热重载装载时不迁、提示重启；入库后导出前退出只续做导出；`rename` 后确认前退出只补标；v2、v3 并发提交导出不倒退；Console 和 `pet_self_write` 基于同一版本只成功一次；恢复上一版生成新版本并恢复原字节；原生写导出路径在各入口被拒、普通文件不受影响；无 Bank 写文件、配置 Bank 后冷启动导入一次；T6 表每一行各一条；记录不进召回和撤回候选；A→B→A 换绑后旧请求的晚到结果不改当前工作区的导出、索引和回顾；Bank 起不来时只读；`recordsReady` 之前 Life 不启动。
- C5：新增 `scripts/checks/check-truth-switch.mjs`（`package.json` 加 `check:truth-switch`），在合成副本上跑四类演练（切换前放弃；入库后、导出前崩溃；切换后有新数据再降级；降级后改过再升级），外加「强退后直接降级」；本段只跑「直接换旧包」。合成副本扩到架构 10.10 的全部情况（补空页、BOM、CRLF、同日重复快照、无 Bank，快照名改日期形状，`scripts/fixtures/synthetic-companion.mjs:36-64`）。四类都核对文件字节、目标版本和其他记忆的来源资格。
- C11 加导出核对：撤回一条记忆后，日记和自述的导出字节不变。
- 文档：`docs/architecture.md` 10.5（记录放 Her World 自己的表）、10.8 两行、10.11 种类表加注、第 4 节、10.10 迁移段改成现行；`docs/decisions.md` 记拍板点 1–11；`docs/development.md` 发布前清单加 C5；`docs/product.md` 故障家族新开「记忆库与导出一致」，当前状态。

**第一段不做**：换包安全点、撤回日志、恢复旧备份路线（第二段）；日记被想起、回顾读情节、日记压缩；从日记提炼事实；冲突草稿的查看界面；改 `cordis.patch.yml`、`vendor/**`、`src/core/workspace.ts`、日记和自述的文件格式。

### 换绑、取消和回执

- 每次写入开始时捕获原绑定（工作区、`HomeBinding` 的代次）和当时的 Memory 连接，首次提交前校验（`src/core/workspace.ts:144-158`，`src/core/native/memory.ts:33-67`）。已经发到 A 的 Python 子进程的请求只会写进 A（子进程启动时固定了目录和作用域，`src/memory/main.py:22-37`）；回包晚到、绑定已换时，结果不更新当前工作区的导出、索引、回顾或 Console，A 的导出由 A 下次装载时的 T6 核对补齐。A→B→A 时，旧请求按捕获的代次判为过期，不当作新一轮 A 的成功（场景 16）。
- 工具和 Console 的回执都分三种：已提交（带版本）、未提交（可重试）、效果未知（外部变化第 8 条的文案；Console 提示重新读取）。

### 第二段：换包核对、撤回补做、恢复旧备份路线、C4、真实副本（修订版，拍板 12–18 已确认）

经两轮 Codex 挑刺修订。摸底和挑刺基于 `466fb3c` 至 `a8272d6`。

**摸底结论**

- `dafeiyu-setup` 只认当前装的版本（`scripts/install-dsh.mjs:65,109-114,126-130`）；目标版本装包前只有 `--version` 字符串或 `latest`，`--version` 实际装的是 `her-world@<version>`，没有归档路径参数（`:23,47,408,454-459`）；同一版本号可以对应不同归档（`package.json:3` 仍写 `0.13.0-rc.1`，`scripts/checks/lib/c4-packages.mjs:66-86`），所以**版本号证明不了兼容**。`--resume-repo` 取到的目录会被显式 `--memory-data-dir` 覆盖（`:321-326,342-391`）。`repo-storage.mjs:14-29,39-51` 的 `copyDatabase()` 能把主库、`-wal`、`-journal` 复制到私有目录再读。DSH 版本页不经过 setup（拍板点 4）。
- 第一段记录表没有全局提交代次；导出账本有确认和待发布两组版本、散列（`src/memory/provider.py:41-66,276-294`）；T6 会把只在磁盘上的有效日记和快照导入（`src/memory/records/export.ts:116-155`）。`prepareSwap` 若把闸门放在 `writeBank()` 前会拦住 T6 自己的导入（`export.ts:109-113,141-155`），文件模式的保存和快照也不经过它（`store.ts:229-263,274-305`）；实例的启动、换绑、关闭由 `CoreRecords` 管（`src/core/records.ts:74-88,180-188`）。
- 撤回：`forget_memory(memory_id, hard=False)` 不接受外部操作号，Bank 的幂等键固定为 `withdraw:<memory_id>:<0|1>`，`scope='withdrawal'` 会被 vendor 的 `withdrawal_status()` 全扫、`recover()` 也假设里面是 vendor 的结构（`vendor/mnemosyne/service/src/cognitive_memory/core/service.py:146-168,631-681`，`storage/migrations.py:124-129`），**不能往里塞自己的操作号**。成功返回的 `source_tombstone` 只是第一个墓碑（散列取记忆正文），其余来源写的是空散列整根墓碑；墓碑行没有操作号（`service.py:643-669,692-744`，`evidence/derivation.py:280-332`）。Her World 的资格判断和 `observe` 只按根 ID 查墓碑（`src/memory/provider.py:480-495,512-539,576-589`）。人物卡等经 `propose_authored()` 更新会生成**新 ID**，用 `pet_supersedes` 指向前一条（`:836-851,899-936`）。vendor 有公开的 `forget_memory()` 和 `DerivationStore.record_tombstone()`，适配层可以在核对凭据后调用，不用改 vendor。
- 资格判断的入口除了召回、精读、浏览、人物卡、Console 档案、Life 原话搜索，还有压缩材料落地直接调 `validateEach()`（`src/core/companion-compaction.ts:134-159`）和整理批次的单条 `validate()`（`src/memory/batch.ts:368-397`）；都经过 `MemoryConnection` 的资格 RPC（`src/memory/client.ts:65-95`）。`connect()` 若因补做失败抛错，`openRecordBank()` 会跟着失败，日记、自述和迁移都会被挡（`src/core/native/memory.ts:30-32,54-86`）。
- 离线恢复以整库替换为主，只有 `protectedCoreKinds` 五个 kind 从现行安全备份回填（`scripts/lib/offline-backup.mjs:309,351-366,391-419`）；四个旧版标签的恢复器名单都只有这五个，**用旧包自带的恢复器会丢掉新增的撤回记录**。候选的恢复器处理装回同一归档的旧安装不会被拒：它比较的是备份的代码指纹和目标 profile 里已装包的文件指纹，不比较恢复器自身的版本（`scripts/companion-backup.mjs:79-100`，`offline-backup.mjs:102-109,209-218,234-256,268-294`）。
- C5 用 `npm install` 装归档、在 Electron worker 里初始化，没有完成回执；候选脚本的 `repair-core-config --apply` 能针对已装旧包核对配置、绑定和安装版本，回执缺失时生成完成回执（`scripts/install-dsh.mjs:275-318`，`scripts/lib/core-config.mjs:40-68`）。现有 `evidence()` 会调用 `recall`（`scripts/checks/check-truth-switch.mjs:88-97`）。在 Electron Node 模式下装载候选 bundle 的新进程会判冷启动、跑到真实迁移接点（`src/memory/records/migrate.ts:8-20,111-127`，`scripts/checks/lib/c4-run.mjs:47-66`）。
- C4 两个 `review-compaction-*` 场景共用的播种函数仍发原生 `write`（`scripts/checks/lib/c4-compaction.mjs:373-387,415-416`）。

**外部变化**（定稿文案）

1. **Console「资料与会话」新增「准备换包」按钮**，放在「检查并初始化资料目录」上面（`src/console/client.js:1101-1118`）。结果：
   - 都最新：「可以换包：日记和自述的导出都是最新的（共 {n} 份）。」
   - 有待导出：「还不能换包：{m} 份日记或自述的导出没有跟上。」逐条列路径和原因（复用 T6 的状态行原因），附「再试一次」。
   - 迁移中：「日记和自述正在迁入记忆库，迁完之前不要换包。」
   - 判断不了：「还不能换包：记忆库的状态读不出来（{原因}）。」附「再试一次」。
   - 从未迁移：「这个工作区的日记和自述就是文件本身，随时可以换包。」
2. **`dafeiyu-setup` 换包前核对导出**，不通过沿用现有输出 `{"status":"failed","reason":…}`，原因码 `records-export-pending`、`records-migration-incomplete`、`records-state-unknown`（新增）。`docs/portability.md` 写明含义和解法：先打开一次 DSH、等启动完成后正常退出，再运行；旧包自己打不开记忆库时，在 DSH 版本页更新到新版（新版启动时自己对账），再回来运行。
3. **离线恢复要用新版的恢复器**：`npm exec --package her-world@{当前版本} -- dafeiyu-backup restore …`，不用换回旧包后旧包自带的那个（`docs/portability.md` 写明）。
4. **恢复旧备份后，升回新版时自动补做备份之后已生效的撤回**，补完之前召回不用相关条目；提示一次「恢复备份后补做了 {n} 条撤回。」，另有找不到的加「另有 {j} 条在备份里找不到，无需处理。」，没确认生效的加「另有 {k} 条撤回在恢复前没确认是否生效，没有自动补做，需要的话请重新撤回。」（新增）。旧包运行期间不补（拍板点 16），主人纠正不补（拍板点 15）。

**提交 S1 —— 「全部导出最新」的判定（共用）**

- 新增 `src/memory/records/export-check.ts`（新增），纯判定函数。输入：一个 Bank 的记录清单（键、当前版本、散列）、账本、迁移表和表结构是否完整，以及正式路径的安全读取结果。逐 Bank 输出 `{state, ok, total, pending:[{path, reason}]}`：
  - `file`：有证据表明从未迁移（没有记录表，或记录表、账本、迁移表都为空）。
  - `migrating`：迁移表在 `copied`、`imported`、`exported`。
  - `switched`：迁移表为 `switched`；`ok` 要求每份记录的确认版本等于当前版本、确认散列等于当前散列、两个待发布字段都为空、正式文件是普通单链接文件且散列一致，并且没有只在磁盘上、T6 会导入的有效日记或快照。
  - `unknown`：迁移表缺失但已有记录或账本、表结构残缺、应有的 Bank 找不到或打不开、读到互相矛盾的数据。不放行。
- 调用方各走现有接点：Memory 在线从当前 Bank 的 `record_list` 取；setup 离线用 `copyDatabase()` 复制 Bank 后用 `node:sqlite` 读，通过相对路径加载同包已编译的 `dist/src/memory/records/export-check.js`（不改 `package.json` 的 `files`、`exports`）。账本按 Bank 的 `storageId` 查；Bank 目录按运行时同一规则选（`src/core/workspace.ts:339-347`，`scripts/lib/repo-storage.mjs:65-77,107-122`）。
- `MemoryRecords.prepareSwap()`：一把服务级串行锁，和启动、换绑、关闭互斥（接在 `CoreRecords` 的实例生命周期上）。步骤：暂停所有外部写入入口接单（在线写入、Console 保存、快照、文件模式写入）→ 等已接单的写入和导出排空 → 在同一把锁里跑内部对账（允许 T6 自己导入）→ 判定 → 恢复接单。连点两次复用同一次结果。

**提交 S2 —— Console「准备换包」**

- 按钮和结果在 `src/console/client.js:1101-1118`；新端点 `recordsPrepareSwap` 加进 `src/console/settings.ts:35-48` 的 `owners.core`，由 `src/core/console-operations.ts:28-49` 接、转给 `src/core/records.ts` 的记录服务。构建后提交生成的 `src/desktop/platform/client.js`。

**提交 S3 —— `dafeiyu-setup` 核对（高风险：`scripts/install-dsh.mjs`）**

- **先定核对哪些 Bank**：本次实际要离开的旧绑定的 Bank；`--resume-repo` 的来源 Bank 和最终生效的 `--memory-data-dir`（两者都核，前者被后者覆盖时也核）；存储搬迁的来源 Bank。空白首次安装（没有已装包、也没有任何已有 Bank）没有要核对的。
- **再按每个 Bank 的状态处置**（拍板点 13）：`file` 通过；`switched` 且 `ok` 通过；其他（`migrating`、`switched` 有待导出、`unknown`）一律拒绝，不给版本号豁免、不给跳过参数。
- **位置**：`setup --apply` 完成源绑定解析和停写确认之后、准备设备运行时、建备份、搬迁存储之前（`scripts/install-dsh.mjs:334-391` 之后、`:408-425` 之前）核对一次；实际换包前（`:215-230`）重新跑**完整判定**（记录、账本和文件），不只复核绑定。`repair-core-config` 不换包，不核对。
- 门禁只管执行了新版 setup 的换包；DSH 版本页按拍板点 4 的两档保证处理，也是旧包打不开记忆库时的出路（外部变化第 2 条）。

**提交 S4 —— 撤回凭据（Python 适配层和 Memory）**

- Bank 侧：适配层在记忆库数据库里新建 Her World 自己的表 `pet_withdrawal_op`（不用 vendor 的 `idempotency_keys`），键是外部操作号，存完整作用域、目标 ID、预期版本、结果、原因码和**本次实际授权的范围**：目标 ID、`pet_supersedes` 前身链上的全部 ID、观察 ID、每个墓碑键 `(root_source_id, content_hash)`（区分非空散列和空散列整根墓碑）。回执和撤回在同一个外层 Bank 事务里提交。新增操作 `withdraw_op(op_id, memory_id, expected_version)` 和 `withdraw_op_status(op_id)`，返回 `completed`、`accepted`（Bank 已接受、级联或墓碑未完成；再查可变 `completed`）、`rejected` 加原因码（`version_conflict`、`out_of_scope`、`target_missing`）。同一操作号重试先查回执、绑定作用域、目标和预期版本，不一致就拒绝；去掉现有「同目标有任一在途撤回就跳过版本检查」对新操作号的适用（`src/memory/provider.py:1039-1054`）。
- Core 侧：新 Core kind `memory-withdrawal-log`，写入实现放 Memory 模块（新增 `src/memory/withdrawal-log.ts`），Memory 是唯一业务写入者；离线恢复器按 `protectedCoreKinds` 回填是写明的授权（`arch/storage.json` 和架构第 4 节）。值：

  ```json
  {"version":1, "opId":"…", "bankId":"…", "memoryId":"…", "expectedVersion":3,
   "state":"intent|rejected|accepted|completed|unresolved", "reason":"…",
   "scope":{"ids":["…"], "tombstones":[{"root":"…","hash":"…"}]},
   "requestedAt":"…", "settledAt":"…"}
  ```

- 流程（拍板点 14）：`pet_memory_forget` 通过会话和绑定校验后，生成操作号写 `intent` → 调 `withdraw_op` → 按结果写 `rejected`、`accepted` 或 `completed`（同时把授权范围抄进 Core 日志）；网络或进程异常留 `intent`，下次启动用 `withdraw_op_status` 查。**只有记忆库能打开、并且确认它的回执表里没有这个操作号时，才把 `intent` 改成 `unresolved`**；查询失败不改。

**提交 S5 —— 恢复后补做和资格门禁**

- 补做（拍板点 15）：Memory 启动、Bank 就绪后跑一遍（每次启动都跑，不依赖「刚恢复」标记）。只补 Core 日志里 `accepted` 和 `completed` 的：
  - 授权范围里任一 ID 在 Bank 里有效 → 用公开的 `forget_memory()` 撤回（适配层核对凭据和原 Bank 作用域后调用，不开放给普通工具）。
  - 授权范围里的墓碑键缺失 → 用 `DerivationStore.record_tombstone()` 补，包括来源当前不存在的（防止之后重新观察使其复活），空散列整根墓碑照原样补。
  - 已失效的 ID，核实级联和应有墓碑都在才跳过。
  - 范围里的 ID 和墓碑对应的来源全都不在 → 计入「找不到」。
  - `unresolved` → 计入「没确认」，不补。
- 门禁放在 Bank 资格输出上：在 `MemoryConnection` 的资格 RPC 层（`src/memory/client.ts:65-95`）加「撤回补做就绪」闸门，覆盖召回、精读、浏览、人物卡、Console 档案、Life 原话搜索、压缩材料落地的 `validateEach()`、整理批次的 `validate()`；补做用的 RPC 自己不受闸门限制。闸门按连接实例复位；已缓存的召回在最终注入前复核（`src/core/native/agent.ts:259-272,433-476`，`src/core/native/recall.ts:32-45`）。`connect()` 不因补做失败抛错，日记、自述、迁移照常；Life 的混合搜索在原话部分被挡时仍返回日记结果（`src/core/records.ts:160-170`）。普通聊天和原生历史不受影响；已在上下文里的 Bank 召回和带 Bank 证明的压缩检查点按现有机制撤下。
- 补做失败：闸门保持关闭，状态行报「撤回补做失败：{原因}」（新增），下次启动再试。能力状态行分开「记忆库进程就绪」和「撤回补做就绪」。
- `scripts/lib/offline-backup.mjs:309` 的 `protectedCoreKinds` 加 `memory-withdrawal-log`。日志只追加、不删、不改键，满足恢复器「旧备份有、现行缺就拒绝」的规则（`preserveCoreJournals()`，`:351-366`）。

**提交 S6 —— C5「恢复旧备份」路线**

- 回执：用 C5 现有的归档安装和指纹读回，worker 退出后对隔离 profile 运行**候选脚本的** `repair-core-config --apply` 生成完成回执，保留 C5 的自定义 Memory 入口（先用合成 profile 实跑确认）。同版重装用例锁定归档，不从注册表解析。每次恢复传新的 `--before` 目录。
- 每个场景的时点：

  | 场景 | 备份 B 在哪一步做 | 故障或操作 | 恢复和之后 |
  | --- | --- | --- | --- |
  | 切换前放弃 | 旧包下，迁移前 | 换候选包，在迁移开始前退出 | 换回同一归档，候选恢复器恢复 B，旧包读文件 |
  | 入库后、导出前崩溃 | 旧包下 | 候选冷启动迁移、写入后在导出前杀进程 | 换回旧包，恢复 B，旧包读文件；再升级核对补导出 |
  | 切换后有新数据再降级 | 旧包下 | 候选写新数据；走生产入口撤回两条备份里已有的记忆（其中一条是改过 ID 的人物卡的前身）、一条备份之后新建的记忆，制造一条 `intent` 未结的撤回 | 换回旧包，恢复 B；再升级后、**在 `evidence()` 和任何召回之前**核对门禁关着，再核对：两条重新失效（含前身）、新建那条计入找不到、未结那条计入没确认 |
  | 降级后改过再升级 | 旧包下 | 候选写新数据 → 换回旧包恢复 B → 旧包改日记和自述 | 再升级核对 T6 导入一次、不重复 |

- 另带一份**由旧版恢复器创建**的备份 B′，核对候选恢复器能恢复它。
- setup 演练：强退留下待导出 → `dafeiyu-setup --apply` 被 `records-export-pending` 拒绝 → 打开一次再正常退出 → 通过；迁移中被 `records-migration-incomplete` 拒绝；Bank 损坏被 `records-state-unknown` 拒绝。
- 测撤回走写意图的生产入口，不直接打 Python。

**提交 S7 —— C4**

- `scripts/checks/lib/c4-compaction.mjs:373-387` 的播种函数按正在运行的包选写法（照 `c4-scenario-life.mjs:178-185`）。

**提交 S8 —— 真实副本检查点程序**

- 新增 `scripts/migrate/records-checkpoint.mjs`（新增，`package.json` 加 `check:records-checkpoint`）：`--copy <主人提供的副本目录> --installation <隔离安装>`。复用 C5 的宿主挂载模块（`scripts/checks/lib/c4-profile.mjs:25-69`、`c4-run.mjs:47-66`），用 DSH 宿主以 Electron Node 模式启动**新 worker，在隔离 profile 里装载候选 bundle**；先校验回执、工作区、Core、Bank、会话、运行目录和写入目标都在副本边界内，固定 Python 和服务入口，不继承日常安装的模型配置。
- 步骤（每步一个新进程、固定归档）：核对迁移前阶段不是 `switched` → 候选冷启动迁移 → 核对进入 `switched`、S1 判定 `ok`、导出逐字节等于原文件 → 换回实际发布的上一版，逐份读取成功 → 再换候选，不重复导入。
- 输出只有 `{ok, counts:{diary, snapshot, self, emptySelf, migrated, exported, tooLarge, skipped, mismatched, unreadable}, codes}`。成功、失败、超时、子进程异常退出都只交付这一种形状；子进程的 stdout、stderr 和异常不转发，只映射成固定原因码；不写报告文件。先用带合成哨兵字符串的副本跑一遍，核对输出、stderr 和可留存日志里都没有哨兵（拍板点 17）。

**发版证据**：C4、C5 两条路线、真实副本检查点、包检查都绑定到最终发版源提交，记录归档来源；`--candidate HEAD` 用的是当时已提交的源（拍板点 18）。

**允许修改（第二段）**

- S1：`src/memory/records/export-check.ts`（新增）、`src/memory/records/store.ts`、`src/memory/records/export.ts`、`src/memory/records/migrate.ts`、`src/core/records.ts`
- S2：`src/console/client.js`、`src/desktop/platform/client.js`（只提交构建结果）、`src/console/settings.ts`、`src/core/console-operations.ts`、`src/core/records.ts`
- S3：`scripts/install-dsh.mjs`（高风险）、`scripts/lib/repo-storage.mjs`（导出 `copyDatabase()`）、`tests/behavior-list/setup-config.test.mjs`、`tests/core/core-install-config.test.mjs`、`tests/regressions/audit-r3-portable-memory.test.mjs`、`scripts/checks/check-runtime-package.mjs`
- S4：`src/memory/provider.py`、`src/memory/main.py`、`src/memory/client.ts`、`src/memory/withdrawal-log.ts`（新增）、`src/core/native/conversation.ts`、`arch/storage.json`、`tests/memory/**`
- S5：`src/memory/client.ts`、`src/memory/plugin.ts`、`src/core/native/memory.ts`、`src/core/native/agent.ts`、`src/core/native/recall.ts`、`src/core/companion-sources.ts`、`src/core/companion-compaction.ts`、`src/memory/batch.ts`、`src/core/records.ts`、`src/core/index.ts`、`src/contracts/common.ts`、`src/core/tables/capabilities.ts`、`scripts/lib/offline-backup.mjs`（高风险，只改 `protectedCoreKinds` 一行）、`tests/infrastructure/offline-backup.test.mjs`
- S6：`scripts/checks/check-truth-switch.mjs`、`scripts/checks/lib/**`
- S7：`scripts/checks/lib/c4-compaction.mjs`
- 回归修复（主人 2026-12-01 同意）：`scripts/migrate/inventory.mjs`（高风险，只让只读盘点认出尚未创建的迁移归档目录和还没建新记录表的旧 Bank）、`tests/core/measure-switches.test.ts`、`tests/regressions/audit-r5-install-receipt.test.mjs`（夹具补记录服务接线和能通过 S3 核对的合成旧 Bank）
- 回归夹具追认（主人 2026-12-01，第二段审查拍板 1）：`tests/core/capabilities.test.mjs`、`tests/arch/known-violations.test.mjs`、`tests/life/life-desktop-integration.test.ts`、`tests/life/life-memory-integration.test.ts`、`tests/life/life-source-adapter.test.mjs`
- S8：`scripts/migrate/records-checkpoint.mjs`（新增）、`tests/migrate/**`、`package.json`（只加 `scripts.check:records-checkpoint`）
- 各提交：`dist/src/**`、`arch/layers.json`、`tests/behavior-list/**`（新增 `TS-*`：撤回三种结果和 `unresolved` 的判定、前身链补做、空散列墓碑、门禁覆盖每个入口且不挡日记和普通聊天、补做失败入口关闭、准备换包五种结果、setup 核对对象和处置每一行）；文档：`docs/architecture.md`（10.8 换包安全点和撤回日志两行，10.10 回退段，第 4 节）、`docs/decisions.md`、`docs/portability.md`、`docs/development.md`、`docs/product.md`
- 不引入运行时依赖（setup 不做版本比较，不需要把 `semver` 移进 `dependencies`）。

**提交阈值**：每个提交不超过 15 个文件、600 行（`dist/src/**` 不计，生成的 `src/desktop/platform/client.js` 计入）。先按「判定 / 闸门」「Console」「setup 核对 / setup 测试」「撤回回执 / 撤回日志」「补做 / 资格门禁 / 恢复器名单」「C5 回执接线 / 场景断言」「C4」「检查点 / 哨兵测试」「行为清单」「文档」拆；接口定下后按实际 `git diff --numstat` 核对，超了再拆，拆不开就停下回报。

**第二段不做**：换包标记；全局提交代次；setup 的版本号豁免；纠正的补做；旧包运行期间的撤回保护；在 Her World 里自建版本页；冲突草稿的查看界面。

**拍板点（续）**

12. 换包前怎么判断「导出是最新的」？ — 推荐：**不写标记，直接核对：每份记录的确认版本和散列都跟上当前、没有待发布、文件一致、没有只在磁盘上的有效文件；迁移中和读不出状态都不放行。** Console 和 setup 用同一个判定，setup 从数据库的私有副本读（含未合并的 WAL）。标记只能说明当时最新，之后的写入还要另设失效规则。决定：按推荐（主人 2026-12-01）。
13. `dafeiyu-setup` 什么时候拦？ — 推荐：**先列出这次要离开的旧 Bank 和接入、搬迁的来源 Bank，逐个核对；只有「从未迁移」和「已切换且全部最新」放行，其他一律拒绝，不给版本号豁免、不给跳过参数。** 版本号证明不了兼容：同一个版本号可以对应不同归档，setup 还能指定自定义的记忆服务入口。旧包自己打不开记忆库时的出路是在 DSH 版本页更新到新版，新版启动时自己对账。决定：按推荐（主人 2026-12-01）。
14. 撤回怎么记、什么算「已生效」？ — 推荐：**Her World 在记忆库里另建撤回回执表，用外部操作号记录结果和这次实际授权的范围（目标、前身链、墓碑键）；Core 里同步记一份。只有「完成」和「已接受」算有凭据；只有确认记忆库里没有这个操作号时，才把未结的意图记为「没确认」。** vendor 的幂等键按记忆 ID 固定、还会被它自己的扫描读到，不能塞外部操作号；HTTP 状态也区分不了各种失败。决定：按推荐（主人 2026-12-01）。
15. 恢复旧备份后补做撤回，范围多大？ — 推荐：**按撤回当时记下的授权范围补：范围里任一条目还有效就撤回，缺的墓碑照原样补（含空散列整根墓碑和当前不存在的来源）；没确认的不补、提示主人重新撤回；主人纠正不补，写成已知限制。** 人物卡改过会换 ID，只按一个 ID 补会漏掉旧备份里的前身；纠正是改内容，在旧条目上重演容易改错。决定：按推荐（主人 2026-12-01）。
16. 恢复旧备份后、升回新版之前，旧包运行期间怎么办？ — 推荐：**接受这段时间旧包可能用到备份之后才撤回的内容，升回新版时补做；恢复必须用新版的恢复器，文档写明。** 旧包没有补做能力；让恢复器离线补做要在离线时跑记忆库服务，工作量和风险都大；用旧恢复器会连撤回记录一起丢掉。决定：按推荐（主人 2026-12-01）。
17. 真实副本检查点谁来跑、输出怎么管？ — 推荐：**你提供副本和隔离安装，我运行检查程序；程序只输出计数和原因码，不写报告文件，子进程输出一律不转发，先用合成哨兵验证不泄露。** 决定：按推荐（主人 2026-12-01）。
18. 执行和发版？ — 推荐：**第一段返工复查通过后，Codex 在同一分支按 S1–S8 执行，Claude 验收；分支内行为清单、包检查、全套 C4、C5 两条路线、真实副本检查点、本机发布检查都对最终发版源提交跑过，再合并进 main、发 `0.13.0-rc.3`；发版后你在隔离机走三条真实流程。** 决定：按推荐（主人 2026-12-01）。

### 允许修改（第一段）

- T1：`src/memory/provider.py`、`src/memory/main.py`、`tests/memory/memory_provider_test.py`
- T2：`src/memory/records/store.ts`（新增）、`src/memory/records/export.ts`（新增）、`src/core/records.ts`、`src/core/console-operations.ts`、`src/core/index.ts`、`src/core/plugin.ts`（只接卸载排空）、`src/core/native/memory.ts`、`src/living/plan/review-snapshot.ts`、`src/world/life/lifeStore.d.ts`（如需收原始字节）、`arch/storage.json`
- T3：`src/memory/records/migrate.ts`（新增）、`src/memory/plugin.ts`
- T4：`src/core/records.ts`、`src/memory/records/journal.ts`、`src/memory/records/companion-writing.ts`、`src/core/companion-foundation.ts`
- T5：`src/core/tables/companion-ports.ts`、`src/living/plan/review-completion.ts`、`src/living/plan/plugin.ts`、`src/world/life/runtime.js`、`src/world/life/runtime.d.ts`
- T6：`src/memory/records/export.ts`、`src/memory/provider.py`
- T7：`src/core/native/conversation.ts`、`src/core/native/agent.ts`、`src/living/plan/tool-policy.ts`、`src/living/plan/plugin.ts`、`src/world/life/runtime.js`、`src/world/life/diary.js`、`src/world/life/diary.d.ts`、`src/living/plan/review-files.ts`、`src/core/life-review-files.ts`、`src/memory/records/companion-writing.ts`、`locale/life/review-alarm.md`
- T8：`src/console/client.js`、`src/desktop/platform/client.js`（只提交 `pnpm run build` 生成的结果，不手改；生成源是 `src/console/client.js`，见 `scripts/build/build-pet-platform.mjs:474`）、`src/console/settings.ts`、`src/core/console-operations.ts`、`src/contracts/common.ts`、`src/core/tables/capabilities.ts`
- T9：`tests/regressions/audit-r6-memory-scope.test.mjs`（夹具补上记录服务，`M2A-26`）、`scripts/measure/companion-requests.mjs`（伙伴请求工具名单加两个新工具，`C2-PRESET-2`）、`tests/behavior-list/**`、`tests/life/**`、`tests/memory/**`、`tests/arch/**`（受新声明影响的）、`scripts/checks/check-truth-switch.mjs`（新增）、`scripts/checks/lib/**`、`scripts/fixtures/synthetic-companion.mjs`、`scripts/lib/check-life-review.mjs`、`package.json`（只加 `scripts.check:truth-switch`）、`docs/architecture.md`、`docs/decisions.md`、`docs/development.md`、`docs/product.md`
- 各提交：`dist/src/**`、`arch/layers.json`（新服务和依赖登记）

### 必须复用

- 写盘：`review-snapshot.ts:7-14,54-77`（带父目录同步）；路径和日期校验：`companionWritingFile`、`closedDiaryRefusal`、`review-files.ts:12-13`。
- 并发和幂等：Core `mutate` 的请求摘要语义；`HomeBinding` 代次和 `NativeMemory` 修订号复核。
- 守卫：`installSourceFileGuard` 的宿主路径解析和执行令牌。
- 隔离安装：`scripts/checks/lib/c4-*.mjs`。

### 提交阈值和预算

每个提交不超过 15 个文件、600 行（`dist/src/**` 不计）。预算（文件数 / 增删行，估计）：

| 提交 | 预算 |
| --- | --- |
| T1 表和协议 / T1 隔离回归 | 3 / 450；2 / 250 |
| T2 文件模式 / T2 记忆库提交和导出 / T2 调用方接线 | 4 / 300；4 / 450；8 / 350 |
| T3 冷启动判定和排队 / T3 逐项迁移 | 4 / 250；4 / 450 |
| T4 读取方 | 6 / 300 |
| T5 就绪和启动对账 / 原消息结算 / 快照 | 5 / 250；5 / 300；4 / 200 |
| T6 核对 / 导入和提示 | 4 / 400；5 / 400 |
| T7 工具 / 守卫 / 策略和文案 | 6 / 400；7 / 350；4 / 150 |
| T8 Console | 6 / 350 |
| T9 行为清单（分两三批）/ Life 和宿主回归 / C5 / 文档 | 每批 ≤12 / 550；10 / 450；6 / 550；5 / 250 |

超了就停下回报。

## 特殊情况

- **空状态**：没有日记和自述的工作区迁移得到零条记录，只保留初始化建的空 `self.md`；Console 显示空页；第一次写自述版本填 `0`。
- **Bank 起不来**：只读，内容可能滞后（外部变化第 5 条）；`memory.db` 本身缺失时工作区准入照现行为判不可用，Console 走现有的未就绪页面。
- **热重载装到新版**：首次迁移等下次冷启动；这期间文件模式写文件，迁移时一并入库。
- **非 UTF-8 旧文件**：照原字节迁入和导出。**超 2 MiB**：不迁，留在原地（T3）。
- **旧数据兼容**：导出逐字节等于记录原始字节，旧版读取器照常能读；存储版本表不升（架构 10.10）。
- **打包**：Python 改动随 `src/memory/*.py` 打包（`package.json:51`），包检查覆盖。

## 概念与扩展检查

- 记录（日记、自述、同日快照）是 Memory 的独立领域，不是她写的记忆种类（`src/memory/kinds.json:2-9`）。Python 侧在 `src/memory/provider.py` 一处声明，TS 侧在 `src/memory/records/store.ts` 一处导出，R8 只扫 TS 这一处。架构 10.11 种类表加注说明记录不在其中。
- 新表登记在 `arch/storage.json` 记忆库容器下；不新增 Core kind。
- 新工具在定义旁声明 `sources`，登记 `host.native.toolTable`（架构 5.10）。
- 新能力 ID 写进 `CapabilityId` 和运行时白名单，入口登记、卸载撤销。
- 新 `companionPorts` 判定 `recordsReady`：Memory 登记、Living 读取（Living 读第一层，方向合规）。
- 新故障家族「记忆库与导出一致」。

## 拍板记录

1. 怎么分段、什么时候发版？ — 推荐：**两段在同一分支 `codex/truth-switch`，第一段 Codex 执行、Claude 验收，再修订第二段拍板；整个单位做完、C4 和 C5 两条路线都过才发 `0.13.0-rc.3`。** 另一种是第一段单独发 rc：那时没有换包安全点和撤回日志，隔离机上的保护不完整。决定：按推荐（主人 2026-12-01）。
2. 日记和自述放在记忆库的哪里？ — 推荐：**Her World 自己在记忆库数据库里建的表，不进 Mnemosyne 的记忆表。** 进记忆表会被巩固、索引、晋升，挤占召回候选，落进纠正和撤回链，旧版降级期间也看得见；自己的表新旧版的记忆流程都不碰，版本、请求号、导出账本和记录同库同事务。代价是「旧日记可以被想起」推迟到「想起」阶段（现在本来就想不起）。决定：按推荐（主人 2026-12-01）。
3. 她用什么写日记和自述？ — 推荐：**两个新工具 `pet_diary_write`、`pet_self_write`；共同守卫拒绝原生写这三类路径，`read` 照常；生活预设不动。** 另一种是从生活预设去掉文件工具：要改高风险的 `cordis.patch.yml`，主人前台也读不了文件。第三种是保留原生写、写完导入：两个写入口，违背唯一真源。决定：按推荐（主人 2026-12-01）。
4. 换包安全点挡不住 DSH 版本页，怎么保证旧版读到最新？ — 推荐：**分两档保证：正常退出和版本页换包时，Core 卸载先排空导出，旧版一定读到最新；强行退出后直接装旧包，旧版可能看到上一版，升回来自动补齐。`dafeiyu-setup` 那条路径强制核对（第二段）。** 另一种是在 Her World 里自建版本页：工作量大，主人仍可能用 DSH 的页，也挡不住强退。决定：按推荐（主人 2026-12-01）。
5. 迁移什么时候跑？ — 推荐：**配置了记忆库的工作区，新版第一次冷启动 DSH 时自动迁移，在第一轮对话前完成；期间写入排队等待。热重载装到新版时不迁，提示重启。** 只在冷启动做，是因为热重载时旧实例的原生写入可能还没落盘，新实例证明不了它们已结清。另一种是 Console 放「开始迁移」按钮：多一步操作，同样要处理在途写入。决定：按推荐（主人 2026-12-01）。
6. 记忆库配置了但起不来时怎么办？ — 推荐：**只读：拒绝写入、稍后重试，Console 标只读并说明内容可能不是最新。** 退回写文件会出现两个真源，恢复后要合并。这会改变架构里记忆故障时文件仍可写的现行口径。决定：按推荐（主人 2026-12-01）。
7. 降级期间旧版改的内容和新版冲突时怎么办？ — 推荐：**旧版改的内容存成不生效的草稿，提示一次；查看和恢复草稿的界面先记进想法收件箱。** 按 T6 的协议，冲突只在「新版提交后、导出前强行退出，直接装旧包并改了同一份」时出现。另一种是让旧版的内容直接成为当前：会悄悄盖掉新版的修改。决定：按推荐（主人 2026-12-01）。
8. 真实流程 2 的「撤销一版」放在哪里？ — 推荐：**Console「我是谁」加「恢复上一版」，把上一版的原始内容保存为新的一版；没配置记忆库时不可用（文件模式没有版本历史）。** 另一种是只给她一个撤销工具：主人自己没法撤。决定：按推荐（主人 2026-12-01）。
9. 现有十几条靠原生 `write` 驱动的行为清单怎么改？ — 推荐：**按 T9 的表逐条处理：保住的行为不变，写入换成新工具，并补测记录提交、原回顾结算和实际导出；安全断言改成「原生写导出路径被拒」；`REC-1`、`REC-2` 另加有记忆库的场景；C4 按正在运行的包选写法。** 决定：按推荐（主人 2026-12-01）。
10. 执行方式？ — 推荐：**Codex 在 `codex/truth-switch`（从 main 切出）上按 T1–T9 执行；第一段不碰真实数据。** 决定：按推荐（主人 2026-12-01）。
11. 既有决定 14 里「每天一版只约束她自己」，现在怎么落地？ — 推荐：**她和主人每次保存都生成新版本，「每天一版」由同日快照承担：每天回顾第一次尝试前留一份，之后同一天不再留。** 这样版本历史完整、「恢复上一版」总能撤回她刚做的改动，实现也最简单。另一种是她同一天多次保存合并成一个版本：要另设一套只供比较的修订号，否则并发检查会漏掉中间的修改，「恢复上一版」也撤不回她当天早些时候的改动。决定：按推荐（主人 2026-12-01）。

12–18. 第二段的拍板点见「第二段」一节末尾，均按推荐（主人 2026-12-01）。
19. C5「恢复旧备份」路线还跑不跑？ — 主人不打算回退旧版本。推荐：**停掉，记为未验证；完成标准改为「C5 跑完直接换旧包路线」；rc.3 发布说明如实写明升级已验证、回退旧版本和恢复旧备份没有端到端验证。** 升级路径（旧版数据在新版冷启动迁入、迁移中途崩溃的恢复和补导出）已由直接换旧包路线覆盖并通过；恢复旧备份路线主要保护回退，撤回补做另有 Python 和行为清单测试。C5 测试脚本的三处修复（`71825a1`、`115323b`、`f9e78a3`，只改 `scripts/checks/lib/c5-offline.mjs`）保留，以后需要回退时可以再跑。决定：按推荐（主人 2026-12-01）。
20. 真实副本检查点怎么做？ — 真实副本检查点改为主人在 rc.3 发布后于隔离机实测（备份 → 升级冷启动迁移 → 核对我是谁、翻日记、搜索、新写入、恢复上一版），程序检查点（S8 records-checkpoint）保留但本单位不跑。决定：主人 2026-12-01。

## 验收

第一段：

- 快测：每个提交后 `pnpm run build`；T1 后 `.venv/bin/python tests/memory/memory_provider_test.py`；T2 起 `pnpm run check:arch`；T4 起 `node --test tests/behavior-list/records-move.test.mjs tests/behavior-list/review-driver.test.mjs`；T5 起加 `node --test tests/life/life-review-runtime.test.mjs dist/tests/life/life-review-files.test.js`；T9 后 `node --test tests/behavior-list/truth-switch.test.mjs`。
- 合并前（分支内）：`pnpm run build && pnpm run test:behavior-list`；`pnpm run test:native-life`；`pnpm run check:truth-switch`；包检查。
- C5 旧包矩阵（「直接换旧包」）：Her World `v0.12.0`、`v0.13.0-rc.1`、0.6.0 正式原包；`0.13.0-rc.2` 发布后加上。宿主只在 DSH `0.2.2-rc.5` 上跑，`0.2.2-rc.1` 记为未适用。
- 手动：无（第一段不发版）。

整个单位：C5「直接换旧包」路线（「恢复旧备份」路线按拍板点 19 不跑）、C4 两条往返；程序检查点 `check:records-checkpoint` 按拍板点 20 本单位不跑。发 `0.13.0-rc.3` 后主人在隔离机实测真实副本（备份 → 升级冷启动迁移 → 核对「我是谁」、翻日记、搜索、新写入、恢复上一版），并走三条真实流程。

## 执行结果

- `codex/truth-switch` 第一段 T1–T9 的实现和自动检查已完成，待审查验收。上一轮行为清单 262 通过、6 失败，运行时尚未登记 TS-24。
- 上一轮两条回顾超时源于夹具先写主人计划，再重启并丢弃内存收件箱里未结清的原生问候。对照 `ab1e4d4` 与 `70e05bf`，旧版问候先记计划版本 0，主人计划升至 1，重启丢弃旧凭证。记录启动加了就绪门后，无 Bank 和有 Bank 但关闭 Memory 组件两种配置下，问候都可以晚到并记版本 1，重启恢复问候并退避一分钟，挡住到期回顾。强制旧版晚发也复现超时（`src/world/life/runtime.js:215–247,276–309,319–329,560–577`）。
- `dce67c9` 的回顾夹具先等待并结清真实的 `first`（`tests/behavior-list/policy-evidence.mjs:26–39`）。`65d8bbc` 修复真实宿主显式开启 Life 的时序，复用记录服务等待就绪后打开 home（`src/living/plan/plugin.ts:293–309`）。无 Bank 从文件建索引，有 Bank 即使关闭提炼也打开记录库。Room 合成夹具在冻结时钟前等待 Bank，Room 迁移定向测试 18 通过。
- `482490b` 修 M2A-26。原夹具的空 `records` 让 Core 在准入前报错，现用真实 `CoreRecords`，等合成 Bank 的记录初始化完成再测试回想和换绑。相关回归 22 通过。
- `53d3f21` 修 C2-PRESET-2。伙伴请求的断言名单漏了 `pet_diary_write` 和 `pet_self_write`，已按实际 POST 补齐。出厂与覆盖两种 standard 的字节对照和伙伴请求均通过。
- `6bcb523` 修 SEQ-19/20/21。记录就绪阶段的后台 Life tick 和闹钟共用入队方法，原夹具轮询总调用次数会错过目标值。现分别观察两次工具调用入队，再放开队列核对旧写入拒绝、新闹钟和版本。隔离归档中的 `main`（`e7e6d34`）没有 `records.ready` 通知，原夹具三条均通过。当前顺序号文件 21 通过。
- `87fd53f` 修 M2A-02。共同文件守卫先返回缺路径或导出只读，覆盖了电视原拒绝。已准入的 `tv` 轮交由原来源策略拒绝，断言空参数和合成工作区里的正式导出路径沿用原文案，两个新工具既不展示也不能调用。Room 策略测试 10 通过。
- `pnpm run build && pnpm run test:behavior-list` 构建通过，索引 11 通过，L1/L2 行为 269 通过、0 失败，包含 TS-24。
- `node --test tests/behavior-list/truth-switch.test.mjs` 23 通过。`pnpm run check:arch` 新增违规 0。`.venv/bin/python tests/memory/memory_provider_test.py` 39 通过。
- `pnpm pack --out <候选.tgz>` 和 `pnpm run check:package <候选.tgz>` 通过，包内 1013 项。
- 上一轮 `pnpm run test:native-life` 通过。电视修复后在 DSH rc.5 复验通过主流程、历史维护和原生回顾，含撤回前后导出字节核对。
- 上一轮 C5 直接换旧包 52 通过、0 失败。电视修复后用 `pnpm run check:truth-switch --official-v060 <0.6.0 正式原包>` 复验仍为 52 通过、0 失败。0.12.0、0.13.0-rc.1、0.13.0-rc.2、0.6.0 正式原包各 13 项，DSH rc.1 未适用。
- 上一轮 C4 定向演练涵盖新写法分别往返 rc.2 和 0.6.0 正式原包，以及旧 rc.2 写法往返 0.6.0 正式原包。三次各六阶段、每阶段四条回执全过。
- 第二段、C5 恢复旧备份、全套 C4、L3、真实副本和主人验收待验证。本段自动检查使用合成数据和假模型。

### 返工（审查结论 1–7）

1. `ae0b889` 续做迁移先导入正式文件的改动和新文件（`TS-25`）。Node 36 通过、0 失败，Python 39 通过、0 失败。
2. `c48b2d5` 同一绑定保存设置后沿用记录服务和日记索引（`TS-26`）。Node 42 通过、0 失败。
3. `4800eb7` Bank 回执丢失后重读日记，含当前条目的响应均刷新索引（`TS-27`）。Node 42 通过、0 失败。
4. `54ab163` 识别所有历史版本并补导出当前版（`TS-28`，改写 `TS-13`）。Node 30 通过、0 失败。
5. `d8a46af` 「我是谁」显示与记忆库配置相符的定稿旁注（Console 两种状态用例，无编号）。Node 7 通过、0 失败。
6. `ac704f8` 回顾工具的拒绝提示使用定稿文案（`M2A-28` 补逐字断言）。Node 23 通过、0 失败。
7. `181b8fe` 发布前留存未知字节的草稿和一次提示，迁移优先导入改动（`TS-29`）。Node 47 通过、0 失败。

- 七个修复提交的构建均通过，架构检查通过，新增违规 0。
- 最终验收中，构建 1 通过、0 失败，行为清单索引 11 通过、0 失败，L1/L2 行为 274 通过、0 失败，真源切换专测 31 通过、0 失败，原生 Life 3 通过、0 失败，C5 直接换旧包（含 0.6.0 正式原包）52 通过、0 失败。

### 第二段

- 验证源为 `codex/truth-switch` 的 `d29b4ff`。起点 `74aaf17` 的 `pnpm run build` 通过。
- 高风险文件范围：`scripts/install-dsh.mjs` 只加 S3 的离开、接入与搬迁来源 Bank 核对，在设备运行时、备份、搬迁之前及实际换包之前各执行一次。不改修复配置路径。 `scripts/lib/offline-backup.mjs` 只在 `protectedCoreKinds` 加一项 `memory-withdrawal-log`。
- `a4979fe` S1：共用记录导出判定，逐份核对换包条件。`718f4cd` S1：串行准备换包，等在途写入后再核对。
- `9716425` S2：在 Console 提供准备换包和五种核对结果。`b444e87` S2：用共用核对状态直接呈现结果，保留单一词表。
- `fbc6b70` S3：换包前核对要离开和接入的 Bank，状态不明停止换包。`13e6755` S3：演练换包核对对象与拒绝原因，验证包内加载。`606795b` S3：恢复来源的 Bank 读不出时返回换包原因码。
- `20be1a4` S4：在同一 Bank 事务记录撤回结果和授权范围。`1c595e8` S4：主人撤回先记意图，再以 Bank 回执结清。
- `672775e` S5：按受保护的撤回范围补做前身和墓碑。`bdaeaf5` S5：撤回补做完成前关闭资格输出，保留日记和原生聊天。`7c2f79c` S5：恢复旧备份时保留现行撤回凭据。
- `c177d4e` S6：复用隔离阶段驱动，准备按归档生成回执和恢复。`7886831` S6：按旧包矩阵验证备份恢复、换包阻断和撤回补做。`1203799` S6：恢复演练绑定隔离宿主实际使用的会话目录。
- `017b944` S7：C4 回顾播种按运行中包选择日记写入入口。
- `cf0efa5` S8：用隔离进程核对副本迁移、旧包读取与再次升级。`917862a` S8：核对真实旧包读回并验证合成哨兵无输出。`48ae55b` S8：写明换包、旧备份恢复和隔离副本的操作方式。`d29b4ff` S8：核验隔离安装清单和包内文件，拒绝跨副本链接。
- `pnpm run build && pnpm run test:behavior-list` 通过，索引 11 项，L1/L2 行为 283 项，失败 0。首轮因并行构建清空 `dist/` 作废，最终串行重跑。
- `pnpm run test:native-life` 3 项通过。 `.venv/bin/python tests/memory/memory_provider_test.py` 41 项通过。 `pnpm run check:arch` 通过，新增违规 0。
- 快测：`node --test tests/behavior-list/truth-switch.test.mjs` 33 项，`node --test tests/behavior-list/room-cross-surface.test.mjs` 7 项。`node --test tests/behavior-list/setup-config.test.mjs tests/core/core-install-config.test.mjs tests/regressions/audit-r3-portable-memory.test.mjs` 48 项。`node --test tests/behavior-list/truth-switch-withdrawal.test.mjs tests/memory/native-memory-flow.test.mjs` 7 项，均全绿。
- 下列 `$V060` 为 `/Users/hy-yin/Developer/Projects/Dafeiyu-World/.cache/official-v060/her-world-0.6.0.tgz`。
- `pnpm run check:truth-switch --official-v060 "$V060"`。直接换旧包按 v0.12.0、v0.13.0-rc.1、v0.13.0-rc.2、v0.6.0 正式原包各 13 通过，合计 52/0。恢复旧备份同四个基准各 1 项旧包启动通过、1 项生成回执环境失败，均为 `ENV_DSH_RUNNING`。实际恢复未开始，日常 DSH 仍在运行。证据 `/private/var/folders/3y/j8zdfcfs23n4dy7fxyhhc_ph0000gn/T/her-world-c5-9oBhGS/result.json`。
- `pnpm run check:downgrade --baseline v0.13.0-rc.2 --baseline v0.6.0 --official-v060 "$V060" --candidate HEAD`。v0.13.0-rc.2 通过 104 项，v0.6.0 通过 111 项含正式原包指纹核对，失败 0。C4/C5 的 DSH rc.1 未适用。C4 证据 `.cache/downgrade-roundtrip/run-R9yH9n/result.json`。
- `node --test tests/migrate/records-checkpoint.test.mjs` 通过。仅用合成副本，3 份迁入、3 份导出，旧包读回和再升级一致。输出、stderr、日志无哨兵。拒绝已切换副本和指向副本外的安装清单。
- `pnpm pack --pack-destination .cache/truth-switch-pack.M8P6rE`、`pnpm run check:package .cache/truth-switch-pack.M8P6rE/her-world-0.13.0-rc.1.tgz` 通过，包内 1017 项。包内 setup 实际加载相对路径 `dist/src/memory/records/export-check.js`。
- 源码取舍：状态 RPC 用显式缺席回执确认查无操作号，旧工具继续返回 `pending/settled`。旧备份恢复到尚未迁移的 Bank 时，旧包改动进入 T3 首版，核对只导入一次。C5 的放行验证用核对后才触发的解释器准备失败阻止注册表换包。
- 审查结论原样保留。各提交按阈值核过。待验证：C5 恢复旧备份及其 setup 实机演练、实际发布上一版与主人提供的真实副本检查点、L3、主人验收。
- 以 `e7e6d34` 的干净构建为基线，两个目标文件原为 14/14、8/8。原三条回归均由本分支引入：预算夹具 `e162849`（`61e1abc` 按 T5 等 Life 接管 home），独立 Core 清单 `be7e27f`（`22dbe82` 按 T8 核对记录行），完整能力清单 `239a54f`（`75ede40` 按 T3、T8、S5 核对）。设置页启动竞态首次在 `bdaeaf5` 复现（`905ee03` 核对绑定前和就绪后）。
- `pnpm run verify` 的 Node 阶段 1835 项通过、14 项失败，14 项在 `e7e6d34` 均通过。追加修复 `6f59dcf`（R5 归属）、`ba68713`（桌宠 3 条）、`e3e30d8`（互动召回）、`ff682e8`（回顾文件门禁）、`7d073f1`（错误 Bank 原因码）、`6a6ea3c`（C12 重连）。
- 修复后定向快测 77/77、隔离 C12 1/1、索引 11/11、行为 283/283、架构新增违规 0。单独补跑 Python 41/41、`check:release`、打包及 `check:package`，均通过。全量仍有 6 条待范围确认：T2 盘点 4 条（`a30330c`）、T3 原生钩子夹具（`239a54f`）、S3 安装回执夹具（`fbc6b70`）。
- 本轮高风险范围已确认：`scripts/migrate/inventory.mjs` 只按现有目录和 Bank 副本的表名、迁移归档计数判断归档是否应存在及 Bank 是否仍为旧格式。保留只读边界、输出结构、原因码及实际缺失和未登记数据的报告。
- 剩余 6 条已修复：`4b47f8e` 区分归档目录未创建与缺失，`266bc54` 识别未建记录表的旧 Bank，`9ade1fd` 接通原生钩子的记录服务，`c90b7d7` 给安装回执夹具准备合成旧 Bank。定向测试 38/38；构建、行为索引 11/11、行为 283/283、架构新增违规 0；`pnpm run verify` 退出 0，Node 1849/1849、Python 41/41，发布与包检查通过。
- C5 终跑（`a46f147`）：直接换旧包路线全过；恢复旧备份路线 16 条因测试脚本把 `--bindings` 的 JSON 内容当成文件路径而失败，Codex 修了三处脚本（`71825a1`、`115323b`、`f9e78a3`）后按拍板点 19 停跑，恢复旧备份路线记为未验证。

## 审查结论

第一段（`ab1e4d4..466fb3c` 的代码提交）两层审查：Codex 只读审查，Claude 逐条读代码核实，另用临时探针测试复现了第 2 条（探针未提交）。结论：**有 6 条必须修，返工后复查；拍板点 1 已按推荐确认，作为第 7 条一并返工。**

### 必须修

1. **迁移续做会覆盖副本之后的合法写入，丢数据。** `src/memory/records/migrate.ts:130-160`：`copied` 和 `imported` 阶段只认副本，导出时直接把副本那一版写回正式路径，之后才跑 T6。场景：首次迁移中途暂停（只读），主人降级回旧包写了日记，或者热装载期间文件模式写了自述，下一次冷启动续做时，这些较新的内容被副本覆盖，T6 也看不到。改法要求：续做导出前核对正式文件的字节；和清单散列不同（含原本不存在、后来新建）时，把文件内容当作比副本更新的合法写入，以 `reupgrade` 来源导入成新版本再导出，不覆盖、不当冲突。补一条行为条目：迁移停在 `copied`、`imported` 各一次，期间改正式文件，续做后当前版本等于改后的字节。
2. **同一绑定保存设置会让记录服务回到未就绪，回顾可能把已写的日记判成「缺失」。** `src/core/records.ts:75-90`：`forWorkspace` 以设置修订号为键，Console 保存任何设置（绑定不变）都会换一个新的 `MemoryRecords`，`ready=false`、日记索引为空，直到重新开库、核对、建索引完成。探针实测（有 Bank）：保存后 `recordsReady` 为 `false`，`diaryStatus` 为 `undefined`，此时结算回顾得到 `missing`，会白白重投一次回顾；文件模式下新实例丢掉内存里的请求号，主人轮补写不再被认作 `written`。这违反 T5「运行中不会再变成未就绪」。改法要求：绑定和记忆库连接都没变时沿用已就绪的实例；确需重建时，新实例就绪前不对外报告未就绪、索引不为空（例如沿用旧索引）。补一条行为条目：有 Bank 时保存设置后立刻读 `recordsReady` 和日记状态，结果不变。
3. **记忆库已提交但回执丢失时，运行中的回顾一直结不了。** `src/memory/records/store.ts:233-245`：`writeBank` 在调用失败时返回 `unknown`，不刷新日记索引；`stale`、`expected-version`、`existing` 带回了当前条目也不刷新（只有 `written` 才 `rememberDiary`）。结果：入库成功、回执丢失后，索引还是旧值，回顾判 `missing` 重投；她再写时 Bank 返回「已经有日记」，索引仍不更新，待补任务挂到重启为止。方案 T5 要求「原生日志里的工具回执丢失时也成立」。改法要求：返回里带当前条目时一律按条目刷新索引；`unknown` 时从记忆库重读该日期刷新索引，重读也失败就把该日期标成读失败（结算得 `unknown`）。补一条行为条目：不重启，注入 `record_write` 已提交但回执丢失，回顾在原消息内结清或下一次重投时结清。
4. **v2 已落盘未确认、v3 已提交时强退，会被误报成「降级期间改过」。** `src/memory/records/export.ts:156-160`：只有账本缺行时才查历史版本；账本在（`confirmed=v1`、`target=v3`）而磁盘是新版自己写的 v2 时，走冲突分支，存一份假草稿，并给主人提示「降级期间改过的 self.md 和新版的修改冲突」。改法要求：磁盘字节等于该记录任一历史版本时，一律按「重新导出当前版本」处理，不存草稿、不提示。TS-13 改成用真实协议制造这个窗口（不要用 SQL 改回 `target`）。
5. **热装载待重启时，「我是谁」旁注说「没有配置记忆库」，和事实不符。** `src/console/client.js:664`：配置了记忆库、但还在等重启迁入（文件模式）时，也显示「没有配置记忆库时不保留旧版本。」定稿：这种状态显示「重启 DSH、迁入记忆库后才开始保留旧版本。」（新增）；真的没配置记忆库时仍用原文。
6. **回顾拒绝文案漏了 write。** `src/living/plan/tool-policy.ts:63`：现在原生 `write` 在回顾里也被拒，文案只列「bash、edit」。定稿：「自主回顾不能使用 write、edit、bash 或编程工具；读日记和自述用原生 read，写日记用 pet_diary_write，改自述用 pet_self_write。」（与回顾提示词第 3 行一致）
7. **导出发布前核对磁盘字节（拍板点 1 的落实）。** `src/memory/records/export.ts:71-90`：`exportRecord` 发布前读正式文件；文件存在且字节不等于该记录任一已知版本（`confirmed`、`target` 或历史版本）时，先按 T6「冲突」处理（`holdDraft` 存草稿、提示一次「降级期间改过的 {path} 和新版的修改冲突，旧版改的内容另存了，没有生效。」），再发布当前版本。迁移续做（第 1 条）的处理优先：迁移中发现的改动按新版本导入，不当冲突。补一条行为条目：写入 v1 后直接改正式文件，再经新工具写 v2，草稿保留改动字节、提示一次、文件为 v2。

### 拍板

1. **主人或别的程序直接改了导出文件（比如用编辑器改 `self.md`），新版在下一次导出前没有发现，会被静默覆盖。** 现在的导出协议发布前不看磁盘上是什么：重启时 T6 会把这种改动导入，但如果重启前她或 Console 先写了一次，改动就被新导出盖掉，没有草稿也没有提示。0.12.0 之前主人可以直接改这些文件，这次「外部变化」也没写「直接改会被覆盖」。推荐：**导出发布前核对磁盘字节，不是账本认识的版本（`confirmed`、`target` 或任一历史版本）就先按 T6「冲突」处理：存草稿、提示一次，再导出**，复用现有的 `holdDraft`，和必须修第 1、4 条一起做。另一种是不处理，在 README 里写明导出文件是只读副本、直接改会被覆盖。决定：按推荐（主人 2026-12-01），并入本轮返工，作为必须修第 7 条。


### 核实后不列为必须修

- **原生 `bash` 能写导出路径**：方案只要求拦 `write`、`edit`，旧日记守卫也从不判断 shell；属已知边界，建议在架构 10.5 写明。
- **`apply_patch` 绕过守卫**：DSH rc.5 的 `standard` 和两个伙伴预设都关闭 `apply_patch`，只有主人自己打开才可达；列为建议修。
- **记录索引两次加载都失败会让 Life 永不启动**：需要日记目录存在却不能枚举，工作区准入先会失败；记忆库启动有 10 秒超时，不会永远不返回。列为建议修。
- **正常卸载时 Bank 已经退出会跳过待补导出**：需要「导出失败」加「Bank 子进程先退出」两件事同时发生，没有 Bank 也无从导出；列为建议修（至少写进状态行或日志）。
- **`policy-life.test.mjs` 的「分发前出现已有日记」改成了静态拒写**：新工具没有「准备—执行」两段，补写只建判定在记忆库写事务里（文件模式在同一同步段内），原来要防的复核窗口不存在了；不算削弱。

### 建议修（不挡验收）

- 共同守卫的最终 `fs/write-intent`、`fs/edit-intent` 核对不按工具名过滤，覆盖 `apply_patch` 的增、改、移动；订阅删除事件。
- 迁移暂停原因里的英文内部错误（`Migration source changed`、`Companion record directory changed` 等）换成中文。
- Console 的一次性提示等响应确实送达后再结清；打开着的「我是谁」在 Bank 掉线后刷新成只读。
- 迁移复制阶段逐项记进度，避免中途退出后留下无人引用的副本目录。
- 目录级异常（如 `diary` 不是目录）只跳过该类路径，不让整轮核对中止。
- `readSelfPrompt` 遇到非 UTF-8 自述时，现在把「这一份不是有效的文字……」放进提示词；改成和原来一样不渲染，或另定文案。
- TS-22 的撤回断言用的是不存在的记忆 ID，任何 ID 都会被拒；改成用真实候选列表核对（Python 测试已覆盖）。
- 合并前文档：`recordsReady` 实际由 Core 原生适配器登记（方案写 Memory）、新增的 `diaryWindow` 端口和 `records.ready` 操作值写进架构和概念检查；`arch/storage.json` 写明 Core 初始化建空 `self.md` 的例外。
- `arch/baseline/vocabulary.json` 不在允许修改清单里，`8a892fb` 改了它；核对过只有删条目和行号变化、没有新增，按工具改基线的规则可以接受。

### 重点核实结果

| 项 | 结论 |
| --- | --- |
| T6 导出核对 | 表里 11 种情况都有实现，TS-12～21 和 TS-4/5 是真实字节、inode、SQLite 行和提示的断言。缺口是必须修第 4 条和拍板点 1 |
| 导出协议 | 同进程每路径串行；拿锁后读当前版；`begin` 不是当前版就跳过；`confirmed` 只前移；放锁前重读。推演 v2/v3 并发，磁盘和账本都不会倒退，TS-6 实测 |
| 冷启动判定 | DSH rc.5 `appReady.onReady` 在已就绪时同步回调（包内 `profile-boot`），加进程标记能识别热装载；热装载不迁、提示重启（TS-3）；入库从散列校验过的副本读；清单落盘后逐项续做幂等（TS-2）。缺口是必须修第 1 条 |
| Life 启动时序 | 无 Bank、Bank 起不来（只读）、迁移暂停都会就绪并发 `records.ready` 唤醒 Life。对主人的影响：冷启动后 Life 晚开到记录就绪（通常不到一秒，首次迁移几秒），问候可能稍晚；只有问候结清前就重启，到期的回顾才会推迟约一分钟。可以接受。夹具：`dce67c9` 只把计划写入放进问候轮来结清问候，回顾和压缩的断言没动，还加了「有 Bank 关 Memory」子测试；`6bcb523` 改成按工具调用识别入队，SEQ-19/20/21 的四项断言都在。没有削弱 |
| 回顾结算 | 请求号含存储、home 会话、轮号；只认原 home 原轮。C6-3/4/5/7 成立；C6-1/2 运行中回执丢失的窗口见必须修第 3 条；同一绑定保存设置的窗口见第 2 条 |
| 共同守卫 | `write`、`edit` 在执行前复核和最终 FS intent 都拦；电视轮交给原来源策略先拒，原文案不变；旧 `standard` home 例外只在已准入的回顾轮、只限原日期、主人轮和自述不在例外里，结清后执行侧即不再满足条件 |
| 新工具 | 来源只认 `owner`、`review`，执行时复核来源和原绑定；注册不看记忆开关；无 Bank 走文件模式；Bank 起不来返回定稿只读文案 |
| T9 现有条目 | 逐条对照，没有删条目、没有 skip，断言多为加强（同时核对记录服务和导出字节） |
| Python 记录表 | 七表逐条 `CREATE TABLE IF NOT EXISTS`，写入走 `service.db.transaction()`（`RLock`，可嵌套），不碰 Mnemosyne 记忆表和迁移编号；召回、翻看、撤回候选有断言 |
| 定稿文案 | 两个工具说明、五种返回、导出只读拒绝、核心记录位置、回顾第 3 行、恢复上一版及旁注、只读提示、迁移和核对状态行逐字吻合；例外是必须修第 5、6 条。方案没写到的「当前会话不能写日记和自述。」「会话已离开原绑定工作区」「日期无效」照用 |

### 复核的检查

在 worktree 里重跑：`pnpm run build` 通过且 `dist` 无差异；`.venv/bin/python tests/memory/memory_provider_test.py` 39 通过；`pnpm run check:arch` 新增 0；`node --test tests/behavior-list/truth-switch.test.mjs` 23 通过；`pnpm run test:behavior-list` 索引 11 通过、行为 269 条全部通过。`test:native-life`、C5、C4 未重跑，沿用执行结果。

### 复查（返工 `ae0b889..5998281`）

7 条必须修逐条核对代码和新测试，**全部修好，第一段验收通过**（尚未合并；第二段修订、拍板、执行完后整个单位一起合并）。

| 条 | 提交 | 核对结果 |
| --- | --- | --- |
| 1 | `ae0b889` | `imported` 阶段先枚举正式文件，字节和记忆库当前版不同就以 `reupgrade` 导入成新版本再导出；`copied` 中断也会流到这一步。迁移期的导出遇到未知字节直接停下，不覆盖。为让旧版覆盖过的同日快照在切换前也能收录，Python 只在初次迁移的 `imported` 阶段放开 `reupgrade` 改快照（`src/memory/provider.py:194-199`），切换后仍只建不改。TS-25 在 `copied`、`imported` 各中断一次后改文件、新建文件，续做后当前版等于改后字节、旧版保留 |
| 2 | `c48b2d5` | `forWorkspace` 只按绑定复用实例；记录服务的 Bank 调用只核对工作区绑定，不再因设置修订号变化失效。TS-26 在有 Bank 和文件模式下保存设置后，`recordsReady` 仍为真，日记索引和请求号不变，按原版本号继续写入成功 |
| 3 | `4800eb7` | 回执丢失时从 Bank 重读该日期刷新索引，重读失败标成读失败；所有带当前条目的返回都刷新索引。TS-27 两种情况（重读成功、重读也失败）都在原消息内结清回顾，不重投 |
| 4 | `54ab163` | 核对时磁盘字节属于任一历史版本就只重新导出，不存草稿、不提示。TS-13 改用真实协议制造「v2 已发布未确认、v3 已入库」窗口；TS-28 覆盖磁盘是更早已确认版本的情形 |
| 5 | `d8a46af` | 配置了记忆库但等重启迁入时显示「重启 DSH、迁入记忆库后才开始保留旧版本。」，未配置时仍是原文；Console 用例两种状态逐字断言 |
| 6 | `ac704f8` | 拒绝文案逐字等于定稿，`M2A-28` 补逐字断言 |
| 7 | `181b8fe` | `exportRecord` 发布前读磁盘：不是当前版、历史版本、`confirmed` 或 `target` 的字节先存草稿并提示一次（同日快照在核对时只存不提示），发布前再核对文件没被换掉。TS-29 直接改 `self.md` 后经 `pet_self_write` 写入，草稿保留改动字节、提示一次、再核对不重复 |

每个提交不超过 4 个文件、89 行（不计 `dist`）。

复跑（`5998281`）：`pnpm run build` 通过且 `dist` 无差异；Python 39 通过；`check:arch` 新增 0；`truth-switch.test.mjs` 31 通过；`pnpm run test:behavior-list` 索引 11 通过、行为 274 条全部通过（第一次跑时 C12-COMPACTION-NATIVE 的 Electron 子进程报 `testCodeFailure`，单独重跑两次和整套重跑一次都通过，这次返工没改压缩相关代码，按环境失败记）；`pnpm run test:native-life` 主流程、历史维护、原生回顾 3 项通过；`pnpm run check:truth-switch --official-v060 <0.6.0 正式原包>` C5 通过 52、失败 0，宿主 rc.1 未适用。C4 未重跑（第二段的范围）。

「建议修」各条这次没做，留待第二段或合并前处理；其中合并前文档一条（`recordsReady` 登记方、`diaryWindow`、`records.ready`、`arch/storage.json` 的空 `self.md` 例外）合并时必须补上。

### 第二段审查（`74aaf17..65a1318` 的代码提交）

两层审查：Codex 只读审查报 11 条必须修、3 条建议修；Claude 逐条读代码核实，另加 1 条自查发现。结论：**有 4 条必须修，返工后复查；另有 1 个拍板点。** 高风险文件核对通过：`scripts/install-dsh.mjs` 只加核对（原因码映射见建议修），`scripts/lib/offline-backup.mjs` 只改 `protectedCoreKinds` 一行，`scripts/migrate/inventory.mjs` 只在私有副本上读、仍报真实缺失和部分缺表。

#### 必须修

1. **C5 默认命令仍跑恢复旧备份路线，和拍板点 19 冲突，会挡住 rc.3 的发布前检查。** `scripts/checks/check-truth-switch.mjs:292-298` 每个基准都无条件调用 `runRestoreCases`，任一失败都让整条命令退出 1（`:303-305`）。`docs/development.md:171` 规定「C5 第一次失败挡发版」，而恢复路线修过脚本后一次都没跑通过，日常 DSH 在运行时还会报 `ENV_DSH_RUNNING`。改法要求：恢复路线改成显式参数（例如 `--route restore`），默认只跑直接换旧包，报告里写明恢复路线「未执行」；`docs/development.md:163,169` 和 `docs/decisions.md` 拍板 1 那一行（「两条 C5 路线」）按拍板点 19 改写，并补拍板 19 一行。
2. **`tests/migrate/records-checkpoint.test.mjs` 被 `verify` 收进全量门禁，但它要本机装了 DSH。** `scripts/checks/verify.mjs:14` 收集 `tests/**/*.test.mjs`；该测试写死 `/Applications/DeepSeek Harness.app` 并启动 Electron（`:15,56`），还要从本地 `v0.13.0-rc.2` 标签打包（`:25`）。CI 和发布工作流都跑 `pnpm run verify`，CI 的步骤名就是「without DSH」（`.github/workflows/ci.yml:14-16`，`release.yml:53`），所以 rc.3 的发布工作流会在这里失败。本机全量通过证明不了这两个入口。改法要求：照 `tests/behavior-list/companion-compaction.test.mjs:36-38` 的 `installedRequired` 写法在缺 DSH 时跳过（或移出 `verify` 收集的路径），`docs/development.md` 里的哨兵检查命令保持可单独运行。
3. **`memory-withdrawal-log` 新增了 5 处 R5 违规。** `pnpm run check:arch -- --report` 在 `src/memory/withdrawal-log.ts:26,39,46,61,71` 报「违规」：`arch/storage.json` 把这条记录登记为 `disposition:"新增"`，而 R5 只把 `原位例外` 当作业务模块写 Core 容器的合法登记（`scripts/arch/lib/storage.mjs:77-78`）。现有违规只减不增；同样写法的 `companion-compaction-material`、`review-compaction-request` 都登记为原位例外。改法要求：改成 `原位例外`，架构第 4 节「撤回凭据」那一行标明原位例外；报告里这 5 处消失。
4. **「恢复备份后补做了 {n} 条撤回」等一次性提示只放在内存里，会无声丢失。** `src/memory/client.ts:59-60,92-96,139-141`：提示只存在 `MemoryConnection.withdrawalMessages`，只有打开 Console 读快照时才取走（`src/core/records.ts:108-113`），停止连接就清空。两种丢失：(a) 主人恢复备份、升回新版后聊天、没打开 Console 就退出 DSH，下次启动补做已结清，计数为 0，提示永远不出现；(b) 同一次启动里先把 `intent` 改成 `unresolved`（`src/memory/withdrawal-log.ts:69-72`），后面另一条补做抛错，消息数组根本没赋值，下次启动那条已是 `unresolved`，不再计数。其中「另有 {k} 条撤回在恢复前没确认是否生效……请重新撤回」是主人知道要重新撤回的唯一入口，丢了就意味着主人想忘掉的内容可能还在。记录系统的同类提示是持久化、读后结清的（`pet_record_notice`）。改法要求：待提示的结果持久保存（例如 Core 日志条目上的待提示标记，或单独的 Core 记录，由 Memory 写），Console 取走后再结清；补一条行为条目：补做后不打开 Console 就冷重启，提示仍出现一次；补做中途失败后，已转成 `unresolved` 的那条在下次成功启动后仍提示。

#### 拍板

1. **回归修复超出允许清单的 5 个测试文件，要不要追认？** `tests/core/capabilities.test.mjs`（`22dbe82`、`75ede40`、`905ee03`）、`tests/arch/known-violations.test.mjs`（`6f59dcf`）、`tests/life/life-desktop-integration.test.ts`（`ba68713`）、`tests/life/life-memory-integration.test.ts`（`e3e30d8`）、`tests/life/life-source-adapter.test.mjs`（`ff682e8`）不在「允许修改（第二段）」和后补的回归授权里，执行结果如实列了。逐个核对：原有断言都还在，改动是补新能力行和新就绪等待（`capabilities` 多核对两行状态和运行状态文字，`life-memory-integration` 先断言门禁关着时召回被拒再放行，`ff682e8` 因为 `write` 自述已被共同守卫先拒，改用允许的 `read` 继续测卸载途中撤销授权）。推荐：**追认**，并在允许清单里补上这 5 个文件。决定：按推荐（主人 2026-12-01），已补进允许清单。

#### 核实后不列为必须修

- **Codex 1「连续换绑越过换包锁」**：确实只等上一个实例的核对（`src/core/records.ts:91-95,199-203`），A→B→C 时 C 不等 A。但 A 的每次 Bank 调用和导出都先过绑定代次检查（`store.ts` 的 `assertCurrent`），共用的 Memory 连接换 Bank 后旧调用报 `STALE_BINDING`，不会写进新绑定。列为建议修。
- **Codex 2「在线和 setup 的证据要求不同」**：分歧只出现在同一 Bank 里有别的 `storageId` 的记录，或迁移清单损坏而阶段为 `switched`；结果是 Console 说可以、setup 拒绝，不会放过待导出。列为建议修。
- **Codex 3「`--resume-repo` 先直接打开源 Bank」**：`scripts/lib/portable-repo.mjs` 的 `quick_check` 直接打开是导入时就有的行为，本分支没改；新增的正则改原因码列入建议修。
- **Codex 4「同号重试覆盖已确认凭据」**：需要恢复旧备份后同一个工具调用号再次执行；操作号由会话和调用号派生（`src/core/native/conversation.ts:439-440`），恢复后原生日志也回到备份，正常用不会出现。列为建议修。
- **Codex 6「最终注入复核查错召回」**：工具召回替换缓存后不再复核首步投影，这个缺口在 S5 之前就有（之前完全不复核），运行中撤回由现有机制撤下；S5 的目标窗口是重启后补做未完成，那时缓存为空。不算本分支引入。
- **Codex 9「检查点超时留下 Python 进程」**：成立但只影响隔离副本，列为建议修。
- **Codex 10「盘点只看归档顶层目录」**：改动前也只看目录是否存在，本分支没有削弱，按清单核对归档内容是增强。
- **Codex 11「范围」**：列为拍板点 1。

#### 建议修（不挡验收）

- 换包核对的串行改成 `CoreRecords` 上的一条链，启动、换绑、关闭、核对都排在上面（`src/core/records.ts:81-95,199-203`）。
- 在线核对和 setup 共用同一份输入组装：表结构、迁移清单校验、其他 `storageId` 的行怎么算（`src/memory/records/store.ts:287-312`，`scripts/install-dsh.mjs:181-231`）。在线核对的第二轮按路径去重，避免已导出文件读两遍。
- `--apply` 下 `memory-bank-invalid`、`memory-binding-conflict` 改报 `records-state-unknown`（`scripts/install-dsh.mjs:497,507`），`loadPortableRepo` 的错误按正则 `/\b(?:memory|bank)\b|file is not a database/i` 改码（`:460-466`）。同一个错路径预演和 `--apply` 给出不同原因码，正则也可能误改无关错误。建议保留原有原因码，只让核对本身报三个新码；或者把源 Bank 的探测改成停写后读私有副本。
- `requestWithdrawal` 遇到 Core 已有 `completed`、`rejected` 时直接返回已存结果，回执只能向前结清（`src/memory/withdrawal-log.ts:38-53`）。
- 检查点超时或异常退出后结束整个进程组（`scripts/checks/lib/c4-run.mjs:55-58` 已 `detached`，`scripts/migrate/records-checkpoint.mjs:268`）；180 秒对真实副本可能偏短，建议可配置。
- 哨兵测试在失败路径（`already-switched`、`outside-copy`）后也扫一遍日志，并断言至少扫到一个日志文件（`tests/migrate/records-checkpoint.test.mjs:77-79`）。
- 每次模型请求在有召回缓存时都多一次 `validate` RPC（`src/core/native/agent.ts:271-273`，`src/core/native/memory.ts:47-56`），留意延迟。
- Console「准备换包」请求本身失败时显示成「记忆库的状态读不出来（无法读取当前工作区资料……）」（`src/console/client.js:683-685`），可以接受，必要时另给连接失败的文案。

#### 重点核实结果

| 项 | 结论 |
| --- | --- |
| S1 四态 | `file` 要求无记录表或记录、账本、迁移都空；迁移行缺而有记录或账本为 `unknown`；`switched` 的 `ok` 逐条核对确认版本、确认散列、两个待发布字段、普通单链接文件、散列一致和只在磁盘上的有效文件（`src/memory/records/export-check.ts:93-145`）。setup 用 `copyDatabase()` 读含 WAL 的私有副本（`scripts/install-dsh.mjs:181-189`） |
| S1 `prepareSwap` | 先置 `swapping` 挡住新写入（在线写、Console 保存、快照、文件模式快照都检查），等 `pending` 排空，T6 走 `writeBank` 不受挡，`finally` 恢复接单，连点复用同一个 Promise（`store.ts:205-209,262-315`）。串行范围见建议修 |
| S2 文案 | 五种结果、「再试一次」、按钮位置逐字吻合；「正在核对…」按钮忙碌文字方案没写，照用 |
| S3 setup | 核对对象：离开的旧 Bank、`--resume-repo` 来源、最终 `--memory-data-dir`、搬迁来源，空白首次安装跳过；位置在绑定解析后、设备运行时/备份/搬迁之前，`applyProfileChange` 改包前再跑完整判定；无版本豁免、无跳过参数；输出仍是 `{"status":"failed","reason":…}`；`repair-core-config` 不核对。原因码改动见建议修 |
| S4 撤回 | 自有 `pet_withdrawal_op`，不写 vendor 幂等键（补做只读 `withdraw:<id>:0` 判断是否已结清）；授权范围含前身链、观察 ID、精确墓碑和空散列整根墓碑，与 vendor `forget_memory` 实际写的墓碑一致；回执与撤回同一外层事务；新操作号总做版本检查；`unresolved` 只在 Bank 返回显式 `found:false` 时写；Core 先写 `intent` 再调 Bank 再结清 |
| S5 门禁 | 闸门在 `MemoryConnection.call` 对 `recall/context/read/written_episodes/written_people/validate/materialize` 生效，`validateEach`（压缩、来源）和批次 `validate` 都经过它，被挡时返回 `unknown`，压缩和批次按原有不可用路径处理不丢材料；补做、记录、观察 RPC 不受挡；`connect()` 不等补做；Life 混合搜索被挡时仍返回日记（TS-38 实测）；状态行文案吻合 |
| S8 检查点 | 输出只有 `{ok,counts,codes}`，原因码是固定集合；worker 输出到 `/dev/null`，打包子进程 `stdio:'pipe'` 只映射成码；不写报告文件。哨兵测试把哨兵放进副本目录名和三份记录正文，断言 stdout 无哨兵、stderr 为空、副本内 `*.log` 无哨兵 |
| 回归修复 | `7d073f1` 错 Bank 先报 `STALE_BINDING` 再报未就绪，正确；夹具改动逐个看过，没有删断言或放宽；`inventory.mjs` 两处改动只读，部分缺表、目录缺失仍报 |
| C5 脚本修复 | `71825a1`、`115323b`、`f9e78a3` 只改 `c5-offline.mjs`，三处接线和消费者一致 |

#### 复核的检查

在 worktree 里重跑：`pnpm run build` 通过且 `dist` 无差异；Python 41 通过；`check:arch` 新增 0（R5 实时报告见必须修第 3 条）；`truth-switch`、`truth-switch-withdrawal`、`native-memory-flow`、`setup-config`、`core-install-config`、`audit-r3`、`audit-r5`、`offline-backup`、`capabilities`、`known-violations`、`life-source-adapter` 共 149 通过、0 失败；`pnpm run test:behavior-list` 索引 11 通过、行为 283 条全部通过。`pnpm run verify`、C4、C5、检查点测试未重跑，沿用执行结果。未手动验证：真实 DSH 里的 Console「准备换包」、实机 `dafeiyu-setup --apply`；C5 恢复旧备份路线按拍板点 19 未验证。拍板点 18 要求的发版证据（C4、C5、包检查）要在返工后的最终源提交上重跑，执行结果里的 C4 早于 `7d073f1`。

#### 复查（返工 `eb31396..09e9cef`，只读 diff）

4 条必须修逐条对应且已修好：`eb31396` C5 恢复路线改为 `--route restore`、默认只跑直接换旧包并在报告标「未执行」，`development.md`、`decisions.md` 按拍板 19、20 改写；`a296ba7` 缺 DSH 或缺 `v0.13.0-rc.2` 标签时跳过检查点测试；`421bbfd` 撤回日志登记为原位例外；`09e9cef` 待提示结果存在 Core 撤回日志条目的 `pendingNotice` 上，Console 取走后结清，回执改为在当前条目上更新、保留标记，补 2 条行为条目。没看到会让日常使用出错的问题（正常启动补做全为无变化时不写标记、不出提示）。按主人要求本轮只读 diff，未跑测试；Codex 的返工运行在最后的整套验证中途被终止（退出 143，行为清单跑到 268 项全过、`verify` 未完成），「执行结果」的返工段也没写。`development.md` 里「rc.3 发布说明注明……」随 rc.3 取消需在合并时顺手改写。
