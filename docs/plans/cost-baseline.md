# 成本基线评审：请求差异、合成序列、付费对照和连贯性基线

- 级别：大改。要在 `core` 和 `living` 的请求组装里加测量开关，新增一套测量脚本，并且有付费运行。
- 状态：已确认（2026-11-28 主人：「全部按推荐」）
- 依据：
  - [大模型使用 1b 观测和基线](../product.md#大模型使用-1b-观测和基线)
  - [1b 评审](../product.md#llm-usage-review)
  - [独立个体阶段 0](../product.md#阶段-0安全网)「成本基线评审」
  - [付费授权](../product.md#真实数据与付费授权)
  - 账本一期拍板第 6 条（`docs/decisions.md:263`）
  - [请求与召回的现行接点](../architecture.md#llm-request-current)
- 盘点基点：`main` 的 `4cb0a43`（`v0.8.0`）。仓库锁定 DSH `0.2.2-rc.1`，本机安装包是 rc.5。下文 `ASAR/包名/文件:行` 指 `/Applications/DeepSeek Harness.app/Contents/Resources/app.asar` 里 `dsh/node_modules/@deepseek-ai/包名/文件` 的位置。
- 来源：Claude 写初稿，Codex 只读挑刺一轮后修订（见文末「挑刺采纳情况」）。

## 目标与外部变化

成本基线评审是独立个体阶段 0 的第三项，不改日常行为。它要交出一条**可以重复跑的测量基线**；之后独立个体各单位要拿它比较总成本、未命中输入、首字等待和连贯性（`docs/product.md:369,605,617`）。

做完之后有这些产出：

1. **请求差异报告**（离线，不花钱）
   - 做法：DSH 用真实的 DeepSeek 适配器，把请求发到本机的假服务；假服务记下发出去的原始请求体。然后比较相邻两次请求里的消息块、系统提示词和工具声明。
   - 对照组：五个开关（召回替换、状态退休、瘦身、Life 换工具、重开请求系列）分别关掉一个，看每种改写让请求从第几块开始不同、出现得多频繁。
   - 只定位差异，不推算 token。
2. **合成序列和跑法入库**
   - 内容：一组固定的主人对话，从 QQ 主人私聊进来，中间夹 Life 回合、回顾、一次撤回和一次压缩，最后问 10 个连贯性问题。
   - 固定条件：都写死在序列文件里。
3. **付费对照结果**
   - 跑法：合成序列在真实模型上跑基线，再分别关掉召回替换、状态退休、Life 换工具中的一项。每组 3 遍，共 12 遍，组的顺序在三轮之间轮换。瘦身不进付费对照（拍板点 6）。
   - 输出：每项改写对这条序列的总成本、未命中输入和调用次数影响多大；3 遍之间的波动定为容差。
4. **连贯性基线**
   - 用基线组第 1 遍对 10 个问题的回答，也就是「改动前的版本答一遍」。
   - 主人每题打 0–2 分，结果记进 `docs/product.md`。
5. **成本侧结论**
   - 和主人核对差异报告、付费拆分、容差、连贯性基线，以及主人自己看的一周真实用量趋势。
   - 结论只回答一件事：「基线是否可复跑、口径是否对清，能否作为独立个体各单位的对比基线」。
   - 阶段 0 的 A/B/C 决定，要等行为清单、演练骨架、复现和盘点都齐了，在安全网评审时再做（`docs/product.md:490`）。

主人的日常使用不受影响。测量开关只在测量启动器建立的隔离运行里生效。这项工作**不单独发行**（拍板点 4）。

## 范围变化

无新增目标。完成标准沿用 `docs/product.md:238-256`，连贯性仍是「改动前的版本答一遍 10 题，主人打分」（`docs/product.md:243`）。

1b 原文没写死、由本方案定下的设计，都在拍板点里：

- 测量开关的形式和隔离约束
- 付费额度、由谁运行、Key 怎么经手
- 实验用的路由和模型
- 是否发行
- 序列长度和组的顺序

顺手修正一处：`docs/product.md:448` 写的「现行的合成序列（`docs/product.md:267`）」行号已经过期，而且仓库里其实还没有合成序列。改为指向 1b 一节。

## 核心做法

### 1. 测量开关

现状：五项改写都没有开关。下表是每项的插入点和开关的定义。

| 开关 | 改写在哪里 | 开关怎么做（只去掉这一项） |
| --- | --- | --- |
| `recall`（召回替换） | `WorldRecall.prepare` 插入本轮召回，`request` 把旧召回退休成空消息，并在不再准入时清除（`src/core/native/recall.ts:26,32,39`；调用点 `src/core/native/agent.ts:185,298-300`） | **本轮召回照常插入，只是不把旧召回退休成空消息。** 失绑、Memory 关闭或失效时的清理照旧。这样量的是「旧召回留在历史里」的代价，不是「少看材料」 |
| `retire`（状态退休） | `retireDynamicContext`，单一调用点是 `agent.ts:184` | 在调用点跳过。`retireLegacyPrompt`（`agent.ts:176`）照常执行 |
| `slim`（瘦身） | 准备阶段 `agent.ts:128-139,323`；落地阶段 `agent.ts:179-183`（`applyLifeHistory`） | 准备照做，跳过落地，不发 `compaction/prune`，也不替换工具结果 |
| `lifeTools`（Life 换工具） | `constrainLife` 里分开做两件事：`install` 遮盖声明，保存 selection；执行守卫另外调 `allows`/`denial`（`src/living/plan/tool-policy.ts:38,59,89`、`agent.ts:78,85,201,234`） | 只让 Life 分支的 `install` 不执行实际的 `restrict`。selection、租约、清理、回顾文件守卫和调用时的拒绝都保留 |
| `series`（重开请求系列） | Her World 在首步（`agent.ts:300`）和固定段变化时（`src/core/native/prompt.ts:128,143-149`）加 `startsRequestSeries:true` | 只撤掉 Her World 自己加的这个标记。rc.5 自己因为代次变化或工具变化而重开系列，照旧发生（`ASAR/dsh-agent-loop/lib/index.js:862,1039`）。只用于离线差异，不进付费对照 |

`lifeTools` 量出来的差值包含行为变化，不只是缓存代价：她看到更多工具，可能会去调用、被拒、再多走一步。所以汇总要分开报三样：工具声明的差异、被拒的次数、多出来的步数。

**开关怎么生效**：

- Core 启动时读 `CHATPET_MEASURE_OFF`（逗号分隔的开关名）。只有当 `DSH_HOME` 下存在测量启动器写入的 `measure-run.json`，而且里面的运行 ID 和环境变量 `CHATPET_MEASURE_RUN` 一致时，才接受这个值。条件不满足时，开关一律不生效，只打一条警告。所以普通 profile 就算继承了这两个环境变量，也不会进入测量模式。
- 开关名不认识时，Core 激活失败；测量启动器检查到 Core 没有激活，就退出这遍，不往下跑。
- 解析结果是一个只读集合，挂在 `host.native`（类 `CoreNative`，`src/core/native/conversation.ts:88`）上，各处只读这个集合。
- 生效时启动日志打一条警告，测量启动器把实际生效的开关写进这遍的结果。不在设置页显示：开关只在隔离运行里出现，所以不碰 `capabilityTable` 和设置页。

**开关全关时，请求必须逐字不变**：

- 在同一个 rc.5、同一个可见工作目录、固定时钟、同一份种子数据、固定工具调用 ID 和同一套脚本回复下，分别装未改动的 `v0.8.0` 和候选包，按逻辑步骤对齐，直接比较原始 POST 请求体。
- 环境变量未设置、设置为空值，两种情况各测一次。
- rc.5 会把真实工作目录写进必需的上下文，临时目录名随机的话，请求正文本身就会变（`ASAR/dsh-working-directory/lib/index.js:154`）。所以这个对比必须固定路径。

### 2. 捕获点：本机假服务和记录代理

现状：现有的假模型都在适配器上游，有的覆盖 `stream(options)`（如 `scripts/checks/check-native-workspace.mjs:45-50`），有的直接替换 `llm.stream`（`tests/core/usage-coverage.test.ts:163`）。它们都看不到适配器序列化之后的请求体。

rc.5 的接法已经在安装包源码里核实：

- 隔离 profile 的 `$DSH_HOME/profiles/desktop/cordis.patch.yml` 可以按条目 ID 覆盖。官方 Key 路由的条目是 `llm-deepseek`，插件是 `dsh-llm-deepseek-api-key`，provider 是 `deepseek-official`。字段是 **`baseURL`**（末尾三个字母大写），允许带端口的回环 HTTP 地址。证据：`ASAR/dsh-app-boot/lib/index.js:1311,1369,1827`、`ASAR/dsh-base/cordis.patch.yml:545`、`ASAR/dsh-llm-deepseek-api-key/lib/index.js:47`、`ASAR/dsh-llm-deepseek/lib/index.js:371,397,491`。
- 适配器走的是 **Anthropic Messages 协议**：向 `<baseURL>/v1/messages` 发 POST，带 `anthropic-version` 和 `x-api-key` 头，读 `message_start`、内容块、`message_delta`、`message_stop` 这些 SSE 事件（`ASAR/dsh-llm-deepseek/lib/index.js:462,629,1741,1884,2295`）。
- 覆盖示例（向已有条目写 `config` 会替换整份配置，必要的模型能力设置要一并写上）：

  ```yaml
  - id: llm-deepseek
    config:
      baseURL: http://127.0.0.1:<本遍端口>
      apiKeyEnv: CHATPET_MEASURE_TOKEN
  ```

新增 `scripts/measure/capture-server.mjs`，只绑定字面量 `127.0.0.1` 和本遍端口，只接受 `POST /v1/messages`，校验 `x-api-key` 是不是本遍的一次性令牌。它有两种模式：

- **假模式**（离线用）：按序列文件里的脚本回复，生成 Anthropic Messages 的 SSE 应答，包括文本、工具调用和用量，同时存下请求体。
- **代理模式**（付费用）：令牌校验通过后，把请求转发到固定的上游 `https://api.deepseek.com/anthropic/v1/messages`，并换上真实的 `x-api-key`。
  - **代理会读取主人环境变量里的真实 Key。** 这一点明确写出来。
  - Key 不落盘、不进日志、不进捕获文件。
  - 不跟随重定向。
  - 只保存明确列出的非凭证字段：请求体、应答里的用量、状态码、首个文本块时间、结束时间。

离线和付费用的是同一个捕获点，满足 `docs/product.md:246`。

**实验路由**：官方 API Key 路由，不是主人平时可能在用的账号登录路由（`deepseek-account` 用的是另一种认证头，见 `ASAR/dsh-llm-deepseek-account/lib/index.js:70,80`）。结果里写明这一点。

**模型**：rc.5 的本地目录里，Flash 的 ID 是 `deepseek-flash`，声明了 `systemPromptUpdate: in-history` 和 `toolUpdate: addition-only`（`ASAR/dsh-base/cordis.patch.yml:88`）。一旦改成回环地址，适配器就不再在线拉模型列表（`ASAR/dsh-llm-deepseek-api-key/lib/index.js:29,113,129`）。所以必须用目录里有的 ID，否则会丢掉这两项能力，提示词和工具的投影方式就跟着变了。

每次请求在结果里记下四样：路由、目录里的能力、线上发出的 `model`、实际生效的推理强度。服务端把模型别名解析到哪个版本看不到，标「未知」。

### 3. 隔离运行

新增 `scripts/measure/run-sequence.mjs`，每遍做这些事：

1. 建一套全新的空目录，用作 `cwd`、`HOME`、`DSH_HOME`、`DSH_AGENTS_HOME` 和合成伙伴工作区，路径固定成同一个可见名字。
2. 环境变量只给白名单，不继承 `...process.env`。离线时只给本地令牌。
3. 用指定 profile 把**本次 `pnpm pack` 打出的 `.tgz`** 装进隔离 profile，并核对实际加载的 Her World 来自这个包。参考 `scripts/install-dsh.mjs:59,258,408` 的 profile 接法，但不用它默认的 `her-world@版本` 包规格。
4. 写 `measure-run.json` 和覆盖配置。

隔离的搭法复用 `scripts/checks/check-native-usage.mjs:27,45`：隔离目录、关闭遥测、断言路径和宿主版本。但它后半段从仓库 `dist` 导入 Core、手工挂载服务的做法不能照搬，这里要走装好的包。

**先用假模式确认，所有预期的入口都走本遍的捕获点，才允许打开付费上游。** 判断方法：

- 适配器流的数量 = 捕获到的 HTTP 尝试数 = 账本行数，或者对不上的差额可以解释。
- 没有请求发往别的端点。

### 4. 合成序列

新增 `scripts/measure/sequence.json`，入库，内容全部是合成的，每句带 `SYNTHETIC_` 前缀。

**头部**写死这些条件：

- DSH `0.2.2-rc.5`
- 路由 `deepseek-official`
- 模型 `deepseek-flash` 和推理强度（拍板点 3）
- 生活时区、两天的合成日期、请求间隔
- 冷启动
- 重试口径（见第 5 节）

**步骤**依次是：

1. 第一天：约 6 句 QQ 主人消息。其中一句会引出一条可以丢弃的记忆，用来后面撤回。
2. 启用 Life 后的首个 home 回合，然后到期的 `planNext` 再触发一个后台回合。
3. 再一句主人消息。

   瘦身在新历史上不会触发：自主回合读状态默认已返回概览（`src/room/plugin.ts:155`、`src/living/plan/plan-tools.ts:135`、`src/living/economy/plugin.ts:541`），投影器跳过已有 `view` 或明确 `view: "full"` 的结果（`src/core/native/history-maintenance.ts:13`）。序列不为它播旧格式记录，只记录每遍的投影次数（预期为 0，见拍板点 6）。
4. 改动一份动态快照。比如换一个身体状态，让「状态退休」真的有快照可退。
5. 回顾：照 `scripts/lib/check-life-review.mjs:41,46,49,82` 的做法设回顾时间、准备日期和闹钟状态，在实例内触发 `deliver()`。完成以对应日期的写入回执和日记文件为准。
6. 第二天：约 6 句主人消息。其中一句让她忘掉第 1 步那件事，期望她调 `pet_memory_forget`。
7. 手动压缩：通过当前预设的 `compaction` 服务调 `compactNow()`（`scripts/lib/check-life-history.mjs:65-67`）。断言照 `check-native-usage.mjs:187` 的写法核对：`shadowedSeqs`、`compaction/summary` 和账本用途。
8. 10 个连贯性问题。

**怎么驱动**：

- QQ 主人消息走假 OneBot WebSocket，复用 `scripts/lib/check-messaging.mjs:26,52-53,71` 的对端和应答逻辑，但要通过装好的包里的 Channels 配置进入，不手工实例化 `createMessaging`。
- 每步都核对：账本入口是 `qq-owner`、home 是绑定的那个、私聊真的发出去了。
- 每一步都要等指定 home 的 `turn/end`，以及账本里对应的行和维护任务，然后再发下一句。这样主人消息不会插进后台回合中途。
- 压缩要记下是哪个触发源：手动、回顾后整理，还是 Memory 的轮数或空闲定时器（`src/living/plan/plugin.ts:278`、`src/memory/batch.ts:52,93`）。

**撤回怎么算成功**：

- 只看到工具调用名不算。要同时满足三条：
  - 工具返回成功结果；
  - `memory_id`、`expected_version` 对得上；
  - 之后的 Bank 召回里不再出现这件事。
- 序列需要 Memory 已配置并启用，Mnemosyne 走本机回环。
- 撤回没发生的那遍，花费照样计入，但不算「覆盖了撤回」的有效样本。

**有效样本**：一遍要同时满足以下各条才算有效：

- 确实出现过一份可退休的过时快照。基线和其他组要实际退休至少一份；关退休组按「有快照可退、实际退休 0 次、旧块仍在请求里」验收
- 撤回成功
- 压缩产生了摘要
- 没有作废的步骤

各组都要列出有效遍数、失败尝试和无法计价的金额。

被关掉的那项一律按「前提出现、改写没有发生」验收，不因为它没发生而判这遍无效。

### 5. 请求差异和付费对照

**请求差异**：新增 `scripts/measure/request-diff.mjs`。

- 按逻辑步骤对齐请求，把每次请求解析成结构化块：顶层的 `system` 和 `tools`、各条消息（角色加内容块），以及消息里的 `tool_addition`/`tool_removal` 和扩展字段。
- 找出相邻两次请求从哪一块开始不再是前缀关系，并区分「只是正常往后追加」和「中间有改动」。
- 离线跑 6 组：全开，以及五个开关分别关掉。
- `scripts/checks/check-context-payload.mjs` 可以作为辅助，交叉核对历史投影的字符差。

**付费对照**：新增 `scripts/measure/paid-ab.mjs`。

- **组和顺序**：四组是基线、关召回、关退休、关 Life 换工具，每组 3 遍。三轮里组的顺序轮换（拉丁方），每遍都用全新的隔离 profile。
- **硬上限**：
  - 每次转发上游之前，按剩余额度和这次请求的费用上界决定放不放行。费用上界 = 输入 token 全按未命中、峰时价 + `max_tokens` 全按峰时输出价。
  - 已放行但还没完成的请求，费用统一预留。
  - 算不出上界，或者应答里缺用量时，暂停，不自动继续。
  - 同一时间只允许一个 `measure:paid` 进程，靠锁文件保证。
- **试跑**：先跑基线第 1 遍，把实际花费乘以 12 和剩余额度比较。超出的话，停下来报告，由主人决定缩短序列还是加额度。
- **重试分三层**，每一层的花费都计入：
  - 适配器和宿主自带的重试，照常发生，原样记录。
  - 同一步失败的话，用新的平台消息 ID 重发 1 次。重发前先核对上一次有没有已经产生效果，避免重复回复（QQ 按消息 ID 去重，见 `src/channels/qq-inbox.ts:33,50`）。
  - 整遍作废后，用新 profile 重跑 1 次。
- **对齐**：以「运行、步骤、尝试、会话、请求序号」为键，把三样东西对起来：线上 HTTP 尝试、适配器流、账本行。不只按起止时间筛。
- **汇总**：
  - 计价用 `src/core/usage/totals.ts` 现有的逐行汇总和 `priceCall`。
  - 总输入 = 未命中 + 缓存读 + 缓存写，任何一项缺报，总输入就记「未知」。
  - 报告这些量的均值和极差：总输入、未命中输入、缓存读、输出、调用次数、总成本、被拒的工具调用、额外步数，以及两种首字时间（代理看到第一个文本块的时间、QQ 主人收到第一段的时间，后者给以后的注意力验收用）。
  - 各组和基线的差值，只当作「这条序列上的整体效应」，**不能把四项相加**。
  - 容差取基线组 3 遍的极差。
- **执行方**：付费运行由主人在自己的终端里执行（拍板点 2）。结果目录里是合成内容和数字，Agent 可以读。

### 6. 连贯性与结论

- 10 个问题在每遍末尾都问，这样各组的成本口径一致。但只把基线组第 1 遍的 10 个回答整理成 `coherence.md` 交给主人打 0–2 分，对应原文「答一遍」。其他各遍的回答留在结果目录，不打分。
- 真实用量检查点不在本方案的执行范围内。0.7.0 发行后主人正常用一周，自己看用量页，只回传 A/B/C 和「真实趋势与合成序列是否一致」（`docs/product.md:244`）。
- Claude 把差异报告、付费拆分、容差和连贯性整理成一页，和主人核对；成本侧结论写进 `docs/product.md` 的 1b 一节，需要记录理由的写进 `docs/decisions.md`。

## 改动范围

- 这一步是：改逻辑（测量开关，默认不生效时行为逐字不变），加新增脚本。

允许修改：

- **测量开关**：
  - `src/core/native/agent.ts`、`src/core/native/recall.ts`、`src/core/native/prompt.ts`：五个插入点
  - `src/living/plan/tool-policy.ts`：跳过 `install` 里的 `restrict`
  - `src/core/native/measure.ts`（新建）：解析环境变量、校验运行标记、生成只读集合
  - `src/core/native/conversation.ts`：在 `CoreNative` 上挂这个只读集合
- **测量脚本**（新建）：`scripts/measure/` 下的
  - `capture-server.mjs`
  - `run-sequence.mjs`
  - `request-diff.mjs`
  - `paid-ab.mjs`
  - `sequence.json`
  - `lib/*.mjs`
  - `fixtures/*.json`（固定的捕获样例）
- `scripts/lib/check-messaging.mjs`：只把假 OneBot 的对端和应答逻辑抽成可复用的函数，原有检查的行为不变。
- `package.json` 的 `scripts`：新增 `measure:diff`、`measure:paid`。不动 `exports`、`files`、`imports`。
- **测试**（新建）：
  - `tests/core/measure-switches.test.ts`：每个开关只去掉它负责的那一项；未设置、空值、没有运行标记、名字不认识，这几种情况各测一次。`slim` 用旧格式的默认完整结果做夹具（照 `scripts/lib/check-life-history.mjs:9`），验证开关跳过落地
  - `tests/measure/capture-server.test.mjs`：令牌校验、只接受指定路径、凭证不落盘
  - `tests/measure/request-diff.test.mjs`：用固定样例验证差异定位
  - `tests/measure/paid-ab.test.mjs`：用假上游验证逐请求放行、在途预留、单进程锁、试跑判断
  - `tests/behavior-list/measure-switches.test.mjs`，并在 `tests/behavior-list/index.json` 加一条：开关不生效时，请求组装和现在一致
- **文档**：
  - `docs/development.md`：测量命令和隔离要求
  - `docs/architecture.md` 5.9.2：开关的定义和捕获点
  - `docs/product.md`：修正第 448 行；1b 的结果和结论（付费跑完后写）
  - `docs/decisions.md`：拍板记录

必须复用：

- `scripts/checks/check-native-usage.mjs` 的隔离目录和宿主版本断言
- `scripts/lib/check-messaging.mjs` 的假 OneBot
- `scripts/lib/check-life-history.mjs` 的瘦身前提和 `compactNow`
- `scripts/lib/check-life-review.mjs` 的回顾触发
- `scripts/checks/check-native-life.mjs:86,102` 的 Life 触发
- `src/core/usage/totals.ts` 和 `src/world/usage.ts:priceCall`

不做：

- 不改任何改写的逻辑
- 不发行新版本
- 不在主人的日常环境里运行
- 不读主人的真实账本、配置或用量
- 不把捕获内容和回答放进仓库
- 不加设置页提示
- 不做安全网脚本（行为清单处置、C4/C5 骨架、复现、盘点），另写方案

提交拆分（每个提交不超过 15 个文件、600 行；`dist/src/**` 不计入）：

1. **测量开关和单元测试。** 约 8 个文件、350 行：`measure.ts`、`conversation.ts`、`agent.ts`、`recall.ts`、`prompt.ts`、`tool-policy.ts`，测试，以及构建产物。
2. **行为清单条目和「开关全关时逐字不变」的对比脚本。** 约 4 个文件、250 行。
3. **捕获服务和请求差异脚本**，带固定样例测试。约 7 个文件、550 行。
4. **隔离运行和 QQ 入口走通**（装包、假 OneBot、对齐）。约 5 个文件、500 行。
5. **序列里的后台步骤**（Life、快照、回顾、撤回、压缩）和有效样本判断。约 4 个文件、500 行。
6. **付费对照**（放行、预留、锁、轮换、汇总）和测试。约 4 个文件、450 行。
7. **文档**：开发说明、架构、产品第 448 行，以及离线差异报告的结论。

付费跑完后，再单独提交 `docs/product.md` 的结果和结论。

## 特殊情况

1. **开关名写错**：Core 激活失败，测量启动器退出这遍，不会当成全开继续跑。
2. **普通 profile 误设了环境变量**：没有匹配的运行标记，开关不生效，只打一条警告。
3. **撤回没发生，或撤回失败**：花费计入，但这遍不算有效样本。3 遍里有 2 遍没发生的话，评审时说明，必要时改写那句话后重跑。
4. **退休没被触发**：基线这遍不算有效样本，脚本报出缺了哪个前提。这时先修序列，不进付费。
   **瘦身意外触发**：说明有旧格式结果进了新历史，和拍板点 6 的前提不符。停下报告，不进付费。
5. **一遍中途失败**：按第 5 节的三层重试处理，每次尝试的花费都计入，重跑同样受额度约束。
6. **超额**：
   - 逐请求放行时，一旦额度不够，就停在这次请求之前。
   - 已完成的组照常汇总；没跑完的组标「未测」，不外推。
7. **服务端缓存和组序**：每遍都在本地冷启动，三轮里组序轮换，并记录每遍实际的命中数。
8. **峰谷时段**：比较以 token 为准，金额按实际时段计，只作参考。
9. **服务商不报缓存**：这遍的命中指标标「不适用」，总输入记「未知」（`docs/product.md:290`）。
10. **DSH 升级**：序列写死了 rc.5。宿主升级后，先重跑请求差异和「用量全覆盖」两项，差异位置变了就停下复核（`docs/product.md:287`）。
11. **数据边界**：
    - 隔离运行从空目录启动，环境变量走白名单，先用假模式确认没有请求流向别处。
    - 不使用任何真实数据，包括隔离副本里的真实数据。
    - `.cache/measure/` 只是被 Git 忽略，不等于不落盘。用完由主人决定删不删。
12. **打包**：`scripts/measure/` 不进发行包，`package.json` 的 `files` 不变。开关代码随以后的包一起发出，但没有运行标记时不会生效。

## 概念与扩展检查

- **新概念：测量开关。**
  - 拥有者是 Core。启动时定下来，只读，经 `host.native` 提供给各处。
  - 写进 `docs/architecture.md` 5.9.2。
  - 开关名要和已有的名字对齐：前三个对应 `docs/architecture.md:601` 里的「召回替换、状态退休、旧工具结果投影」；`lifeTools` 和 `series` 引用 `docs/architecture.md:640`。
- **词表**：只读的 R8 报告里没有覆盖这五个名字的现成词表，作为一组新词登记。
- **层间**：living 读 `host.native` 是向下调用。不新增事件，不新增能力状态行。
- **存储**：不新增伙伴的持久格式。捕获文件、回答和评分表属于测量产物，放在 `.cache/measure/`。

## 拍板记录

1. **测量开关的形式**
   - 推荐：**A** 环境变量 `CHATPET_MEASURE_OFF`，加上 `DSH_HOME` 里的运行标记双重校验，由 Core 解析，默认不生效。改动最小，普通 profile 就算继承了环境变量也不会误开。
   - 备选：**B** 单独打一个测量专用包，开关在构建时写死。主线不带开关，但要多一条构建流程。
   - 决定：按推荐（2026-11-28 主人：「全部按推荐」）
2. **付费额度、账户、Key 经手和由谁运行**
   - 推荐：
     - 1b 硬上限 ¥50，逐请求放行；阶段 0 总额度 ¥60，含一期 ¥5 的授权上限，以及二期隔离验收的实际花费。
     - 先试跑一遍，估算超额就停下来问你。
     - 授权人是主人；用 DeepSeek 官方 API Key 路由。
     - 由你在自己的终端里运行 `pnpm run measure:paid`，代理从你的环境变量里读 Key，转发时换上去，不落盘。
   - 理由：按 40 次调用、每次输出 1,000 token 粗估，见下表。上下文长度和命中率都是假设，靠试跑来校准。

     | 每次平均总输入 | 命中率 | 每遍（谷时到峰时） | 12 遍 |
     | --- | --- | --- | --- |
     | 30,000 | 90% | ¥0.30–0.60 | ¥3.6–7.2 |
     | 30,000 | 50% | ¥0.77–1.54 | ¥9.2–18 |
     | 60,000 | 20% | ¥2.09–4.18 | ¥25–50 |

   - 备选：额度另定；或者由 Agent 在本机隔离 profile 里运行（Key 需要你预先放进环境变量，这种做法目前没有授权先例）。
   - 决定：按推荐（2026-11-28 主人：「全部按推荐」）
3. **实验用的模型和推理强度**
   - 推荐：rc.5 目录里的 `deepseek-flash`，用 DSH 默认推理强度，走官方 API Key 路由。目录里的 ID 才能保留 `in-history` 和 `addition-only` 两项能力，结果要能代表日常请求的形状。
   - 备选：另跑 Pro。和 Flash 相比，未命中贵 4.5 倍，缓存读贵 7.5 倍，输出贵 3.4 倍，不放在第一轮。
   - 决定：按推荐（2026-11-28 主人：「全部按推荐」）
4. **是否发行**
   - 推荐：不发行。测量用本地 `pnpm pack` 打的包；开关代码合进 main，随下一个单位一起发出。1b 的止步状态本来就是「日常会话行为仍由上一个发行版负责」（`docs/product.md:261`）。
   - 备选：发一个只含开关的小版本。
   - 决定：按推荐（2026-11-28 主人：「全部按推荐」）
5. **序列长度和组序**
   - 推荐：两天约 12 句主人消息，加上 Life、快照变化、回顾、撤回、压缩和 10 个问题；三轮里组序按拉丁方轮换。这样能覆盖每项改写的触发前提，单遍成本也可控。
   - 备选：更长，接近一天的真实量，成本和时长按比例增加；或者固定组序，那样服务端缓存预热会混进差值。
   - 决定：按推荐（2026-11-28 主人：「全部按推荐」）
6. **瘦身的测量口径**（执行时 Codex 发现，Claude 核实）
   - 事实：瘦身只投影旧版默认返回完整状态的结果；0.8.0 的自主回合默认已返回概览，新历史里不会触发（`src/room/plugin.ts:155`、`src/core/native/history-maintenance.ts:13`）。原有效样本条件「基线必须发生瘦身」达不到。
   - 推荐：记零触发。有效样本删掉瘦身一条；开关正确性用旧格式夹具单独验证；离线 6 组照跑，`slim` 组应与基线相同；付费对照去掉瘦身组，改为 4 组 12 遍。「瘦身在新历史上不触发，只对迁移前的旧记录有用」作为一条成本侧结论，交安全网评审决定去留。
   - 备选：每遍播一条合成的旧格式 Life 记录，保留原样本条件，报告标明人造前提。一条记录的节省多半低于三遍之间的波动。
   - 决定：按推荐（2026-11-28 主人：「记零触发，付费改 4 组」）

## 验收

### 快测

```bash
pnpm run build
```

然后跑：

- `node --test dist/tests/core/measure-switches.test.js tests/measure/*.test.mjs tests/behavior-list/measure-switches.test.mjs`
- `pnpm run check:arch`

### 逐字对比

在 rc.5 上，固定路径、时钟、种子数据和工具 ID，分别装 `v0.8.0` 和候选包，开关不生效，比较原始 POST 请求体：必须完全相同。

### 离线

```bash
pnpm run measure:diff
```

在 rc.5 上用假模式跑 6 组，Claude 核对四件事：

- 适配器流数、HTTP 尝试数、账本行数对得上
- 每项改写的差异位置符合预期
- 关掉某项后，它自己引起的差异消失（`series` 只核对 Her World 的标记消失）
- `slim` 组和基线逐步相同，各组投影次数都是 0
- 有效样本条件都满足

### 门禁

合并前跑一次：

```bash
pnpm run verify
pnpm run build && pnpm run test:behavior-list
```

### 付费（主人操作）

在自己的终端里设好 Key，然后运行：

```bash
pnpm run measure:paid
```

先试跑一遍，确认估算在额度内再继续。全部跑完后，把结果目录路径告诉 Claude。

### 连贯性（主人操作）

给 `coherence.md` 里的 10 个回答打分。

### 结论

Claude 整理一页成本侧结论，和主人核对后写进 `docs/product.md`。

## 挑刺采纳情况

Codex 只读挑刺一轮，以下都已采纳：

- **协议和配置**：rc.5 的适配器走 Anthropic Messages 协议，不是 OpenAI；配置字段是 `baseURL`；条目 ID 是 `llm-deepseek`；改成回环地址后不再在线拉模型列表，所以模型改用目录里的 `deepseek-flash`；写明实验用的是 API Key 路由。
- **开关定义**：
  - `recall` 只停退休，保留本轮插入和清理。
  - `retire` 保留旧版清理。
  - `slim` 要求序列真的触发投影。（执行时发现新历史不触发，改为记零触发，见拍板点 6。）
  - `lifeTools` 只跳过 `restrict`，并分开报告行为差异。
  - `series` 只撤 Her World 自己的标记。
- **逐字不变**：改为在固定路径、时钟和工具 ID 下比较 `v0.8.0` 和候选包的原始请求体。
- **隔离**：用运行标记双重校验；装本次打的包并核对来源；从空目录启动，环境变量走白名单；先用假模式确认请求不流向别处。
- **触发入口**：
  - Life 改用首个 home 回合加到期的 `planNext`。
  - 回顾照现有做法在实例内 `deliver()`，合成日期写进序列。
  - 压缩要记下触发源。
  - 撤回以工具成功加 Bank 不再召回为准。
  - 加了有效样本规则。
- **Key 经手**：明确写出代理会读真实 Key；DSH 只拿本遍令牌；固定上游，不跟随重定向，只保存列出的字段。
- **硬上限**：改为逐请求放行、预留在途费用、单进程锁；拍板点 2 附上成本估算表。
- **重试与对齐**：分三层重试；按运行、步骤、尝试、会话、请求序号对齐；首字时间分两种。
- **汇总口径**：总输入按三个字段相加，缺一项记「未知」；组序轮换；差值不可相加。
- **连贯性**：回到原文「改动前的版本答一遍 10 题」，主人只打 10 个分。
- **结论范围**：1b 只出成本侧结论，阶段 0 的 A/B/C 留给安全网评审。
- **漏列的文件**：`CoreNative` 在 `conversation.ts`；取消了设置页提示，不碰 `capabilityTable`；行为清单要有真实的测试入口；升级后要重跑的检查补上「用量全覆盖」。
- **提交拆分**：拆成 7 批，并给出每批的预估。
- **范围变化**：补上序列长度一项，以及第 448 行的修正。

## 执行结果

- 测量开关、隔离打包和回环捕获沿用原方案。操作入口和额度核对步骤见[开发说明](../development.md#成本基线测量)。
- 必须修 1–3 已落实到 `capture-server.mjs`、`budget.mjs`、`statistics.mjs` 和付费命令。非 200 独立零结算；429／5xx 在同一步连续三次才暂停。200 断流或缺有效最终输出用量时保留预留。共享账本与核对命令经临时用户目录验证。
- 必须修 4 已落实到 `paid-ab.mjs`。基线第 1 轮的首个有效遍出评分表并外推；两次无效或外推超额均在下一组前退出，失败花费保存在报告和累计已花中。
- 必须修 5 已落实到 `run-sequence.mjs`、`confinement.mjs`、`profile.mjs`、`memory-port.py` 和 `worker.mjs`。三个服务端口由父进程选定，子进程直接探测第四个端口。合成 Mnemosyne 已在指定端口通过健康检查。
- 必须修 6–8 已落实到 `scenario.mjs` 和 `qq.mjs`。记忆目标取自成功回执，按 ID 精读和关键词召回核验撤回；QQ 记录首段时间，等对应批次发送结束、回执收齐；回顾整理最长等 300 秒。两项建议修已完成，逐流核对账本入口，系列标记取最近的登记栈帧。
- 必须修 9 已落实到 `sequence.json` 和驱动。回顾后定下次日闹钟，手动压缩后回到 Life 检查房间，再问刚做了什么、为何去做。仍为 10 题，第 1 题的假答分两段，离线命令逐组核对完整答案。
- 本轮 `pnpm run build` 通过；方案快测 28 项通过、0 失败；`pnpm run check:arch` 两类基线新增均为 0。测试使用合成 profile 和回环假上游。
- 沙箱外待 Claude 复跑三项。预期 `measure:diff` 六组全有效，各 40 个流、40 次 HTTP、40 行账本，瘦身投影全为 0；`byte-compare.mjs` 未设置和空值各 40 对 POST 逐字一致；`--confined-fake` 六组同样对齐，各遍 `errors`、`blocked` 为空，`portProbe.denied` 为真且原因为 EPERM 或 EACCES。40 为旧序列 37 加新 Life 回合的两个工具请求和一次文本请求，属于预期值。
- 真实付费、人工评分与合并前门禁尚待相应检查点。本次工作区保留实际改动，按顺序补丁交付。
- 第二轮已修第 10、11 条，记录 remember 成功回执数，回执不唯一时跑完后判为无效，并删除旧额度账本迁入逻辑、对应测试和说明（构建通过，指定快测 29/29 通过，架构检查两类新增均为 0）。

## 审查结论

第一轮验收（Claude，2026-11-28）。Codex 独立审查（`codex exec review --base main`）加 Claude 逐条回读代码。快测 14/14、`check:arch` 新增 0；沙箱外复跑 `byte-compare.mjs`，未设置和空值各 37 对 POST 逐字一致，默认不生效时请求组装不变已确认。下面 9 条都在 `scripts/measure/` 内，不动 `src/`，修完再进付费。

### 必须修

1. **上游一次非 200 就停掉整个付费运行**：`scripts/measure/capture-server.mjs:85-88` 把非 200 当异常抛出，`scripts/measure/lib/budget.mjs:57-58` 按 `unknown-usage` 停住，并保留整份预留。停住后每次 `reserve` 都直接抛错（`budget.mjs:43`），适配器自带重试和 `qq.mjs:32-56` 的逐步重发全部变成 502。方案第 5 节写的三层重试在付费模式下实际只剩整遍重试，而整遍重试也会被 `paid-ab.mjs:30` 打断。触发条件：一次 429 或 503。影响：整个实验中止，而且下一次启动会被 `budget.mjs:32-33` 拒绝。改法：上游返回非 200、还没开始转发正文时，按零计费结算，释放这份预留，同时把状态码记进 `http.jsonl`。429 和 5xx 不停，交给原有重试；同一步连续 3 次非 200 再停。其他 4xx（401、402 等）停住，但不保留预留。收到 200、正文中途断开的，维持现在的「保留预留、暂停」。测试补上「429 后重试成功，额度只计成功那次」和「401 停住、无预留」。
2. **额度账本按工作树分开存，而且没有核对出口**：`paid-budget.json` 放在 `join(repo,'.cache/measure')`（`run-sequence.mjs:16`、`paid-ab.mjs:49`），锁却是按用户共享的（`paid-ab.mjs:47`）。主人先在这个工作树试跑，合并后再从 `main` 跑，已花金额就会从零算起，合计可能超过 ¥50。另外，中途断开、Ctrl-C 或第 1 条里的停住，都会留下预留或 `stopped`，之后 `budget()` 永远拒绝加载。`docs/development.md` 只说「先按原结果与账单核对」，没有提供记下核对结果的办法，主人只能手改这份唯一守住上限的文件。改法：账本放到按用户共享、不随工作树变化的固定位置，结果目录仍按工作树。另加一个核对命令（比如 `pnpm run measure:paid -- --reconcile`）：列出未结的预留和停住原因，主人输入账单上的实际金额（≥0），计入已花并清掉预留和 `stopped`。锁文件残留时给出明确提示。`docs/development.md` 写清这两步。
3. **最终输出用量缺失时按 0 结算**：`capture-server.mjs:33-34` 把 `message_start` 和 `message_delta` 里的用量合进同一个对象。`message_start` 带的初始 `output_tokens:0` 会被保留下来；如果最后的 `message_delta` 没带输出用量，`budget.settle` 就按零输出释放预留，已花金额被低估，上限跟着失守。改法：输出用量只认 `message_delta` 的值，缺失或无效时记 `unknown-usage`，走第 2 条的核对出口。
4. **试跑外推只看第一次尝试**：`paid-ab.mjs:21-29` 只在基线第 1 轮第 1 次尝试后做外推，并且用这次尝试生成 `coherence.md`。如果这遍中途失败，外推用的是不完整的开销，评分表全是「本遍未回答」；第 2 次尝试即使跑完全程、外推超额，也不会再检查。改法：外推和评分表都用基线第 1 轮第一个有效遍；两次尝试都无效就停下报告，不进其余组。失败尝试的花费照记，并计进外推的已花金额。
5. **付费子进程能连本机所有回环端口**：`scripts/measure/lib/confinement.mjs:15` 放行了 `localhost:*`。付费时真实模型可以调 shell 工具，能连到主人正在运行的 DSH 或本机其他服务（包括本机代理）。`traceAdapter` 只拦 JavaScript 适配器的请求，所以假跑 `blocked` 为空，证明不了这一点，违反「不碰个人工作区」（`AGENTS.md` 项目规则）。改法：由父进程预先定下本遍的捕获、Mnemosyne、假 OneBot 端口，规则只放行这几个端口；某个端口没法预先指定的，停下报告。`--confined-fake` 里加一项：起一个无关的合成监听端口，确认从子进程连它会被拒。
6. **撤回目标按原句全文匹配**：`scripts/measure/lib/scenario.mjs:36,158` 用 `content.includes(seq.fact.slice(10))` 找要撤回的记忆。真实模型只要换个说法保存（比如「主人的临时风铃编号：青杏七号」），`fact` 就是 undefined，撤回必然判失败，这遍无效。四组十二遍可能全部作废，钱白花。改法：从 `remember` 步 `pet_memory_remember` 的成功回执里取 `memoryId` 和版本作为撤回目标。撤回后检查：按这个 ID 召回不到，非 `pet_context` 记录里也不再出现「青杏七号」。
7. **多段 QQ 回答只收到第一段**：`scripts/measure/lib/qq.mjs:58-62` 看到第一条投递就截取答案。`src/channels/qq.ts:134-142` 按 `planReply` 分段，逐段 `await` 发送，后几段可能在截取之后才到。这样评分表里的回答被截断，迟到的段还会算进下一题的首段时间和答案。改法：第一段到达时记延迟；等这条输入对应的发送全部完成（以 Channels 的投递终态或收件箱回执为准）再收集答案、进入下一步。
8. **回顾后的 Memory 整理只等 30 秒**：`scenario.mjs:150` 的 `until` 用的是默认 30 秒（`qq.mjs:5`），而这一步要调真实模型做摘要。代理和其他模型步骤都允许 300 秒。一次正常、耗时 40 秒的摘要就会让已经付过钱的整遍作废。改法：和其他模型步骤一样等 300 秒，或者监听维护任务的终态。
9. **10 道评分题没有覆盖完成标准**：`docs/product.md:243` 要求覆盖「刚才在干嘛」「为什么去做」「前一天聊过的事」「撤回的事别再提」。`scripts/measure/sequence.json` 里的 q01–q10 只有前一天的事实、回顾和撤回，前两类一题都没有。这一遍评分是付费跑出来的，跑完才发现缺题就得重跑。改法：在问题前加一个第二天的 Life 回合，把两道重复的物件题换成「你刚才在做什么」「为什么去做」，总数还是 10。改了序列以后，重跑 `byte-compare.mjs` 和 `measure:diff`，并更新执行结果里的计数。

### 建议修（不挡合并）

- `run-sequence.mjs:44-46` 的 `reconcile` 没有核对 `row.entry`，而 `statistics.mjs:19` 正是按 `entry === 'life'` 算生活步数。建议按步骤核对预期入口。
- `scripts/measure/lib/trace.mjs:69` 按 `['agent','prompt']` 的顺序在调用栈里找拥有者，而 `agent.ts` 会调用 `registerWorldPrompt`，所以固定段的标记会被记到 `agent` 名下。合计仍然是对的（关系列组两处都是 0），但分不开来源。建议取离登记位置最近的那一帧。
- `capture-server.mjs:97` 的 `catch` 不记原因，建议在记录里加一个错误代码（不含正文和凭证）。
- `capture-server.mjs:82-83`：下游提前断开时，代理还会把上游读完。好处是用量能算清，代价是计费比日常略高。可以保持现状，在结果里说明。

### 复查（第二轮）

上面 9 条和两条建议修已复查通过：快测 28/28，`check:arch` 新增 0；沙箱外 `measure:diff` 六组有效，每组 40 流、40 账本，`blocked` 为空；`byte-compare.mjs` 未设置和空值各 40 对一致；`--confined-fake` 六组有效，每遍 `portProbe` 都是 `EPERM`。返工新引入两处，必须修：

10. **记忆回执不唯一时整遍中止**：`scripts/measure/lib/scenario.mjs:193` 用 `assert.equal(targets.size,1)` 判断，回执不唯一就抛错，`worker.mjs` 收到后跳过之后所有步骤。真实模型没调 `pet_memory_remember`，或者调了两次，这一遍就停在第 3 步，后面的成本和 10 道题都拿不到。这违反特殊情况 3「撤回没发生，花费计入，但不算有效样本」。改法：回执不唯一时记下回执数（例如 `evidence.rememberReceipts`），`fact` 留空，接着跑完；由 `validate` 判这遍无效。补一个测试。
11. **旧账本迁入是没有批准的兜底**：`scripts/measure/lib/budget.mjs` 的 `adoptLegacyBudget` 和 `paid-ab.mjs` 的 `legacyFile`，迁移的是工作树里的 `.cache/measure/paid-budget.json`。付费从来没跑过，主 checkout 和这个 worktree 都没有这个文件，按规则这段迁入代码应当删掉，连同对应的测试和文档说明。
