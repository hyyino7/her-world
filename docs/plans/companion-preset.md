# 独立个体阶段 1 · 伙伴预设（MVP）

- **级别**　大改。跨 Core、Memory、Life、Room、Desktop、Channels；新增存储 kind；改发行入口（`cordis.patch.yml`、`scripts/checks/check-release.mjs`）和高风险的 `src/core/workspace.ts`。
- **状态**　已确认（2026-11-29 主人：「全部按推荐」，含会话与授权矩阵、Desktop 新 kind 延续原位例外）
- **目标版本**　Her World 0.10.0
- **起草基线**　本地 `main`，提交 `277754c`。Claude 起草，Codex 只读挑刺一轮后修订。DSH 出处写作 `DSH:<包>/<文件>:行`，指本机已装 0.2.2-rc.5 安装包的源码（从 `app.asar` 只读解出核对）；仓库开发依赖锁在 rc.1。
- **前置**　产品规划要求先交付「会话与授权矩阵」，主人确认后才动入口（[docs/product.md:492](../product.md)、[:645](../product.md)）。矩阵就是本方案[第三节](#三会话与授权矩阵)，主人批准本方案即视为确认。备份恢复演练在主人**升级日常机器之前**完成，不挡开发（[docs/product.md:486](../product.md)）。

## 一、目标与外部变化

**一句话**：主人在伙伴工作区里新建 DSH 对话时选「当面」，她就用自己的身份聊天；选标准预设，就是普通 DSH 助手，聊的内容不进她的记忆。她自己过日子、写日记、接 QQ 和微信主人私聊的 home 会话，也换成伙伴身份。

主人能看到的变化：

1. **DSH 预设列表多出「当面」和「生活」**，和已有的「外部聊天」并列。这两个预设下，请求开头不再是「You are an AI agent powered by DeepSeek Harness.」「You are a coding agent…」，换成一句中文伙伴身份；没有 bash、文件搜索、子代理、计划模式、待办等编程工具，也没有每轮的「You are the root agent」提醒（来自子代理控制工具，`DSH:dsh-tool-subagent-control/src/index.ts:85-98`）。
2. **伙伴工作区里的标准预设对话不再是她。** 今天只要会话在伙伴工作区里，就挂她的段和工具、写进记忆（`src/core/workspace.ts:530-537` 只看工作区成员资格）。改完后这类对话不挂伙伴段、不给伙伴工具、不写记忆，对应场景 3、11（[docs/product.md:333](../product.md)、[:341](../product.md)）。
3. **home、Room 私聊（含电视）、Desktop 升级后各开一个新会话**，用伙伴预设。旧会话留在 DSH 会话列表里，能打开，但已经不是她：DSH 不允许已开始的会话换预设。她能接上多少，取决于记忆库里已保存的内容和共用的自述、日记；没配记忆库或记忆库故障时，接不上旧会话里的事。
4. **home 换成「生活」预设。** QQ、微信的主人私聊走共享 home（`src/channels/sessions.ts:58-96`），每晚回顾也在 home 里，0.9.0 试用中「思考用第三人称、全是英文」的请求层来源主要在这里（[docs/product.md:215](../product.md)）。
5. **误选会被拦下**：在伙伴工作区以外选「当面」，或者给非 home 会话手选「生活」，对话不启动，提示切回标准预设（拍板点 6）。
6. **降回 0.9.0 或 0.6.0**：旧的 home、Room、Desktop 会话按原会话 ID 接着聊；新预设下建的会话旧版打不开，原生日志还在。

不变的：标准预设、创造模式照旧能写代码；guest 预设不变；英文压缩指令这一版不动（归下一单位「伙伴压缩」）。

## 二、DSH 能给什么（已核对）

| 机制 | 事实 | 出处 |
| --- | --- | --- |
| 预设是一行 bundle 补丁 | 插入一行 `@deepseek-ai/dsh-agent-preset`，`config.plugins` 列子插件；YAML 里引用 DSH 自带插件（`dsh-tool-fs`、`dsh-time-context`、压缩组）走宿主解析，Her World 的 JS 不 import 就不用声明依赖 | `DSH:dsh-agent-preset-registry/README.zh.md:56-60`；`cordis.patch.yml:24-31`；`DSH:dsh-agent-preset-registry/src/mount.ts:193-214` |
| 当前预设怎么读 | 会话头 `agentPreset` 只是创建时的值；空白会话 `select` 后追加 `agent-preset/selected` 事件。**当前预设以 `agentPresets.presetForSession(session)` 为准**，实际运行组合用 `composedPreset(agent.ctx)` | `DSH:dsh-agent-preset-registry/src/session.ts:4-13,36-45`、`src/index.ts:76-90,329-353,365-376`；上游同样做法 `vendor/dsh-world/lib/sourceArchive.js:7-19` |
| 锁定与恢复 | 第一轮开始后锁定；冷恢复用该 ID 的当前定义，缺失就拒绝；热 Agent 可继续持有旧代际；原生日志有独立读取路径 | 同 README「理解实现」；`DSH:dsh-api-session-controller/src/agent.ts:168-206,298-317`、`src/history/controller.ts:33-49` |
| 默认预设 | `selectedDefault` 是同一 profile 的全局默认 | `DSH:dsh-agent-preset-registry/src/index.ts:58,82` |
| 出厂身份 | `harness:identity` 固定写「You are an AI agent powered by DeepSeek Harness.」；预设作用域里同名空段可遮蔽 | `DSH:dsh-system-prompt/src/index.ts:456-467` |
| 换人设 | 预设作用域里注册 `deployment:persona-prefix` 遮蔽全局人设 | `src/channels/guest.ts:14-17`；`DSH:dsh-system-prompt/src/index.ts:197,464` |
| 标准预设的编程部分 | 人设（11-14 行）、工作区指令（15-20）、bash、文件读写、文件搜索、后台任务、定时、技能、目标、计划模式、子代理与工作流、提问、待办、网页、展示、Office、插件管理 | `DSH:dsh-web-app/presets/standard.patch.yml:11-137` |
| 文件工具 | `dsh-tool-fs` 有附件服务时默认多注册 `read_image`；要精确只留 read、write、edit，需写 `readImage:false`、`applyPatch:false` | `DSH:dsh-tool-fs/src/index.ts:24-36,48-53,86-101` |
| 压缩组 | `compaction-basic`、`/compact`、工具结果裁剪在一个 `cordis:group` 隔离组；Memory 批处理优先取预设的压缩服务 | `DSH:dsh-web-app/presets/standard.patch.yml:72-88`；`src/memory/batch.ts:34-40` |

## 三、会话与授权矩阵

### 3.1 预设

| 预设 ID（显示名） | 用在哪里 | 人设 | 工具 | 压缩 |
| --- | --- | --- | --- | --- |
| `chatpet-companion-life`（生活） | 只给当前 home：Life、每日回顾、QQ/微信主人私聊 | 遮蔽 `harness:identity`；中文伙伴人设（拍板点 5）；Her World 各拥有者的段照常挂 | 拍板点 2 | 沿用 `compaction-basic` 组（英文模板，下一单位替换） |
| `chatpet-companion-face`（当面） | DSH 原生对话、Room 私聊、Room 电视、Desktop | 同上 | 拍板点 2 | 同上 |
| `chatpet-channel-guest`（外部聊天，已有） | 外人私聊；家人群读上下文和送达 | 不变 | 不变 | 不变 |

### 3.2 伙伴资格

**判定**：会话在绑定工作区里（现有条件，`src/core/workspace.ts:530-537`），并且满足下面两条之一：

- `presetForSession(session)` 是「当面」；
- 它是**已提交的当前 home**。换成新 home 之前，当前 home 就是旧 `companion-home` 指向的会话，不论它是什么预设，照常算她（过渡期，拍板点 8 补充）；换完以后，当前 home 是新 kind 指向的「生活」会话，旧 home 失去资格。非 home 会话用「生活」不通过。

**落点**：判定写在 `sessionStatus`，这是 16 个文件共用的工作区检查。但挑刺确认它**不是**全部能力的唯一授权点，以下几处各有自己的判断，本单位逐一接到同一判定上：

| 路径 | 现状 | 本单位怎么改 |
| --- | --- | --- |
| 首步工具清单 | DSH 先 `tools.resolve` 再组装提示，最后才到 `agent/pre-step`；Core 记忆、Emotion、Room、计划、相册各有 `when`；只在 `pre-step` 或执行时拒绝太晚 | 各工具的 `when` 改看统一判定；C1 同时断言首步 schema 和执行拒绝。`src/core/native/agent.ts:107-122,189-211`、`src/room/plugin.ts:131-145`、`DSH:dsh-agent-loop/src/agent.ts:298-303` |
| Life 原生工具 | 上游 `inWorld` 要求当前预设**等于**单个 `config.agentPreset`；Her World 传入的 `inWorkspace` 只查成员和非 guest | Her World 适配层把 `inWorkspace` 接到统一判定；「当面」是否保留 `plan_next`、`check_alarm`、`cancel_alarm` 见拍板点 2。`vendor/dsh-world/lib/sourceArchive.js:26-31`、`src/living/plan/plugin.ts:283-284,773-775` |
| 残留的 guest 会话头判断 | 相册、生活上下文、计划、钱包按创建时的 guest 头提前返回，空白会话从 guest 切到「当面」会漏 | 改读当前预设。`src/core/plugin.ts:42-47`、`src/core/companion-foundation.ts:164-169`、`src/living/plan/plan-tools.ts:115-125`、`src/living/economy/plugin.ts:527-542` |
| Memory 批处理 | 轮末新建任务查资格；定时器消费**已有**任务只核工作区、待处理轮数和空闲。旧标准会话升级后继续聊，旧任务可能把新普通内容压进 Bank | 消费时、异步压缩返回时、提交时都复核资格；升级前已合法入库的不动。`src/memory/batch.ts:18-42,45-82,93-107` |
| 会话副本（transcripts） | 实时复制查 `sessionStatus`，恢复结束和工作区变化时却遍历全部 `sessionIds` 排队 | 补复制也走统一判定（拍板点 7）。`src/core/native/transcripts.ts:139-146,215-239,266-282,333-342` |
| 用量账本 | 流监听先用 `nativeScopeFor` 筛会话，收紧资格后普通会话会被跳过 | 用量按工作区归属记，不按伙伴资格；预设维度照记真实 ID（拍板点 7）。`src/core/usage/listener.ts:12-23` |
| guest、渠道、Emotion | 认证 guest 有自己的授权链；Room 电视与私聊共用会话 ID，但电视来源拒绝工具执行和情绪写入 | 不改，C1 分别列伙伴、认证 guest、普通会话、同一 ID 不同来源。`src/core/native/agent.ts:47-53,166-172`、`src/room/chat.ts:82-107` |

### 3.3 六个入口 × 五种情况

「她」= 资格通过。「普通」= 资格不通过、不挂不写。「拦下」= 拍板点 6 的提示。

| 入口 | 新建 | 复用 | 空白会话切换预设 | 从 0.9.0 升级 | 降回 0.9.0 / 0.6.0 |
| --- | --- | --- | --- | --- | --- |
| DSH 原生对话 | 工作区内选「当面」→ 她；标准或其他 → 普通；工作区外选「当面」→ 拦下 | 按 `presetForSession` 判 | 切到「当面」→ 她；切走 → 普通；下一次请求前同步撤段（`src/core/native/prompt.ts:106-129`） | 旧会话 → 普通 | 旧版不认识新预设：新会话冷恢复失败，原生日志在；旧会话照旧 |
| home（生活） | 创建者用「生活」建候选会话，**先验证候选**（绑定代次、成员、未归档、精确是「生活」），再比较后写入新 kind 指针，提交后才开放 home 权限；候选期不把资格给同工作区别的「生活」会话 | 新指针有效且资格通过 → 复用 | 程序建的 home 也可能停在空白（Life 暂停时打开）：切走 → 失去 home 资格，下次打开按新建处理 | **在安全点换**（拍板点 8）：旧 home 没有在途投递、规划、回顾唤醒和未结算的 QQ 收件时，新建并走现有迎接交接（`src/core/companion-foundation.ts:84-107`）；否则这次照旧用旧 home，旧 home 在换掉之前**仍算她**（伙伴段、工具、记忆、QQ 收件和 Life 在途事务都在旧 home 里照常结清），下次再试。旧 `companion-home` 只读不写 | 旧版读 `companion-home`，打开旧 home |
| Room 私聊、电视 | 用「当面」，**换新前缀**（旧选择器只认 `chatpet-room-<摘要>-<纯数字>`，`src/room/chat.ts:65-70`） | 新前缀下最大序号 | 创建后到首次发送前可能是空白：切走 → 普通，下次按新建 | 旧前缀会话不再选中；按新前缀新建 | 旧版按旧前缀取最大序号，看不到新会话 |
| Desktop | 用「当面」，指针写新 kind | 新指针有效且资格通过 → 复用 | `open` 和 `send` 分开，可能留空白：同上 | 旧 `desktop-session` 不改；新建。`open(sessionId)` 只接受「当面」会话，避免把旧会话关联进来后被「新建」归档（`src/desktop/conversation.ts:140-167`） | 旧版读旧指针 |
| guest | 不变 | 不变 | 从空白 guest 切到「当面」→ 按原生对话判 | 不变 | 不变 |
| 子代理 | 一律普通（`src/core/workspace.ts:531`）；继承伙伴组合时拦下 | — | — | — | — |

旧版遇到缺定义预设的行为（两个标签都核对过）：home 指针指向的会话冷恢复失败，`resolveHomeAgent` 抛「Companion home is unavailable」，只有归档或 `session/not-found` 才重建（`v0.6.0`、`v0.9.0` 的 `src/core/companion-foundation.ts:73-82`）；Room 选中的会话缺定义就报错，不退回次大序号；Desktop 保存的 ID 解析出错直接抛。所以新指针必须另存、Room 必须换前缀。

`life.json` 的 home ID 镜像：读取时立即把 Core 指针投影进内存，磁盘要等下一次有效写入才更新（`src/living/plan/home-store.ts:16-22,43-56,66-75`）。本单位让 Plan 改读新 kind；降级后旧版在内存里立即投影旧指针，磁盘在下一次写入时改回。C4 分别验 Life 暂停时打开、恢复后写入、再次重启。

### 3.4 授权

| 能力 | 当面 | 生活 | 普通 |
| --- | --- | --- | --- |
| 伙伴段（身份、SOUL/USER、自述、records、环境、互动、生活状态、钱包、情绪） | 挂（`chatpet.life` 仍只在运行中的 home 出现，`src/living/prompt-context.ts:43,88`） | 挂 | 不挂 |
| Her World 工具 | 拍板点 2 | 拍板点 2 | 首步清单里没有，执行也拒绝 |
| 写记忆（观察、批处理摘要） | 写 | 写 | 不写，含旧积压任务 |
| 回顾按日期读写 | 无 | 有（现状：只在获准的后台回顾轮，`src/core/native/agent.ts:119-122`、`src/core/life-review-files.ts:16-57`） | 无 |
| 用量账本 | 记 | 记 | 记（按工作区归属） |
| 会话副本 | 复制 | 复制 | 拍板点 7 |

## 四、怎么做

### 4.1 预设怎么挂上去

按已确认的决定：**不新增 `her-world/...` 导出子路径**，两个预设挂在已有入口的专用配置分支上；`00-Core` 普通分支一进入就 `createCore`，专用分支要在创建宿主之前分流，作用域里用 `ctx.inject(['petCore'])` 把注册交给已有的 Core（[docs/decisions.md:356](../decisions.md)、`src/core/plugin.ts:18-21`）。`package.json` 的 `exports` 不改。

预设插件不照抄 guest 的整套接线。guest 会清空继承工具、关闭运行时上下文、做渠道专用拒绝，照抄会丢伙伴能力。各段由各自拥有者登记，预设作用域里复用已有的 `WorldPromptRegistration.attach`（`src/core/native/prompt.ts:93-104,131-183`）逐个接回；Emotion 是单独一次注入（`src/emotion/plugin.ts:223-246,288-302`）。执行时要实测一次输入只产生一次观察、一次情绪更新，不重复（rc.5 未标记的根监听也会收到预设作用域的事件，`DSH:dsh-scope/src/index.ts:158-180`，**不确定**哪些已经抵达）。

段声明：`registerWorldPrompt` 加「出现在哪些预设下」字段，默认是声明表里的全部伙伴预设。段声明已确认并入阶段 1（[docs/decisions.md:368](../decisions.md)）；本单位只加字段和默认值，不改哪个段出现在哪。

### 4.2 提交

| # | 提交 | 允许修改 | 说明 |
| --- | --- | --- | --- |
| 1 | Core 伙伴预设声明表 | 新增 `src/core/companion-presets.ts`；`src/core/plugin.ts`；`src/core/native/prompt.ts`（段声明字段） | 两个预设的 ID、显示名、用途；C1、C2、发行检查从这里枚举 |
| 2 | 统一资格判定 | `src/core/workspace.ts`（**高风险**，只改 `sessionStatus`）；3.2 表里的各处：`src/core/plugin.ts`、`src/core/companion-foundation.ts`、`src/core/native/agent.ts`、`src/living/plan/plugin.ts`、`src/living/plan/plan-tools.ts`、`src/living/economy/plugin.ts`、`src/room/plugin.ts`、`src/memory/batch.ts`、`src/core/native/transcripts.ts`、`src/core/usage/listener.ts`；`tests/behavior-list/`（C1） | 可按「判定 + 工具」「Memory 与副本」「用量」拆成 2-3 个提交以守住阈值 |
| 3 | 预设入口 | `src/core/plugin.ts`（专用配置分支）、新增 `src/core/companion-preset.ts`；`cordis.patch.yml`（**高风险**，两行）；`scripts/checks/check-release.mjs`（**高风险**） | 发行检查核对新行的外层 ID、`config.id`、显示名、内层插件引用和配置、入口解析目标；guest 原有检查保留 |
| 4 | home 换「生活」 | `src/core/companion-foundation.ts`；`src/core/workspace.ts`（新 kind 读写，与第 2 个提交分开）；`src/living/plan/plugin.ts`、`src/living/plan/home-store.ts`；`arch/storage.json`；`tests/arch/storage-locations.test.mjs` | 新 kind 登记容器、selector、拥有者、写者、协议、证据；旧 `companion-home` 的写者改为无（停写） |
| 5 | Room、Desktop 用「当面」 | `src/room/chat.ts`；`src/desktop/conversation.ts`、`src/desktop/index.ts`；`arch/storage.json`；`docs/architecture.md` 第 4 节 | Desktop 新 kind 仍由 Desktop 写 Core 容器，延续「原位例外」（`arch/storage.json:20`），请主人在本方案里一并批准 |
| 6 | 改现有行为测试 | `tests/behavior-list/policy-qq.test.mjs`、`policy-desktop.test.mjs`、`policy-life.test.mjs` 及夹具 | 这几处断言过 bash 可执行（`tests/behavior-list/policy-qq.test.mjs:42-53`、`policy-life.test.mjs:72-85`、`policy-desktop.test.mjs:28`）。按拍板点 2 改为断言伙伴预设下的工具清单；属于**经拍板改变**，在 `index.json` 写明 |
| 7 | C2 请求快照 | `scripts/measure/`；`tests/behavior-list/` | 复用固定时钟、固定 ID、原始 POST 字节比较（`scripts/measure/lib/clock.mjs`、`byte-compare.mjs`）；`request-diff.mjs:195-203` 写死 home 是 `standard` 的分支要改 |
| 8 | C4 降级往返骨架 | 新增 `scripts/checks/downgrade-roundtrip.mjs`；`scripts/checks/verify.mjs` 或发布工作流的门禁步骤（**高风险**，若要接进 `.github/workflows/` 先停下对齐） | 见第七节 |
| 9 | Console 提示 | `src/console/client.js` | 设置页提示「在伙伴工作区新建对话请选『当面』」；删掉「可在普通聊天更新自述」的旧说法（`src/console/client.js:817-822`） |
| 10 | 文档 | `docs/architecture.md` 第 10 节、`docs/product.md`、`docs/release/notes.md` | 发布说明写清「旧会话不再是她」和误选提示 |

`dist/src/**` 不计入提交阈值。

### 4.3 必须复用

- 资格判定只有 `sessionStatus` 一处，其他路径调用它。
- 当前预设：`agentPresets.presetForSession`；上游 `sessionPreset` 的按事件读取可作兼容核对。
- home 的单飞创建、比较后写入、迎接交接（`src/core/companion-foundation.ts:84-107`）。
- QQ 收件的原日志确认与失败重试（`src/channels/qq-inbox.ts:79-95,133-147`），用于判断旧 home 有没有未结算收件。
- 已有测试：`tests/living/living-lifecycle.test.mjs:60-110`（home 创建并发）、`:133-149`（镜像冲突）；测量场景里的原生 `write` 回执核对（`scripts/measure/lib/scenario.mjs:151-172`）。
- 成本基线的隔离工具：`pnpm pack` 出包、rc.5 隔离 profile、`lib/confinement.mjs`。

### 4.4 这次不做

- 中文压缩模板、伙伴压缩服务、`memory-batch` 去掉全局压缩回退——下一单位「伙伴压缩」。
- 消息定级、注意力、看手机、回消息。
- 改 DSH 全局默认预设（拍板点 4）。
- 旧会话的历史迁移：DSH 原始事件原样保留；下次请求里旧伙伴段和召回照现有逻辑退休（`src/core/native/agent.ts:175-186`、`src/core/native/recall.ts:32-45`）。
- 把「她不能改 `SOUL.md`、`USER.md`」做成文件守卫：今天标准预设下同样能写，不是本单位引入的缺口；记进已知问题。
- 降级期间修改的再导入：属「真源切换」，C4 本单位明列延期。
- `vendor/**`、DSH 本体。

## 五、特殊情况

- **预设没挂上**（宿主缺子插件、兼容策略禁用了某个子项）：各入口检查**自己要用的**预设——home 查「生活」，Room、Desktop 查「当面」——不可用就报错，**不退回标准预设**。整组没报错不等于工具和压缩服务都在，要核对具体子项、实际工具清单和 `serviceFor(agent,'compaction')`（`DSH:dsh-app-boot/src/profile.ts:340-365`）。
- **换 home 的在途事务**：迎接交接只改 `homeSessionId` 和问候；已投递的闹钟、规划、回顾唤醒带着旧会话和消息 ID（`vendor/dsh-world/lib/life/runtime.js:217-270,286-304,637-665,687-711`）。换得不是时候会重排投递、重复回顾、覆盖同日自述快照（`vendor/dsh-world/lib/self.js:27-35`）。QQ 已 checkpoint 的主人收件按旧会话核对，home 已换时发送方拒绝转交（`src/channels/sessions.ts:242-251`）。所以只在安全点换（拍板点 8）；判断不了就不换，留旧 home 和原凭证，旧 home 继续算她，在途事务由新版在旧 home 里结清。
- **home 创建并发**：前台和 Life 同时打开、提交失败后重试、创建中换绑，沿用现有单飞并补测试。
- **空白会话**：资格实时判；切走后下一次请求前撤段。
- **伙伴名字为空**：人设句用「你是主人的伙伴。」（本次新文案）。
- **插件卸载**：预设行随包消失；新预设会话冷恢复失败，原生日志在；标准会话照常普通；导出文件不动。验热卸载和卸载后冷启动两种（[docs/product.md:497](../product.md)）。
- **Life 预算**：同日换 home 后按新会话 ID 汇总，当天已提醒标记沿用；全账本旧行仍在（`src/core/usage/totals.ts:54-65`）。
- **原生 `read` 读不了目录**：回顾按提示里的精确日期文件名读，不受影响（`DSH:dsh-tool-fs/src/read-target.ts:24-32`）；C2 加一次原生 `write` 回执和文件内容核对。
- **打包后**：C4 用 `pnpm pack` 的 tgz 实装；现有测量器手工链接依赖，只能测请求，不能单独证明真实 profile 从 tgz 启动（`scripts/measure/lib/profile.mjs:23-38`）。

## 六、概念与扩展检查

- **新概念**：伙伴预设声明表（Core，第一层）。两个新 Core kind（home 新指针，拥有者 Core；Desktop 新指针，拥有者 Desktop，原位例外），登记到 `arch/storage.json` 并补写者测试；旧两个 kind 停写，同步更新写者。Room 新前缀是持久的会话选择协议，不是新存储，进 C4。
- **改了的概念**：伙伴资格从「在工作区里」变成「在工作区里且当前预设是伙伴预设」。判定点仍是 `sessionStatus`，3.2 表里各路径改为调用它。用量归属与伙伴资格分开。
- **新增词表**：两个预设 ID。开工前跑 `pnpm run check:arch -- --report` 看 R8 有无可复用定义（R8 只查词表，不证明运行时资格）。
- **层间接口**：Room、Desktop、Life 调 Core 取预设 ID，向下调用；沿用 `petCore` 服务，`arch/layers.json` 不需登记方法。若新增订阅或服务边界再相应调整。
- **发行入口**：`cordis.patch.yml` 加两行，`exports` 不变。按[发行入口](../architecture.md#61-发行包和运行入口)走隔离包验收。

## 七、检查（C1、C2、C4）

| 检查 | 本单位做到哪 | 形式 |
| --- | --- | --- |
| C1 伙伴资格 | 从声明表枚举预设。六个入口的新建、复用、**实际执行双向 `select` 并重启**，走同一判定；分别断言首步 schema、执行拒绝、观察与批处理摘要、情绪、用量、会话副本。预置旧积压任务，升级后在旧会话里加一句唯一普通文本，核对原话、摘要、召回三处都没有它。分列伙伴、认证 guest、普通会话、电视来源。夹具默认 `standard`、用创建头模拟当前组合的写法要改（`tests/behavior-list/fixture.mjs:49-58,115`） | 契约测试，进行为清单 |
| C2 请求快照 | 「当面」「生活」最终请求：没有 `coding agent`、`harness:identity` 原文、`You are the root agent`；工具清单**整份**等于拍板点 2 的清单。标准预设：在**伙伴工作区以外**同宿主同 profile 的请求，与改前逐字一致；伙伴工作区里的标准请求，断言 DSH 标准能力都在、伙伴贡献都没了。两份合成 profile（默认的、覆盖过 `standard` 的） | 假模型捕获，进行为清单 |
| C4 降级往返（骨架） | **同一份合成数据连续换包**：0.6.0 建 home、Room 私聊与电视、Desktop 会话并聊过 → 换 0.10.0，各入口聊一轮，制造未响闹钟、已投递未结算、日记已写但完成状态未落盘、QQ 已 checkpoint 四种在途状态 → 换回 0.6.0：旧 ID 能续发、新 ID 冷恢复失败、新 ID 原日志可读；存储版本表不变；旧设置能解析；导出文件能读；已有撤回仍有效 → 再升 0.10.0，复用原新指针。0.9.0 同样走一遍。在 rc.1、rc.5 两个宿主上各跑创建、压缩、重启和降级（[docs/product.md:455](../product.md)）。0.6.0 包要有正式原包或内容指纹匹配的证据 | 隔离安装演练脚本，进发行门禁 |
| `REVIEW-ROLE-01` | 继续通过 | 已有行为测试 |

## 拍板记录

1. **升级后旧会话怎么办** — 推荐：home、Room、Desktop 各新开伙伴预设会话，旧会话原样留着当普通会话；home 沿用现有迎接交接。理由：已开始的会话不能换预设，去掉编程身份只能新开；保留旧会话也是降级的前提。备选：旧会话继续算她，等于这一版白做。决定：按推荐。
2. **伙伴预设的工具** — 推荐如下，C2 和第 6 个提交按此执行。决定：按推荐。

   | 能力 | 推荐 | 理由 |
   | --- | --- | --- |
   | 文件 `read`、`write`、`edit` | 保留（`readImage:false`、`applyPatch:false`） | 日记、自述到「真源切换」前仍用原生文件工具写（`src/core/companion-foundation.ts:190-195`）；今天标准预设下她也有这三项 |
   | 时间上下文 | 保留 | 不是工具，是每轮的时间 |
   | Her World 工具（记忆、生活、表达、相册、钱包等） | 保留 | 她自己的能力 |
   | 闹钟三件（`plan_next`、`check_alarm`、`cancel_alarm`）在「当面」 | 保留 | 今天在 home 以外的伙伴会话里也有；「周五提醒我」这类事要能当面说 |
   | bash | 去掉 | 编程工具。现有 QQ 主人、Desktop、主人接管 Life 的测试断言过它能执行，这是**有意改变**：她当面不再能替主人跑命令 |
   | 网页搜索与抓取 | 去掉 | 主人常让她查东西的话，可改为保留 |
   | 工作区指令（`AGENTS.md` 等） | 不加载 | 伙伴工作区不是代码仓库 |
   | 文件搜索、后台任务、定时、技能、目标、计划模式、子代理与工作流、提问、待办、展示、Office、插件管理 | 去掉 | 编程或宿主管理工具 |

3. **分不分「生活」「当面」两个预设** — 推荐：分。架构已定两个（[docs/architecture.md:864-865](../architecture.md)），后面「伙伴压缩」「注意力」会让两者分开；现在不分，以后要再换一次 home。「生活」只对当前 home 有效。备选：只做「当面」，home 也用它。决定：按推荐。
4. **DSH 默认预设** — 推荐：不改。默认是全局的，改成「当面」会让别的工作区的新对话也指向她；Console 加提示。备选：安装时改默认，代价是写代码前要切回标准。决定：按推荐。
5. **人设开场白** — 推荐：「你是{名字}，主人的伙伴。」名字取 Core 当前角色名，只提供给资格通过的会话；名字为空写「你是主人的伙伴。」角色设定仍由现有身份段提供（`src/core/native/conversation.ts:431-438`），不重复，不写模型名。决定：按推荐。
6. **误选预设怎么办**（工作区外选「当面」、非 home 选「生活」、子代理继承） — 推荐：对话不启动，提示「这是伙伴预设，请在伙伴工作区使用，或切回标准预设」。理由：DSH 已经装入该预设的人设和工具，Core 只拒绝伙伴能力的话，会出现一个带伙伴开场白却什么都不能做的对话。备选：退化成无工具的普通对话。决定：按推荐。
7. **伙伴工作区里普通会话的数据边界** — 推荐：用量照记（只是元数据）；新聊的正文只留在 DSH，不进记忆、不复制进伙伴的会话副本目录；已经复制过的旧副本保留，不再随旧会话续聊更新。决定：按推荐。
8. **home 什么时候换** — 推荐：只在安全点换。旧 home 没有在途投递、规划唤醒、回顾唤醒和未结算的 QQ 收件时才新建；否则这次继续用旧 home，下次打开再判断；连续多天换不了就在 Console 提示。备选：升级后立即换，由新 home 接管重排（实现简单，但可能重复回顾、覆盖同日自述快照）。决定：按推荐。
   - **补充（2026-11-29 主人：「继续算她」）**：执行时 Codex 用合成 QQ 收件复现，若旧 home 一升级就失去资格，「继续用旧 home」走不通：留在旧 home 被渠道拒绝，转到新 home 又因凭证绑定旧会话被拒。决定：旧 home 在换掉之前仍是当前 home、仍算她，过渡期保留编程身份（与 0.9.0 相同）；换完才失去资格。放弃的选项：提示主人先回旧版结清；只给遗留凭证开临时授权。

## 验收

- **快测**：`pnpm run build`，然后 `node --test` 跑 C1、C2、`REVIEW-ROLE-01` 及第 6 个提交改到的测试文件；`pnpm run check:arch`；`node scripts/checks/check-release.mjs`。
- **门禁**：合并前跑一次全量门禁（[docs/development.md](../development.md#全量验证与发布)）和 `pnpm run test:behavior-list`；C4 在沙箱外跑，0.6.0、0.9.0 两条往返在 rc.1、rc.5 上都通过。
- **真实入口链路**（验收会话在隔离环境做）：装 0.10.0 的 tgz → 伙伴工作区新建 DSH 对话选「当面」聊几轮 → 请求里没有编程身份和编程工具 → 同一工作区新建标准对话聊一句 → 记忆库和会话副本里都没有这一句 → 打开 Room、Desktop、home 各聊一轮，QQ 主人私聊一句 → 换回 0.6.0 → 旧的 home、Room、Desktop 按原会话 ID 接着聊。
- **手动（主人）**：先完成备份恢复演练；升级日常机器后照常用一周，留意「当面」、QQ 和日记里她是不是第一人称、中文思考；旧会话变成普通助手能否接受。

**停止条件**：降到 0.6.0 后任何一个旧入口打不开，这一版就不发（[docs/product.md:501](../product.md)）。

## 执行结果

- 以 `4784427` 为基线完成 1–7、9、10，按原编号交付九份顺序补丁。第 8 项在 `codex/companion-preset-c4` 独立交付。
- Core 的预设表、作用域入口、原生提示和 `workspace.sessionStatus` 接通实时选择。没有重复登记 Emotion、Memory 根监听；一次伙伴输入只产生一次观察和情绪更新。发行补丁和检查覆盖两份组合，保留既有导出。
- Memory、会话副本、用量及 Plan/Economy 按当前资格和来源工作；标准正文留在 DSH，工作区用量照记。切绑时导出回到原工作区。获准的回顾保留按日期读写。
- Core 和 Plan 在旧 home 结清在途事务后写 `companion-life-home`。Desktop 写 `desktop-face-session`；Room 私聊和电视共用 `chatpet-room-face-<storageId 摘要前 24 位>-<十进制序号>`。两项旧 kind 停写。存储登记和写者测试已更新。
- 先红后绿：旧标准首步暴露情绪工具；QQ 结清仍停旧家；普通正文进副本；旧积压被记一次失败；空白 home 切「当面」仍有 home 权限；生活记录不可读时提前换家；电视等附件时切回标准仍投递。正式用例覆盖原 QQ、Life 消息 ID 结清和换家后拒绝。
- C2 初测缺中文身份；实装测出停用时间子项仍可发请求，已修。rc.5 两份合成 profile 均通过外部标准 POST 原字节比较、整份工具清单、实际写回、双向选择和卸载冷恢复。行为清单注明 bash 为经拍板改变。
- `pnpm run build`、`pnpm run check:types`、`pnpm run check:arch`、`node scripts/checks/check-release.mjs` 各通过一次。分组快测 145、55、50、7、12 项，加 rc.5 原生 C2 一项，共 270 通过、0 失败。架构基线新增 0、消失 0。
- Console 有旧指针时即提示等待交接，跨日持续显示，复用已有记录。架构第 4、10 节、产品现状和 0.10.0 发布说明草稿已更新。
- 沙箱外跑 `node scripts/measure/companion-requests.mjs --confined`，本次嵌套 sandbox-exec 拒绝、worker 71。C4 的 rc.5 两条基准已通过未响闹钟、日记已写待完成和 QQ checkpoint。已投递未结算改由 Life 经原生收件箱投递，待沙箱外复跑。合并前仍需行为清单、全量门禁和两宿主两基准的 C4 往返。主人在升级前做备份恢复，验收旧 ID 可续聊及一周实际体验。

- 返工（审查结论必须修 1–6）：`07bd330`–`9e9c6f3` 共 7 个提交。14 项失败逐项核实都是夹具没跟上新资格契约，已按新契约修正。旧 home 能否交接改由 Life、Channels 在 `companionPorts` 登记判定，任何一方缺失、抛错或给不出结论都保留旧 home。Life 自主唤醒时也走单飞交接。生活段、Life 来源和渠道主人路由改用严格的 home 判定。「当面」会话补回已合上日记的保护。会话副本按日志最后一次选择判 guest，旧 home 已排队的尾段按准入位置复制。Codex 沙箱里 `pnpm run test:native-room` 的拍照用例 Electron SIGABRT，属环境失败；不含拍照的原生 Room 检查通过。

## 审查结论
第一轮验收（2026-11-29，Codex 只读审查 + Claude 逐条核实）。基线 `4784427`，候选 `e5f06ee`。build、check:types、check:arch、check-release 通过；执行报告列的 5 组快测 269/269 通过（rc.5 原生 C2 未复跑）。**全量测试 1684 项失败 14 项，同一批文件在 main 上 44/44 通过**，所以当前分支过不了门禁。

### 必须修

1. **全量测试 14 项失败，都是这次改动引入的。** 逐个判断是代码回归还是夹具没跟上新契约；夹具按新契约改（用「当面」「生活」建会话、补 `currentPreset`），不放宽断言、不删用例。
   - `dist/tests/life/life-core-integration.test.js` 3 项：非 home 会话用 `standard`，伙伴段为空（`tests/life/life-core-integration.test.ts:70`）。
   - `dist/tests/life/review-continuation.test.js` 4 项、`dist/tests/regressions/audit-r7-channel-nudge.test.js` 2 项、`dist/tests/core/measure-switches.test.js` 2 项：`host.workspace.currentPreset is not a function`。起因是 `src/core/native/agent.ts:220` 无条件调它。
   - `dist/tests/memory/memory-batch.test.js:9`「idle batching retains a committed native summary…」：期望 1 实得 0。要核对是不是 `src/memory/batch.ts:20` 新加的 `nativeScopeFor` 条件改变了合法会话的行为。
   - `dist/tests/desktop/desktop-work.test.js:8`：工作链没启动（期望 `['working']`，实得 `[]`）。要核对是不是 Desktop 只认「当面」造成的回归。
   - `tests/arch/known-violations.test.mjs:53`（R5）：`desktop-session` 读的归属标记从 false 变 true，和 `arch/storage.json` 改了写者有关。
   - 另外 `scripts/checks/check-native-room.mjs:37` 只挂标准预设，Room 现在建「当面」会话，`pnpm run test:native-room` 也要跟着挂两份伙伴预设。
2. **旧 home 安全点判断会崩，还跨层读别人的数据**（`src/core/companion-foundation.ts:102-113`）。
   - 微信遇到 `WechatHomeBusy` 会把 `channel-received` 写成 `null`（`src/channels/messaging.ts:175`，`CoreStore.put` 原样存 `null`，`src/core/storage.ts:177-182`）。`receipts.some(row => row.storageId…)` 读到 null 就抛 TypeError，而且这一行在 try 外面，所以旧 home 和 QQ 主人路由都打不开。
   - 微信的 `{state:'started'}` 在途记录没有 `storageId`、`owner`，被当成「不忙」。
   - 第一层的 Core 直接读第二层 Life 的 `life.json` 和渠道的收件表，绕过了 4.3 要求复用的 QQ 原日志确认（`src/channels/qq-inbox.ts:79-95`）。按 AGENTS.md「第一层要知道的生活判定登记到 `companionPorts`」的规矩改：Life 登记「旧 home 有没有在途事务」，Channels 登记「有没有未结的 QQ／微信主人收件」，Core 只问这两个端口。任何一方抛错或给不出结论，就保留旧 home。
3. **只有 Life 自主唤醒时，结清后一直不换家。** Life 运行时按镜像里的旧 ID 调 `resolveHomeAgent`（`src/living/plan/plugin.ts:391`，上游 `vendor/dsh-world/lib/life/home.js:55`）。遇到旧 home 直接返回，不再经过安全点。所以只有前台重开、重启或 QQ 主人消息走 `resolveCompanionHome` 时才会再试；主人不重启又不用 QQ，Life 就一直在旧的编程预设里过日子。这不符合拍板点 8「下次打开再判断」。旧 home 路径要在 Life 的打开和唤醒时也走安全点，并补一条只靠 Life 唤醒就完成换家的测试（现有测试 `tests/behavior-list/companion-preset.test.mjs:192` 是手动 `f.home()` 触发的）。
4. **空白的新 home 切到「当面」后，仍然拿到 home 专属权限。** 方案 3.3 要求切走就失去 home 资格。
   - `chatpet.life` 提示和 Life 来源准入只看镜像里的 `runtime.isHome`（`src/living/plan/plugin.ts:117,125`），没用同一个文件里已经收紧的 `isHome()`（`:207`）。
   - `config.agentPreset` 的 getter 返回 home 会话的实际预设（`src/living/plan/plugin.ts:282-286,298`）。home 被切成「当面」后，上游 `belongsToWorld` 就按「当面」判世界会话（`vendor/dsh-world/lib/sourceArchive.js:26-31`），所有「当面」会话都会被当成世界会话。这个 getter 只在过渡期（还没有新指针）返回旧 home 的实际预设，其余情况一律返回「生活」。
   - 渠道 `ownerAlive` 只查一般资格（`src/channels/sessions.ts:135`），应改为 home 资格。
5. **「当面」会话丢了「已合上的日记不能改」的保护。** 以前 home 是 `standard`，上游把伙伴工作区里的标准会话都当世界会话，挂闹钟工具时一起挂 `closedDiaryRefusal` 守卫（`vendor/dsh-world/lib/life/toolRegistry.js:45-52`、`runtime.js:992-996`）。现在适配层只单独注册了三个闹钟工具（`src/living/plan/plugin.ts:87-107`），「当面」会话用原生 `write`、`edit` 能改写历史日记。拍板点 2 只决定保留文件工具，没有批准去掉日期保护。要给「当面」会话补上同一个守卫，复用上游的 `closedDiaryRefusal`，并补测试。
6. **会话副本补复制的两个漏洞**（`src/core/native/transcripts.ts`）。
   - 渠道分支只看创建头的 `agentPreset`（`:280`），跳过当前预设核对。空白 guest 切成 `standard` 后，普通正文会进伙伴副本，违反拍板点 7。要改用 `recordedPreset(header, events)`。
   - 同一绑定下，旧 home 最后一批合法事件已经排队，刷盘前换了家，刷盘就按新资格把整批丢掉（`:283-290`）。已经记录的 `admitted.end` 只用在换绑分支（`:291`）。按补充决定，旧 home 的合法尾段要复制到 `admitted.end`。两种情况都补测试。

### 建议修（不挡合并）

- 写新 home 指针之前，同步再核一次候选的当前预设、成员和归档状态（`src/core/companion-foundation.ts:147-151`）。现在的空档只有微任务那么长，出错也能在下次打开时自愈。
- Memory：`summary` 已经写进 Bank 后才发现资格失效，也要记下本地 checkpoint，免得以后重复（`src/memory/batch.ts:81-84`）。写进去的是失效前的合法内容。
- Desktop：已打开的小窗在会话被切成普通后，快照还在投影新正文（`src/desktop/conversation.ts:88-106`）。不进记忆，只是界面显示不一致。
- `check-release.mjs:31` 对 `companion` 子项改为整行 `deepEqual`，防止 `disabled:true` 这类多出的键漏过。宿主没有 `inspectCompositions` 时（rc.1），`checkCompanionComposition` 会跳过检查，在验收记录里写明。
- 恢复工具实际执行的证据：QQ 主人和接管 Life 的测试，在同一轮接管里实际执行一次 `read` 或 `write` 并核对回执（`tests/behavior-list/policy-life.test.mjs:80`、`policy-qq.test.mjs:50`）。`scripts/measure/request-diff.mjs:200` 把 home 收紧为只接受「生活」。
- 补一条自动检查：除迁移读以外，任何地方再写 `companion-home` 或 `desktop-session` 就报警（降级时要靠这两份数据找回原会话）。
- 一次资格判定里复用同一份绑定和指针，减少 `sessionStatus` 重复的同步读；换家判断只查未结的收件。
- `40-Life` 的 `agentPreset` 配置已经不起作用，删掉它，同步改 `docs/settings.md:129`。Console 的交接提示现在一有旧指针就显示，拍板点 8 写的是连续多天换不了才提示；改代码或改文档，二选一对齐。
- 范围声明：Desktop 插件说明、`package.json` 脚本、`docs/development.md`、架构 5.8、C4 辅助文件和额外的测试文件不在 4.2 的字面清单里，合并时在提交说明里列出；第六节补上 `legacy-home-awaiting-handover` 原因码。

### 复查（2026-11-29）

必须修 1–6 逐条核对了改动和新测试，都已修好。在沙箱外复跑：build、check:types、check:arch（新增 0）、check-release 通过；全量测试 1691/1691 通过，Memory 进程用例也在内。沙箱外的门禁结果：`node scripts/checks/check-native-room.mjs --photo` 通过（拍照、跨会话相册都过，付费调用 0）；`pnpm run build && pnpm run test:behavior-list` 202 条全部通过，C2 两项在内；`pnpm run verify` 第一次在打包检查失败，原因是 `docs/development.md` 链到了不进发行包的 C4 脚本，`ea817a2` 修正后整套通过（测试 1691/1691，模型调用 0）。还没跑：带正式 0.6.0 原包的 C4 往返；rc.1 宿主。

复查时新记下一条限制，交主人知悉：主人在 DSH 里停用 `60-Channels` 或 `40-Life` 时，对应的端口不会登记，home 会一直留在旧会话（按「判断不了就不换」）；Console 会显示交接状态。另外，0.9.0 留下的、没有归属的微信 `started` 记录也会让交接一直等着。

### 第二轮必须修（2026-11-29，C4 发现）

7. **返工第 3 条让 Life 在补投旧 home 的在途凭证时换了家。** 带正式 0.6.0 原包跑完整 C4（`.cache/downgrade-roundtrip/run-gnRfV2/result.json`，候选 `e48c747`）：通过 183，失败 4，未适用 9；正式原包指纹比对通过。0.6.0、0.9.0 两条基准都在两个场景失败：`delivered-unsettled.seed`（`LIFE_ORIGINAL_STEER_WRONG_HOME`）和 `diary-before-completion.seed`（`REVIEW_USED_WRONG_HOME`），后续降级、再升级各项因此「未适用」。返工前的 `e5f06ee` 上同样的场景是通过的。
   - 两个场景都在候选版启动前，在 `life.json` 写好指向旧 home 的 `delivering` 或 `reviewWake`（`scripts/checks/lib/c4-scenario-life.mjs:75-81,141-149`）。候选版 Life 恢复这份凭证、准备补投时，会调 `resolveAgent`；返工新加的 `ensureCompanionHomeSession` 在这里重查安全点（`src/living/plan/plugin.ts:404-409`）。这时 Life 端口（`src/living/plan/plugin.ts:849-855`）从磁盘读到的已经不是在途状态，于是放行换家，原凭证被投到了新 home。这违反方案 5「已投递的凭证只由原消费者结清」和补充决定「旧 home 换掉之前仍算她」。
   - 要求：Life 正在投递、补投或回顾时（含运行时内存里的在途投递，以及磁盘还没写回的那一段），Life 端口必须报「忙」，或者 `resolveAgent` 在这些时候不重查安全点。修在判定第一次出错的地方，并补一条不依赖 C4 的回归测试：旧 home 带 `delivering`、`reviewWake` 两种凭证时，候选版 Life 补投和回顾都落在旧 home，结清之后下一次唤醒才换家。原来那条「只靠 Life 唤醒换家」的测试要继续通过。
   - 第二轮返工（Codex）先交了一版：Her World 按上游模板重拼闹钟和回顾消息，用原消息 ID 补投，新增 `src/living/plan/legacy-wake.ts`。这一版 C4 195/0、全量测试 1694/1694 都通过，但复制了上游拼消息的逻辑；「原消息 ID 不变」也是验收提示词写错的要求，上游 `neverRan` 本来就用新 ID 重投（`vendor/dsh-world/lib/life/runtime.js:217-243`）。**主人 2026-11-29 选最小修法**：Life 在旧 home 上启动、清点在途凭证的这一段不重查安全点，由上游照常用新 ID 重投进旧 home，结清之后的下一次唤醒再换家。那一版的补丁留在 worktree 的 `.cache/companion-preset-rework2/`，不合入。
   - 这是「旧 home 在途凭证由原会话结清」这个不变量第二次失守（第一次是第 2、3 条）。合并时按规则把这两轮记进 `docs/product.md` 的「故障家族」，并做提前复盘。

### 第二轮复查（2026-11-29）

第 7 条按最小修法改完，提交为 `d5ef6d7`、`9899dae`。改动只有 `src/living/plan/plugin.ts` 里的 14 行。上游整个运行期只读一次状态，之后刷新都是原地同步、保留没变字段的引用（`vendor/dsh-world/lib/life/runtime.js:46-47`、`lifeStore.js:17-23`），所以上游一旦取走这项任务或换了闹钟，「暂缓重查」就会自动失效。沙箱外对 `9899dae` 复跑：`pnpm run verify` 通过，测试 1694/1694；行为清单 203 条全部通过；带正式 0.6.0 原包的完整 C4 通过 195、失败 0，未适用的只有 rc.1（按主人决定不跑），退出 0（`.cache/downgrade-roundtrip/run-8YwqeP/result.json`）。

### 主人拍板（2026-11-29，「全部按推荐」，由写方案的会话转达）

- **C4 门禁**：发布工作流不动。把「候选提交的 C4 回执 `exitCode 0`」列为发布前必须在本机完成的一步，已写进 `docs/development.md` 的「C4 插件降级往返」。
- **rc.1 宿主**：接受只在 rc.5 上验，rc.1 不跑。C4 报告里的 `HOST_NOT_RUN 0.2.2-rc.1` 按这条决定处理。
- **正式 0.6.0 原包**：按推荐从 GitHub Release `v0.6.0` 下载，先用 `SHA256SUMS` 核对，再跑 `--official-v060`。下载要等主人在验收会话里直接确认。
