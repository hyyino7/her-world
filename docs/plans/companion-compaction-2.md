# 伙伴压缩（第二批：落盘替换、保留最近 K 轮、压缩时撤回）

- 级别：大改（跨 Core、Memory 和 Python provider；新增 Core 记录 kind；改会话日志里能看到的替换事件，触发降级往返）
- 状态：已确认

## 目标与外部变化

第一批（0.10.1）只换了摘要指令。剩下三件事延期到这一批（[决定](../decisions.md#2026-11-29-伙伴压缩分两批模板批只换摘要指令)、[产品阶段 1](../product.md#阶段-1伙伴身份)）。三件事各自解决一个现状问题：

1. **闲置后前面几轮只剩一份摘要。** 后台整理按设置里的轮数、闲置分钟和最短间隔触发（推荐值 10／10／5，`src/core/companion-settings.ts:26-28`；可以为空，为空的那项不触发，`src/memory/batch.ts:130-133`），走的是 `compactNow`（`src/memory/batch.ts:74`）。`compactNow` 的保留预算是 0（`DSH:dsh-compaction-basic/src/index.ts:418-422`），选区时尾部只留下工具配对必需的最少节点（`region.ts:131-154`）。主人隔一会儿回来，前面几轮基本只剩摘要。
2. **先替换，后落盘。** 现在是先替换会话，再把摘要写进记忆库（`src/memory/batch.ts:74-111`）。替换以后才发现来源被撤回的，摘要不进记忆库，但会话里已经换上了这份摘要（`:103`）。
3. **压缩时撤回会留下失效内容。** 会话里已有的检查点不会重新检查来源。主人让她忘掉一件事以后，带着这件事的摘要还会出现在下一次请求里。这是 C12 要堵的口子（`docs/architecture.md:1047`）。另外，记忆库里的摘要挂的是写入当时整个会话的来源快照（`src/memory/batch.ts:71,80`），快照里任何一句被撤回，这份摘要就整份失效。

改完后外部能看到的变化：

- **「当面」**：到点以后，后台先把「最近 K 轮以前」的内容整理好、写进记忆库，**不动会话**。主人下次开口时，在这一轮第一步把那段换成整理好的摘要，最近 K 轮原样保留。替换这一步不调模型，主人不用等。K 推荐 4（拍板点 1）。
- **撤回**：主人让她忘掉的内容，从下一次实际请求起不再经由摘要出现。覆盖四个时机：
  - 整理时已撤回的，不进摘要；
  - 整理好、还没替换时撤回的，不替换；
  - 替换后撤回的，那份摘要在下一次请求前从会话里撤下（拍板点 3）；
  - 查不清是否撤回的（记忆库连不上、Memory 关闭），同样撤下（拍板点 6）。
- **记忆库里的新摘要**只挂它实际覆盖的那段内容的来源，不再挂整个会话的快照。
- **「生活」**：压缩时机和保留方式不变，仍是 `compactNow`（拍板点 2）。撤回检查和精确来源同样生效。
- **guest**：出厂没有压缩引擎，K 不适用（拍板点 4）。
- 标准预设的请求逐字节不变。手动 `/compact`、步前压力、溢出、换模型照旧由基础引擎完成，用第一批的中文模板。

## 范围变化

1. **替换或延期了什么。** 没有新增目标，做的是第一批延期的三项。下面几处按本方案收窄或改写，写回文档：
   - **材料的来源**。原决定写的是落盘替换「用日记和情节的原文替换，不调模型，没有英文前导」（`docs/decisions.md:352,389,443`）。日记和情节流水线是阶段 3「日记压缩」的事，本批还没有。本批的材料改为：闲置时用伙伴模板对这段原文整理出的摘要。替换那一步仍不调模型；英文前导按第一批拍板点 4 保留（`docs/decisions.md:483-486`）。阶段 3 只换材料的来源，落下的接口不变（拍板点 7）。
   - **guest 删掉**。架构 10.5 写的「当面会话和 guest 会话闲置以后……保留最近 K 轮」（`docs/architecture.md:963`）改为只写「当面」（拍板点 4）。
   - **「生活」挪后**。架构 10.5 写的「生活会话在回顾写完日记后替换」（`docs/architecture.md:962`）挪到阶段 3（拍板点 2）。
   - **降级期间的撤回**。产品成功标准要求撤回在「降级」后也守住（`docs/product.md:389`）。旧版没有本批的检查点守卫，所以在旧版里发生的撤回，要升回本版后的第一次请求才会撤下检查点（拍板点 8）。
2. **当前闭环怎么验收。** 见「验收」：假模型契约测试覆盖保留 K 轮、落盘先于替换、四个撤回时机、跨会话同轮撤回、崩溃对账，加 C4 往返和隔离机试用。
3. **原完成标准还算不算数。** 算，原样保留：「两批的检查全部通过，第二批交付后才算本单位完成」；真实流程是两个人说话、压缩替换、重启、问归属、中文第一人称作答（`docs/product.md:514`）。验收里保留这条流程，K 轮的用例是额外加的。本批交付后，伙伴压缩单位完成，阶段 2「渠道凭证」可以开始。
4. **对应哪个已确认的用户场景。** [核心场景](../product.md#核心场景) 13（撤回后下一次请求不再以摘要为依据，`docs/product.md:358`）是主线。场景 6（QQ 说过的事，晚上在 Room 主动接上，`:346`）只覆盖到「同一会话隔一阵再开口接得上」这一部分；跨会话主动接续不在本批。

## 改动范围

- 这一步是：改逻辑

### 允许修改

**引擎：材料的生成和落下**（`src/core/companion-compaction.ts`）

- 把 `summarize()` 里「组请求、调模型、校验输出」那段（`:75-112`）抽成一个内部函数，两处共用：
  - `summarize()`：基础引擎在压缩事务里调用（手动、压力、溢出、换模型、「生活」的 `compactNow`）。
  - 新的 `prepareMaterial()`：在事务外，对一个冻结的区间生成摘要，不动会话。请求前缀照抄基础引擎的 `buildSummarizationInput`（`DSH:dsh-compaction-basic/src/region.ts:544-563`，未导出，约 15 行，文件头注明来源）。
- **落下**：重写 `compactIfNeeded()`。基础引擎的步前监听每一步都调它，触发类型是 `pressure`（`DSH:dsh-compaction-basic/src/index.ts:157-175`）；rc.1 和 rc.5 的类型声明都公开它（`node_modules/@deepseek-ai/dsh-compaction-basic/lib/types/index.d.ts:49-72`），加一条版本契约测试锁住。
  - **只在一轮的第一步落**，`context-overflow` 不落。本会话有就绪材料时，先落材料，再交回基础逻辑判断压力。
  - 落下用 `compactRegion(start, end)`。这次 `summarize()` 不调模型，直接返回材料正文。结果照常带 `summary`、`provider`、`model`，不带 `llmStreamCall` 和 `usage`（这次没有模型调用）。宿主照旧做事务、英文前导、工具边界检查、整面稳定性检查和「摘要必须更小」的检查（`region.ts:191-213,337-357,410-438`）。
  - 落下的错误在重写里接住、记日志、丢弃材料，然后照常调用基础的压力逻辑。不能让错误冒到外层，外层只会吞掉错误继续聊（`index.ts:162-175`）。
  - 引擎实例被同一预设下的多个会话共用（`DSH:dsh-agent-preset-registry/src/index.ts:125-132`）。「这次 summarize 返回哪份材料」按会话和事务记在一张表里，`finally` 里清掉，不放在实例的单个字段上。
- **落下前核对区间**：在最后一个异步检查之后、调 `compactRegion` 之前，按会话可见面的位置核对两件事。任何一件对不上，就丢弃材料：
  - 冻结时记下的连续节点序号还在原位；
  - 每个节点当前投影的摘要值没变。只比序号不够：图片卸载保留原序号和消息 ID，只改模型看到的内容（`DSH:dsh-compaction-image-offload/src/projection.ts:18-25,54-70`）。

  宿主的整面稳定性检查只保证事务开始以后不变，不保证闲置以来不变（`region.ts:337-357`）。
- **准入顺序**：Her World 的两个 `prepend` 准入（`src/core/companion-preset.ts:28-32`、`src/core/native/agent.ts:323`）排在基础引擎的步前压力之前。但它们 `await next()` 之后还可能因取消或换绑定拒绝这一步（`src/core/native/agent.ts:302-316`）。这时材料已经落下，结果仍然正确，因为下一轮照样从落下后的会话继续。契约测试覆盖「落下后本步被拒」。

**来源：每个节点算出自己的来源**（Core，`src/core/companion-compaction.ts` 或新文件 `src/core/companion-sources.ts`）

摘要要挂精确来源，又要能过滤已撤回的内容，所以区间里每个节点都要能说清「依据了什么」。按日志事件、按可见面的顺序逐个算，不靠扫描全日志找消息 ID（工具结果替换会复用原 ID，`src/core/native/history-maintenance.ts:103-111`）：

| 节点 | 来源 |
| --- | --- |
| 主人的普通输入 | `native-user-source`，沿用 `archive()` 的映射（`src/core/native/memory.ts:196-206`） |
| 同一轮里的 assistant 消息（中间回复和最终回复） | 继承这一轮的输入来源和这一轮里精读过的记忆。最终回复另有 `result:native:` 结果来源（`src/core/native/conversation.ts:244-255`） |
| `pet_memory_read` 的结果 | 依赖调用参数里的 `memory_id`（`src/core/native/conversation.ts:370`）。这条依赖同时记到这一轮所有 assistant 消息上 |
| 召回块、`pet_memory_recall` 的结果 | 不能逐条证明来源，**不送去整理**，换成「（这里是当时的召回内容，已略去）」。它们本来就能在下一轮重新召回 |
| 其他工具的调用和结果 | 不是记忆内容，不挂来源，原样送去整理 |
| 旧检查点 | 有来源记录的，用记录里的来源。没有记录的（0.10.1 及以前），按日志递归取它那次压缩的 `shadowedSeqs`（`region.ts:499`）宁可多算；算不清的，整份当作不能证明 |

这张映射覆盖跨会话复述：B 会话精读了 A 会话的事实再复述，A 被撤回以后，B 的复述依赖 A 的 `memory_id`，一样会失效。

- **整理前过滤**：两处共用的内部函数在调模型前，用 Memory 的 `validate` 一次查完区间里的全部来源。已失效的主人输入，正文换成「（这句话已撤回）」；依赖已失效记忆的 assistant 消息，正文换成「（这段回复依据的内容已撤回）」。工具调用的结构不动。
- **记下实际用到的来源**：新 kind `companion-compaction-sources`，按会话 ID 加 `compactionId` 记录过滤后实际送去整理的来源和版本，只由引擎写。基础路径下，`summarize()` 只拿到消息，没拿到序号。做法是按当前可见面的顺序，用 `deriveEventMessage(eventAt(seq))` 逐个配对，单独识别系统头；事务提交后，用宿主实际写下的 `shadowedSeqs` 对账。对不上的，这条记录标成「按整段区间」，以后从严检查。

**Core：请求前撤回检查**（`src/core/native/agent.ts`）

- **位置**：在 Core 的 `agent/request` 监听里、`await next()` 返回之后（`:305-316`）。这时本轮的材料已经落下，召回块也已经准备好。
- **对象**：会话里每个可见的检查点，加上这一轮要追加的召回块。召回块按召回返回的记忆 ID 查。`memory.context` 能否给出 ID，实现时先核实；给不出就补一个只读访问。
- **结果**：
  - 有效：照常。
  - 失效，或者不能证明有效（`validate` 返回 `unknown`、记忆库连不上、Memory 关闭、换了绑定）：撤下（拍板点 3、6）。
    - 检查点的撤下写法照召回撤下：在当前 `turn/step` 追加一条空的 `system/message` 替换这个节点（`src/core/native/recall.ts:32-42`）。空的系统消息不产生线上消息（`DSH:dsh-session/src/surface.ts:136-141`）。
    - 旁边按历史瘦身的写法补一条 `compaction/prune` 计量，让宿主扣掉旧摘要的 token（`src/core/native/history-maintenance.ts:98-111`）。
    - **不能**写成沿用原 `source` 的 `user/message`：rc.5 冷读要求这种替换属于还没结束的压缩事务，重启后会话会读不回来（`DSH:dsh-session-format-v3-to-v4/src/relationships.ts:242-251,321-325`）。
    - 召回块失效的，本轮不追加。
- **范围**：组合预设是伙伴预设（「当面」「生活」）的会话。是否有 Memory 用 `host.native.memoryFor` 判定，不用 `conversation.ts:292` 的 `manages()`（它不看 Memory 开关）。标准预设不查，保证逐字节不变。
- **界线**：在本次请求的检查之前成功返回的撤回，本次请求一定守住。已经通过检查、在途的请求不追回。适配器内部为过期图片重新 POST（`DSH:dsh-llm-deepseek/src/adapter.ts:142-162`）算同一次请求。loop 的请求重试会重新走 `agent/request`，照样再查。
- **换模型时的压缩**：基础引擎在 `agent/request` 里用 `prepend` 包住其他监听，等它们返回以后才压缩（`DSH:dsh-compaction-basic/src/index.ts:183-203`），所以会晚于本检查。那次压缩走 `summarize()`，输入已经过「整理前过滤」，新检查点生成时就是干净的，不需要再查。

**后台整理**（`src/memory/batch.ts`）

- 按会话的组合预设区分（`agentPresets.composedPreset`，写法照 `src/channels/sessions.ts:148`）。「当面」会话到点后不再调 `compactNow`，改为：
  1. **冻结**（在 `runMaintenance` 里，只做快照，不调模型）。区间从系统头之后的第一个节点，到「倒数第 K 个已完成轮次」开始前的最后一个节点；记下节点序号和各节点投影的摘要值。区间里没有尚未整理的轮次就跳过。
  2. **生成**（在 `runMaintenance` 外）：`prepareMaterial()`。慢模型调用不挡住主人开口（`DSH:dsh-agent-loop/src/agent.ts:204-222`）。
  3. **记录、落盘**：材料记录先存成「待落盘」，再写记忆库，再记下条目 ID。写记忆库用材料 ID 做幂等键，重启后从记录续做，不重新调模型。这次过滤后没有任何有效来源的，不写记忆库，记成 `withheld`，照现有路径处理（`src/memory/batch.ts:89-113`）。
  4. **就绪**：等下一轮第一步由引擎落下。
- **对账**：只认日志。材料记录绑定材料 ID、记忆库、模板、正文摘要值、冻结区间和来源版本。落下时引擎回报这次的 `compactionId`，记进材料记录。以下三件在日志里**全部**对上，才写 `native-summary-memory`（`:111`）、扣一次轮数、把材料标成已落：
  - 有这个 `compactionId` 的原生 summary；
  - 引用它的精确替换；
  - 成功的 `compaction/end`。

  不再按正文相同来认：同一会话可能两次压出相同正文（`tests/memory/memory-batch.test.ts:109-145`），也不按时间跳过（落下后的 `turn/end` 会推进 `lastActivity`，`:55`）。崩溃的三个方向：
  - 记忆库已写、Core 没记下条目 ID：用同一材料 ID 重写，拿回同一条。
  - 替换已追加、结束没成功：日志里没有成功的 end，材料退回就绪；区间还对得上就下一轮再落，对不上就丢弃。
  - Core 已记下 `compactionId`、日志没刷盘：重启后日志里找不到这次事务，同上处理。
- **同时只有一份**：同一会话已有未落下的材料时，新的到点不再生成第二份。手动、压力、溢出在等待期间抢先压到这段的，落下前的区间核对会发现，材料丢弃。架构写的「同一个区间被多个触发同时要求压缩时，复用同一份结果」（`docs/architecture.md:961`）本批只做到「不重复生成」；跨触发复用延后，在架构 10.5 写明。
- **轮数**：材料覆盖了几个新轮次就扣几个；保留的 K 轮不扣，下一次再算。
- **「生活」**：照旧走 `compactNow`（`:74`）。写记忆库时，来源改读 `companion-compaction-sources`，不再用整个会话的 `native-session-sources`（`:71,80`）。基础路径的其他手动、压力、溢出摘要同样处理。
- **绑定**：材料记录存持久身份（目录、workspace ID、记忆库 ID），不存 `bootId`。本次运行另记一个绑定代次：同一进程里 A→B→A，代次变了，旧材料就丢弃。冷启动后，先复核会话、预设、记忆库、材料和日志，再重新取得落下资格（`src/core/workspace.ts:144-158`）。

**接口：Core 怎样拿到 Memory 的材料**

- 架构把「伙伴压缩（落盘替换这一路）」归 Memory（`docs/architecture.md:991`）；引擎在 Core。按「向上用登记」：Memory 在入口把「取本会话就绪材料」和「回报落下结果」两个函数登记到 `host.native.companionPorts`（`src/core/tables/companion-ports.ts`），卸载时撤销。引擎只通过它们读材料、回报 `compactionId`。
- 写者因此各只有一个：
  - `companion-compaction-material` 由 Memory 写；
  - `companion-compaction-sources` 由 Core 的引擎写。

**Memory provider**（`src/memory/provider.py`）

- `summary()`（`:530-545`）新增可选参数 `material_id`：
  - 给了：用 `pet:summary:{session}:material:{material_id}` 做幂等键，metadata 记 `material_id`，此时 `summary_seq` 可以不传；
  - 都没给：照旧报错；
  - 同一 `material_id` 换了正文或来源：报冲突。vendor 的幂等缓存只按键返回旧结果，不比对内容（`vendor/mnemosyne/service/src/cognitive_memory/core/service.py:438-447`），所以由 provider 自己比对；
  - 写入守卫因撤回返回 409：后台把材料标成 `withheld`，不落下；
  - 不给 `material_id` 时行为不变。
- 回想和精读不改：召回守卫（`:497-508`）和精读守卫（`:547-560`）本来就按来源校验，撤回后不会取到。

**文档**

- `docs/product.md`：
  - 数值表 K 那一行（`:419`）写定取值、计数口径（只约束闲置替换；手动、压力、溢出仍可能压得更多）和范围（不含 guest）；
  - 阶段 1「伙伴压缩」写成两批都已交付的现状；
  - 检查表（`:454`）；
  - 成功标准里降级那句（`:389`），补上旧版期间撤回的口径（拍板点 8）。
- `docs/architecture.md`：
  - 10.1 压缩一行补「`compactRegion` 可以返回现成材料」；
  - 10.5「第二批的落盘替换」改成现行做法：材料状态流转、两个登记函数、撤下写法；删掉 guest；「生活」按日记替换挪到「日记压缩」；跨触发复用写明延后；
  - 第 4 节登记两个新 kind；
  - 10.5 引用的回顾后压缩行号已过期（写的是 `src/living/plan/plugin.ts:271-275`，现在在 `:338-341`），顺手改正。
- `arch/storage.json`：
  - `companion-compaction-material`：拥有者 Memory，写入者 Memory；
  - `companion-compaction-sources`：拥有者 Core，写入者 Core。
  - 两个 kind 各配一条写者测试（`tests/arch/storage-locations.test.mjs:86-105`）。
- `arch/layers.json`：如果登记到 `companionPorts` 要声明，按 `check:arch` 的结果补。
- `docs/decisions.md`：一条本批决定，写明材料来源替代了 `:352` 的原定做法，到阶段 3 再换。
- `docs/portability.md`：外置 provider 的同版要求里补 `material_id`（`:17`）。
- `docs/release/notes.md`：发布前写。

**测试与检查**

- `tests/behavior-list/companion-compaction.test.mjs`：加用例，`tests/behavior-list/index.json` 加 C12 条目。
- `tests/memory/memory_provider_test.py`、`tests/memory/memory-batch.test.ts`：`material_id` 的幂等、冲突和兼容；材料续做；按 `compactionId` 对账。
- `scripts/checks/lib/c4-compaction.mjs`、`scripts/checks/lib/c4-scenarios.mjs`、`scripts/checks/lib/c4-worker.mjs`：
  - 按基准的能力造数：0.10.1 只召回带 `template: companion-1` 的摘要，现有「基准手写无模板摘要后要求能召回」的断言在加 `v0.10.1` 基准时要改（`c4-worker.mjs:125-131`）；
  - 现有「POST 里要有旧检查点正文」的断言（`c4-compaction.mjs:33-46,121-131`）保留给未撤回的场景，撤下的场景单独写反向断言；
  - 新增续聊段，见「验收」。

### 必须复用

- 基础引擎的整套事务：`compactRegion`（`DSH:dsh-compaction-basic/src/index.ts:382-397`）的锁、稳定性检查、成对的 `compaction/start`／`summary`／`end` 和替换事件（`region.ts:204-245,491-509`）。落盘替换不自己写这些事件。
- 第一批的模板凭证 `companion-compaction-template`（`src/core/companion-compaction.ts:113-119`）和 `openTransaction`（`:24-33`）：落下材料时 `summarize()` 在事务里照样登记，后台按凭证给记忆库打 `companion-1`。
- `memory.connection.validate`（`src/memory/client.ts:82-84`）：查来源是否仍有效，不另建判断。失败一律返回 `unknown`。
- 记忆库撤回的连带效果：撤回登记当前和过去的来源（`vendor/mnemosyne/service/src/cognitive_memory/core/service.py:646-665`）。provider 同时检查未完成的撤回、墓碑、根来源和原话的子摘录（`src/memory/provider.py:243-267,374-393`）。
- 召回撤下写法 `src/core/native/recall.ts:32-42`；token 计量写法 `src/core/native/history-maintenance.ts:98-111`。
- 后台整理现有的退避、绑定复核、Memory 关闭时不排队、`withheld` 路径（`src/memory/batch.ts:50-64,89-113,147-158`）。
- `archive()` 的输入映射、`finishTurn` 的结果来源（`src/core/native/memory.ts:196-206`、`src/core/native/conversation.ts:244-255`）。

### 不做

- 「生活」改走落盘替换，或者按 K 保留（拍板点 2）。
- 给 guest 挂压缩引擎（拍板点 4）。
- 用日记和情节原文做材料：阶段 3「日记压缩」（拍板点 7）。
- 去掉宿主的三句英文前导：沿用第一批拍板点 4。
- 清除会话里未压缩的原话：撤回工具本来就不承诺（`src/core/native/conversation.ts:426`）。
- K 做成设置项：写成常量，不往 `companion` 对象加键（C8）。
- `memory-batch` 的拥有者从 Core 搬到 Memory（`docs/architecture.md:1026`），另做搬家。
- 跨触发复用同一份摘要结果。
- 交接中的旧 standard home 的检查点守卫：它走标准预设，本批保证标准预设请求逐字节不变，不加检查。

## 特殊情况

- **材料还没好主人就回来了**：这一轮不等，照常开始。材料好了以后，在之后某一轮的第一步落下，那时实际保留的会多于 K 轮。K 是下限，而且只约束闲置替换：手动、压力、溢出仍可能压得更多。
- **区间在等待期间变了**：手动 `/compact`、压力压缩、溢出时的工具结果裁剪、召回撤下、「生活」瘦身、动态上下文退役、图片卸载，都可能改掉区间里的节点或投影。落下前的核对会发现，于是丢弃材料。记忆库里那条摘要仍是那段内容的有效摘要，留着；之后别的压缩可能给同一段再写一条。本批接受这一点。
- **落下时失败**：例如材料加上英文前导后不比原区间小，宿主会关闭事务并记下错误（`region.ts:240-251`）。我们记日志、丢弃材料，本步照常判断压力。
- **落下后本步被拒**（取消、换绑定）：材料已经落下，下一轮从落下后的会话继续，不重复落。
- **撤回的四个时机**：
  - 整理时：调模型前过滤。
  - 生成之后、写记忆库之前：provider 的写入守卫再查一次（`src/memory/provider.py:534-536`），返回 409 就标成 `withheld`。
  - 落下之前：引擎核对区间时再查一次材料来源，失效就丢弃。
  - 落下之后：每次请求前检查，失效就撤下。
- **查不清**（`unknown`、记忆库连不上、Memory 关闭、换绑定）：
  - 请求前一律撤下（拍板点 6）。原始日志不删，撤下的只是会话里的那个节点。
  - 落下前查不清，不落。
  - 压力、溢出时查不清，整理前过滤把查不清的主人输入当作失效处理，不先把它送去整理。
- **Memory 关闭**：
  - 后台不排整理（`src/memory/batch.ts:51`），没有新材料。
  - 已就绪的材料不落。
  - 已落的检查点按「查不清」撤下。
  - 关闭期间的原话照旧不补写进记忆库（`src/core/native/memory.ts:152-156`）。
- **重启**：材料记录和区间都在持久存储里；落下与否只认日志（见「对账」）。
- **换绑定**：材料按持久身份加本次运行的代次复核，不一致就丢弃。
- **旧检查点**：0.10.0 的英文检查点和 0.10.1 的中文检查点都没有来源记录，按日志递归取整段区间；算不清的整份当作不能证明。升级后第一次请求，凡是带着已撤回内容或算不清来源的旧检查点，都会撤下。
- **撤下以后**：
  - 那段压缩过的内容从请求里消失。仍有效的原话能经由回想取回（原话通道 `src/memory/provider.py:470-471,509-517`）。
  - 撤下节点前面没有摘要事件，`useTranscript` 不会把它对上记忆库条目（`src/core/native/conversation.ts:302-319`）。
  - `committedSummary` 看的是原始日志，仍能找到被遮挡的原摘要，所以后台入库前照样重新验来源（`src/memory/batch.ts:15-29,91-111`）。
- **降级**：
  - **退到 0.10.1 或 0.10.0**：
    - 能打开伙伴预设。落下材料用的是宿主标准的压缩事件。撤下用的是空 `system/message` 加计量，和已有的召回撤下同形，旧版照常续聊。
    - 两个新 kind 旧版不读，也不删。
    - 旧版的后台整理从下一次压缩起照旧走 `compactNow`。未落下的材料在升回后核对区间：没变就照常落，变了就丢弃。
    - **先降级、再在旧版里撤回**：旧版没有检查点守卫，旧摘要仍会被发出去，直到升回本版后的第一次请求才撤下（拍板点 8）。
  - **退到 0.6.0**：两份伙伴预设打不开。旧 home、Room、Desktop 按各自的原会话 ID 续聊；新预设缺席；日志保留，升回能读。和第一批的预期相同。
  - **记忆库新写入的摘要**：多了 `material_id`，来源更窄。三个旧版都能容纳新 metadata：0.10.1 按模板筛选；0.10.0、0.6.0 按 `pet_summary` 选候选，再验范围、来源和资格。
- **外置 provider**：传了 `material_id` 而 provider 是旧版时，未知参数会返回 422（`src/memory/main.py:34-45`），后台退避，原话不丢。随包的 provider 同版更新；外置的要同版更新，`docs/portability.md` 补上字段名。
- **打包**：不新增依赖，不改 `exports`、`files`。

## 概念与扩展检查

- **新概念**：
  - 「材料」：冻结区间上整理好、已写进记忆库、等着落下的摘要。拥有者 Memory，只由 Memory 写；状态为待落盘、就绪、已落、丢弃、`withheld`。引擎经 `companionPorts` 读取和回报。
  - 「摘要来源记录」：每次伙伴压缩实际用到的来源。拥有者 Core，只由引擎写。
- **新存储**：两个新 Core kind，登记进 `arch/storage.json` 和架构第 4 节，各配写者测试。旧版不读，不改存储版本表，不改已有 kind 的格式。
- **新接口**：
  - 引擎内部的 `prepareMaterial`；
  - `companionPorts` 上的两个登记函数（取材料、回报落下）；
  - Python `summary` 的可选参数 `material_id`。
  - 后台的 `Engine` 类型（`src/memory/batch.ts:8-11`）补 `prepareMaterial`。
- **记忆库**：`pet_summary` 条目的 metadata 多一个 `material_id`，幂等键多一种写法。旧条目不动。
- **词表**：不新增业务 kind 或 action。材料状态的取值是新词表，提交前跑 `pnpm run check:arch -- --report` 核对 R8。
- **复用的声明**：压缩服务名 `compaction`、`agentPresets.serviceFor`、`agent/pre-step` 和 `agent/request`。这两个事件 Core 已订阅（`arch/layers.json:11`）。
- **会话日志**：新增的只有检查点撤下这一种替换，形状同已有的召回撤下（空 `system/message`），另加一条 `compaction/prune` 计量（同历史瘦身）。旧版会读到，所以本批要做往返。

## 拍板记录

1. **K 取多少** — 推荐：**4 轮，写成常量**。
   - 理由：够覆盖「刚才在聊的这件事」加上前一个话题。一轮太大时，仍由步前压力兜底。
   - K 只约束闲置替换；手动、压力、溢出仍可能压得更多。主人把整理轮数设到 K 或以下时，要攒到 K+1 轮才有可整理的内容。
   - 另一选项：6 轮。更连贯，但每次请求更长。
   - 决定：按推荐（主人：「全部按推荐」）。
2. **「生活」这一批换不换路** — 推荐：**不换**，仍用 `compactNow`，只加撤回过滤、请求前检查和精确来源。
   - 理由：架构里「生活」的落盘替换是拿日记替换（`docs/architecture.md:962`），属于阶段 3「日记压缩」。回顾后压缩现在在 `src/living/plan/plugin.ts:338-341`。Life 自主轮次多，换路会改变生活的连贯性，本批的验收又集中在「当面」。
   - 另一选项：「生活」也改成材料加 K 轮保留。
   - 决定：按推荐（主人：「全部按推荐」）。
3. **替换后才撤回的摘要怎么处理**（挑刺后改）— 推荐：**整段撤下，不留文字**。写法同召回撤下：空 `system/message` 加计量。
   - 理由：
     - 不调模型，下一次请求立刻生效。
     - 原推荐是「换成一句中文占位」，要沿用原检查点的 `source` 写 `user/message`。rc.5 冷读会拒绝这种写法，重启后会话读不回来（`DSH:dsh-session-format-v3-to-v4/src/relationships.ts:242-251,321-325`）。
     - 改成带文字的 `system/message`，又会在历史中间插一条系统消息，对模型的影响没有证据。
   - 代价：那段里仍有效的内容也一起消失，只能靠回想原话找回；她也不知道这里少了一段。
   - 另一选项：后台用剩下的有效内容重新整理一份再落下。要多一次模型调用，工作量没有估过。
   - 决定：按推荐（主人：「全部按推荐」）。
4. **guest 和 K** — 推荐：**K 不适用于 guest，本批不给 guest 挂引擎**。架构 10.5 和数值表里的「guest」删掉。
   - 理由：
     - guest 预设只挂 audience，web 全局压缩、命令和工具裁剪器都关着，`serviceFor` 只取预设自己挂载的服务（`cordis.patch.yml:24-31`、`DSH:dsh-web-app/cordis.patch.yml:569-583`、`DSH:dsh-agent-preset-registry/src/mount.ts:98-111`）。
     - 挂引擎要改 `cordis.patch.yml`（高风险），还要设计 guest 的摘要口吻和可见性，属于阶段 2 以后的渠道工作。
   - 遗留风险（挑刺已核实）：guest 有 token 计量、图片超预算卸载和召回块上限，但没有长文本的自动缩短；文本溢出时普通重试也不包含这种错误（`DSH:dsh-llm/src/retry-policy.ts:19-25`）。长期复用同一 guest 会话，最终会溢出。推荐记进 `~/Developer/project-design/ideas/inbox.md`。
   - 另一选项：本批就给 guest 挂伙伴引擎和 K。
   - 决定：按推荐（主人：「全部按推荐」）。
5. **请求前检查多久查一次** — 推荐：**每次请求都查**，放在 Core 的 `agent/request` 里 `await next()` 之后，连同本轮的召回块一起查。
   - 理由：撤回可能来自另一个会话（例如主人在 QQ 让她忘掉，「当面」正在一轮中间），只在每轮第一步查会漏掉轮内的下一次请求。
   - 开销（挑刺后更正）：一次本机 HTTP。provider 在一个快照里逐来源、逐祖先和摘录查资格，撤回检查还读操作日志，不是「一次 SQLite 读」。验收加多检查点、多来源的开销测量。
   - 另一选项：只在每轮第一步，以及 Core 看到撤回或纠正成功之后查。更省，但要保证所有撤回入口都经过 Core。
   - 决定：按推荐（主人：「全部按推荐」）。
6. **查不清是否撤回时怎么办**（挑刺后新增）— 推荐：**撤下**。记忆库连不上、`validate` 返回 `unknown`、Memory 关闭、换了绑定，都按失效处理。
   - 理由：C12 的要求是「下一次实际请求不带失效内容」。最短反例：QQ 撤回成功 → provider 断开 → 当面发下一次请求。原方案保留检查点，旧正文就发出去了。原始日志不删，记忆库恢复后，原话照样能召回。
   - 代价：记忆库短暂掉线或主人关掉 Memory 时，会话里已落的摘要会被永久撤下，那段内容只能靠回想找回。
   - 另一选项：查不清时保留检查点，除非 Core 记录到上次检查之后发生过撤回或纠正。更宽松，但要保证所有撤回入口都经过 Core，而且 Memory 关闭前刚撤回的那一下要单独处理。
   - 决定：按推荐（主人：「全部按推荐」）。
7. **本批的材料用什么**（挑刺后新增）— 推荐：**闲置时用伙伴模板整理出的摘要**，落下时不调模型；英文前导按第一批保留。阶段 3 再换成日记和情节原文，落下的接口不变。
   - 理由：原决定写的是「用日记和情节的原文替换，不调模型，没有英文前导」（`docs/decisions.md:352`）。日记和情节流水线是阶段 3 的事，本批没有材料可用；而保留 K 轮必须有现成的材料，否则只能在主人开口时同步调模型、让主人等。
   - 另一选项：本批只做 C12 和来源，K 轮保留和落盘替换整体推到阶段 3。那样阶段 1 的完成标准要改写，阶段 2 也就不必等它。
   - 决定：按推荐（主人：「全部按推荐」）。
8. **降级期间的撤回**（挑刺后新增）— 推荐：**接受，并写进产品文档**。在旧版里发生的撤回，旧版仍会发出会话里的旧摘要，升回本版后第一次请求才撤下。记忆库那一侧，旧版 provider 本来就按来源校验，不受影响。
   - 理由：旧版没有本批的守卫，这个缺口本批补不了。
   - 另一选项：无。可以做的只是在降级说明里提醒主人「降级期间撤回的内容，回到新版前仍可能出现在旧会话里」。
   - 决定：按推荐（主人：「全部按推荐」）。

## 验收

- 快测：
  - `pnpm run build`、`pnpm run check:types`、`pnpm run check:arch`
  - `node --test tests/behavior-list/companion-compaction.test.mjs tests/behavior-list/companion-preset.test.mjs tests/behavior-list/companion-request.test.mjs tests/regressions/audit-r6-memory-scope.test.mjs tests/arch/storage-locations.test.mjs dist/tests/memory/memory-batch.test.js`
  - `pnpm run test:memory`
- 契约测试（假模型，新增，进行为清单；定时用例显式设置轮数、闲置和最短间隔）：
  - **保留 K 轮**：「当面」聊 8 轮后闲置。核对三点：后台生成了材料、写进了记忆库、会话没动。第 9 轮第一步，替换的区间正好是前 4 轮，后 4 轮和第 9 轮原样保留；这次替换没有调模型；请求里是中文检查点。
  - **材料没好就开口**：模型调用挂起时主人开口，本轮不等、不替换；材料好了以后下一轮第一步落下。
  - **区间变了**：材料就绪后分别做手动 `/compact`、工具结果裁剪、只改投影不改序号（图片卸载），下一轮都不落材料。
  - **落下后本步被拒**：落下后让准入拒绝本步，下一轮不重复落，记忆库只有一条。
  - **共用引擎**：两个「当面」会话共用同一预设，各自的材料不串。
  - **四个撤回时机**：分别在整理前、写进记忆库后落下前、落下后撤回同一条事实，再测一次撤回后 provider 断开。每种情况都核对下一次实际 POST：检查点、召回块、精读结果里都没有那条事实。仍可见的原话按 `conversation.ts:426` 不承诺清除，单独标记，不算失败。
  - **跨会话、同轮下一步**：分别在三个时刻从另一会话撤回，核对实际普通 POST 和实际压缩 POST：
    - 「当面」已取到召回、尚未发包；
    - 工具步 1 和步 2 之间；
    - 换模型压缩和溢出重试各一次。
  - **派生内容**：B 会话精读 A 会话的事实后复述并被压缩；撤回 A，B 的检查点撤下。
  - **精确来源，正反对照**：两次摘要压出相同正文但覆盖不同来源；撤回其中一段的一句，只撤下依赖它的那份，另一份仍在。加一个主人后来独立重提的正例，新说的话不受影响。
  - **基础引擎路径**：压力压缩、「生活」的 `compactNow` 各压一次。撤回区间里的一句，检查点撤下；撤回区间外的一句不受影响。
  - **旧检查点**：用 0.10.1 格式（没有来源记录）的检查点，撤回其中一句，升级后第一次请求即撤下。
  - **持久化的撤下**：撤下 → 刷盘 → 关闭 → 从 JSONL 冷启动重开 → 续聊。会话能读回；旧正文不在实际 POST 里；旁边的工具调用仍有对应结果（复用 `tests/behavior-list/companion-compaction.test.mjs:165-198` 的配对检查）。
  - **崩溃和对账**：分别在四处中断，重启后按材料 ID 和 `compactionId` 对账，记忆库条目和扣轮各一次：
    - 记忆库写完、未回执；
    - summary 后、replace 前；
    - replace 后、end 前；
    - Core 记下 `compactionId` 后、日志刷盘前。
  - **查不清和换绑定**：撤回后立即断开 provider、立即关闭 Memory、A→B→A，下一次 POST 都不带旧摘要；关闭期间的原话没有补写进记忆库。
  - **请求前检查的开销**：3 个可见检查点、每个 50 条来源时，测一次检查的耗时并记进执行结果。
  - **标准预设**：请求逐字节不变（`node scripts/measure/companion-requests.mjs --confined`）。
- 门禁：
  - `pnpm run test:behavior-list`
  - `pnpm run verify`
  - C4（发布前必做，候选用冻结的 `.tgz`）：`pnpm run check:downgrade --baseline v0.10.1 --baseline v0.10.0 --baseline v0.6.0 --candidate <候选 tgz> --official-v060 <正式 0.6.0 包>`。`result.json` 的 `exitCode` 必须是 0。新增的续聊段：
    - 0.10.1、0.10.0：「落下材料后降级续聊、再升级续聊」「撤下后降级续聊」「先降级、在旧版撤回、再升级，第一次请求撤下」；
    - 0.6.0：旧入口按原 ID 续聊、新预设缺席、再升级恢复；
    - 待落材料往返后的去向（区间没变就落，变了就丢弃）。
- 真实流程（假模型，从插件入口走）：
  1. 原完成标准：一个合成会话里两个人说话 → 压缩前记下各句归属 → 压缩替换 → 重启 → 问刚才是谁说的 → 回答正确，并且是中文第一人称。
  2. K 轮：在合成「当面」会话里，主人说一件事 → 聊满 6 轮 → 闲置到点 → 记忆库里有一条带 `companion-1` 和 `material_id` 的摘要 → 第 7 轮开口，最近 4 轮原样，之前的换成摘要 → 用 `pet_memory_forget` 撤回那件事 → 下一次请求里检查点已撤下，召回也取不到那条摘要 → 重启后仍是撤下状态。
- 手动（主人，在隔离机上）：
  1. 「当面」聊七八轮，让她记一件具体的事（例如「周五要交房租」）。等闲置到点后再回来，问她刚才最后聊的两三件事，她应该答得出原话层面的细节。
  2. 让她「忘掉交房租这件事」，再问她周五要做什么：她不应该从摘要里再说出房租。
  3. 都通过后，先做备份恢复演练（`scripts/companion-backup.mjs`），再升级日常机器。

## 执行结果

## 审查结论
