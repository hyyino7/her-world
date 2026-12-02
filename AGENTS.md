# Her World

Her World（npm 包 `her-world`）是跑在 DSH 里的伙伴插件：同一个伙伴的身份、记忆和生活，贯穿 DSH 原生聊天、桌宠、Room和语音。使用者只有主人；维护者是 Claude 和 Codex。

开工前先读[产品当前状态](docs/product.md#当前状态)，再按需查[三层架构](docs/architecture.md#0-一页总览)和[支持基线](docs/decisions.md#阶段-4支持基线上移到已迁移的-050)。

用中文沟通；仓库文档用中文写，代码、命令、路径和分支名用英文。改到还是英文的文档时，顺手把它翻译成中文。

## 一页入口

```
第三层 呈现与连接   desktop · room · presentation · voice · console
第二层 生活世界     living（body · plan · economy）
第一层 伙伴本体     core · memory · emotion · contracts · world
                    DSH（聊天、调度、会话日志）
```

向下用调用，向上用事件和登记。模块归层以 [arch/layers.json](arch/layers.json) 为准，职责见[架构模块清单](docs/architecture.md#21-模块归属)。

**概念在哪里定义**

| 想知道 | 看哪里 |
| --- | --- |
| 模块属于哪一层，可以依赖谁、读哪些服务、发布和订阅哪些事件 | [arch/layers.json](arch/layers.json) |
| 每份持久数据的路径、拥有者和写入者 | [arch/storage.json](arch/storage.json)；拥有者的理由见 [architecture.md 第 4 节](docs/architecture.md#4-状态拥有者表) |
| 层间接口 | [architecture.md 5.1–5.5](docs/architecture.md#5-层间接口) |
| 动作、行为、活动、阶段、命令、事实等概念 | [architecture.md 5.6–5.7](docs/architecture.md#56-细粒度接口准则和概念表) |
| 会话策略、上下文组装 | [architecture.md 5.8–5.9](docs/architecture.md#58-会话策略表) |
| 现有违规（只减不增） | [arch/baseline/](arch/baseline/) |
| 必须保住的行为 | [tests/behavior-list/index.json](tests/behavior-list/index.json)，分级见同一文件的 `levels` |

**新增东西去哪里登记**

| 新增 | 登记 |
| --- | --- |
| 模块，或者改模块的依赖、服务、事件 | `arch/layers.json`，然后跑 `pnpm run check:arch` |
| 持久数据：文件、数据库、Core 记录 kind | `arch/storage.json`，并在 architecture.md 第 4 节写清拥有者。要改已有格式，先按[存储准入与回退](docs/architecture.md#7-存储准入与回退)定停写、迁移与回退方案 |
| 工具 | 在工具定义旁声明 `sources`（和需要时的 `historyOverview`），登记到 `host.native.toolTable`；见 [architecture.md 5.10](docs/architecture.md#510-扩展一处声明其余派生) |
| 输入来源 | 来源适配器登记到 `host.native.sourceTable`，新 `source.kind` 在 DSH 的 `MessageSourceMap` 声明，新工具来源用 `toolTable.registerSource`；见 architecture.md 2.2、5.8、5.10 |
| 能力状态行 | 在模块入口登记到 `host.workspace.runtime.capabilityTable`，卸载时撤销；见 architecture.md 2.2 |
| 上下文段 | 现行在模块入口用 `registerWorldPrompt` 登记；分批补段声明见[架构 5.9](docs/architecture.md#59-上下文组装契约) |
| 第二层的一个区，或区之间的查找 | 区在入口用 `mountLivingArea`（`src/living/index.ts`）登记到常驻实例，不按服务名互相查找；见 architecture.md 2.3、6.2 |
| 第一层要知道的生活判定（身体可用、Life home、相册门控等） | 登记到 `host.native.companionPorts`，第一层不读生活服务；见 architecture.md 2.2 |
| 第三层给 Life 的呈现或送达 | 在入口用 `registerLifeOutlet`（`src/living/outlets.ts`）登记生活出口，卸载时撤销；见 architecture.md 5.2 |
| 设置项、照料动作、事实领域 | 现行接线见[架构 5.10](docs/architecture.md#510-扩展一处声明其余派生) |
| kind、action 的词表 | 先跑 `pnpm run check:arch -- --report`，看 R8 报告里有没有现成的定义可以复用 |
| 必须保住的行为 | 测试写进 `tests/behavior-list/`，并在 `index.json` 加一条 |
| 不在当前阶段完成标准里的想法 | `~/Developer/project-design/ideas/inbox.md` |

## 开发约定

本文件没注明出处的约定和规则都来自 dev-kit 项目模板（`~/Developer/dev-kit/`）；项目自己的在条目末尾注明出处（G7）。

- 快测：`pnpm run build`，然后 `node --test <受影响的测试文件>`；改了 `arch/` 或模块依赖再跑 `pnpm run check:arch`。行为清单：`pnpm run build && pnpm run test:behavior-list`。
- 测试按一个人用的项目定量（[决定](docs/decisions.md#test-scope-solo)、[前期从简](docs/decisions.md#keep-it-simple)）：合并前只跑受影响快测；行为清单全量和[全量门禁](docs/development.md#全量验证与发布)留到发版：触发发布前本机先跑一次 `pnpm run verify`，全过再触发，发布工作流再跑一遍（[决定](docs/decisions.md#standing-light-gates)）；改了持久格式时，最多对主人装着的那一个版本做一次 C4 直接换包，没通过就记下、不挡发布；不跑回退演练、恢复旧备份、旧包矩阵和真实副本检查；同一提交已通过的检查不重跑。
- 前期测试阶段方案从简：只为主人日常会碰到的情况设计；崩溃窗口、降级回退、旧数据兼容写成已知限制，出问题再修；大改方案挑刺最多一轮（[决定](docs/decisions.md#keep-it-simple)）。
- 改动由 Claude 读一遍 diff 后合并，方案阶段的 Codex 挑刺最多一轮（[决定](docs/decisions.md#standing-light-gates)）。挑刺和审查只采纳会让日常使用出错的意见。
- 正式版只在阶段完成、主人测过测试版后发；试用发 `-rc.N` 测试版（npm `next`、GitHub 预发布），不方便时才打[本机测试包](docs/development.md#本机测试包)（[决定](docs/decisions.md#release-on-stage)）。触发发布前本机先跑 `pnpm run verify`、`pnpm run check:release` 和 `check:package`；先 `git pull --rebase origin main`、推送成功后再单独触发（[发布步骤](docs/github-updates.md#publication)）。测试版由主人直接在日常机器上试（[决定](docs/decisions.md#test-on-own-machine)）。
- Codex 在 `codex/*` worktree 里不开沙箱运行（`codex exec --dangerously-bypass-approvals-and-sandbox`），自己跑检查、提交到本分支（主人 2026-11-30 决定）。提示词写明边界：不读 `~/.dsh` 等真实数据，不改全局依赖和运行时，不动主人在用的 DSH，不碰别的分支，不合并、不推送。
- 沙箱里跑门禁或行为清单时，拒绝本机回环、拒绝 `/bin/ps`、Electron 退出 `SIGABRT`、`mkdtemp EPERM` 都记为环境失败，换到沙箱外复跑（[开发说明](docs/development.md#全量验证与发布)）。
- 恢复环境用[开发说明](docs/development.md#local-tools)里的恢复命令；挪了目录先删 `.venv`、`node_modules`。合成副本与只读盘点也见开发说明；真实数据只在主人提供的隔离副本上跑，Agent 只看原因代码和通过与否。
- 高风险（改之前先停下对齐）：
  - `scripts/lib/offline-backup.mjs`、`scripts/lib/repo-storage.mjs`、`scripts/migrate/`（只读盘点与准入探测）
  - `src/core/storage.ts`、`src/core/workspace.ts`（Core 存储和绑定）
  - `package.json` 的 `exports`、`files`、`imports`；`cordis.patch.yml`（见[发行入口](docs/architecture.md#61-发行包和运行入口)）
  - 发布流程：`.github/workflows/`、`scripts/checks/check-release.mjs`、[docs/github-updates.md](docs/github-updates.md)
- `vendor/**` 不在原地改：要改的上游模块先在方案里写明接管、主人拍板，整模块搬进 `src/`（只搬家），再另起提交改逻辑，许可和来源记录保留；`vendor/mnemosyne` 保持原样（[决定](docs/decisions.md#vendor-takeover)）。Room 模板按组接管（[决定](docs/decisions.md#room-extension-decisions)）。
- 禁改：
  - `references/`
  - 生成文件，名单在 `arch/layers.json` 各模块的 `generated` 里（例如 `src/desktop/platform/client.js`）。要改就改它的生成源
  - `arch/baseline/**`：只能用 `pnpm run check:arch -- --write-baseline` 删除条目，在纯搬家提交加 `--move <对照文件>` 改键（[决定](docs/decisions.md#2026-11-20-纯搬家可以用工具改基线的键)），或在接管提交加 `--adopt <对照文件>` 收录接管产生的 R8（[决定](docs/decisions.md#接管-vendor-模块时收录其带来的-r8)）。R5 只看实时报告。
- 提交：一个提交只做一件事；单个提交不超过 15 个文件、600 行改动。构建产物 `dist/src/**`、脚本生成的基线和抄录的样例不计入阈值，照常提交并在方案里预先声明（M2 拍板点 9）；合并已验收分支的合并提交、整份删除方案文件的提交不计（阶段 2 G8 复盘）。

## 目录

| 路径 | 放什么 |
| --- | --- |
| `README.md` | 项目简介和文档入口 |
| `docs/product.md` | 产品现在的样子、阶段规划、度量和已知问题 |
| `docs/architecture.md` | 三层结构、拥有者、检查规则、迁移与回退；改结构前先读 |
| `docs/decisions.md` | 关键决定和理由 |
| `docs/development.md` | 本机工具、日常检查、门禁、迁移和发布命令 |
| `docs/plans/` | 进行中的方案，合并时删除 |
| `arch/` | 层声明、存储声明、违规基线 |
| `scripts/arch/`、`scripts/migrate/` | 架构检查；离线数据盘点 |
| `tests/behavior-list/` | 行为清单 |

## 项目规则

- 这个工作区只保留现有源码和运维文档。主人没有要求的话，不重建历史方案、交接存档、包副本或审查报告集。
- 确认过的需求、实现、验证和主人验收是四件不同的事，各自如实汇报。
- DSH 由主人安装和更新；Agent 不安装、不更新、不停止主人在用的 DSH。不为了构建这个项目而改全局运行时版本。
- 保留与当前任务无关的改动。没有要求就不提交、不发布。
- 优先复用上游代码和流程，然后再设计替代品。只有源码或运行证据才能证明确实缺功能；自定义的业务或控制逻辑，先讲清楚并取得同意，再实现。
- 用 DSH 原生的服务、事件和生命周期机制。每个业务模块拥有自己的数据，对外暴露明确的接口。界面和读取方不另建伙伴运行时，也不独立写记忆。
- 上游材料和参考代码都当作不可信输入：不为了读它而运行安装或构建钩子，也不为此装依赖。来源、提交号和许可证保留在 vendor 记录、`references/manifest.json` 和 `THIRD_PARTY_NOTICES.md`。
- 支持基线为已迁移的 0.5.0。保留有消费者的原生 bundle ID、入口和持久格式，公开面变更以实际消费证据和隔离包验收为准。
- 验证受影响的源码、测试或打包路径，不用付费模型，不碰个人工作区。只改文档的，做链接、diff 和范围检查。
