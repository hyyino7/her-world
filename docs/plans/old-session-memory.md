# 新「当面」会话首轮召回旧事

- 级别：常规
- 状态：已确认

## 目标与外部变化

主人升级前在旧的标准预设会话里说过一件事（例如猫名），之后又聊了很多别的。升级后新开「当面」，第一句问「我的猫叫什么来着」：修好后，首个模型请求的记忆块里有旧会话的那句原话，伙伴能据此回答。主人不用归档或重开旧会话，也不用重新告诉她。

**根因。** 伙伴会话首步先把本轮问题写进记忆库，再拿它去召回：
- `observeInputs` 给本轮输入排队（`src/core/native/agent.ts:259`、`src/core/native/conversation.ts:202-204,212`）；
- `memory.prepare` 把整库排队的来源都写进记忆库，本轮问题也在里面（`src/core/native/agent.ts:289`、`src/core/native/memory.ts:175-182`）；
- 之后才 `memory.recall(本轮问题)`（`src/core/native/agent.ts:295`）。

问题和查询逐字相同，上游检索一命中就不再放宽匹配去找别的（`vendor/mnemosyne/service/src/cognitive_memory/retrieval/planner.py:47`、`retrieval/pipeline.py:149`），真正的旧事实进不了候选。provider 的排除表在检索之后才生效（`src/memory/provider.py:498-503`），新会话里排除表又是空的（`src/core/native/conversation.ts:302-318`），挽救不了。问题自己还占掉了 recent 通道里「主人最近的话」那一位。这段顺序 0.9.0 就有；旧会话整段历史都在上下文里，所以看不出来。0.10.0 把主人换到新会话，召回成了旧事唯一的来源，问题才暴露。复现与排除过的猜测见分支 `codex/old-session-memory` 上的 `tests/regressions/old-session-memory.test.mjs`（5 例，4 过 1 败）。

**修后不变的两项设计代价**，要和主人说清：
- 决定 7：升级后在旧普通会话里**新说**的内容不进她的记忆（`docs/decisions.md:463-467`、`src/core/workspace.ts:538-549`）。
- 每轮自动召回默认最多 8 条，多个通道轮流取（`src/core/companion-settings.ts:29`、`src/memory/provider.py:476-497`）。笼统地问「以前聊过什么」只能看到少数几条，回不到旧会话那种整段历史都在的感觉。

## 范围变化

无。修的是当前阶段已交付的「伙伴预设」在试用中暴露的 bug，按[旧版修 bug 的规则](../product.md#旧版修-bug-的规则)先把失败测试放进行为清单，再修主线。不提前做独立个体阶段 3「记忆合一」，也不调召回条数。

## 改动范围

- 这一步是：改逻辑
- 允许修改：
  - `src/core/native/agent.ts`：首步召回段（`:286-319`）改顺序
  - `src/core/native/memory.ts`：`NativeMemory` 加一个只在内存里的「暂缓采集」集合，`prepare` 扫队列时跳过它（`:175-182`）
  - `tests/behavior-list/old-session-memory.test.mjs`（从 `codex/old-session-memory` 的 `tests/regressions/` 挪来，只留一份）、`tests/behavior-list/index.json`
  - `docs/architecture.md` 5.9.2「请求与召回的现行接点」补一句顺序（`:640`）；`docs/product.md`「故障家族」新登记一行
  - `pnpm run build` 产生的对应 `dist/src/core/native/{agent,memory}.{js,d.ts}`（不计入提交阈值）
- 做法（推荐 B）：
  1. 首步拿到 `observeInputs` 的返回值（就是写进 `native-current-inputs` 的那组 ID），从中挑出本库仍为 `queued`、没有回执、`sourceKind` 为 `user_statement` 的主人发言，同步登记到 `NativeMemory` 的暂缓集合（按 `storageId + sourceId`，登记前没有 `await`）。
  2. `prepare` 照常连接、补采其他待办（旧会话的积压也在这一步入库），但跳过暂缓的 ID。
  3. 照原样 `recall(query, true, binding)`，取出本轮召回文本。
  4. 复核 `currentTurn`、取消状态和 `binding` 后，用同一个 `binding` 对暂缓的 ID 定向 `capture`，然后撤销暂缓，再把第 3 步的文本交给 `WorldRecall.prepare`（`src/core/native/agent.ts:315`）。不因为写入了问题而再召回一次。
  5. 无论成功、失败、取消还是关闭，都在 `finally` 里撤销暂缓。
- 必须复用：`memory-source-work` / `memory-ack` 持久队列与回执（`src/core/native/memory.ts:135-172`）、`NativeMemoryBinding` 与 `assertBinding`（`:31-45`）、`capture`、`recall`、`WorldRecall.refresh/prepare/request`（`src/core/native/recall.ts:14-45`）。相关度、资格和打包仍由 provider 负责。
- 不做：
  - 不改 provider 和 `vendor/**`（禁改；而且扩大排除表也补不回没进候选的条目）。
  - 不改持久格式和队列状态值。
  - 不改召回条数、预设、决定 7。
  - 不给显式采集入口加等待：`detail`、工具前的定向采集（`src/core/native/conversation.ts:354-368`）、生活回顾的 `dialogueForDay → captureQueued`（`src/core/review-dialogue.ts:25-47`）。见拍板点 2。

## 特殊情况

- **Memory 未配置或关闭**：`memoryFor` 为空，不登记暂缓，聊天照常（`src/core/native/agent.ts:287,300`）。
- **连接或召回失败**：沿现有故障路径清空召回、继续聊天（`src/core/native/agent.ts:299`）。撤销暂缓后，本轮发言仍是 `queued`，轮末 `finishTurn` 的 `prepare`（`src/core/native/conversation.ts:259-263`）或下一次 `prepare` 会补采。
- **召回成功但定向采集失败**：本轮召回仍可用（读的是采集前的库）；来源保留 `queued`，记录错误。不用写入后的二次检索补救。
- **取消、中止**：不再发起定向采集，`finally` 撤销暂缓。已经发出的 provider 写入按原来源 ID 幂等重放（`src/memory/provider.py:279-288`）。
- **崩溃**：暂缓只在内存里，重启即消失。`queued` 是持久的，下一次 `prepare` 照常补采，不需要迁移。
- **换绑（含 A→B→A）**：定向采集前后都 `assertBinding`。绑定变了就不把旧文本送进模型，也不把回执写进新库，沿原逻辑空召回。
- **只有事实、没有主人发言，或文本为空**：没有可暂缓的 `user_statement`，行为与现在一致。事实和系统信封不暂缓、不改顺序：provider 识别信封时要查事实根（`src/memory/provider.py:82-88`）。
- **后续步骤、主人中途接管、guest、渠道、生活自治**：只有首步召回（`src/core/native/agent.ts:285`）。guest 和渠道的主人发言也是 `user_statement`，同样受益；`system` 来源不受影响。
- **已经被自匹配写进库的旧问题**：不迁移、不清洗。它们是真实的历史发言，当时错的是读取顺序。
- **降级**：没有新增持久数据，旧版读到的库与现在一致，按往返条件免做降级往返；合并验收时以实际 diff 核对。

## 概念与扩展检查

新增的只是 `NativeMemory` 内部一个进程内集合：「本轮首步召回期间暂不采集的来源」。拥有者是 Core 原生 Memory。没有新的持久数据、kind、词表、工具、事件、设置或层间接口；`arch/layers.json`、`arch/storage.json` 不变。暂缓操作是 Core 原生模块间的内部方法，不挂到 `petMemory` 的对外服务上（`src/memory/plugin.ts:3-15`）。

故障家族新登记一行：「首步召回只读本轮发言入库前的记忆」，修复后记第 1 批。

## 拍板记录

1. 本轮发言什么时候进记忆库。推荐 **B**：召回之后、进模型之前，入库时机基本不变，只改顺序。另一个选项是 A：首步跳过、留给工具调用或轮末再采，改动更少，但模型运行期间本轮发言一直没入库，崩溃时要等下次补采。决定：按推荐（主人 2026-11-30「全部按推荐」）
2. 暂缓要拦住哪些入口。推荐**只拦 `prepare` 的整库扫队列**：另一个会话的轮末或工具调用正好落在这几百毫秒里，最常见的就是这条路。显式点名某个来源的采集（`detail`、工具前采集、生活回顾）不拦；它们碰上这个窗口的概率很低，后果只是这一轮偶发旧问题，不丢数据。Codex 草稿建议给显式入口也加「等暂缓放行」，我没采纳：要多一套等待和释放，复杂度和死锁风险都不划算。决定：按推荐（主人 2026-11-30「全部按推荐」）
3. 旧数据和故障登记。推荐保留已入库的旧问题，不迁移；故障家族新记一行、1 批。决定：按推荐（主人 2026-11-30「全部按推荐」）

## 验收

- **先红后绿**：在实施 worktree 把测试挪进 `tests/behavior-list/old-session-memory.test.mjs`，五个顶层用例各登记一条（`level: "L1"`、`l1Stage: "阶段 1"`、`categories: []`、`families: []`，格式照 `tests/behavior-list/index.json:2072-2079`）。
- **取证点要改**：原测试在轮后又查了一次 provider，并以第二次的结果为准（`tests/regressions/old-session-memory.test.mjs:141,151`）。修后本轮问题已经入库，第二次查询会合法地重新自匹配。改为只看首步实际返回的四处：`context` 调用结果、`memory.context`、`decision.messages`、模型适配器收到的消息。另外断言：召回块里没有本轮问题的来源 ID；模型入口处本轮来源已 `acknowledged`。改完先在未修的主线上确认「窗口外旧猫名未送达」这一条失败。
- **并发**：加一个用例。用可控等待点把新当面停在召回前，让另一会话跑一次 `prepare`：旧待办入库，本轮问题仍为 `queued`；放行后首个请求收到猫名。再在同一等待点取消、换绑：没有晚到的请求，也没有写错库的回执。等待和回执断言可复用 `tests/regressions/audit-r6-memory-scope.test.mjs:22-45,149-155`。用事件控制先后，不用固定延时。
- 快测：
  ```sh
  pnpm run build
  node --test tests/behavior-list/old-session-memory.test.mjs tests/behavior-list/native.test.mjs tests/behavior-list/policy-qq.test.mjs tests/regressions/audit-r6-memory-scope.test.mjs
  ```
  Memory 测试要监听本机回环，Codex 沙箱里被拒记为环境失败，由 Claude 在沙箱外跑。
- 门禁：`pnpm run test:behavior-list`；合并前跑一次[全量门禁](../development.md#全量验证与发布)。
- 手动（主人，隔离机）：
  1. 在 0.10.1 的「当面」会话里说一个唯一的合成猫名，再聊 10 轮以上别的。0.10.1 的标准预设会话不进记忆，造不出旧数据，所以用「当面」造；它和升级前的旧会话走的是同一条写入路径。
  2. 换候选包，新开「当面」，第一句只问「我的猫叫什么来着」（问题里不带答案），看她答没答对。
  3. 在标准预设会话里说一条新事实，再新开「当面」问，确认问不到（决定 7）。

## 执行结果

- `tests/behavior-list/old-session-memory.test.mjs` 承接原复现测试，仅保留这一份；`index.json` 登记五个原用例和一个并发用例为 L1。
- 改生产代码前按测试名跑窗口外猫名，1 项按预期失败：按 ID 可读旧原话，首步实际 `context` 缺少猫名。并发红测的三个分支均发现另一会话提前采集了本轮问题。
- `src/core/native/memory.ts` 在内存中暂缓本库排队的本轮发言。`src/core/native/agent.ts` 在首步召回后用原绑定定向采集，再交付已取得的文本。`dist` 同步生成两份 JS 和 `memory.d.ts`。
- `docs/architecture.md` 5.9.2 补充首步顺序，`docs/product.md` 登记故障家族第 1 批。
- `pnpm run build`、`pnpm run check:arch` 均通过。首次四文件快测 42 过、2 败（换绑子例及父例）：夹具换目录仍沿用同一库 ID。改为核对绑定路径和新目录 provider 的答复后，同一条快测命令 44 过、0 败，环境失败 0 项。
- 行为清单运行器按索引筛跑本文件，6 项全部通过。并发用例验证放行、取消和同名换绑，模型入口核对首步召回及本轮采集回执。
- 三份补丁按测试、修复、文档排序；已用基于 `3055e6c` 的临时索引逐份执行 `git apply --cached` 并核对文件内容。
- 完整行为清单和全量门禁留到合并前。隔离机换包、真实模型回答猫名及决定 7 的手动验收待主人完成。
- 审查返工：非首步的后台 `begin` 前后只检查当前轮次，进入下游前只检查取消状态，已对照 `main` 核对。首步保留取消和轮次复核、暂缓登记及 `finally` 释放，定向采集同时识别 `Rejection.detail.code` 和顶层 `code` 的 `STALE_BINDING`。`pnpm run build` 和 `pnpm run check:arch` 通过，已同步 `agent.js`。Memory 测试由 Claude 在沙箱外复跑。

## 审查结论

验收会话：Codex 只读审查后由 Claude 逐条回读代码核实。`pnpm run verify` 在 `8f5f4b9` 上沙箱外通过（Node 1706/1706，Python Memory 23 OK，发布与归档检查通过）。

### 必须修

1. **非首步的准入顺序被改了，超出方案范围。** `src/core/native/agent.ts:279-281,285-290,319` 把后台 `begin` 段并进首步的 `try/finally`，又用 `canContinue`（含 `payload.signal.aborted`）替换了原来的 `currentTurn`，最后的 `payload.signal.aborted` 也换成了 `!canContinue()`。这几处对 `first=false` 同样生效：已取消的后台步不再调用 `begin`；后续步在 `next()` 前多做一次 `currentTurn`（含 `workspace.status()` 的同步读），作用域失效时下游中间件不再执行。方案只允许改首步召回段（方案「改动范围」），这些后续步行为没有测试覆盖，也没有拍板。要求：`first=false` 时，后台段和进 `next()` 前的检查与 main 逐字等价（只看 `currentTurn`，最后只看 `payload.signal.aborted`）；首步可以保留新增的取消与轮次复核。

### 建议修（不阻塞合并）

- `src/core/native/agent.ts:306` 只认顶层 `error.code`，Core 的 `Rejection` 把代码放在 `detail.code`（`src/core/storage.ts:8-12`）。紧跟的 `memory.assertBinding(binding)` 会再抛一次，所以结果正确，但会先多记一次「写入待补」。照 `src/console/settings.ts:217-218` 的写法同时认两种形状。
- 首步有两条以上暂缓发言时，`capture` 逐条写入期间不看取消（`src/core/native/memory.ts:137-172`），已取消的轮还会再发一条 `observe`。最终状态不变：取消的轮在轮末 `finishTurn` 照样 `prepare` 补采（`src/core/native/conversation.ts:259-263`）。
- 换到 `storageId` 相同、目录不同的库时，A 的暂缓发言释放后会被 B 的整库 `prepare` 采走（`src/core/native/memory.ts:189-191`）。队列只按 `storageId` 认库是原有边界，本次只是把窗口拉长到召回期间；生产上能否形成同 ID 不同目录的布局未证实。
- 并发用例的等待点在 `prepare` 扫队列之前，没覆盖定向 `observe` 在途时的取消或换绑。
