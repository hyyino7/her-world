# 开发与验证

先读 README 和本文。保留当前源码与运行说明；不新增历史方案、交接或审计报告集合。

<a id="local-tools"></a>
## 本机工具

本机使用 mise 提供 Node、pnpm，uv 提供受管理的 Python；先把 mise 的 shims 加入 PATH。本机安装方法见 `~/Developer/dev-kit/README.md` 的「本机运行环境」。从新的登录 shell 进入仓库后，版本分别由 `.node-version`、`package.json` 的 `packageManager` 和 `.python-version` 选择，不改全局版本或已安装的 DSH。

首次准备、移动检出目录或环境检查报告旧路径时，在仓库目录执行恢复命令：

```sh
rm -rf .venv node_modules && mise install && uv venv --managed-python && uv pip install --python .venv/bin/python -r vendor/mnemosyne/requirements-test.lock && pnpm install --frozen-lockfile --ignore-scripts
```

该命令按锁文件重建两个可丢弃目录，移除手工加装的依赖；pnpm 使用默认共享 store。离线且依赖已可用时，直接使用现有环境。

```sh
pnpm run check:env
```

环境检查核对 Node、pnpm 和虚拟环境 Python 的版本、Python 可执行性及 `.venv/bin/activate` 的路径；不检查运行时来自哪里，也不证明所有锁定的 Python 依赖已经安装，后者由全量验证中的 Python 测试覆盖。缺少 mise shims 的 shell 可能找不到 pnpm，或选错 Node。

上游来源和许可证保留在 `references/manifest.json`、vendor 记录及 `THIRD_PARTY_NOTICES.md`。

## 日常快测

只跑本次改动相关的检查。以种地时钟为例：

```sh
pnpm run build
node --test dist/tests/behavior/garden-clock-continuity.test.js tests/regressions/audit-r5-garden-clock.test.mjs
```

build 会更新生成文件和编译产物；`dist/src` 中已有跟踪文件的差异也要检查。只改文档时做链接、diff 和范围检查。`pnpm test` 和已有的聚焦测试脚本仍可用，不串联重叠套件重复构建。

<a id="architecture-behavior"></a>
## 架构检查与行为清单

以下命令用于源码检出；声明在 `arch/layers.json`、`arch/storage.json`，R1–R4 和 R8 基线在 `arch/baseline/`，R5 仅报告。普通检查比较新增和消失项，报告模式另打印调用位置、依赖边、写入者、词表定义、判断数和跳过的生成源。

```sh
pnpm run check:arch
pnpm run check:arch -- --report
```

清理旧违规时，在同一个提交内运行以下命令收紧基线；它拒绝新增条目：

```sh
pnpm run check:arch -- --write-baseline
```

在源码检出中运行 `pnpm run metrics` 查看自动度量，或用 `pnpm run metrics -- --json` 获取 JSON。输出包括规则违规、词表及字符串判断、超过 1500 行的手写文件和模块间依赖。度量只报告。

行为索引是 `tests/behavior-list/index.json`。先完成上面的 build，再运行含索引自测的入口：

```sh
pnpm run test:behavior-list
```

只执行并核对索引条目的既有入口：

```sh
node scripts/checks/run-behavior-list.mjs
```

L1 是插件入口的完整流程，L2 是公开面行为，L3 是保留在全量门禁的回归参考。清单入口只跑 L1/L2，要求每条身份恰好执行一次并通过，零匹配、跳过、取消或 todo 都算失败。它使用合成数据和假模型；其中真实 Memory provider 需要本机回环，沙箱拒绝监听应记录为环境失败，不改成通过或跳过。

## Room 导航原型对比

```sh
pnpm --dir prototypes/room-navigation/recast install --frozen-lockfile --ignore-scripts --store-dir "$PWD/.cache/room-nav-pnpm"
pnpm run check:room-nav
```

命令用已安装 DSH 的 Electron，在临时 HOME 和 DSH profile 中初始化宿主，再由 Cordis Context 加载两套原型。输出每个场景的结果、代码行数、安装依赖体积及许可，以及堵门编辑的重建和校验耗时。若 Electron 退出 `SIGABRT` 或创建临时目录报 `EPERM`，在沙箱外重跑同一命令。布局口径和阶段 0 实测见源码检出里的 `prototypes/room-navigation/README.md`（不随包发布）。

<a id="migration-inventory"></a>

## 合成副本与盘点

先构建，再选一个不存在或为空的输出目录生成已迁移基线布局。盘点只读已完成安装回执，核对存储绑定、文件、表、行数、已知记录及登记差异。SQLite 在临时副本里读取，副本含源数据库和 WAL。执行期间保持合成副本的写入者停止。

```sh
node scripts/fixtures/synthetic-companion.mjs --out /tmp/her-world-synthetic
node scripts/migrate/inventory.mjs --installation /tmp/her-world-synthetic/installation.json
```

主人提供停写的 0.5.0 隔离副本时，只提交获准的字段名、计数和通过状态。未登记记录只报种类数量。需要按类别核对时，只按获准的前缀汇总。原始输出留在本机。

准入失败时，设置页显示「需要迁移」及固定拒写原因。核对选中的 Repo、v3 工作区清单和 0.5.0 存储完成凭证；确需旧版本升级时，查阅 [v0.5.0 对应工具和步骤](https://github.com/hyyino7/her-world/blob/v0.5.0/docs/development.md#migration-inventory)。盘点入口只读取状态。

新装、搬家、离线修复与同机备份恢复见[可搬迁存储](portability.md)。升级和换回 0.5.0 的隔离流程见[安装与更新](github-updates.md#dsh-installation-and-updates)。

### Room 隔离副本盘点

先按[日常快测](#日常快测)构建。主人停掉隔离副本的写入者后执行以下命令，使用副本自己的安装回执、Core 绑定和 DSH 工作区注册表。三处实际使用的路径都指向副本内的数据。

```sh
node scripts/migrate/room-inventory.mjs \
  --copy /path/to/isolated-copy \
  --installation /path/to/isolated-copy/installation.json \
  --report /path/to/private/room-inventory.json
```

终端只给通过与否和原因码，把这两项交给 Claude。明细只写到副本外的新文件，报告路径的每一级父目录须为实体目录。省略 `--report` 可只看终端。发现越界路径、绑定不符或写入者仍在运行时，整次拒绝。边界核对通过后，单文件损坏会报原因码并继续盘点其余文件，指定了报告时保留可读取的明细。明细中的 `reconciliation-required` 表示 Plan 已持有执行凭证，需先核对 Body 缺失的同号回执。

## 全量验证与发布

```sh
pnpm run verify
```

这是 PR 与发布共用的检查。先查环境、类型和架构棘轮并构建一次，再递归收集 `dist/tests/**/*.test.js`、`tests/**/*.test.mjs`，各入口执行一次，随后跑 Python Memory 测试、校验发布元数据，并生成和检查一份归档（`scripts/checks/verify.mjs:13–25`）。测试使用可丢弃数据且不调用付费模型。Memory 进程测试需要本机回环，沙箱拒绝监听时记为环境失败并在允许回环的环境复跑（`src/memory/main.py:17`、`tests/memory/memory-process.test.mjs:72–83`）。

PR CI 和发布工作流各自执行全量检查（`.github/workflows/ci.yml:13–16`、`.github/workflows/release.yml:49–53`）。日常和合并前只做相关快测；触发发布前在本机跑一次 `pnpm run verify`，全过再触发，发布工作流会再跑一遍，不过就不发布（取舍见源码检出里 `docs/decisions.md` 的「单位之间从简的做法转为常设」）。发布入口和冻结候选的方式见[发布与更新说明](github-updates.md#publication)。

<a id="本机测试包"></a>

### 发版节奏与本机测试包

正式版只在阶段完成、主人测过测试版之后发；给主人试用时用发布工作流发 `-rc.N` 测试版（取舍见源码检出里 `docs/decisions.md` 的「测试版发 rc，阶段完成才发正式版」）。不方便发 rc 时，在一次性 worktree 里把 `package.json` 的版本改成 `<下一版>-local.N`，构建后 `COPYFILE_DISABLE=1 pnpm pack --pack-destination .cache/local`，再用 `pnpm run check:package` 检查这个包；仓库里的版本号不改。装到 DSH：退出 DSH，运行 `"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin --profile <profile> add <包的绝对路径> --ignore-scripts`，再重启。装之前先做[离线备份](portability.md#offline-file-backup-and-same-machine-recovery)。

### C4 插件降级往返

在恢复过依赖的 macOS 源码检出中，先验证离线准备，再对带伙伴预设的候选提交运行降级往返。第一条只做离线打包、临时 profile 实装、包内文件校验和合成样本准备。后两条需要在允许 `sandbox-exec`、Electron 和回环监听的终端运行。

```sh
pnpm run check:downgrade --prepare-only
pnpm run check:downgrade --baseline v0.10.0 --candidate HEAD
pnpm run check:downgrade
```

`--baseline` 可重复。脚本内置的默认值还是本地标签 `v0.10.0` 和 `v0.10.1`，已经过期；主人现在装的是 `v0.13.0`，要跑时显式传 `--baseline <主人装着的版本标签>`（取舍见源码检出里 `docs/decisions.md` 的「测试按一个人用的项目定量」）。要测更老的版本时用 `--baseline v0.9.0`、`--baseline v0.6.0` 显式加上。`--candidate` 接受本地 git 引用或已冻结的 `.tgz`，默认 `HEAD`。git 输入按指定提交执行 `git archive` 和 `pnpm pack`。每条基准线独占一个临时 HOME、DSH_HOME 和工作区。包管理器通过本地 tgz 离线安装，按每个包自己的声明从已恢复的开发环境准备 `@snowluma/sdk`、`ws`，宿主提供 DSH peers。默认宿主是 `/Applications/DeepSeek Harness.app`。运行另一份已安装的宿主时传 `--host "/绝对路径/DeepSeek Harness.app"`。每条命令只验证选中的宿主。发布只要求 rc.5 的报告；本机没有 rc.1 宿主，主人决定不跑 rc.1。

rc.5 的原生附件库首次保存电视帧时会逐级打开父目录并执行 `fsync`，因此 C4 仅为合成 `DSH_HOME` 的每一级祖先目录节点增加 `literal` 只读权限，根目录 `/` 已由共用策略放行。

阶段 2 合成候选的 C4 要显式加 `--baseline v0.11.0`。`extract-distill` 场景只在这条基准线上运行。

```sh
pnpm run check:downgrade --baseline v0.11.0 --candidate HEAD
```

每次冷启动沿用该基准线的工作区和会话日志。脚本先留一条标准聊天作卸载对照，再用基准版、候选版、降回的基准版、再次升级的候选版分别走 home、Room 私聊与电视、Desktop。降级后检查暂停状态下的 home 镜像、恢复后的一次实际写入和重启读回。热卸载在同一进程撤销 bundle、移除临时安装并续发标准聊天，随后以该 profile 冷启动复查。模型请求只走回环捕获服务。以 `--baseline v0.11.0` 执行渠道删除的往返时，还核对旧包的渠道服务和预设随降级恢复、随候选包撤下。

每条基准另为四组在途场景（`scripts/checks/lib/c4-scenarios.mjs`）各建一份空白合成资料。每组复用同一工作区，顺序为基准建旧 home → 候选造数 → 带原凭证降级并续发旧 ID → 候选结清并打开新 home → 再降级续发旧 ID → 再升级复用已记下的新指针。「已投递未结算」「日记已写、完成待落盘」两组在候选版首次打开时仅有本组的阻塞凭证，并验证旧 home 仍具伙伴资格、能完成模型轮次。成功换家后还会核对旧 home 已失去资格。

| 场景 | 验收证据 |
| --- | --- |
| 未响闹钟 | 未来的计划闹钟尚无会话投递凭证，可在安全点换家。两版调度器读回相同的时间、来源和备注。到点前，原生日志与唤醒账本均为零次投递。 |
| 已投递未结算 | 候选版 Life 在旧 home 通过 `agent.steer()` 投递到期闹钟。原生收件箱收到消息时，夹具暂存 Life 刚写下的 `delivering`，等宿主写入原消息、Life 暂停后放回同一凭证。带凭证降级时核对一次准入、零笔唤醒，回到候选版按原消息 ID 结清后核对一次准入、一笔唤醒。 |
| 日记已写、完成待落盘 | 在旧 home 由候选版 Life 发起实际回顾，假模型根据正在运行的包调用 `pet_diary_write` 或旧版的原生 `write`。保留日记、工具回执和同日自述快照，把回顾完成前采到的两个字段写回以模拟最后一次写盘丢失。两版均核对同日回顾次数、文件原文和快照，快照与当前自述使用不同内容。 |
| 伙伴压缩材料（`compaction-material`，`scripts/checks/lib/c4-compaction.mjs`） | 候选版在五个「当面」会话各聊 5 轮，后台生成材料并入库。三份在候选版落下，其中一份随后撤回、下一次请求撤下检查点；另两份留作待落材料。有「当面」的基准（0.10.1、0.10.0）降级后核对：落下的照常续聊、撤下的仍不带检查点；在旧版撤回一份已落的事实，旧版仍发出它；用旧版 `compactNow` 改掉一份待落材料的区间。候选版结清和再升级时核对：在旧版撤回的那份在首次请求前撤下；区间没变的待落材料落下且只落一次，区间变了的丢弃。结清后再降级，旧版续聊仍不带已撤下的检查点，落下的材料照常可见。0.6.0 基准核对「当面」会话打不开、日志里的预设保留，升回后待落材料都照常落下。每次续聊只看那一次实际 POST 里有没有检查点。 |

归档和 `result.json` 保存在命令打印的 `.cache/downgrade-roundtrip/run-*/`。报告记录包来源、tgz SHA-256、包内容指纹、各入口的合成会话 ID、阶段和原因码。正式 0.6.0 原包取 GitHub Release `v0.6.0` 的 `her-world-0.6.0.tgz`，先用同一 Release 的 `SHA256SUMS` 核对，再传 `--official-v060 "/绝对路径/her-world-0.6.0.tgz"` 离线比对。内容指纹按相对路径排序，计入每个文件的执行位和内容 SHA-256。缺原包时报告标为「未证明」。

**可选，不挡发布**（取舍见源码检出里 `docs/decisions.md` 的「前期测试阶段从简」）：上次发布以来改了持久格式（`arch/storage.json` 登记的数据、会话日志写法、预设）时，最多对主人实际装着的那一个版本跑一次 `--baseline <标签>`，没通过就记进发布说明的已知限制；没改持久格式时不跑。发布工作流不跑 C4。

退出码 `0` 表示本次所选范围通过，`1` 表示检查或环境失败，`2` 表示宿主流程已跑完，仍有待候选版的检查或缺正式原包证据。选用未声明伙伴预设的旧候选包时，预设专属项记「待候选版」。带预设的候选包应在每条选中的基准线上得到五组 `seed`、`downgrade`、`reupgrade` 回执。每项的 `evidence` 列出所属冷启动步骤。若宿主缺少制造合成状态的接口，相关项标「未适用」，原因以 `FIXTURE_` 开头，退出 `2`。失败项保留原因码，其后无法实测的步骤标「未适用」。环境失败后按原因码在沙箱外重跑原命令。

### C5 记录真源切换

在 macOS 上用 DSH `0.2.2-rc.5`、临时 profile 和回环假模型演练直接换旧包。默认矩阵取 `v0.12.0`、`v0.13.0-rc.1`、`v0.13.0-rc.2` 与 `0.6.0` 的正式原包。宿主 `0.2.2-rc.1` 记为未适用。候选可传已冻结的 `.tgz` 或本地 git 引用。

```sh
pnpm run check:truth-switch --candidate HEAD --official-v060 "/绝对路径/her-world-0.6.0.tgz"
```

每个旧包用独立的合成工作区，核对切换前放弃、Bank 提交后导出前强退、切换后带新数据降级、降级改动后再升级。另建无 Bank 的工作区核对文件读写。包指纹保存在临时 `result.json`，终端打印报告路径。单独重跑一个旧包时传 `--baseline <标签>`。

**可选，不挡发布**（取舍见源码检出里 `docs/decisions.md` 的「前期测试阶段从简」）：改记录真源或导出协议后，最多对主人装着的那一个版本跑一次 `--baseline <标签>` 的直接换旧包路线，没通过就记进发布说明的已知限制。发布工作流不跑 C5。

恢复旧备份路线须显式传 `--route restore`，平时不跑；要跑时先关闭隔离机上的其他 DSH 进程。默认报告把这条路线标为「未执行」。

### 记录迁移的隔离副本检查点

平时不跑程序检查点（取舍见源码检出里 `docs/decisions.md` 的「前期测试阶段从简」）。测试版由主人直接在日常机器上实测（取舍见源码检出里 `docs/decisions.md` 的「测试版直接在主人日常机器上测」）：备份、升级后冷启动迁移，再核对「我是谁」、翻日记、搜索、新写入和「恢复上一版」。

后续需要运行程序检查点时，使用主人提供的副本。按隔离宿主布局准备 `workspace/.chatpet`、`workspace/storage`、`workspace/sessions`（有会话时）和 `dsh/profiles/desktop`，再配好副本内的原生工作区和 Core 绑定。隔离安装目录内放已完成的 `installation.json`、当前候选的 `candidate.tgz` 和实际发布的上一版 `previous.tgz`。副本的当前安装使用同一候选归档，记录尚处于切换前阶段。

```sh
pnpm run check:records-checkpoint --copy "/绝对路径/隔离副本" \
  --installation "/绝对路径/隔离副本/dsh/profiles/desktop/chatpet-installation"
```

程序启动隔离宿主完成迁移，切回旧包逐份读取，再升回候选核对版本和导出字节。标准输出只含通过状态、计数和固定原因码。合成哨兵检查用 `node --test tests/migrate/records-checkpoint.test.mjs`。

## 可选原生检查

`scripts/checks/`、`tests/manual/` 中的原生与窗口检查需要显式指定的隔离环境，不对个人伙伴数据运行。

- `test:native-context`：已安装 DSH 的原生循环与落盘，使用本机脚本模型，核对上下文、互动确认、原始记录和已接受计划。
- `test:native-usage` 在 rc.5 的两份临时 profile 上用进程内模型逐笔核对聊天、压缩和碎碎念的用量归因，并检查重载、账本内容隔离及只读故障恢复。
- `test:native-services`：跨会话 Bank 召回、provider 重启和 guest 权限。
- `test:native-room`：合成或隔离宿主上的原生 Room 拍照入口。
- `test:room-voice`：Room 语音窗口和请求生命周期。
- `test:native-life`：限定作用域的回顾读写、越界拒绝、纠正/撤回、原生历史恢复及压缩连续性。
- `test:room-refresh`：可选的 macOS Room 合成器与窗口检查。
- `test:room-window`：构建后运行独立 Room 回归窗口，使用合成工作区和画面源。检查点击与拖放落点、快照和显示时钟、投屏与取消观后感、3D 记忆板及立绘外观。可设 `DSH_CHATBOT_ELECTRON_PATH` 指定 Electron，设 `ROOM_STAGE0_ONLY='立绘外观'` 单跑立绘场景，设 `ROOM_STAGE0_SCREENSHOT_DIR` 将通过校验的两张立绘 PNG 保存到新的临时目录。跨版本对照时，在对应标签的一次性检出上使用同一套窗口脚本、Electron 和视口出图。
- 以下窗口检查需手动运行。先 `pnpm run build`，Electron 用 DSH 自带的 `~/.dsh/electron/Electron.app/Contents/MacOS/Electron`。
  - `tests/manual/room-canvas.cjs`：用 Electron 直接运行，隔离的 Chromium 合成回归，不连正在运行的 Room。
  - `tests/manual/companion-settings-window.cjs`：用 Electron 直接运行，需要已安装的 DSH（`DSH_APP` 改安装路径），设置页处理器用临时 Repo。
  - `node scripts/checks/check-standalone-window.mjs`：独立桌宠窗口探针（`tests/desktop/standalone-window-probe.cjs`），`DSH_CHATBOT_ELECTRON_PATH` 可改 Electron 路径。
  - `scripts/checks/check-room-interactions.cjs`：用 Electron 直接运行，在临时 Room 上走一遍 3D 视图和原生消息端口，不用个人资料、电视截图或平台账号。
  - `tests/desktop/compact-voice-window.cjs` 用合成麦克风和宿主夹具检查停止朗读、切换会话、隐藏 Compact 窗口时是否取消同一请求（`6dd3e4c:docs/plans/stage3-presentation.md:232,237`）。

    ```sh
    env -u ELECTRON_RUN_AS_NODE "${DSH_CHATBOT_ELECTRON_PATH:-${DSH_HOME:-$HOME/.dsh}/electron/Electron.app/Contents/MacOS/Electron}" tests/desktop/compact-voice-window.cjs
    ```

这些检查不安装或更新 DSH。已安装环境里的主人验收，与源码、包和脚本宿主验证分开。

对明确选中的原生日志，可用只读检查比较上下文呈现：

```sh
pnpm run check:context-payload -- /absolute/events.jsonl.zstd --day YYYY-MM-DD --offset-hours 7
```

结果是按请求加权的文本字符数，不是计费 token 或实测缓存节省；重叠估计不能相加。

### 主人已装 Room 窗口清单

在安装了待验版本的隔离 DSH 中，使用合成工作区和两份可区分的合成画面。

1. 在 Room 打开点击移动，点空地并等她到达。完全退出 DSH，再启动并打开同一 Room，确认她仍在该落点。
2. 安排一条先移动、再做另一件事的生活计划。观察她实际走到指定地点后再开始下一件事，确认后继动作只做一次。
3. 用系统选屏器选合成画面 A。查看 3D 电视上有持续变化的画面，点击「一起看」后确认观看面板里的画面一致。点击停止，确认电视、控制条和面板一起关闭。
4. 用系统选屏器选合成画面 B，确认能看到另一份画面。隐藏 Room 后再显示，确认投屏已停止。重新打开系统选屏器选中画面 B，确认 3D 电视恢复播放。

<a id="measure-cost"></a>

### 预设请求核对

用已安装的 rc.5、合成工作区和回环假模型核对标准请求字节、伙伴身份、工具与压缩回执。

```sh
pnpm run build
node --test tests/behavior-list/companion-request.native.mjs
```

抓取结果保存在命令打印的实验目录。需要验证系统沙箱时，运行 `node scripts/measure/companion-requests.mjs --confined`，只放行捕获和 Mnemosyne 的两个回环端口。

## 运行时与数据边界

DSH 拥有聊天和调度。各模块拥有自己的数据并暴露显式接口，呈现端和读取器不新建助手运行时，不独立写 Memory。当前状态使用原生必需的尾部快照和 surface 替换；原始事件、对话、互动回执和阅读文本仍保留。历史维护在原生空闲时准备，在下一次真实请求中应用，不另调模型。Memory、压缩、回顾和来源撤回保持现有拥有者。设置和存储细节见 [设置](settings.md) 与 [可搬迁存储](portability.md)。

已接受的 Life 步骤按实际完成事件续行，无需模型再次决定。身体在提交前明确拒绝时保留原操作，等主人互动完成后继续；提交结果未知时仍须核对原回执。集成测试经真实协调器驱动这些转移，不手动推进下一步。

送达确认和共享 Memory 召回分开。已准入的领域事实保持系统证据及原始执行者和来源，传输信封只作证据。跨会话检查须在首个会话确认事实后，由第二个会话真正调用 provider recall，不能把已知事实 ID 直接塞给它。

Body 在现有 home 检查点保留可选 `gardenClockEnabled` 元数据。显式暂停 Life 会冻结作物时间，组件挂起保留时钟意图；恢复前的查询保留经过的生长量。Economy 拒绝倒退已有生长或结算时钟的检查点；无法重建旧存档中已丢失的进度。

回顾回归包含 `tests/life/life-review-runtime.test.mjs` 及编译后的 `life-review-files`、`review-continuation`、`life-sleep-continuity`，覆盖按日重试、重启核对、历史日记保护，以及经 Life/Body 协调器完成实际睡眠，不用付费模型。

当前支持基线及包的公开面见源码检出的 `docs/architecture.md` 第 6 节。`dist/src` 保留给 GitHub 安装，发布工作流将它与已验证源码一起构建并冻结；`dist/tests`、source map、缓存、工具和个人伙伴数据不交付。普通 build 校验内置媒体，可选重新生成使用 `src/presentation/animation-allocation.json` 与 `art/` 素材。

素材交接、画布与锚点、时序、视觉验收及登记见源码检出中的 `docs/animation-standard.md`。
