# 独立个体阶段 0 · 复现人称错乱来源，修正回顾角色说明

- **级别**　常规
- **状态**　已确认（2026-11-29 主人：「全部按推荐」）
- **目标版本**　Her World 0.9.0
- **起草基线**　本地 `main`，提交 `1c9a16c`。Codex 只读起草，Claude 抽查了回顾说明、Life 称谓、情绪和 guest 写死身份四处的 `file:line`。凡属运行结果的次数，留到执行时填写。

## 目标与外部变化

主人继续用 DSH **标准预设**。0.9.0 回顾当天对话时，模型看到的说明应明确写成「`user` 是主人说的原话，`assistant` 是你当时的回复」。回顾仍读同一页原文。主人试用时，观察她能否分清「主人说过什么、我说过什么」，以及日记里的「我」有没有换人。主人已确认日常预设并反馈过第三人称自称和认错人，相关场景包括引文归属及第一人称日记。[docs/product.md:305](docs/product.md:305) · [docs/product.md:322–325](docs/product.md:322) · [src/living/plan/review.ts:18–38](src/living/plan/review.ts:18)

本次交付两样东西。其一是能从原始模型请求复核的结论，写清编程身份、英文压缩指令、压缩后的摘要和错误角色说明分别出现在哪一笔请求、哪个字段、几次。其二是通过失败测试验证的小错修复，随 0.9.0 交主人试用。**请求里出现了错误说明，可以由假模型实验坐实。它是不是主人那次认错人的主因，仍须与实际表现分开记录。** [docs/product.md:448–463](docs/product.md:448) · [docs/decisions.md:451–455](docs/decisions.md:451)

## 范围变化

无。本方案落实已同意的安全网第 2 件事。第 1 件事已有主人的答案，第 3 件备份恢复演练仍由主人另做。三件事有结果后再评审是否继续、缩小或止步。阶段 1 的伙伴预设和伙伴压缩保留原完成标准。阶段 1 文档中重复提到的回顾说明修复，届时只核对本次行为测试继续通过。[docs/product.md:448–471](docs/product.md:448) · [docs/product.md:475–495](docs/product.md:475) · [docs/product.md:137–142](docs/product.md:137)

## 改动范围

本步是**改逻辑**，产品侧限于模型读到的文字。以下分别列出确定的小错、核对过的相邻路径，以及宿主压缩的实际来源。

### 一、哪些文字有直接证据

| 位置 | 核对结果 | 建议处置 |
|---|---|---|
| 回顾工具说明 | **确定，且与主人反馈直接相关。** 主人输入以 `owner_statement` 和主人 actor ID 入账。伙伴完成的回复以 `model_interpretation` 和伙伴 ID 入账。回顾只选这两类，依次映射为 `user`、`assistant`。工具说明却把 `user` 解释为伙伴，又让伙伴把自己的回复读作另一个「助手」的回复。[src/core/native/conversation.ts:244–255](src/core/native/conversation.ts:244) · [src/core/native/conversation.ts:269–281](src/core/native/conversation.ts:269) · [src/core/review-dialogue.ts:25–39](src/core/review-dialogue.ts:25) · [src/living/plan/review.ts:18–22](src/living/plan/review.ts:18) | **必修。** 只换角色说明。保留日期、分页、覆盖不完整的说明及返回结构。 |
| Life 对主人称谓的代入 | **确定存在同词指两人的情况。** 实际效果是她读到「伙伴把这个世界停了一阵」「过了伙伴给我定的每天预算」，而在 Her World 里「伙伴」指的正是她自己。 Her World 把模型侧称作「伙伴」，但传给 Life 的 `partner` 也固定为「伙伴」。上游把这个值代进「把这个世界停了一阵」和「给我定的每天预算」的人。这里实际指操作生活设置的人。上游本身用 `partner` 指交谈的另一方，与回顾返回角色无关。[AGENTS.md:3](AGENTS.md:3) · [src/living/plan/plugin.ts:253–265](src/living/plan/plugin.ts:253) · [src/living/plan/plugin.ts:746–768](src/living/plan/plugin.ts:746) · [vendor/dsh-world/lib/life/runtime.js:130](vendor/dsh-world/lib/life/runtime.js:130) · [vendor/dsh-world/templates/alarm.md:12](vendor/dsh-world/templates/alarm.md:12) · [同文件:34](vendor/dsh-world/templates/alarm.md:34) | **推荐同修。** 在 Her World 传值处把人的称谓写成「主人」，一次覆盖两个模板。能确定称谓冲突，不能由此断定主人那次认错来自 Life。 |
| 情绪说明与 guest 公开提示 | **有条件地确定。** 角色名称可由主人修改或留空，实际身份段读取当前名称和角色设定。情绪段却固定说「你是同一个大肥鱼」，guest 前缀也固定说「你是大肥鱼」。配置了另一个明确身份时，同一次组装会同时告诉模型两个身份。现有 guest 测试已经能取得这两个段以及 Core 身份段。[docs/settings.md:94](docs/settings.md:94) · [src/core/workspace.ts:22–29](src/core/workspace.ts:22) · [src/core/native/conversation.ts:431–438](src/core/native/conversation.ts:431) · [src/emotion/plugin.ts:190–195](src/emotion/plugin.ts:190) · [src/emotion/plugin.ts:230–232](src/emotion/plugin.ts:230) · [src/channels/guest.ts:5–18](src/channels/guest.ts:5) · [tests/behavior-list/policy-qq.test.mjs:77–87](tests/behavior-list/policy-qq.test.mjs:77) | **推荐同修这两句。** 情绪段保留「桌面和房间里的都是你」，guest 段保留「你正在外部聊天中与对方交流」。名字由已有身份段提供。保留公开角色卡的归属提示和 guest 权限。 |
| QQ 引用里的名字 | **确定有写死的名字，实际 QQ 显示名不确定。** 引用已核实是本账号发出的消息、且群资料中找不到原行时，程序把 `quote.sender` 写成「大肥鱼」，随后随语料落盘。好感度卡片另有同名标题。这里涉及历史引用的发送者显示值，Core 名称也不能证明当时的 QQ 昵称。[src/channels/qq.ts:188–203](src/channels/qq.ts:188) · [src/channels/group-material.ts:86–105](src/channels/group-material.ts:86) · [同文件:134–145](src/channels/group-material.ts:134) · [同文件:182–184](src/channels/group-material.ts:182) | **列为边界，不按本次文字修复处理。** 批量换名会把历史引用也当成当前身份问题。没有核实的昵称就保留未知，不从主人数据取证。 |

其余指定路径核对如下。以下均**未找到可直接认定的主客倒置**，本版不据此改写提示或历史材料。

| 已核对路径 | 代码里能确认什么 |
|---|---|
| 回顾闹钟、日记、自述、records 段 | 闹钟要求先读当天对话，以第一人称写日记，并明确提醒「别把聊天对象的口吻写成自己的」。records 段给出自述、日记位置，写「你的自述与真实经历原文」。自述经稳定读取后按原文注入，Console 也有编辑入口。它们不能证明某句旧自述由谁写成，更不能据此改主人的历史自述。[locale/life/review-alarm.md:2–6](locale/life/review-alarm.md:2) · [src/core/companion-foundation.ts:190–204](src/core/companion-foundation.ts:190) · [src/core/companion-writing.ts:46–54](src/core/companion-writing.ts:46) · [src/core/records.ts:79–92](src/core/records.ts:79) · [vendor/dsh-world/lib/self.js:10–24](vendor/dsh-world/lib/self.js:10) |
| Life 提示与渠道转述 | 生活提示明确表示生活事件不是用户发言，其输入登记为 `virtual_action`。QQ 分开携带触发消息及引用上下文，微信注明引用不是原作者的新发言。渠道归因分别处理主人、访客和系统补答。不能把所有外层 `user` 消息统一解释为主人原话。[src/living/plan/plugin.ts:88–92](src/living/plan/plugin.ts:88) · [src/living/plan/tool-policy.ts:66–69](src/living/plan/tool-policy.ts:66) · [src/channels/sessions.ts:67–81](src/channels/sessions.ts:67) · [vendor/dsh-world/lib/adapters/qq-home.js:25–35](vendor/dsh-world/lib/adapters/qq-home.js:25) · [vendor/dsh-world/lib/ecosystem/wechat/home.js:31–41](vendor/dsh-world/lib/ecosystem/wechat/home.js:31) |
| 记忆召回、Python 摘要与提炼 | 召回外层使用带 `chatpet-recall` 来源的 `user` 消息。内层原话保留角色、`actor_id` 和渠道归属，系统互动另列。Python 的摘要入口接收并校验宿主传来的正文；对话规则合并调用已有实现，事实写入核对引文。所查路径没有第二份生成英文编程摘要的 Python 模型提示。旧 Bank 摘要没有模板版本，只能记「未知」。[src/core/native/recall.ts:26–30](src/core/native/recall.ts:26) · [src/memory/provider.py:128–145](src/memory/provider.py:128) · [同文件:395–411](src/memory/provider.py:395) · [同文件:510–524](src/memory/provider.py:510) · [同文件:530–544](src/memory/provider.py:530) · [同文件:572–599](src/memory/provider.py:572) · [vendor/mnemosyne/service/src/cognitive_memory/cognition/consolidate.py:80–101](vendor/mnemosyne/service/src/cognitive_memory/cognition/consolidate.py:80) |

### 二、标准预设的英文模板从哪里来

以下 `DSH:` 均指已安装归档 `/Applications/DeepSeek Harness.app/Contents/Resources/app.asar` 内的 `dsh/node_modules/@deepseek-ai/`。本次直接读取归档索引和文件字节，核实了 `app.asar/dsh/package.json:2–5` 的版本为 `0.2.2-rc.5`。同时核对了压缩包的实际加载入口 `DSH:dsh-compaction-basic/package.json:16–19` 和编译产物 `DSH:dsh-compaction-basic/lib/index.js:244–280,306–320`。

| 进入请求的内容 | 来源及位置 |
|---|---|
| 编程身份 | 标准预设的 persona 前缀为 `You are a coding agent powered by the {{model}} model.`，按预设作用域登记。另一个 `harness:identity` 只说由 DeepSeek Harness 驱动，两者须分别识别。`DSH:dsh-web-app/presets/standard.patch.yml:5–14`，`DSH:dsh-persona/src/index.ts:57–66`，`DSH:dsh-system-prompt/src/index.ts:456–462`。 |
| 发给摘要模型的英文指令 | 标准预设在隔离组装入 `dsh-compaction-basic`。引擎取当前请求头的工具及待压缩会话片段，最后追加一个 `user` 文本块，要求按八个工程章节、用简洁英文写摘要，其中包括 `Files and Code`、`Errors and Fixes`。流调用标为 `purpose: compaction`。`DSH:dsh-web-app/presets/standard.patch.yml:72–84`，`DSH:dsh-compaction-basic/src/region.ts:544–562`，`DSH:dsh-compaction-basic/src/summarizer.ts:32–67,144–169`。 |
| 下一轮读到的摘要 | 引擎把**模型实际返回的文字**包在英文前导与 `<compacted-summary>` 标签之间，作为合成 `user/message` 替换选中的可见区间。下一轮可以看到这一包内容。八节写作指令本身与包内摘要正文要分别计数。`DSH:dsh-compaction-basic/src/summarizer.ts:69–71,183–193`，`DSH:dsh-compaction-basic/src/region.ts:410–418,491–509`。 |

**结论：现有 Her World 可以影响送去压缩的会话材料，也可以请求压缩；没有不改标准预设组合就替换这份内置指令的现成配置。** 批处理优先取当前会话预设的压缩服务，缺失才查全局，只向它传入 agent 和取消信号。宿主配置可选摘要模型、预算和重试次数，模板定制点是引擎的 `summarize()`。服务提供方和使用方须共享预设的隔离组。Her World 当前登记的自有预设是 guest。[src/memory/batch.ts:34–57](src/memory/batch.ts:34) · [cordis.patch.yml:24–32](cordis.patch.yml:24) · `DSH:dsh-compaction-basic/src/index.ts:105–126,261–279` · `DSH:dsh-agent-preset-registry/README.zh.md:56–60`

所以 0.9.0 **只复现英文压缩路径**。替换出厂编程人设归阶段 1「伙伴预设」，中文摘要及压力、溢出、换模型的处理归「伙伴压缩」。[docs/product.md:475–484](docs/product.md:475) · [docs/product.md:488–497](docs/product.md:488) · [docs/decisions.md:352](docs/decisions.md:352)

### 三、怎样取得请求层证据

1. **先抓未修版本，再抓候选。** 在修产品文字之前，用当前 `main` 的运行时代码抓一遍；修完用同一序列和同一 rc.5 重跑。两遍各从全新的合成 profile、工作区、Bank 和 home 开始，记录源码提交、包 SHA-256、标准预设 SHA-256、home 实际 `agentPreset`、路由和模型。复用 `experiment` 打包和隔离、`openProfile` 装配，以及 `mountInstalledStandard` 装入宿主自己的标准预设。每遍只跑默认开关组；已有六组是成本基线实验，不必为这次前后核对重复六遍。[scripts/measure/run-sequence.mjs:21–34,83–129](scripts/measure/run-sequence.mjs:83) · [scripts/measure/lib/profile.mjs:10–25,61–91](scripts/measure/lib/profile.mjs:61) · [scripts/checks/lib/native-standard-preset.mjs:32–42](scripts/checks/lib/native-standard-preset.mjs:32) · [scripts/measure/request-diff.mjs:57–77](scripts/measure/request-diff.mjs:57)
2. **用现成的两天灯塔对话走真实入口。** 合成主人通过 QQ 私聊进入共享 home。挑回顾前的一条主人输入及一条能与它区分的伙伴回复作为发言标记。沿用现成的 `review`、`compact`、`life-day-two`、`q01` 步骤。回顾必须取得成功的读工具回执，手动压缩必须有摘要事件和被替换的历史，再取同一会话压缩后的首个普通请求及首个主人追问。回顾触发的后台压缩另列，避免误当成回顾回合。[scripts/measure/sequence.json:10–32](scripts/measure/sequence.json:10) · [scripts/measure/lib/qq.mjs:32–40](scripts/measure/lib/qq.mjs:32) · [scripts/measure/lib/scenario.mjs:128–160,200–205](scripts/measure/lib/scenario.mjs:128)
3. **复用已有捕获和核对方式。** `captureServer` 保存真实适配器发给回环 `/v1/messages` 的 POST 原始字节。用 `http.jsonl` 的 Base64 `raw` 还原 JSON，以 `run.json` 的 `joined` 和 `streams` 对上步骤、会话、用途、逻辑请求与 HTTP 尝试。回顾工具结果按调用 ID 核对，借用 `checkLifeReview` 的原文页检查；压缩借用 `checkLifeHistory` 的「摘要调用 → 继续同一会话 → 核对原事件」做法。这两个现有检查提供行为证据，最终定位以 POST 为准。[scripts/measure/capture-server.mjs:52–89](scripts/measure/capture-server.mjs:52) · [scripts/measure/run-sequence.mjs:37–63,136–146](scripts/measure/run-sequence.mjs:37) · [scripts/measure/lib/trace.mjs:14–23,47–55](scripts/measure/lib/trace.mjs:14) · [scripts/lib/check-life-review.mjs:54–72](scripts/lib/check-life-review.mjs:54) · [scripts/lib/check-life-history.mjs:56–78](scripts/lib/check-life-history.mjs:56)

**报告按下表逐笔填写。** 每个命中给出 HTTP 文件行号、实际 JSON 路径、该字段内出现次数。另汇总「命中的逻辑请求数／检查的逻辑请求总数」与「实际 HTTP 次数」。同一历史随多笔请求重发，每笔分别记；重试保留尝试号。相邻同角色内容可能合并，工具调用结果在协议外层也可能是 `user`，所以不能靠全文搜索 `user` 或工具名计数。`DSH:dsh-llm-deepseek/src/serialize.ts:91–100,106–128,150–166` · [scripts/measure/request-diff.mjs:7–24,35–44](scripts/measure/request-diff.mjs:7)

| 取哪一笔 | 查什么、怎样算一次 |
|---|---|
| 回顾首步及后续各步 | 在顶层 `system` 和历史 `role=system` 文本中查编程身份，单列 Harness 通用身份。在 `tools[i]` 中按 `name=read_review_dialogue` 找到实际 `description`，分别计旧说明、新说明。历史 `tool_addition` 只有名称引用时，不算说明再次出现。 |
| 回顾读工具后的下一笔 | 通过 `tool_use_id` 找到对应 `tool_result`，解开返回页，在 `items` 中定位主人标记和伙伴标记。记录各自的 `role`、原文和出现次数。只抓到工具定义、没有读到两条归属证据时，不能判定整条回顾路径已复现。 |
| 用途为 `compaction` 的辅助请求 | 在末尾 `user` 内容中定位完整英文指令，以指令开头和英文写作要求作双重校验。八个章节属于一份模板。按每次实际提交计数，同时标明这笔压缩由回顾、批处理还是手动触发。 |
| 压缩后首轮及 `q01` 主人追问 | 分别数英文前导、成对的摘要标签和标签内的合成摘要正文。识别同一摘要是否又经记忆召回出现，分别标为「检查点」和「召回」。当前假模型在压缩时固定返回**中文**灯塔摘要，因此可以实证「英文指令发出、返回正文进入下一轮」；不能把预置中文或人为填入的英文当作真实模型依模板写出的结果。[scripts/measure/sequence.json:2–6,27–34](scripts/measure/sequence.json:2) · [scripts/measure/lib/scenario.mjs:53–75](scripts/measure/lib/scenario.mjs:53) · [src/memory/batch.ts:63–84](src/memory/batch.ts:63) |

两条路径分别给结论，允许「两条都复现」「只复现一条」「两条都没复现」。一个**有效**请求中未命中可以记 `0`；没有有效请求、没有成功压缩或对不上回执，应记「本遍无效」及原因。假模型能证明宿主、插件、工具及适配器实际把什么交给了模型，不能判断模型更相信哪段、自然回复会不会认错人，也不能给出主人日常的发生率或真实费用。[docs/product.md:450–451](docs/product.md:450) · [scripts/measure/capture-server.mjs:10–20](scripts/measure/capture-server.mjs:10) · [scripts/measure/lib/scenario.mjs:215–225](scripts/measure/lib/scenario.mjs:215)

### 四、允许修改与提交拆分

下表按推荐范围估算。每个提交限 **15 个文件、600 行**；相应 `dist/src/**` 构建产物随源码提交，按项目规则不计入阈值。测试先在旧实现上得到预期失败，修复后再与源码一并提交。[AGENTS.md:54–56,70–71](AGENTS.md:70) · [docs/product.md:137–142](docs/product.md:137)

| 提交 | 允许修改及产物 | 预计手写规模 |
|---|---|---|
| 1．定位两条请求路径 | 在现有运行入口增加**拟新增**的 `--confined-perspective` 模式，调用一次受限默认组；在已有请求解析处加逐笔定位与计数，复用现有输出目录和保存方法。开发说明补一条跑法。先在此提交留下未修基线。[scripts/measure/run-sequence.mjs:142–159](scripts/measure/run-sequence.mjs:142) · [scripts/measure/request-diff.mjs:7–44](scripts/measure/request-diff.mjs:7) · [docs/development.md:128–144](docs/development.md:128) | 3–4 文件，≤250 行 |
| 2．纠正回顾工具角色说明 | 改工具说明；在现有 Life 行为测试中增加「声明与两条实际原文一致」的用例并登记索引。[src/living/plan/review.ts:18–22](src/living/plan/review.ts:18) · [tests/behavior-list/policy-life.test.mjs:212–228](tests/behavior-list/policy-life.test.mjs:212) · [tests/behavior-list/index.json:524–536](tests/behavior-list/index.json:524) | 3 文件，≤100 行 |
| 3．澄清 Life 中主人的称谓 | 改 Life 传给上游模板的 `partner` 值。用真实送入 home 的预算提醒或恢复消息验证称谓，登记独立行为条目。[src/living/plan/plugin.ts:261–264](src/living/plan/plugin.ts:261) · [tests/behavior-list/usage-ledger.test.mjs:123–149](tests/behavior-list/usage-ledger.test.mjs:123) · [tests/behavior-list/index.json:1972–1977](tests/behavior-list/index.json:1972) | 3 文件，≤90 行 |
| 4．去掉模型提示中重复写死的自我身份 | 仅改情绪与 guest 两句。用非默认合成身份分别验证普通 home 的情绪段、guest 的公开前缀，给两处各留能独立失败的行为条目。[src/emotion/plugin.ts:190–195](src/emotion/plugin.ts:190) · [src/channels/guest.ts:5–17](src/channels/guest.ts:5) · [tests/behavior-list/policy-qq.test.mjs:64–87](tests/behavior-list/policy-qq.test.mjs:64) · [tests/behavior-list/index.json:582–590](tests/behavior-list/index.json:582) | 4–5 文件，≤130 行 |
| 5．回填已验证结论 | 在产品当前状态记录两条复现结果与试用状态；架构中已过时的「当前工具写错」改为指向验证结论，阶段 1 保留继承测试。候选验证、正式发行、主人试用各按实际进度填写。原始 POST 留在本机合成实验目录。[docs/product.md:305,448–463](docs/product.md:448) · [docs/product.md:481](docs/product.md:481) · [docs/architecture.md:847–854](docs/architecture.md:847) · [docs/development.md:140](docs/development.md:140) | 2 文件，≤55 行 |

## 特殊情况

- **空资料、分页、撤回或取消。** 测试选取同一当地日期、Memory 已准入的主人输入和伙伴回复。第一页未包含两条标记时按 `nextOffset` 续读。空页、`coverage=partial`、撤回或换绑不能被解释为某个人没有说过话。保留现有 home、来源以及取消复核。[src/core/review-dialogue.ts:19–39,43–63](src/core/review-dialogue.ts:43) · [src/living/plan/review.ts:23–38](src/living/plan/review.ts:23)
- **隔离或抓包失败。** 每遍都验证第四个本地探针端口确实被系统拒绝，模型请求只走本次回环捕获地址。端口不通、超时、HTTP 失败、账本与流无法对齐，各按失败原因记录。合成原始请求只进实验目录，不进伙伴 Repo、npm 包或真实模型服务。[scripts/measure/lib/confinement.mjs:6–19,29–39](scripts/measure/lib/confinement.mjs:6) · [scripts/measure/run-sequence.mjs:107–145](scripts/measure/run-sequence.mjs:107) · [package.json:38–79](package.json:38)
- **旧数据与降级。** 推荐四处修改都只改变新请求里的文字。回顾页的 `role`、来源、日记、自述、Bank 记录、会话指针、预设配置及其读取格式均不需要改。DSH 会把新工具说明照常记入新请求头，rc.5 在同名工具定义变化时重建声明；旧历史中可能仍有旧文字。隔离验收应续用一个已有合成 home，核对**新回顾的活动工具声明**已更新，保留历史原文。本单位建议免做专门的 **0.8.0／0.6.0 两套数据降级往返**，发行前按 `v0.8.0..候选` 的实际差异附上读路径证据，另核对已合入的 1b 改动；若候选实际改到旧读格式、日志结构、指针或预设，须重判。正式包的例行隔离换包仍照做。[docs/product.md:417–440](docs/product.md:417) · [docs/decisions.md:447](docs/decisions.md:447) · [src/core/review-dialogue.ts:9–12,55–63](src/core/review-dialogue.ts:55) · [src/memory/provider.py:530–544](src/memory/provider.py:530) · `DSH:dsh-agent-loop/src/agent.ts:672–696` · `DSH:dsh-session/src/tool-history.ts:26–42`
- **旧摘要来源未知。** 可以证明 rc.5 出厂标准预设这一次发送了哪个模板。不能凭旧摘要是英文、出现「助手」，或包含代码片段，就给旧 Bank 条目补上模板版本。此次没有历史回填。[docs/product.md:450–451](docs/product.md:450) · [src/memory/provider.py:530–544](src/memory/provider.py:530)

## 概念与扩展检查

无新增产品概念、词表、服务、工具、存储或层间接口。沿用 Core 已有的来源与回顾页角色、Life 已登记的回顾工具、Core 的角色身份段，以及 DSH 现有压缩用途。新增的次数和位置属于离线测量输出。[src/contracts/common.ts:55–58](src/contracts/common.ts:55) · [src/core/review-dialogue.ts:9–12](src/core/review-dialogue.ts:9) · [src/living/plan/review.ts:40–43](src/living/plan/review.ts:40) · [src/core/native/agent.ts:165–173](src/core/native/agent.ts:165) · [scripts/measure/lib/trace.mjs:14–23](scripts/measure/lib/trace.mjs:14)

## 拍板记录

| 需要主人决定 | 推荐 | 决定 |
|---|---|---|
| 是否付费用真实模型做一次小规模复现 | **本次不付费。** 请求层问题用真实适配器和假模型可验；自然语言表现交 0.9.0 日常试用。若主人另选付费，仅另行授权合成场景、账户、额度和重试上限，不沿用账本一期的额度。[docs/decisions.md:277–282](docs/decisions.md:277) · [docs/product.md:275–279](docs/product.md:275) || 按推荐（2026-11-29 主人：「全部按推荐」） |
| 复现和小错修复是否同版 | **同属 0.9.0，先复现后修复。** 修前、修后分别留证据；源码保留复现入口，正式运行包按现有清单交付修复。主人无需安装两个试用版。[docs/product.md:448–451](docs/product.md:448) · [package.json:38–79](package.json:38) || 按推荐（2026-11-29 主人：「全部按推荐」） |
| 小错修到哪里 | **推荐回顾说明一处、Life 主人称谓一处、情绪与 guest 的自我身份各一处。** 共四处产品文字，各自先见红。最小可选范围是只修回顾说明。QQ 历史引用、人工角色卡、数据库归属和旧文字不纳入这批。[src/living/plan/review.ts:20](src/living/plan/review.ts:20) · [src/living/plan/plugin.ts:262](src/living/plan/plugin.ts:262) · [src/emotion/plugin.ts:191](src/emotion/plugin.ts:191) · [src/channels/guest.ts:6](src/channels/guest.ts:6) · [src/channels/group-material.ts:86–105](src/channels/group-material.ts:86) | 按推荐（2026-11-29 主人：「全部按推荐」） |

## 验收

1. **每处先红后绿。** 回顾测试通过公开入口送入一句合成主人原话和一句不同的伙伴回复。进入回顾后先从实际工具 schema 读出说明，再执行工具，校验两行的角色、正文和说明指向同一人。Life 测试从送入 home 的真实提醒取文案。情绪与 guest 分别从实际组装的段取文案，并同时核对 Core 提供的合成身份。每项先在旧文字上观察指定断言失败，再修对应生产位置。索引登记独立名称，校验恰好执行一次。[tests/behavior-list/fixture.mjs:203–228,245–247,258–284,297–303](tests/behavior-list/fixture.mjs:203) · [tests/behavior-list/policy-evidence.mjs:9–35](tests/behavior-list/policy-evidence.mjs:9) · [tests/behavior-list/index.test.mjs:10–25,58–74](tests/behavior-list/index.test.mjs:10)
2. **快测。** 按推荐范围运行 `pnpm run build`，再运行 `node --test tests/behavior-list/policy-life.test.mjs tests/behavior-list/usage-ledger.test.mjs tests/behavior-list/policy-qq.test.mjs`。收口时运行 `pnpm run test:behavior-list`。Memory 回环被沙箱拒绝时记环境失败，在允许回环的隔离环境复跑。[AGENTS.md:54–59](AGENTS.md:54) · [docs/development.md:26–35,54–67](docs/development.md:54) · [tests/behavior-list/policy-life.test.mjs:212](tests/behavior-list/policy-life.test.mjs:212) · [tests/behavior-list/usage-ledger.test.mjs:123](tests/behavior-list/usage-ledger.test.mjs:123) · [tests/behavior-list/policy-qq.test.mjs:64](tests/behavior-list/policy-qq.test.mjs:64)
3. **隔离复现。** 上述提交 1 完成后，在未修和候选上各运行一次拟新增命令 `node scripts/measure/run-sequence.mjs --confined-perspective`。它复用现有 `node scripts/measure/run-sequence.mjs --confined-fake` 的隔离方式，只跑这项需要的默认组。交付两份可定位到 `http.jsonl` 行号的结果。候选新回顾的活动声明中，旧说明应为 **0**，正确说明应可见，返回页仍认对双方。英文编程身份与压缩模板按实测次数报告。原 1b 的 `byte-compare` 专门验证与 `v0.8.0` 请求逐字节一致；本次有意改文案，以逐字段差异验收，不放宽旧检查。[docs/development.md:132–142](docs/development.md:132) · [scripts/measure/run-sequence.mjs:152–159](scripts/measure/run-sequence.mjs:152) · [scripts/measure/lib/byte-compare.mjs:21–37](scripts/measure/lib/byte-compare.mjs:21)
4. **发行。** 合并前按现行门禁跑一次 `pnpm run verify`，覆盖环境、类型、架构、构建、全部测试、Python Memory、发布元数据和实际归档。核对进入远端 `main` 的候选确实含已验证的修复及对应构建产物。由发布方在 **Actions → Publish Her World → Run workflow** 选 `main`，填 **`0.9.0`**。沿用工作流的冻结、归档完整性核对和发布步骤。发布或下载超时，在原运行选择 **Re-run failed jobs**。本方案不改发布流程。[docs/development.md:86–94](docs/development.md:86) · [scripts/checks/verify.mjs:13–25](scripts/checks/verify.mjs:13) · [docs/github-updates.md:25–31](docs/github-updates.md:25)
5. **主人试用。** 先在隔离环境从 **Her World → 版本 → 更新** 安装正式 0.9.0，重启、激活，续用原合成 home 做一次回顾并核对两人的话，按版本页既有流程完成换包检查，通过后再升级日常机器。日常照用标准预设，主人只需反馈「是否又用第三人称自称」「是否又把我的话说成她的，或反过来」及发生场景，无需交出原文。运行验收和主人试用分别记录；若试用后不再遇到，带着这一结果参加安全网评审。[docs/github-updates.md:16–19](docs/github-updates.md:16) · [docs/product.md:456–471](docs/product.md:456)

## 执行结果

1. `scripts/measure/run-sequence.mjs` 新增受限默认组入口，`request-diff.mjs` 从原始 POST 定位字段、按逻辑请求和 HTTP 尝试计数，`docs/development.md` 补跑法。
2. 按原意扩至 5 个测量相关文件。`scripts/measure/lib/scenario.mjs` 核对回顾回执、遇到下一页时续读，并记录手动检查点的可见性。`worker.mjs` 仅在本模式给首轮配置可区分的回复，保存实际预设、原始事件引用和召回文本指纹。
3. `src/living/plan/review.ts`、`plugin.ts` 分别改回顾角色与 Life 对主人的称谓。`src/emotion/plugin.ts`、`src/channels/guest.ts` 删去固定名字。对应 4 个 JS 与 guest 的声明文件随补丁交付。
4. `tests/behavior-list/policy-life.test.mjs`、`usage-ledger.test.mjs`、`policy-qq.test.mjs` 经原生工具、home 收件和实际提示段取证，4 条独立行为已登记在 `index.json`。
5. 旧代码定向测试通过 0、失败 4。回顾页两人原话先通过，schema 期望“user 是主人说的原话，assistant 是你当时的回复”，实际“user 是伙伴说的话，assistant 是助手的回复”。
6. 其余三个旧文字断言分别收到“过了伙伴给我定的每天 1.00 元……伙伴找我照常回”“你是同一个大肥鱼”“你是大肥鱼”。后两条已先核对 Core 的非默认合成身份。
7. `pnpm run build` 修前、修后各通过一次。验收第 2 条的三个测试文件通过 33、失败 0。`pnpm run test:behavior-list` 索引自测 11/11，行为 181/181，新增四条各执行一次。
8. rc.5 非受限默认组前后各 40 个逻辑请求、40 次 HTTP，目标各 7 笔。旧、新说明由 3/0 次变为 0/3 次。两遍均核实原话归属、两份英文指令及两笔续轮里的预置中文摘要。详见[产品结论](../product.md#persona-review-evidence)。
9. `.cache/measure/` 下修前 `experiment-mfwudl`、修后 `experiment-J9tDZK` 保留 `perspective.json`、`001-baseline/run.json` 和 `http.jsonl`。合成抓包留在本机。
10. 两次 `node scripts/measure/run-sequence.mjs --confined-perspective` 在 Codex 沙箱里均因嵌套 `sandbox-exec` 返回 71。Claude 在沙箱外于 `bf44349`（仅补丁 1）和 `d6347b4`（补丁 1–5）各构建并运行一次，均退出 0：`portProbe.denied=true`（EPERM），各 40 个逻辑请求和 40 次 HTTP；回顾旧说明 3/3→0/3、新说明 0/3→3/3，主人原话和伙伴回复归属两遍都对，英文压缩指令两遍各 2 次。结果在 `.cache/measure/experiment-csKHVK`（修前）和 `experiment-QGkOlB`（修后）。
11. `docs/product.md` 记实测与待试用状态，`docs/architecture.md` 指向同一结论。五份补丁按顺序暂存，起点为 `49906dd`。合并门禁、正式 0.9.0、续用已有合成 home 的换包验收和主人试用待完成，日常错乱主因仍未知。

## 审查结论

