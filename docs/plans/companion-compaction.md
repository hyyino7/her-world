# 伙伴压缩（模板批）

- 级别：大改（跨 Core、Memory 和预设声明；改 `cordis.patch.yml` 和 `scripts/checks/check-release.mjs`，两者都在高风险名单里）
- 状态：已确认（主人 2026-11-29「全部按推荐」）

## 目标与外部变化

主人 2026-11-29 在 0.10.0 上试用，反馈两件事：她的思考仍是英文；记忆里把主人写成「他做了什么」。

0.10.0 换了身份、工具和会话资格，但压缩和后台记忆整理仍用 DSH 自带的英文编程模板。模板开头是 "You are now acting as a compaction engine for this AI coding assistant"，要求按 "the user's goals" 整理，并用 "concise English engineering prose" 写（`DSH:dsh-compaction-basic/src/summarizer.ts:32-66`）。这份摘要有两个去处：

- 写回会话，换掉被压缩的那一段（`DSH:dsh-compaction-basic/src/region.ts:410-420,506-509`）。
- 由 `memory-batch` 存进记忆库，成为 `pet_summary` 记录（`src/memory/batch.ts:52-58,81`、`src/memory/provider.py:530-545`）。之后在 Memory 可用、来源有效、排名和预算都允许时，会被回想取回（`src/memory/provider.py:468`、`src/core/native/agent.ts:285-299`）。

**「他」和英文思考都来自这份模板，目前只是待验证的假设。** 源码能证明模板是英文的、第三人称的，但证明不了主人看到的「他」就出自 `pet_summary`，也证明不了还没压缩过的会话里，英文思考是这份模板造成的。这一批改完后由主人试用来确认。

改完后外部能看到的变化：

- 在「当面」「生活」会话里，压缩摘要改用中文第一人称：「我」是她自己，提到主人时明确写主人，每句要紧的话写明是谁说的。覆盖手动 `/compact`、步前压力压缩、溢出重试、换模型压缩、空闲整理和晚间回顾后的整理。
- 存进记忆库的新摘要带上模板标记。没有标记的旧摘要（0.10.0 及更早、标准预设时期、来源说不清的）留在库里，不再参与回想（拍板点 3）。
- 标准预设的请求逐字节不变。guest 出厂就没有压缩引擎（`cordis.patch.yml:24-31`、`DSH:dsh-web-app/cordis.patch.yml:576-583`），本批起不再为 guest 排后台整理（拍板点 6）。guest 召回同一个记忆库，所以同样取不到旧摘要。
- 和 `codex/thinking-zh` 上的身份句改动（`9a03121`、`fdb9d64`）一起发 0.10.1（拍板点 5）。

## 范围变化

本单位原定四件事（[产品阶段 1「伙伴压缩」](../product.md#阶段-1伙伴身份)）：伙伴压缩服务加落盘替换接口（这一批先用会话里已有的文字）；压力、溢出、换模型改用中文模板；`memory-batch` 只用 `serviceFor`；按 compactionId 对账并定下 K。原决定把压缩分成两条路，「只改 `summarize()`」不能当最终方案（[决定](../decisions.md)第 352 行）。

本批推荐做后三件，第一件和 K 延期（拍板点 1）：

1. **替换或延期了什么。**
   - 延期：落盘替换接口；当面、guest 会话闲置后按 K 轮精确保留；C12 里「替换前后发生撤回，下一次请求不能再带失效内容」这一部分。
   - 这几项留在阶段 1，是本单位的第二批，不并进阶段 3。数值表里的 K 继续写「待定」。
   - 「压缩时撤回会把失效内容留在会话上下文里」是从基础引擎沿用下来的现状，这一批不改变它，也不加重它。
   - 阶段 2「渠道凭证」依赖伙伴压缩。按产品规划，要等第二批交付才开始。
2. **当前闭环怎么验收。** 见「验收」：
   - 用假模型核对两种伙伴预设下所有压缩路径都用中文模板；
   - 标准预设请求字节不变；
   - 新摘要按引擎记下的身份打标，恢复路径也一样；
   - 旧摘要不再被召回；
   - 后台整理只接受同一 compactionId 成功结束的摘要；
   - C4 三条基准通过。
   - 真实模型的思考和称呼由主人在隔离机上试用确认。
3. **原完成标准还算不算数。** 「本单位的检查全部通过」改为本批检查全过：C3 全部，C12 中 compactionId 对账那一部分。真实流程照做，但两个人说话、问是谁说的这一步，只能由真实模型验证（见「验收」）。降级往返照做两种，另加 0.10.0 这条同预设基准。
4. **对应哪个已确认的用户场景。** 主人 2026-11-29 的试用反馈：思考是英文；记忆里把主人写成「他」。

## 改动范围

- 这一步是：改逻辑

### 允许修改

**引擎**
- `src/core/companion-compaction.ts`（新）：继承 `BasicCompactionEngine`，只重写 `summarize()`。每产出一份摘要，就记一条模板身份凭证（见下方「模板身份」）。
- `src/core/plugin.ts`：新增 `{companionCompaction: true}` 配置分支。在该项自己的 `ctx` 上执行 `ctx.plugin(CompanionCompactionEngine, {})` 后提前返回，配置键不传给基础引擎（基础引擎的配置校验会拒绝未知键，`DSH:dsh-compaction-basic/src/config.ts:38-43`）。写法照 `companionPreset` 分支（`src/core/plugin.ts:22-25`）。
- `src/core/companion-presets.ts`：组合检查分别核对身份子项和引擎子项，并核对实际拿到的压缩服务是 `CompanionCompactionEngine` 的实例（`:21-38`）。两项都叫 `her-world/00-Core`，现有按模块名去重的检查分不开它们（`:31-33`）。
- `cordis.patch.yml`（**高风险**）：两份伙伴预设压缩组里的 `compaction-basic` 子项，改指 `her-world/00-Core` 的新分支（`:46-55`、`:70-79`）。组的 `isolate` 和另外两个子项不动。
- `scripts/checks/check-release.mjs`（**高风险**）：发行检查对预设声明逐字比较，并要求第一个子项是基础引擎（`:37`），改成新的声明。`check:package` 复用这段检查（`scripts/checks/check-runtime-package.mjs:37-43`），一并通过。
- `package.json`、`pnpm-lock.yaml`：把 `@deepseek-ai/dsh-compaction-basic` 加进 `peerDependencies` 和 `devDependencies`，版本对齐已有的 DSH peers（`package.json:128-141`）。不碰 `exports`、`files`、`imports`。
- `src/presentation/images.ts`：新开发依赖带入 dsh-attachment 的严格类型，附件端口参数收窄到已校验的四种图片类型，不改行为。

**后台整理**
- `src/memory/batch.ts`：
  - 去掉退回全局压缩服务的路径（`:39`）。
  - 「生成新摘要」才需要引擎。已有且可验证的摘要，没有引擎也照常提交。
  - 恢复摘要按 compactionId 对账（见下方「对账」）。
  - 写记忆库时带上模板身份。
  - 入队时，会话的预设组合里没有压缩服务就不排队；已排的这类旧行清零一次，原因写 `no_compaction_service`（`:22-31`）。
- `src/memory/provider.py`：
  - `summary()` 新增可选参数 `template`，有值时写进 metadata（`:530-545`）。不传也能调用，兼容旧调用方。
  - 回想时，`pet_summary` 通道的 `metadata_match` 加上当前模板值（`:468`），相关性查询和最近记录查询都生效。
- `arch/storage.json`、`docs/architecture.md` 第 4 节：登记模板身份凭证这个新 Core kind，拥有者 Core，写入者 Core。

**测试与检查**
- `tests/behavior-list/companion-compaction.test.mjs`（新），加进 `tests/behavior-list/index.json`。
- `tests/behavior-list/fixture.mjs`：给共用 fixture 的 `agentPresets` 加上 `serviceFor`（`:130-136`）。
- `tests/behavior-list/policy-life.test.mjs`（`:215-219,261-275`）、`tests/behavior-list/channels.test.mjs`（`:76-80,104-114`）：正例改为从预设注册表取引擎，另加「全局有、预设没有」的反例。
- `tests/memory/`：模板标记、回想过滤、可选参数兼容。
- `scripts/measure/lib/preset-requests.mjs`（`:25-26,61-70`）、`scripts/measure/companion-requests.mjs`：真的触发一次压缩请求再断言，现在只聊一句就返回。
- `scripts/checks/downgrade-roundtrip.mjs`、`scripts/checks/lib/c4-*.mjs`：
  - 加同预设基准流程。现在 worker 的版本正则不认 `0.10.1`（`scripts/checks/lib/c4-worker.mjs:82-109`）。
  - 加「压缩后降级续聊」。

**文档**
- `docs/architecture.md`：第 10 节压缩的现行做法、宿主能力表（`:839`）、第 4 节新 kind。
- `docs/product.md`：本单位分两批，当前状态。
- `docs/portability.md`：外置 `memory.serviceEntry` 的 provider 要同版更新。
- `docs/release/notes.md`：发布前改成 0.10.1。

### 必须复用

- `BasicCompactionEngine` 文档写明的唯一定制点 `summarize()`（`DSH:dsh-compaction-basic/src/index.ts:107-113,270-279`）。区间选择、落盘替换、步前压力、溢出重试、换模型计量、取消、锁、组内裁剪器的查找，全部沿用基础引擎。
- 中文版 `summarize()` 照搬 `summarizeWithLlm` 的调用（`DSH:dsh-compaction-basic/src/summarizer.ts:125-180`），只换最后那条指令。以下这些都要保住：
  - 目标模型的选择和模型策略覆盖，照抄 `resolveTargetPolicy`（`config.ts:118-139`）；
  - `toolHistory`、工具清单、取消信号、`purpose: 'compaction'`、`maxTokens`；
  - 出错、取消、截断时的失败闭锁，空文本和非文本输出要拒绝，照抄 `summaryText`、`finishError`（`summarizer.ts:197-220`）；
  - 返回 `rawOutput`、`llmStreamCall`、`usage`。
- 两处不照抄：
  - 失败路径不用 rc.5 才有的 `LlmError.fromFailure()`：开发 SDK 是 rc.1，类型检查过不了（`node_modules/@deepseek-ai/dsh-llm/lib/types/index.d.ts:63-72`）。统一抛带 `cause` 的普通错误，只有这一种写法，不留兜底分支。
  - 不导入 `deepFreeze`，免得多一个直接依赖。
- 照抄的部分在文件头注明来源，并在 `THIRD_PARTY_NOTICES.md` 补上 DeepSeek Harness 的版权和许可（`DSH:dsh-compaction-basic/LICENSE`）。
- `BlockAssembler` 从 `@deepseek-ai/dsh-llm` 导入（`DSH:dsh-llm/src/index.ts:54`）。
- `agentPresets.serviceFor(agent,'compaction')`（`src/memory/batch.ts:38`）。
- 记忆库现有的幂等键 `pet:summary:{session}:{seq}`（`src/memory/provider.py:542`）。
- 测量：`scripts/measure/request-diff.mjs:116-145` 识别最后一块和检查点；`scripts/measure/lib/byte-compare.mjs:4-25` 比较字节；`scripts/checks/check-native-usage.mjs:159-163,187-209` 提供模型路由和压力夹具。

### 模板身份

- 凭证绑定到 DSH 的一次压缩事务，不只看正文。基础引擎在调用 `summarize()` 之前，会先往会话里写 `compaction/start`，里面带新生成的 `compactionId`（`DSH:dsh-compaction-basic/src/region.ts:204-210,221-230`）；之后写的 `compaction/summary` 也带同一个 `compactionId`（`:491-492`、`DSH:dsh-compaction/src/types.ts:34-38`）。
- 引擎在 `summarize()` 里读出本次 `compactionId`：即本会话最新一条还没有对应 `compaction/end` 的 `compaction/start`。产出摘要后，在 Core 记一条凭证：键是会话 ID 加 `compactionId`，值是模板版本 `companion-1` 和摘要正文的摘要值。正文的拼法和后台整理一致：文本块用换行连接（`src/memory/batch.ts:57`）。
- 后台整理拿到摘要后，先找到它对应的 `compaction/summary` 事件，拿事件里的 `compactionId` 去查凭证，再核对正文的摘要值。两者都对上，才带上 `companion-1`；否则不带，按来源未知处理。摘要可能来自 Core 已存的待办（按已存的摘要序号回查事件）、日志恢复或本次 `compactNow`，都走这一套。
- 同一个会话里，即使新、旧两个模板先后写出一模一样的正文，`compactionId` 也不同，不会互相冒认。
- 这样能覆盖四种情况：
  - 升级前存下的待办，回查到的事件没有凭证，按旧摘要处理；
  - 升级后的待办，查得到；
  - 只有宿主日志的手动 `/compact`，引擎当时记过，查得到；
  - 宿主已提交、Core 还没写待办就退出的，重启后从日志恢复，也查得到。
- 记忆库已经接受过的条目，同键重试会返回第一次的结果（`vendor/mnemosyne/service/src/cognitive_memory/core/service.py:438-447`），不会补标或改标。

### 对账

- 后台整理从日志恢复摘要时，不再只按时间找最近一条（`src/memory/batch.ts:45`）。只接受同一个 `compactionId` 有替换事件、并且 `compaction/end` 没有报错的那一次（`DSH:dsh-compaction-basic/src/region.ts:233-245,491-509`）。
- 半途中断的摘要不进记忆库，下次重新压缩。

### 不做

- 延期项：落盘替换接口、闲置按 K 保留、C12 的撤回部分，见「范围变化」。
- 会话里那段三句话的英文前导 "This is an automatically generated checkpoint…"（`DSH:dsh-compaction-basic/src/summarizer.ts:70-72,188-193`），本批保留（拍板点 4）。
- `memory-batch` 和 `native-summary-memory` 的拥有者从 Core 搬到 Memory（`docs/architecture.md:1015`）。搬家单独做。
- 不改写、不删除记忆库里已有的摘要。
- 标准预设的压缩。

### 摘要指令草稿（拍板点 2）

```text
现在请把上面的对话整理成一份接续记录，让之后的我能接着聊下去，不丢掉要紧的事。

按下面的结构输出 Markdown：每一节都保留，按顺序；用简短条目，不写大段；某一节没有内容就写「（无）」。

## 正在聊的事
- 主人和其他说话人这段时间想要什么、在意什么；措辞要紧的地方逐字引用

## 谁说了什么
- 每条要紧的话都写明是谁说的：主人写「主人」，其他人写名字或身份，我说的写「我」

## 我做了什么、答应了什么
- 我实际做过的事和工具结果；答应了还没做完的事

## 我的感受
- 这段对话里我的心情、我和主人之间有什么变化

## 接下来
- 紧接最近一句话，我下一步要做的一件事，或「（无）」

## 要记住的细节
- 主人的偏好和纠正、约定的时间、名字、数字、文件路径、原话

规则：
- 用中文、第一人称写：「我」就是我自己；提到主人时明确写主人，不用「他」「她」代称；提到别人也写明是谁。
- 只写对话里真实发生的事，不编造；主人的纠正和明确要求要如实记下。
- 不提这次整理，也不说上下文被压缩过。
- 只输出这份记录，不调用工具，也不做别的事。
- 如果上面已经有 <compacted-summary> 块，那是之前的记录：仍然成立的保留，过时的删掉，把新内容并进同一份记录，结构不变。
```

最后一条对应上游的合并规则（`DSH:dsh-compaction-basic/src/summarizer.ts:66`）。0.10.0 会话里已有的英文检查点，要等它被选进某次压缩的区间、并且那次摘要成功，才会被改写成中文（`region.ts:544-561`）。

## 特殊情况

- **压缩失败或被取消**：沿用基础引擎的失败闭锁和取消。`memory-batch` 照旧退避重试（`src/memory/batch.ts:112-121`），原话留在原生日志里。
- **伙伴预设缺引擎或引擎挂错**：首步就拒绝，提示缺哪一项。用三个反例验证：停用身份子项；停用引擎子项；引擎换回基础引擎。
- **隔离**：
  - 源码支持新挂法：子引擎继承隔离域，`serviceFor` 按实际加入的预设代际取实例；注册表拒绝预设子树把服务发布到根域（`DSH:dsh-agent-preset-registry/src/mount.ts:69-82,98-111`）。
  - 候选包实际运行时，由 C3 证实以下几点：
    - `inspectCompositions(agent.ctx).leakedServices` 为空；
    - 两份伙伴预设各有自己的实例；
    - `/compact` 实际执行成功（它从同组注入压缩服务，`DSH:dsh-command-compact/src/index.ts:59-68`）；
    - 超过阈值的工具结果被组内裁剪器裁掉；
    - profile 原有的全局压缩服务身份不变。
  - 证实不了就停下来重新对齐。
- **guest**：出厂没有压缩引擎。旧代码在这种情况下也取不到服务，只会一直退避。改后不再排队，已排的清零一次。主人在自定义 profile 里给全局挂了引擎的，guest 的后台整理也不再走它。
- **旧数据**：
  - 没有模板标记的摘要保留，已知 ID 时能按 ID 精读，前提是通过范围、来源和撤回检查（`src/memory/provider.py:547-560`）。
  - 这类摘要不参与回想，也不会出现在 Console 记忆档案的搜索结果里，因为档案搜索走同一个召回（`src/core/native/memory.ts:69-92`）。现有 Console 只能从搜索结果点进详情，所以主人在档案里也找不到它们。
  - 原话只要已经收录、仍有资格，照常能回想。
  - 晚间回顾读对话用的是另一条路，不受影响（`src/core/review-dialogue.ts:25-49`）。
  - 撤回续办和启动修复都不按模板筛选，也不补标（`src/memory/provider.py:44-60,456-460`）。
- **降级**：
  - **退到 0.10.0**：预设 ID 相同，旧版换回基础引擎。同一个「当面」「生活」会话照常续聊，会话里的中文检查点是普通文本。
  - **退到 0.9.0 或 0.6.0**：旧版没有这两个预设，新会话冷恢复会被拒绝，原生日志保留；旧入口按旧会话 ID 续聊；再升级后回到新会话 ID。和 0.10.0 的往返预期相同。
  - 三个旧版的 provider 都只认 `pet_summary`（各版本 `src/memory/provider.py:468`），中文、英文摘要都会重新被召回。再升级后，降级期间写的摘要查不到凭证，不参与回想。
  - 模板身份凭证是新 kind，旧版不读。
- **外置 provider**：主人如果配了外置 `memory.serviceEntry`（`docs/portability.md:17`），又还连着旧 provider，新参数会让 `summary` 调用返回 422，后台整理按失败退避，原话不丢。文档写明 provider 要同版更新。随包的 provider 同版更新，没有这个问题。
- **打包**：
  - 解包里，rc.5 的宿主能解析 `@deepseek-ai/dsh-compaction-basic`，包根也导出了 `BasicCompactionEngine`（`DSH:dsh-compaction-basic/lib/index.js`）。
  - `check-runtime-package` 把 peer 指向开发检出。
  - C4 离线安装 tgz，由真实宿主提供 peer，这一步才证明宿主能提供它。
  - 本批只在 rc.5 上验收（拍板点 7）。

## 概念与扩展检查

- **新概念**：
  - 摘要模板身份，拥有者 Core，由伙伴压缩引擎写入；
  - 记忆库摘要上的模板标记，拥有者 Memory。
- **新存储**：模板身份凭证，一个新 Core kind。登记进 `arch/storage.json`，并写进 architecture.md 第 4 节。旧版不读，所以不触发存储往返。不改存储版本表，不改已有 kind 的格式。
- **词表**：不新增业务 kind 或 action，提交前跑 `pnpm run check:arch -- --report` 核对 R8。
- **复用的声明**：压缩服务名 `compaction`、`serviceFor`、预设组合检查。
- **层间接口**：
  - 模板身份从 Core 引擎经后台整理的待办，进入 Python `summary` 接口，再到记忆库的读取策略。
  - Python 接口只新增可选参数，旧调用不受影响。
  - 架构文档里，Core 和 Memory 之间这条压缩接口写清楚这一点。
- **新外部依赖**：`@deepseek-ai/dsh-compaction-basic`，作为 peer 由宿主提供。

## 拍板记录

1. 本批做多大 — 推荐：**做后三件**（中文模板、`serviceFor` 不退回、按 compactionId 对账，外加模板身份和旧摘要过滤）；落盘替换接口和 K 作为本单位第二批，仍在阶段 1。理由：0.10.1 能早点交给主人试；落盘替换和闲置保留的工作量都在对话之外。代价：压缩时撤回会留下失效内容，这是沿用至今的现状，要到第二批才处理；阶段 2 也要等第二批。另一选项：四件一次做完。决定：按推荐（主人 2026-11-29）。
2. 摘要指令 — 推荐：按上面的草稿。决定：按推荐（主人 2026-11-29）。
3. 旧摘要 — 推荐：**留作证据，不参与回想**，和[架构 10.6](../architecture.md#106-特殊情况)「编程模板摘要保留作证据，不参与回想」一致。代价：Console 档案搜索里也看不到它们；原话仍能回想。另一选项：照旧参与回想，「他做了什么」还会被继续取回来。决定：按推荐（主人 2026-11-29）。
4. 会话里三句英文前导 — 推荐：**本批保留**。它不进记忆库（后台整理只取摘要正文，`src/memory/batch.ts:57`），要去掉就得自写整个压缩引擎（[架构](../architecture.md)第 10 节「伙伴压缩」末条）。另一选项：本批就自写引擎。决定：按推荐（主人 2026-11-29）。
5. 0.10.1 装两样东西 — 推荐：**身份句和本批一起发**。阶段规划要求一个版本只装一个单位；身份句是伙伴预设的补丁，两者针对同一个试用反馈，放在一起试。决定：按推荐（主人 2026-11-29）。
6. guest 的后台整理 — 推荐：**不再排队**。出厂没有引擎，排了也只会一直退避；guest 的话由渠道自己的会话处理。另一选项：继续排队，等以后给 guest 挂引擎。决定：按推荐（主人 2026-11-29）。
7. 宿主版本 — 推荐：**只在 rc.5 上验收**，和伙伴预设的决定一致（[决定](../decisions.md#2026-11-29-伙伴预设的验收口径)）。代码按 rc.1 SDK 的类型写，不用 rc.5 独有的接口，但不在 rc.1 上实测。决定：按推荐（主人 2026-11-29）。

## 验收

- 快测：
  - `pnpm run build`、`pnpm run check:types`、`pnpm run check:arch`
  - `node --test tests/behavior-list/companion-compaction.test.mjs tests/behavior-list/companion-preset.test.mjs tests/behavior-list/companion-request.test.mjs tests/behavior-list/policy-life.test.mjs tests/behavior-list/channels.test.mjs tests/regressions/audit-r6-memory-scope.test.mjs dist/tests/memory/memory-batch.test.js`
  - `pnpm run test:memory`
- C3 契约测试（新）：两份伙伴预设各走一遍。
  - **覆盖的压缩路径**：手动 `/compact`、步前压力、溢出重试、换模型、空闲 `compactNow`。回顾后的提前压缩只在运行中的生活 home 触发，在当面会话里要验证它不触发。
  - **对压缩请求**：
    - 最后一个文本块是中文模板，里面没有 "compaction engine"、"AI coding assistant"、"English engineering prose"；
    - 系统头、工具和所选区间都和会话一致；
    - 工具调用和工具结果仍然成对。
  - **按一次压缩事务算**：只替换一次；失败只闭锁一次；已闭合、带 flush 的空闲事务能刷盘。压力路径可能只裁剪就结束，两种结果都要接受。
  - **标准预设**：压缩请求逐字节不变。
  - **隔离**：见「特殊情况」，加上三个组合反例。
- 模板身份与对账：
  - 四种来源（升级前的待办、升级后的待办、只有日志的手动压缩、宿主已提交而 Core 未写待办）各得到正确的标记；
  - 同一会话先用新模板压缩、降级后基础引擎写出相同正文、再升级恢复：第二份不带标记；
  - 同一 compactionId 没有替换或 `compaction/end` 报错时，摘要不进记忆库；
  - 无标记的摘要不被 `recall`、`context` 选中，`read` 仍能按 ID 精读；
  - provider 不传 `template` 也能正常写入。
- 门禁：
  - `node scripts/measure/companion-requests.mjs --confined`
  - `pnpm run test:behavior-list`
  - `pnpm run verify`
  - C4（发布前必做，候选用冻结的 `.tgz`）：`pnpm run check:downgrade --baseline v0.10.0 --baseline v0.9.0 --baseline v0.6.0 --candidate <候选 tgz> --official-v060 <正式 0.6.0 包>`。
    - 新增同预设基准：0.10.0 下同一个会话降级续聊。
    - 新增压缩续聊：候选版在 home 和当面各压缩一次，降级后按上面的预期续聊，再升级后再续聊。
    - `result.json` 的 `exitCode` 必须是 0。
- 真实流程（假模型）：合成「生活」会话里压缩一次，然后重启。核对下一轮请求带的是中文检查点；后台整理把这份摘要带着 `companion-1` 写进记忆库，下一次召回能取到它；旧摘要取不到。假模型的摘要是预置的，证明不了真实模型能分对人。
- 手动（主人，在隔离机上）：
  1. 从版本页升到 0.10.1，重启并激活。
  2. 在「当面」会话里说「我朋友小王说……」，再说一句自己的话，聊到能压缩时 `/compact`，重启，问她刚才两句话分别是谁说的。看三点：
     - 她答得对不对；
     - 她的思考是不是中文，是不是用「我」称呼自己；
     - 她提到你时写的是不是「主人」。
  3. 等后台整理跑过一次（闲置或轮数达到设置里的值），在 Console 记忆档案里搜刚才的内容：新摘要是中文第一人称；以前「他做了什么」那类摘要搜不到了。
  4. 都通过后，先做备份恢复演练（`scripts/companion-backup.mjs`），再升级日常机器。

## 执行结果

- 模板批已实现。两份预设各挂载伙伴引擎，Core 以会话 ID 和压缩事务登记凭证，Memory 在后台待办、原生日志恢复和新压缩三条路径核验。相同正文、不同模板的降级回归通过。旧摘要保留并可按 ID 精读。
- rc.1 开发 SDK 构建、类型检查、架构检查和词表报告通过。发行声明和本地 tgz 的 `check:package` 通过。相关 Node 快测 69/69、Python provider 23/23、行为清单 205/205 通过。
- 在合成 HOME 中，真实 rc.5 对两份预设跑过五条压缩路径、三种组合反例、服务隔离和工具配对。两组 standard 的普通请求和压缩请求均与基准逐字节相同，伙伴续聊请求含中文检查点。
- `test:memory` 和 `verify` 都只有 Memory 进程重启测试因 `/bin/ps EPERM` 失败。受限 C2 和三条 C4 基准在启动 worker 时被嵌套 `sandbox-exec` 拒绝。三个基准均通过离线准备。发布前须在沙箱外用冻结候选和正式 0.6.0 包取得完整 C4 的 `exitCode: 0`。
- 主人隔离机上的真实模型归属、思考语言和称呼验证、升级日常机器前的备份恢复演练待做。落盘替换、K 和撤回契约留待阶段 1 第二批。

## 审查结论
