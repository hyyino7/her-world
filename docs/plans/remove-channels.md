# 删除聊天渠道，只留接入登记口

- 级别：大改（删掉整个第三层模块；改 `package.json` 的 `exports`、`cordis.patch.yml`、`scripts/checks/check-release.mjs`，都是高风险；跨 Core、Life、Emotion、Console、World、Room 适配、测试、检查脚本、架构声明和文档）
- 状态：已确认

依据：[独立个体去掉聊天渠道的决定](../decisions.md#stage2-single-release)。主人原话：「目前可以直接去掉渠道的部分，只留接口就好。等后面加入的时候我会新开idea从头设计」，删除范围选「文档和代码都删」。

## 目标与外部变化

主人能看到的变化（文字均为定稿）：

1. **Console 不再有「连接」标签页**：导航里的「连接」、「生活与接入」分组里 QQ、微信、本机桥接的说明、「外部联络」卡片、「连接聊天渠道」跳转、运行状态里的 QQ 一行全部去掉。「连接」是组件内的标签，没有地址路由，不需要回退跳转。桌宠里嵌的同一套设置页（`src/desktop/platform/client.js`）由构建重新生成。
2. **概览里旧生活会话的提示**（`src/console/client.js:1158`）去掉「QQ 收件」的说法：

   | 现在 | 改为 |
   | --- | --- |
   | `当前仍使用旧生活会话。已投递的生活事务和 QQ 收件会在原会话结清，下次打开家时会再检查。` | `当前仍使用旧生活会话。已投递的生活事务会在原会话结清，下次打开家时会再检查。` |

3. **主动消息只送桌宠**：她用 `reach_out` 主动找主人时只在桌宠（含桌宠平台的呈现面）上呈现。没送达时的错误：

   | 场景 | 现在 | 改为 |
   | --- | --- | --- |
   | 桌宠没开、或呈现时出错（`src/living/plan/plugin.ts:442`） | `当前没有送达主动消息的渠道` | `桌宠没有打开或无法显示，主动消息没有送达` |

   工具层会在前面加伙伴名和「没送到」（`vendor/dsh-world/lib/life/tools.js:33-40`），验收按实际显示核对。
4. **预设选错时的提示**（`src/core/companion-preset.ts:41`）：「由她的家、Life、QQ 和微信共用」改为「由她的家和 Life 共用」，其余原样。
5. **用量页的旧渠道行**：账本里若有旧的 `qq-*`、`wechat-*` 入口，入口一栏显示 `已删除的渠道入口`，金额照常计入合计（现在删掉标签映射会显示空白，`src/core/usage/report.ts:10-11`）。
6. **Room 里的 QQ 字样**：上游页面的「房间私聊，不经过 QQ」改为「房间私聊」；「QQ 有人找」这一状态不再出现（`vendor/feiyu-room-template/public/room/index.html:367,461,469`、`public/room/app.js:1314-1315,2072-2074`），通过现有的 Room 适配层 `src/room/assets.ts` 处理，vendor 不动。
7. **DSH 不再装载 `her-world/60-Channels` 插件和「外部聊天」预设**，本机受信程序桥（`/chatpet-connect` 和手动整理入口）一起删掉。

主人看不到的：`src/channels/` 整个删除；Core、Life、Emotion 里只为渠道写的实现删除；通用登记口保留（见「保留的接口」）；旧数据一律不删不迁，旧访客日志继续和主人隔离。

本单位不单独发版，合并后随阶段 2 合成一次发布（[决定](../decisions.md#stage2-single-release)）。

## 范围变化

主人新加的清理目标，四问：

- 替换或延期了什么：插在阶段 2「顺序号」之前做，阶段 2 的两个单位顺延，内容不变。测量脚本 measure-run 的 QQ 驱动随之退役（拍板点 3），阶段 4 的 C15 基线届时重建抓取工具。
- 当前闭环怎么验收：按本方案「验收」走；随阶段 2 的合成候选一起实测。
- 原完成标准还算不算数：阶段 2 原完成标准不变。行为清单里只测渠道产品行为的条目经主人拍板删除；共享 home、Room 重启复用、Life 在途结清、桌宠送达、外围入口开关这些不属于渠道的断言照旧保留（见「行为清单」）。
- 对应哪个已确认的用户场景：主人的入口只有「当面」（DSH 原生、Room、桌宠）和「生活」，渠道没实装；留着旧代码要一直维护它的测试和兼容。

## 现状（摸底和挑刺核对过）

- `src/channels/` 15 个文件、2028 行。入口在 Core 登记：服务 `petChannels`、控制台操作 `channels`、生活出口 `channels`、两条 web 路由（`src/channels/plugin.ts:183-184`，手动整理实现在 `:81-87`）、能力 `channel.qq`（`:190-198`）；间接登记来源适配器（`sessions.ts:182`）、`ownerReceiptsBusy` 端口（`sessions.ts:191`）、渠道日志工作区（`sessions.ts:222` → `src/core/native/transcripts.ts:112`）。
- **旧访客副本靠渠道分支挡在外面**：便携日志恢复扫描同一个 `native-sessions` 目录，用 `if(copy.channel)continue` 跳过渠道副本（`src/core/native/transcripts.ts:72-85,151-165,182-200,215-223`）。这个判断删掉的话，旧 guest 副本会和主人工作区路径冲突导致恢复中断，或者被当成主人记录恢复进来。
- **旧 home 交接会卡住**：`legacyBusyCheck` 把「没有 `ownerReceiptsBusy` 端口」当作忙（`src/core/companion-foundation.ts:99-112`），删掉渠道后，还有旧 `companion-home`、没有 `companion-life-home` 的工作区会一直留在旧 home 或报错（`:124-152`）。端口本来防的是「Core、Life 已能打开旧 home，但渠道插件还没装载完、不能判断有没有在途收件」（`cordis.patch.yml:2-3,16-21` 的装载顺序，`src/channels/plugin.ts:38-66`）。
- **存储版本表不能动**：`channels:1` 在 `INITIAL_STORAGE_VERSIONS`（`src/core/storage-migration.ts:14-31`），清单整份深比较（`:49-55`），删掉会让已有工作区报 `manifest-mismatch` → `migration-required`。`data/channels` 目录由 `src/core/initialization.ts:16-24` 创建，已有清单会要求它存在（`src/core/workspace.ts:376-395`）。
- **存储登记的拥有者校验**：扫描器按 `arch/layers.json` 的模块认定每条记录的 `owner`、`containerOwner`、`writers`（`scripts/arch/lib/scan.mjs:30-44`），顶层 `dataVersions`、`moduleIds` 不参与。渠道相关 6 条登记（`arch/storage.json:16-19,23,59`）的拥有者必须换成现存模块。
- **旧渠道队列**：带 `identity` 的旧 `user` 消息和 `dsh-world-reply-nudge` 补答，现在由来源表和 `agent.ts` 的判定处理（`src/core/native/agent.ts:92-105,225-249,269-275`）。补答 kind 删出 Her World 的内建并集后，仍会经 vendor 的 `MessageSourceMap` 进入类型（`vendor/dsh-world/lib/hostContract.d.ts:36-49`）。
- **测量脚本依赖 QQ**：measure-run 的普通提问步骤都由 worker 经 `qq.send` 发出（`scripts/measure/run-sequence.mjs:10,20,83,101-115`、`scripts/measure/lib/worker.mjs:24,45-75`）。
- **C4 依赖渠道**：`c4-run.mjs:8-15` 顶层导入 QQ 场景和 `check-messaging.mjs`；`c4-profile.mjs:31-41` 对每个已装阶段都要求 `petChannels`；`downgrade-roundtrip.mjs:20-38` 从当前工作树准备 `@snowluma/sdk`、`ws`。
- **合成存档生成器导入渠道模块**：`scripts/fixtures/synthetic-companion.mjs:18-20,115-120`，被迁移测试共用（`tests/migrate/helpers.mjs:7`、`offline-helpers.mjs:9`、`settlement.test.mjs:7`、`room-inventory.test.mjs:11`）。
- 发行：`package.json:23-24` 两个导出；`cordis.patch.yml` 两段顶层声明（`60-Channels` 和 `chatpet-channel-preset`，中间隔着 `70-Voice`）；`scripts/checks/check-release.mjs:43-57` 要求导出与 bundle 对应并专门断言渠道预设。安装器从已安装包读 bundle、只托管 `00-Core` 覆盖项（`scripts/install-dsh.mjs:109-144`、`scripts/lib/core-config.mjs:141-188`）。根依赖 `ws` 删掉后，Edge TTS 仍会间接带上它（`pnpm-lock.yaml:374-381`）。
- 其他用户可见文字：Console 分组在 `src/console/client.js:22-24,1285-1294`；概览旧会话提示在 `:1158`。
- 第三方说明：`THIRD_PARTY_NOTICES.md:15-17` 写着现行 QQ 集成。

## 保留的接口

以后接渠道时用这些接入点，本方案不删、不改语义：

- 来源表 `host.native.sourceTable` 的 `register`、`admit`、`classify`、`policyRows`（Core、Life、Room、Desktop 在用）。
- 工具表 `host.native.toolTable` 的 `register`、`registerSource`。
- 生活出口的登记机制 `registerLifeOutlet`/`lookupLifeOutlet`（桌宠在用）。
- `companionPorts`、`consoleOperations`、`capabilityTable`、`voiceTable` 的登记机制。
- guest 隔离契约（拍板点 1）：来源表的 `isGuest` 钩子、`NativeScope.guest` 和 Memory、Emotion、私有事实里的 guest 分支、内建工具来源 `'guest'`，连同现有的合成隔离测试。没有生产 guest 时 `isGuest` 恒为 false，各分支照常工作。

**删掉的**（只有渠道在调用，留下就是死代码）：`CoreNative.attachGuest` 和 Emotion 的 `attachGuest`；生活出口的 `channels` 位及 Life 那一侧对它的查找；`companionPorts` 的 `ownerReceiptsBusy` 端口；`readRunningLifeHome`（`src/living/outlets.ts:54`）、`hasPendingReviewCompaction`（`src/core/native/conversation.ts:151`）及其专用查询回调——Life 仍在调用的 `requestReviewCompaction` 保留；`channelTotals`；渠道日志工作区的登记和写入；能力 `qq`、`channel.qq`；控制台服务映射 `channels`。

## 设计

### 1. 顺序：先拆消费者，最后一刀删模块

每个提交都能构建、能跑对应快测：

1. **测试与夹具脱钩**：把仍要保的断言从渠道测试里搬出来（见「行为清单」）；共用夹具 `tests/behavior-list/fixture.mjs`、`entries.ts`、`presentation-r7-fixture.mjs` 不再挂渠道插件；`scripts/fixtures/synthetic-companion.mjs` 改用静态的合成旧记录（不导入生产模块），离线保护名单的旧 kind 测试保留。
2. **脚本脱钩**：C4 去掉 QQ 场景和 `check-messaging.mjs`，`c4-profile.mjs` 按阶段断言 `petChannels` 的有无（0.11.0 有、候选没有），可选依赖按所装包自己的声明准备；measure-run 的 QQ 驱动退役（拍板点 3），但保留行为清单 C2-PRESET-2 用的预设请求抓取路径（`tests/behavior-list/companion-request.native.mjs` → `scripts/measure/companion-requests.mjs` → `run-sequence.mjs` 的 `experiment`，`presetChecks: true`）：在启动器里拆掉 OneBot 和渠道挂载，原生请求断言照跑；`scripts/measure/lib/byte-compare.mjs` 删掉命令行入口（它跑旧 QQ 序列），保留被复用的 `comparePosts`，`docs/development.md` 里对应命令一起删；`check-native-services.mjs`、`check-context-payload.mjs`、`check-native-life.mjs` 去掉渠道部分；`check-native-channel-homes.mjs` 删除。
3. **Console、World、Room 文案**：删连接页和设置端点；`src/world/index.ts:12-15` 去掉四个渠道模块，`src/world/{channels,qq,wechat,bridge}.ts` 删除；`src/room/assets.ts` 改两处 QQ 文字（避免删节点留下 JS 访问）。
4. **Core、Life、Emotion**：设计 2、3、4 中不再有调用方的部分。仍被 `src/channels/**` 引用的接口（`readRunningLifeHome`、`hasPendingReviewCompaction`、`ownerReceiptsBusy`、`attachGuest`、生活出口的 `channels` 位、`channelTotals`、渠道日志工作区登记等）留到第 5 步，与渠道模块在同一个提交里删除，保证中间提交可构建。
5. **删模块**（一个提交）：`src/channels/**`、只测渠道的测试文件、`arch/layers.json` 的 `channels`、`arch/storage.json` 改拥有者、`--write-baseline` 收紧基线、`package.json` 两个导出和可选依赖、锁文件、`cordis.patch.yml` 两段、`check-release.mjs`。
6. **文档**。

### 2. 旧 home 交接：渠道永久撤掉，收件不再参与

- `ownerReceiptsBusy` 端口和 `legacyBusyCheck` 里的收件判断一起删掉；交接只看 Life 的 `lifeTransactionsBusy`（照旧必须在场）和旧会话是否空闲。
- 旧的在途 QQ、微信收件就此退役：新包不再补投。主人从没配过渠道，没有这类收件。
- 降级到 0.11.0 后，如果新包已经提交了 `companion-life-home`，0.11.0 优先读它；0.11.0 的 QQ 补投要求原会话，会拒绝转交——同样因为没有渠道收件，不影响主人。
- 验收覆盖：旧 home 无在途事务时交接成功；Life 端口缺席时仍留在旧 home；闹钟和回顾补投照旧（现有用例）。C1-PRESET-14（「缺少任一交接端口」）改为只断言 Life 端口。

### 3. 旧访客日志继续隔离

- `transcripts.ts` 删掉渠道日志工作区的登记、写入和恢复入口，**保留**对旧渠道副本的识别和跳过：恢复主人工作区时，带 `channel` 标记的旧副本一律跳过，不报冲突、不并入主人。
- 新增两条合成用例：同机已有原生 guest 日志时恢复不中断；只有便携 guest 副本时不会被恢复进主人工作区。

### 4. 旧渠道队列和补答

- 补答 kind `dsh-world-reply-nudge` 从 Her World 的内建来源并集删掉。旧队列里的补答和带 `identity` 的旧渠道输入，**维持现在的整步拒绝**，不能变成「被忽略、其余输入照常放行」；执行时保留 `agent.ts` 里对这类消息的拒绝判定，加一条合成用例锁住。
- 已完成的旧渠道轮次留在原生日志里，历史维护照旧整轮保护（`src/core/native/history-maintenance.ts:35-56`）。

### 5. 旧数据和存储登记

- 版本表 `channels:1`、`data/channels` 目录、`scripts/lib/offline-backup.mjs` 的渠道保留名单都不动。
- `arch/storage.json` 的 6 条渠道登记（两条已停写的用量、`channel-received`、`channel-reach`、`life-outlet-delivery`、渠道文件目录）拥有者改为 `core`、`writers` 清空，说明写「Core 登记保留，业务停写，旧数据不读不删」，证据链接改到现行位置。`dataVersions` 不改。`tests/arch/storage-locations.test.mjs`、`tests/arch/known-violations.test.mjs` 里硬编码的 `channels` 拥有者随之改。
- 主人机器上即使没配过渠道，旧 Channels 也可能已经建过 `preferences.json`，这些文件留着不读。

### 6. 升级与降级

- 标准安装：新包 bundle 没有渠道条目，安装器只托管 Core 覆盖项，旧条目不会被带回。DSH rc.5 热更新时会先撤掉不在新配置里的插件，必要时提示重启（`package-moved`）。
- 自定义 patch：如果 profile 里有人手写过独立的渠道 `insert`，DSH 会尝试装载已不存在的入口。主人没有自定义 patch，这种情况只在文档里写明怎么处理（删掉那段 `insert`）。
- 旧 guest 会话：冷打开时预设缺失报 `agent-preset/not-found`；主人没有。
- 降级到 0.11.0：旧包带回两个导出、两段 bundle 声明、原来的可选依赖和同一套版本表，能装载。

## 改动范围

- 允许修改：
  - 删除：`src/channels/**`、`src/world/{channels,qq,wechat,bridge}.ts`、对应 `dist/**` 产物；只测渠道的测试 `tests/behavior-list/{channels.test.mjs,policy-qq.test.mjs,qq-transport.mjs}`、`tests/regressions/{audit-qq-recovery.test.mjs,audit-r6-channel-drafts.test.mjs,audit-r7-channel-nudge.test.ts,mapped-channel-path-binding.test.mjs,mapped-group-name-wake.test.mjs}`、`tests/infrastructure/group-material.test.ts`、`tests/measure/qq.test.mjs`——其中 `policy-qq.test.mjs`、`audit-r6-channel-drafts.test.mjs` 里不属于渠道的断言先搬走
  - 脚本：`scripts/checks/check-native-channel-homes.mjs`、`scripts/checks/lib/c4-scenario-qq.mjs`、`scripts/lib/check-messaging.mjs`、`scripts/measure/lib/qq.mjs` 删除；`scripts/checks/{downgrade-roundtrip.mjs,check-native-services.mjs,check-context-payload.mjs,check-native-life.mjs,check-release.mjs}`、`scripts/checks/lib/{c4-run.mjs,c4-profile.mjs,c4-packages.mjs,c4-scenarios.mjs,c4-compaction.mjs,c4-data.mjs,c4-scenario-life.mjs,c4-sessions.mjs}`（只改渠道部分，`until` 等通用函数搬到留下的库里；`tests/behavior-list/companion-compaction.test.mjs:13` 的 `until` 导入随之改指向）；measure-run 相关（`scripts/measure/{run-sequence.mjs,request-diff.mjs}`、`scripts/measure/lib/{worker.mjs,scenario.mjs,confinement.mjs,profile.mjs}`、`tests/measure/*`、`package.json` 里的 measure 命令）按拍板点 3 处理，另允许改 `scripts/measure/{companion-requests.mjs,lib/byte-compare.mjs}`、`tests/behavior-list/companion-request.native.mjs`、`tests/behavior-list/measure-switches.test.mjs`；`scripts/fixtures/synthetic-companion.mjs`
  - 源码：`src/world/{index.ts,service.ts}`；`src/core/{companion-foundation.ts,companion-preset.ts}`、`src/core/tables/{companion-ports.ts,capabilities.ts,console.ts}`、`src/core/native/{conversation.ts,agent.ts,transcripts.ts}`、`src/core/usage/{totals.ts,report.ts}`、`src/contracts/{tables.ts,usage.ts,common.ts}`；`src/emotion/plugin.ts`（`attachGuest`）；`src/living/{outlets.ts,plan/plugin.ts,plan/tool-policy.ts}`；`src/console/{client.js,settings.ts,plugin.ts}`；`src/room/assets.ts`；`src/desktop/platform/client.js` 只由 `scripts/build/build-pet-platform.mjs` 重新生成
  - 测试（混合文件只删渠道用例或改夹具）：`tests/behavior-list/{fixture.mjs,companion-compaction.test.mjs,entries.ts,entries-lifecycle.test.mjs,presentation-voice.test.mjs,presentation-r7.test.mjs,presentation-r7-fixture.mjs,companion-preset.test.mjs,usage-ledger.test.mjs,index.json,index.test.mjs}`、`tests/core/{capabilities.test.mjs,context-contracts.test.ts,tables-registry.test.ts,history-maintenance.test.ts,usage-coverage.test.ts,usage-totals.test.ts,companion-foundation.test.ts}`、`tests/life/life-core-integration.test.ts`、`tests/infrastructure/offline-backup.test.mjs`、`tests/arch/{storage-locations.test.mjs,known-violations.test.mjs}`、`tests/migrate/rollback.test.mjs`、`tests/world/{world-modules.test.mjs,world-foundation.test.mjs}`、`tests/desktop/pet-platform.test.mjs`、`tests/manual/companion-settings-window.cjs`；新增用例放进现有文件，不新建文件
  - 发行（**高风险**）：`package.json`（`exports` 删两项；`scripts` 删渠道和测量命令；`optionalDependencies` 不动，见拍板点 4）、`cordis.patch.yml`（删两段顶层声明）
  - 架构：`arch/layers.json`、`arch/storage.json`、`arch/baseline/**`（只用 `pnpm run check:arch -- --write-baseline` 删条目）
  - 文档：`README.md`、`AGENTS.md`、`THIRD_PARTY_NOTICES.md`（保留随包 vendor 的署名，改掉「现行 QQ 集成」的说法）、`docs/architecture.md`（含 5.8 策略表行 5、6 和 guest、5.8.6、6.1、10.3、10.11 等）、`docs/product.md`、`docs/settings.md`、`docs/portability.md`、`docs/development.md`
- **不改**：`vendor/**`；`scripts/lib/offline-backup.mjs`；`src/core/storage-migration.ts`、`src/core/initialization.ts`、`src/core/workspace.ts`、`src/core/storage.ts`。执行中发现必须改它们就停下。
- 必须复用：`check:arch -- --write-baseline`；`build-pet-platform.mjs`；Room 适配层的现有文字替换写法；离线保护名单的现有测试。

## 特殊情况

- **主动消息**：桌宠和桌宠平台都没送达、或呈现回调出错，报第 3 条的文案；安静模式照旧先拦截。
- **账本旧行**：显示「已删除的渠道入口」，金额计入合计，写入端照旧只接受现有入口。
- **旧访客副本、旧队列、旧 home**：分别见设计 3、4、2。
- **打包**：`vendor/dsh-world/`、`vendor/feiyu-room-template/` 整个仍随包，渠道相关文件留着不被引用；wechat 的 `messages`、`archive` 仍被归档和历史读取使用（`vendor/dsh-world/lib/archive.js:5`）。
- **自定义 patch**：见设计 6。

## 概念与扩展检查

- 删除的概念：渠道模块 `channels`、服务 `petChannels`、能力 `channel.qq`、补答来源（Her World 一侧）、渠道入口标签、渠道日志工作区、外部聊天预设、`attachGuest`、`ownerReceiptsBusy`、生活出口的 `channels` 位、本机桥。
- 新增概念：无。用量页多一个显示文字「已删除的渠道入口」。
- 改变的约定：旧 home 交接不再等渠道收件；旧渠道副本恢复时始终跳过。
- 拥有者：渠道旧数据的登记归 `core`、业务停写。
- 层间接口：第三层少一个模块；Core 的通用登记口不变。生活出口的登记目前是按名字的固定位，以后接渠道要连这个位一起重新设计（[架构 10.11](../architecture.md#individual-extension)）。
- 对应用户场景：主人只用「当面」和「生活」入口。

## 提交

批次按设计 1 的六步，每步一到几个提交。**阈值预先声明**：第 5 步「删模块」必须在一个提交里同时删源码、改层声明、存储登记、导出和 bundle（否则构建或发布检查过不了），删除的行数和文件数远超 15 个文件、600 行，按本方案豁免；第 1 步搬断言、删测试文件的提交如超限，同样豁免。`dist/**` 和 `--write-baseline` 生成的基线照常不计。其余提交各自不超阈值，超了就拆。

## 行为清单

**整条删除**（只测渠道产品行为；删除决定记在本方案执行结果里逐条列出，索引里不留条目）：B12、B13、3-CHANNELS-01、3-CHANNELS-02、3-CHANNELS-04、M2A-20、M2A-21、M2A-24、M2A-29、M2A-33、M2A-35、M2A-36、GUEST-IDENTITY-01、LEDGER-CHANNEL-01、2A3D-03、3-VOICE-03、3-VOICE-04、3-VOICE-05、3-VOICE-06、C1-PRESET-2、C1-PRESET-13、C1-PRESET-15、C1-PRESET-18。

**保留或搬家后保留**（含渠道部分的只删渠道断言）：

- M2A-19、M2A-22、M2A-23 里覆盖共享 home 来源、绑定、工具、记忆、情绪，以及 Life、回顾各自记忆的断言，搬到不依赖渠道的用例，保住 5.8 策略表那 7 格的覆盖。
- 2A1A-06 保留 Room 重启复用；C1-PRESET-10 保留 Life 原号结清；C1-PRESET-16 保留切预设后撤销 Life 能力；2A3D-04 保留桌宠送达和「没有出口」报错（改新文案）；3-SAFETY-01、3-SAFETY-02 保留其余外围入口的开关和重载；EMOTION-IDENTITY-01 搬家保留。
- C1-PRESET-14 按设计 2 改断言，`decision` 写「经拍板改变（去掉渠道后交接不再等收件）」。
- `src/core/native/conversation.ts:71-75`、`src/living/plan/tool-policy.ts:79` 等运行时声明里引用的行为 ID 同步改，`tests/core/capabilities.test.mjs:205-217` 的逐项校验跟着过。

**清单自检**：`tests/behavior-list/index.test.mjs` 去掉「QQ 收件恢复」分类和 5.8 策略表行 5、6、guest 的 16 格；架构 5.8.2–5.8.4 同步删这几行。

**新增用例**：设计 2 的交接两例、设计 3 的旧访客副本两例、设计 4 的旧队列拒绝一例、用量页旧标签一例、主动消息新文案一例。

## 拍板记录

主人 2026-11-30 拍板：**全部按推荐**。以下各条均按推荐项执行。

1. **guest 隔离契约**：推荐**保留**（`isGuest`、`NativeScope.guest`、各处 guest 分支、工具来源 `guest` 和现有隔离测试）。它守的是「不是主人的会话不能拿到主人的东西」，以后任何非主人入口都要用；删掉要改 Core、Life、Emotion、Memory 十几处，以后又得加回来。只删只有渠道调用的 `attachGuest` 等实现。备选：连契约一起删干净。
2. **本机受信程序桥**：推荐**一起删**，它属于渠道模块，主人没在用。备选：拆出来单独保留。
3. **测量脚本 measure-run**：它的提问步骤走 QQ。推荐**退役 QQ 驱动和序列测量**（连同 `measure:diff` 的旧包对照和相关测试），阶段 4 做 C15 时按「当面」入口重建抓取工具；回环假模型服务如果有别的脚本在用就留下。备选：本方案里把它改成从 DSH 原生会话驱动（入口归因、完成条件、端口策略、旧包对照都要改，工作量接近重写）。
4. **可选依赖 `@snowluma/sdk`、`ws`**：原推荐删掉，主人按推荐拍板。执行前核对发现：`vendor/dsh-world/` 整个随包（`package.json:55`），其中 `vendor/dsh-world/lib/adapters/qq-sdk.js:114,116` 仍导入这两个包，打包检查 `scripts/checks/check-runtime-package.mjs:34-43` 要求随包代码的外部导入都在根依赖里声明。改为**保留这两个可选依赖**，`package.json` 的依赖和锁文件不动，打包检查也不放宽（2026-11-30 Claude 调整，主人确认：「可以，保留依赖」）。
5. **旧数据**：推荐**一律不删不迁**，存储登记改归 `core`、停写。备选：写一次性清理（要动高风险存储文件，没必要）。
6. **文案**：主动消息「桌宠没有打开或无法显示，主动消息没有送达」；用量页「已删除的渠道入口」；Room「房间私聊」。

## 验收

**快测**（每步）：`pnpm run build`，然后 `node --test` 跑受影响的 `dist/tests/**` 和 `tests/**` 文件；改了 `arch/` 或模块依赖跑 `pnpm run check:arch`；第 5 步另跑 `pnpm run check:release`，并按 `scripts/checks/verify.mjs:20-23` 的方式打包后跑 `pnpm run check:package <tgz>`。

**合并前**：`pnpm run build && pnpm run test:behavior-list`；`node --test tests/behavior-list/index.test.mjs`；`pnpm run test:native-life`；`pnpm run test:native-services`；`grep -rn "src/channels\|petChannels\|60-Channels\|channel-guest\|attachGuest\|ownerReceiptsBusy" src tests scripts arch package.json cordis.patch.yml` 只剩本方案保留的项（执行结果里逐条列出）。

**C4**：随阶段 2 合成候选跑一次（`--baseline v0.11.0`）：0.11.0 阶段有 `petChannels` 和外部聊天预设、候选阶段没有；降级后 DSH 正常装载，再升回正常装载；旧 home 和 Room、桌宠原会话照常续聊。

**手动**（随阶段 2 实测由主人走）：升级后 DSH 正常启动、没有插件装载报错 → Console 没有「连接」标签，其他设置页正常 → 桌宠开着时让她主动发一条消息，桌宠收得到 → 关掉桌宠再触发一次，看到「桌宠没有打开或无法显示，主动消息没有送达」→ Room 里看不到 QQ 字样。

## 执行结果

上轮阻塞已按 `1cbadac` 调整。`@snowluma/sdk`、`ws`、其余依赖字段和锁文件保持原样。保留 `C2-PRESET-2` 的原生预设抓取及 `comparePosts`。六步均在 `codex/remove-channels` 完成。

### 分步提交与验证

| 步骤 | 提交与结果 | 检查 |
| --- | --- | --- |
| 1 测试与夹具 | `96245e8` 搬出共享会话、外观及角色设置断言。行为夹具脱离 Channels，合成备份改用静态旧记录。 | `pnpm run build` 通过。`node --test tests/behavior-list/{index,policy-life,policy-desktop,companion-preset,entries-lifecycle,presentation-r7,presentation-voice,usage-ledger,families}.test.mjs tests/core/capabilities.test.mjs dist/tests/core/context-contracts.test.js tests/infrastructure/offline-backup.test.mjs tests/migrate/*.test.mjs` 270 通过。同名换绑断言改为核对已开始轮次的下一步被拒后复跑。 |
| 2 脚本 | `6317edc` 退役 C4 的 QQ 场景。`079b0f3` 删除旧序列命令、保留字节比较。`2335701` 保留预设抓取。`7376db1` 删除 QQ 驱动、搬出 `until`。`84f04e3` 撤下渠道专项，保留历史和原生请求检查。 | 各提交 `pnpm run build` 通过。`node --check` 核对 C4 模块，场景导入、`node scripts/checks/downgrade-roundtrip.mjs --help` 和离线依赖打包探测通过。`node --test tests/measure/{confinement,capture-server}.test.mjs tests/behavior-list/measure-switches.test.mjs` 7 通过。`node --test dist/tests/core/history-maintenance.test.js tests/behavior-list/companion-request.native.mjs` 11 通过，含两套标准预设 POST 字节、伙伴工具、写入及冷恢复。场景名预期和启动参数的初次失败均已修正。 |
| 3 Console、World、Room | `e48f37c` 去掉连接设置与 World 渠道转导出，经 Room 适配层更新文案，构建再生成桌宠设置资源。 | `pnpm run build`、`node --check tests/manual/companion-settings-window.cjs` 通过。`node --test tests/core/capabilities.test.mjs tests/world/world-{modules,foundation}.test.mjs tests/desktop/pet-platform.test.mjs tests/regressions/mapped-channel-path-binding.test.mjs dist/tests/core/settings.test.js` 45 通过。经 `pnpm run check:arch -- --write-baseline` 删除 4 条已消失的 R8 记录后，`pnpm run check:arch` 通过。 |
| 4 Core、Life | `396d55f` 主动消息只送桌宠，更新预设提示、旧用量标签及旧队列整步拒绝测试。 | `pnpm run build`、`pnpm run check:arch` 通过。`node --test tests/behavior-list/{companion-preset,entries-lifecycle,usage-ledger}.test.mjs` 56 通过。 |
| 5 删除模块 | `1d52bc2` 单提交删模块、装载入口及只供渠道的实现，旧 home 只等 Life，旧访客副本隔离，六条旧存储登记归 Core 且停写。 | `pnpm run build` 通过。`node --test tests/behavior-list/{companion-preset,companion-compaction,index,policy-life,usage-ledger,presentation-r7}.test.mjs tests/behavior-list/companion-request.native.mjs dist/tests/core/{companion-foundation,context-contracts,history-maintenance,tables-registry,usage-coverage,usage-totals}.test.js dist/tests/life/life-core-integration.test.js dist/tests/memory/memory-batch.test.js tests/core/capabilities.test.mjs tests/infrastructure/offline-backup.test.mjs tests/migrate/rollback.test.mjs` 155 通过。`node --test tests/arch/*.test.mjs` 47 通过。补登 Emotion 已有的 `llm/stream` 监听后，`pnpm run check:arch -- --write-baseline` 只删 125 条 R8 记录，复查通过。初次快测的恢复夹具、测试语法和叶子依赖预期已修正。`pnpm run check:release`、`COPYFILE_DISABLE=1 pnpm pack --pack-destination .cache/release`、`pnpm run check:package .cache/release/her-world-0.11.0.tgz` 通过。 |
| 6 文档 | `c33ecd7` 同步现行入口、旧资料兼容、C4、接入登记口及第三方声明，核对 MIT 正文与原文一致。 | `git diff --check`、45 项本地链接与锚点核对通过。`pnpm run build` 和第 5 步的发行、打包、包检查命令复跑通过。 |

构建后以隔离的 `HOME`、`DSH_HOME`、`DSH_AGENTS_HOME` 跑 `pnpm run test:behavior-list`。索引自检 11 条、非 L3 行为 201 条全部通过，3 条 L3 按 runner 规则未执行。

### 删除的行为清单条目

- `B12` QQ 渠道入口收件后重启不丢失且不重复送达
- `B13` 换目录使在途渠道请求失效且不写旧目录
- `GUEST-IDENTITY-01` QQ guest 的公开前缀沿用 Core 配置的伙伴身份
- `M2A-20` guest 预设屏蔽继承和晚登记工具，仅组装公开角色卡、身份、情绪与召回
- `M2A-21` guest 回复剥离 footer，混入其他来源也不写共享情绪
- `M2A-24` QQ 补答在途关闭渠道，晚到回复不能送出
- `M2A-29` 渠道关闭时保留访客输入，重启启用后仍按访客身份恢复
- `M2A-33` QQ guest 已准入的消息在会话 cwd 或组合预设变化后被拒
- `M2A-35` 关闭渠道取消 home 里已准入的 QQ 主人轮次
- `M2A-36` 关闭渠道取消已准入的 QQ guest 轮次
- `2A3D-03` 3D 桌宠探测抛错时保留告警并继续送达 QQ
- `3-VOICE-03` 启用 QQ 语音但 Voice 缺席时，一条语音回复降级为一条纯文字
- `3-VOICE-04` 关闭 Channels 时，即使查询尚未结束也会立即取消 QQ 语音
- `3-CHANNELS-01` Channels 只刷新当前绑定并跟随 home 写入、运行、暂停和卸载
- `3-CHANNELS-02` 钱包的 world.changed 刷新不发送 QQ 主动消息
- `3-CHANNELS-04` 排队中的渠道通知遇同名绑定换代后失效
- `3-VOICE-05` 撤销在途的 QQ 语音合成不会改发文字
- `3-VOICE-06` 回到 A 后取消旧 QQ 合成并保持零送达
- `LEDGER-CHANNEL-01` QQ 主人和访客跨账号合计，旧记录停写，账本不可读时渠道设置仍可保存
- `C1-PRESET-2` C1 原 QQ 凭证在过渡期旧 home 结清，换家后旧 home 失去资格
- `C1-PRESET-13` C1 旧 home 等待渠道与生活都能确认，微信重试空记录允许换家
- `C1-PRESET-15` C1 渠道单独运行时保留旧 home
- `C1-PRESET-18` C1 渠道补复制按冷日志的当前预设排除切成标准的 guest

### 搬家后保留的断言

- `M2A-19`、`M2A-22`、`M2A-23` 和 `EMOTION-IDENTITY-01` 移至 `tests/behavior-list/policy-life.test.mjs`。核对共享 home 的来源、同名换绑后旧轮次失效、首步及后续步工具、主人记忆和情绪、Life 原生接管、回顾日记及来源跨重启恢复。5.8 其余单元格通过自检。
- `2A1A-06` 保留 Room 原会话和历史跨重启复用。`C1-PRESET-10` 保留 Life 原号结清，`C1-PRESET-16` 保留切预设时撤销 Life 段、唤醒准入和上游工具授权。`C1-PRESET-14` 按拍板核对 Life 端口缺席及失效。
- `2A3D-04` 保留桌宠送达、呈现失败警告和无出口报错，核对伙伴名及完整新文案。`3-SAFETY-01`、`3-SAFETY-02` 保留五个外围入口的开关、反序装载、逐个卸载、重载及在途计划。
- `audit-r6-channel-drafts.test.mjs` 的四条角色／档案绑定及偏好回执断言移至 `tests/core/capabilities.test.mjs`。旧测量的系列标记归属断言移至 `tests/measure/capture-server.test.mjs`。
- 保留合成 guest 的来源、工具及私有事实隔离测试。新增已有原生访客日志和仅有便携访客副本两例，均验证主人恢复与旧副本原样保留。离线备份仍验证旧 kind、旧空间的两种发送回执和微信 WAL 文件组。重复事件只记一次用量的断言改走原生主人入口。

### 机械衔接与退役清理

- `tests/behavior-list/policy-life.test.mjs` 承接共享 home、回顾和情绪断言。
- `scripts/measure/lib/clock.mjs` 去掉 QQ 调用链的随机种子特判。`scripts/measure/sequence.json` 随旧序列退役，预设抓取保留原合成初始时间、默认回复和间隔。
- `src/memory/batch.ts` 删掉已无调用方的压缩待办查询回调，保留 Life 回顾的压缩请求登记。
- `tests/arch/shared-leaf.test.mjs` 去掉已不存在的模块样例。`scripts/arch/fixtures/known-violations/src/core/services.ts` 改用仍存在的未授权服务。`scripts/arch/fixtures/known-violations/src/channels/writers.ts` 移到 `scripts/arch/fixtures/known-violations/src/room/legacy-receipts.ts`，保留旧记录访问的报告断言。

### 残留核对

执行 `grep -rn "src/channels\|petChannels\|60-Channels\|channel-guest\|attachGuest\|ownerReceiptsBusy" src tests scripts arch package.json cordis.patch.yml`，共 7 行。

- `tests/behavior-list/fixture.mjs:16` 旧访客会话合成头。
- `tests/behavior-list/companion-preset.test.mjs:395` 旧访客便携日志恢复用例。
- `tests/core/companion-foundation.test.ts:62` 旧访客不渲染伙伴基础说明。
- `tests/life/life-core-integration.test.ts:112` 合成访客不取得私有环境事实。
- `scripts/checks/lib/c4-profile.mjs:66` 核对旧版渠道服务随换包有无。
- `scripts/checks/lib/c4-profile.mjs:82` 核对旧版外部预设随换包有无。
- `scripts/checks/lib/c4-packages.mjs:46` 读取旧包导出以确定基准装载预期。

上述条目均用于旧访客隔离或 C4 的旧包核对。另核对 Room 的上游文字替换锚点、旧账本标签、旧队列拒绝、便携副本隔离和离线备份保护项。与 `1cbadac` 对比，禁止修改的文件及锁文件一致。`package.json` 的全部依赖字段、`files`、`imports` 均一致。

### 未过或待验收的检查

- `node scripts/checks/check-native-services.mjs` 在空隔离 profile 中首次缺清单。补合成清单后，标准预设的冷自主轮缺少 `native-session-sources`。已用 `1cbadac` 的原脚本和本次业务改动前的构建复现同一失败。
- `node scripts/checks/check-native-life.mjs` 的隔离夹具只登记标准预设，首次创建生活 home 报 `agent-preset/not-found`。该脚本原本没有渠道挂载，保持源码不变。
- C4 实装降级往返和主人的窗口、桌宠送达验收按方案留到阶段 2 合成候选。发布全量门禁留发布工作流。本轮使用合成资料和回环假模型，未安装依赖。
- 临时文案：无。

## 审查结论

两层审查：Codex 只读审查（`f2d5cd4`）＋ Claude 核实。结论：**有 3 条必须修**，修完复查后可以合并。「建议修」这次都不做。

### 必须修

1. **M2A-22 搬家后绕过了 Life 的真实入队监听器，断言被放宽**（`tests/behavior-list/policy-life.test.mjs:398-405`）。旧用例（`main:tests/behavior-list/policy-qq.test.mjs:205-216`）让主人输入从 `nextTurn` 投递，再等 Life 的 `agent/inbox/inserted` 监听器（`vendor/dsh-world/lib/life/runtime.js:1038-1046`）把它挪到 `nextStep`；新用例直接 `home.steer(owner)`，监听器失效也照样通过。另外少了接管后 `bash` 仍被拒的断言（旧 `:216` 的 `/不可用/`）。方案「行为清单」要求 M2A-22 保住「Life 原生接管」，所以必须修。改法：主人输入改用 `home.followup(owner)`（夹具的 `followup` 会推进 `nextTurn` 并发出 `agent/inbox/inserted`，`tests/behavior-list/fixture.mjs:79`），`until` 等它出现在 `nextStep`、且不在 `nextTurn`；`f.step` 之后补 `await assert.rejects(f.tool(active,'bash',{}),/不可用/)`。
2. **Console 还在说外部聊天共用记忆库**（`src/console/client.js:1030`，桌宠设置 `src/desktop/platform/client.js:17930` 是同一句的生成产物）。「记忆与档案 → 召回与整理」卡片的说明仍写「登记的外部聊天共用同一记忆库，内容区分说话人和群。」渠道已删，这句会误导主人。定稿：说明改为 `每轮按当前话题刷新记忆，完整聊天记录继续保留。`，跑 `pnpm run build` 重新生成桌宠设置。
3. **Console 分组标题「生活与接入」改为「生活」**（`src/console/client.js:22` 的 `life` 分组）。渠道删掉后，这个分组里已经没有接入相关的内容（主人 2026-11-30 拍板：「改成「生活」」）。定稿：`title: '生活'`，跑 `pnpm run build` 重新生成 `src/desktop/platform/client.js`。

### 核实后接受、不需返工

- 范围：`src/memory/batch.ts`（删 `hasPendingReviewCompaction` 的专用查询回调，方案「保留的接口」已批准删除）、`tests/behavior-list/policy-life.test.mjs`（断言搬家的去处）、`tests/arch/shared-leaf.test.mjs`、`scripts/measure/lib/clock.mjs`、`scripts/measure/sequence.json`、两处架构夹具都不在「允许修改」的文件清单里，但都是已批准事项的连带改动，执行结果里已逐条写明，接受。
- 行为清单：索引 227 → 204，删掉的恰好是方案列的 23 条，没有多删也没有漏删；其余保留条目（M2A-19/23、2A1A-06、C1-PRESET-10/14/16、2A3D-04、3-SAFETY-01/02、EMOTION-IDENTITY-01）的断言核对过，除上面第 1 条外没有放宽。5.8 策略表去掉的只有行 5、6 和 guest。
- 旧访客副本：带 `channel` 的副本在身份核对、文件名核对和恢复之前就跳过（`src/core/native/transcripts.ts:77,167`），写入时遇到旧副本直接拒绝（`:243`）；两条新用例都通过。
- 旧队列：补答没有登记的来源，带 `identity` 的旧输入也不被 Core 来源接受，`selectStepSources` 返回空，托管轮次整步拒绝（`src/core/native/agent.ts:93-106,249`）；新用例锁住了「不调用下游」。
- 旧 home 交接只看 `lifeTransactionsBusy`（`src/core/companion-foundation.ts:99-108`）。
- 禁改文件：`channels:1`、`data/channels`、`scripts/lib/offline-backup.mjs`、`src/core/{storage-migration,initialization,workspace,storage}.ts`、`vendor/**`、`optionalDependencies` 和 `pnpm-lock.yaml` 与 main 完全一致。
- 定稿文案：概览提示、主动消息失败提示、预设提示、用量页旧标签、Room「房间私聊」都与定稿逐字一致；桌宠设置产物与生成器输出逐字节一致。
- 残留 `grep` 共 7 行，与执行结果一致，都是旧访客隔离或 C4 旧包核对。

### 两条原生检查（不在本分支修）

在 main（`ec14ee5`，已提交的 `dist/`）上跑同一条命令，失败位置和本分支一样：`check-native-services.mjs` 卡在冷自主轮 `native-session-sources` 为 `undefined`（main `:78`，本分支 `:74`）；`check-native-life.mjs` 报 `agent-preset/not-found`（`chatpet-companion-life`，可用预设只有 `standard`）。可以认定是**改动前就有的问题**，另提修复建议，不挡这次合并。

### 建议修（不影响合并）

- C4 离线装包时同时断言 `./60-Channels` 和 `./channel-guest` 两个导出缺席（`scripts/checks/lib/c4-packages.mjs:46` 现在只读 `./60-Channels`）。
- 预设抓取还装着 `traceSeries`、还返回没人用的 `ledger`（`scripts/measure/lib/profile.mjs:57,119-121`），可以删掉。
- Room 的「不经过 QQ」替换用的是 `replaceAll`，没有像同文件其他替换那样在锚点缺失时报错（`src/room/assets.ts:207`）；上游文字一变就会悄悄失效。可以加锚点计数检查。
- 旧标准会话已脱离托管时，混入旧渠道输入会走 `next()` 交给 DSH（`src/core/native/agent.ts:230-238`）。这个分支在 main 上就有，主人没有这类队列，可以在 C4 候选里顺手确认。

### 验证记录（Claude）

- `pnpm run build`：通过，构建后工作区干净。
- `pnpm run check:arch`：通过（R1 当前 8 条，词表 397 条，新增 0 条）。
- 行为清单：在隔离的 `HOME`、`DSH_HOME`、`DSH_AGENTS_HOME` 下跑 `node --test tests/behavior-list/index.test.mjs && node scripts/checks/run-behavior-list.mjs`，索引自检通过。C2-PRESET-2、C3-COMPACTION-NATIVE、C12-COMPACTION-NATIVE 三条第一次因为隔离 HOME 下 `mise which pnpm` 读不到信任状态而失败（环境失败）；指定 mise 的状态和配置目录后单独复跑，3 条全部通过。其余条目全部通过。
- 本轮没跑：全量门禁、C4、手动验收（按方案留到阶段 2 合成候选）。

### 返工结果

三条「必须修」已在 `e96a01d` 完成。

1. M2A-22 已修。用 `home.followup(owner)` 投递，等待 Life 监听器将输入移到 `nextStep`，断言 `nextTurn` 已移除该输入，且 `f.step` 后 `bash` 仍被拒绝。
2. 「召回与整理」说明已按定稿更新。
3. 「生活」分组标题已按定稿更新。两处文案随构建同步到桌宠设置产物。

- `pnpm run build` 和 `git diff --check` 均通过。
- `node --test tests/behavior-list/policy-life.test.mjs tests/desktop/pet-platform.test.mjs` 在临时 DSH 目录下运行，31 项通过，0 项失败或跳过。

### 复查（Claude）

三条逐一核对已修好：M2A-22 改为 `followup` 投递，等 Life 监听器把输入挪到 `nextStep`，并在接管后断言 `bash` 被拒（`tests/behavior-list/policy-life.test.mjs:399-403`）；两处 Console 文案与定稿一致；重新构建后工作区干净，桌宠设置产物与生成器输出一致。`node --test tests/behavior-list/policy-life.test.mjs` 20 项全部通过。复查通过，可以合并。
