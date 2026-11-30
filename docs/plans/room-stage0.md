# 空间重做阶段 0：安全网

- 级别：大改（跨测试、脚本、合成样本和原型；在高风险目录 `scripts/migrate/` 新增文件；引入候选导航库）
- 状态：已确认

依据：[产品阶段 0](../product.md#room-extension-phase-0)、[度量](../product.md#room-空间重做的度量)、[既有行为与待补用例](../architecture.md#room-extension-behavior)、[导航接点与验收](../architecture.md#room-extension-navigation)、[迁移与回退](../architecture.md#room-extension-migration)、[检查建立阶段](../architecture.md#room-extension-checks)、[立项与选型](../decisions.md#room-extension-decisions)。

## 目标与外部变化

主人在 Room、桌宠和聊天里看不到任何变化，本阶段不发版。新增的是评审材料：

1. **Room 行为断言**进 `pnpm run test:behavior-list`，在现行实现上通过；接管后同一批断言原样再跑。已有覆盖的只登记，不重写。
2. **窗口实走脚本**：用 DSH 自带的 Electron 在临时工作区打开真实 Room 页面，脚本化走「点地走到 → 重开」「拖角色落点 → 重载」「选屏 → 一起看面板 → 停投 → 换另一画面 → 隐藏后重选」。
3. **主人已装窗口清单**：真实系统选屏器、电视画面和观看面板的观感、退出 DSH 再开、计划收到到达回执后续行，这几步列成一页给主人在隔离环境走。
4. **性能和扩展处数基线**：一条测量命令输出立绘角色各场景三次的帧耗时、CPU、GPU 进程开销、内存、首帧等待和隐藏开销；数字写进产品度量一节。扩展处数按读代码估算。
5. **合成存档生成器、迁移骨架和三类演练**：生成十余种在途状态的合成存档；演练验证骨架的跳过、续做和放行机制，并锁住现行实现对每种存档的终态。
6. **导航原型对比**：自写网格和 `recast-navigation` 各一个原型，用同一组场景比较。
7. **真实数据盘点程序**：只读，限定在主人提供的副本内；终端只给通过与否和原因码，明细报告留在主人本机。

**本方案执行完** = 七项产出齐全、各自验收通过，交给[阶段 0 评审](../product.md#room-extension-phase-0)。允许带结果进评审、不算执行失败的有三类：两轮仍不稳的「不可测」断言、两种导航原型都未通过的场景、盘点发现的清单外旧格式。Claude 验收合并后，把这些结果连同阶段 1 各单位的工作量估计整理成一页评审材料。**阶段 0 结束**还要主人完成评审（继续／缩小／止步，确认导航实现和性能容差）并确认真实模型的账户、额度、重试上限和授权（[后续拍板](../decisions.md#room-extension-open-decisions)），这两件不在本方案执行范围内。阶段 1 开工前，A、B 两线的断言和演练按届时发行基线重跑一次（[发版顺序](../product.md#发版与实施顺序)）。

## 范围变化

产出没有超出[产品阶段 0](../product.md#room-extension-phase-0)，但有五处口径与原文不同，需要主人确认：

1. **隐藏耗电、GPU 用代理指标**（拍板点 4）。原度量要求「GPU」「隐藏耗电」；本方案用 GPU 进程的 CPU 与内存、渲染进程 CPU 时间和空闲唤醒代替，不测 GPU 设备负载和真实功耗。原完成标准的其余指标照算。
2. **扩展处数按读代码估算**（拍板点 6）。原文要求「记录要改几处」；实际试改会动禁改的 `vendor/**`，本方案改为逐处列 `file:line` 的只读估算，真实对比留到阶段 2 的试做。
3. **旧地点逐一到达只作旧版基线**。断言保护的是门洞可通行、正确抵达和恢复，不锁旧路线经过哪些节点——1c 已批准改变路线形状（[有意改变](../product.md#空间重做与内容扩展)）。全量别名与默认布局等价仍在 1b 建立。
4. **原型锁文件不计提交阈值**（拍板点 1）。`AGENTS.md` 只豁免构建产物、脚本生成的基线和抄录样例。

5. **去掉 3D 角色覆盖**（拍板点 7）。原度量要求 2D 和模型角色两种模式各测三次、外观保护含三种角色模式；主人决定 3D 角色在 1a 删除，阶段 0 只对立绘角色取性能基线和外观截图。

四问：去掉的是 3D 角色的性能基线和外观截图，没有延期别的目标；当前闭环按本方案「验收」走；原完成标准除上述口径外照算；对应[核心场景](../product.md#room-extension-acceptance)的「升级后照常看她生活」。

## 并行约束

独立个体线的「伙伴压缩」第二批方案（`docs/plans/companion-compaction-2.md`）同样待拍板。本阶段：

- **不改** `src/**`、`vendor/**`、`references/`、`arch/baseline/**`、`arch/layers.json`、`arch/storage.json`。执行中发现必须在 `src/` 加测试接缝的，**停下升级**。
- 两条线的共同文件是 `tests/behavior-list/index.json` 和 `docs/product.md`（拟改章节不同）；盘点发现旧格式时 `docs/architecture.md` 会成为第三份。Room 条目在 `index.json` 里自成连续一段；合并前先 rebase 到最新 main 再跑清单。

## 改动范围

- 这一步是：新增测试、脚本、合成样本和原型；现行实现的行为不变。
- 允许修改：
  - `tests/behavior-list/room-*.test.mjs`（新）、`tests/behavior-list/index.json`（追加条目）
  - `tests/behavior-list/index.test.mjs` — 只在 `l1Stage` 允许值里加 `空间 0`（现行允许值见 `:15`，不含阶段 0）
  - `scripts/checks/check-room-stage0-window.mjs`（新，启动器）、`tests/room/room-stage0-window.cjs`（新，窗口脚本）
  - `scripts/fixtures/synthetic-room.mjs`（新）
  - `tests/room-migration/*.mjs`（新）
  - `scripts/migrate/room-inventory.mjs`（新）、`tests/migrate/room-inventory.test.mjs`（新）；`scripts/migrate/` 已有文件不改
  - `scripts/measure/room-perf.mjs`（新，启动器）、`tests/measure/room-perf-window.cjs`（新）、`scripts/measure/room-perf-summary.mjs`（新）
  - `prototypes/room-navigation/**`（新）
  - `package.json` 的 `scripts` — 只加 `test:room-window`、`measure:room-perf`、`check:room-nav`；`exports`、`files`、`imports`、依赖不动
  - `docs/development.md`（新命令、已装窗口清单）、`docs/product.md`（度量数字、阶段 0 现状）、`docs/architecture.md` 的[迁移引用表](../architecture.md#room-extension-migration)（仅当盘点发现清单外旧格式）、本方案的「执行结果」
- 必须复用：
  - 清单格式和运行规则：条目必须带 `id`、`categories`、`level`、`file`、`name`、`l1Stage`、`families`，`families` 只能给 L1（`tests/behavior-list/index.test.mjs:13-21`）；同文件同名顶层测试恰好成功一次，L3 不执行（`scripts/checks/run-behavior-list.mjs:17-43`）；分级按 `index.json:3` 的 `levels`
  - 主人 Room 动作的通用装配：`tests/behavior-list/fixture.mjs:326-346`；`go`/`place` 的现成断言在 `tests/behavior-list/concepts-actions.test.mjs:53-87`
  - 窗口：独立 Electron 窗口的启动器照 `scripts/checks/check-room-voice.mjs:7-10`；页面注入照 `tests/manual/room-refresh-window.mjs:33-46`，实例装配照同文件 `:53-70`；按相机投射点击照 `scripts/checks/check-room-interactions.cjs:77-99`；像素比对照 `tests/manual/room-canvas.cjs:26-34`
  - 合成存档：`scripts/fixtures/synthetic-companion.mjs:27-39` 的 `content`、`value`、`generateSynthetic`；离线基础夹具 `tests/migrate/offline-helpers.mjs:15`；未采用钱包的插件夹具 `tests/behavior-list/entries-lifecycle.test.mjs:37`（`legacyGarden`）
  - 恢复与并发：`scripts/lib/offline-backup.mjs:234,391`（只调用）；`tests/migrate/helpers.mjs:24` 的 `planFor`；探针写法 `tests/migrate/concurrency.test.mjs:17`；双进程互斥 `concurrency.test.mjs:14-39`；恢复后只结算一次 `tests/migrate/settlement.test.mjs:23-53`
  - 盘点：`scripts/migrate/io.mjs:18-25` 的 `readInstallation`、`scripts/migrate/errors.mjs` 的原因码；钱包采用证据 `src/living/economy/adoption.ts`（只读调用）；SQLite 连 WAL 的临时副本读法照 `scripts/migrate/inventory.mjs`
  - 原型：DSH 运行时初始化、建 Context、装插件照 `scripts/checks/check-native-room.mjs:14-66`；路线数据层用 `vendor/feiyu-room-template/home-state.js` 的 `buildRoute`（811）、`positionOnRoute`（836）、`advanceHomeState`（1170）、`applyHomeAction`（1466）只读调用
- 不做：
  - 不接管模板，不批准任何 `vendor/**` 例外
  - 不建布局格式、空间区或正式 `Navigator` 接口；拥有者已定（空间区管地点和导航，Body 持路线时钟，Plan 引用解析结果，见[架构 2.5](../architecture.md#room-extension-architecture)），概念表在 1b 前补
  - 迁移骨架不放进 `src/`；实际引用改写、混合状态（身体已改、计划未改）下的旧操作查询与重放、启动放行都归 1b
  - 「换包后用旧版读取器读回」接 C4 的打包器（`scripts/checks/lib/c4-packages.mjs:30-36`），归 1b
  - 接入布局后才有的手势验收和照片同一修订视图，留给 1b/1d
  - 不发版，不推送

## 批次

### A 行为断言与窗口实走

先盘现有覆盖，已有的只在执行结果里列条目或文件，不重复写。缺口按下表补：

| 组 | 现有覆盖（复用） | 要补的断言 | 级别 |
| --- | --- | --- | --- |
| 移动与续行 | `concepts-actions.test.mjs:53-87`（`command` 到点、`go` 终点、`place` 坐标）；`tests/life/autonomous-life.test.ts:61-83`（实际到达、重开、下一步只生效一次） | 经假原生模型提交跨三个房间的 `move` 计划，途中卸载重载：途中位置按原绝对时间、原操作号的到达回执、后继动作只续一次，外加回执错属的反例。不靠目标名判断到达（出发时就填了目标，`home-state.js:941-951`），也不要求快照捕捉一瞬的停留（`src/living/body/room.ts:790-797`） | L1 |
| 途中叫醒 | `tests/regressions/audit-r4-wake-route.test.mjs:20-33,54-74`；`2B1-13`（`families.test.mjs:202-232`） | 复用场景，经挂载的服务补「重启后朝向仍一致」 | L2 |
| 地点 | — | 所有 `HOME_LAYOUT.spots` 从固定起点经主人动作可达；室内外往返可通行、按时抵达。`free` 是合法自由落点，不算未解析 | L2 |
| 园艺、访客 | `tests/behavior/garden-identity.test.mjs:33-57`；`presentation-r7.test.mjs:157-184`（落盘后丢回包）；`check-room-interactions.cjs:65-67,96-103`（侧栏留言） | 改种后旧采收被拒（`garden-autonomy.js:71-89,265,292`）；经合成文件边界制造落盘失败后同号重试只记一次（`room.ts:311-320,1114-1123`） | L2 |
| 呈现 | `room-refresh-window.mjs:79-98`（旧修订回包不画）；`tests/behavior/room-motion.test.ts:58-105`；`tests/behavior/presentation-lifecycle.test.mjs:128-164,219-246`；`tests/regressions/audit-r4-cast-lifetime.test.mjs:47-65`；`tests/behavior/activity-playback-room.test.mjs:71-106`；`3-ROOM-04` | 构造私有播放器、切源码片段的用例保留原处，不升 L2。只补窗口级观测，见下 | 窗口 |
| 跨端 | — | 合法与非法 `room/spot` 的执行结果（`room.ts:654-657`）、同一 ID 查到的中文标签（`src/room/tool-context.ts:11-14`）、Console 显示（`src/console/client.js:711`）一致。Desktop 的可见控件位置执行时先找出，找不到就只验公开投影（`src/desktop/platform/plugin.ts:399-407`）并写明 | L2 |

窗口脚本是**独立 Electron 窗口**：顶层页面、专用 session、合成画面源。正式 `RoomWindow` 的选屏处理装在子进程，又开了 `useSystemPicker:true`（`src/room/window.ts:53`、`src/room/window-main.cjs:63-75`），脚本控制不了，正式选屏器留给主人清单。脚本走这些：

- 打开点击移动（`?clickmove=1`，`app.js:1070`），点地走到，重建 Room 组件后位置保持；拖角色落点，重载后保持
- 迟到快照不回滚；单调时钟：独立跳动墙钟，观察 `__homeDebug().displayPos` 连续（`app.js:2163-2172,2323-2335`）
- 选画面 A → 视频纹理和控制条出现 → 点「一起看」打开观看面板 → 停投 → 选不同的画面 B → 隐藏后投屏结束、再看须重选。关跟随取消在途观后感时，用持续变化的合成图案确认视频仍在走；观后感经 `roomTelevision` 进入模型会话，所以只用假适配器
- 3D 记忆板显示最近留言：用 30 字以内的短哨兵、固定镜头比像素（`world.js:344-363`）
- 立绘角色的固定镜头截图（同版本两次出图逐像素一致），照片沿用 `pnpm run test:native-room`

「重建 Room 组件」只证明组件生命周期；真正退出 DSH 再开放在主人清单里。

主人已装窗口清单写进 `docs/development.md`：隔离环境里点地走到后退出 DSH 再开；让她按计划走去某处，看到到达后接着做下一件事；用系统选屏器选屏，看电视画面和观看面板，停投，换另一画面，隐藏后重选。

### B 合成存档、迁移骨架与三类演练

1. `scripts/fixtures/synthetic-room.mjs --out <空目录>`：按状态选基础夹具。完整伙伴（`generateSynthetic`）上用假时钟经公开操作做：走路中、停留中、睡眠、去床途中、计划暂停、待准入、待回执、提交结果未知、园艺待结算、活动结束仍占家具、钱包已采用。未采用钱包用 `legacyGarden` 插件夹具；身体在 `data/life/` 的旧路径和两份 `home.json` 并存用离线基础夹具（Body 优先选 `data/life/`，`src/living/body/plugin.ts:180-190`）。坏档是唯一允许手写的。经公开操作到不了的状态记进执行结果，不手写凑数。
2. 每种存档写明预期终态，按原操作号、事实、效果次数核对，不比整个响应（Room 重放返回原事实加当前快照，Plan 推进时间后返回当前执行状态）：坏档保留原件且拒绝放行；暂停计划保持暂停；提交结果未知又查不到回执时 Plan 等待核对（`src/living/plan/plan.ts:399-405`）；其余在途工作续完且只结算一次。
3. `tests/room-migration/harness.mjs` 是骨架：步骤按「写默认布局 → 改写身体引用 → 改写计划引用 → 写完成凭证」排，每步先查是否已达目标状态。阶段 0 的步骤是恒等的，另有一对只在测试里的「两次文件写入」假步骤制造中间态。
4. `tests/room-migration/drills.test.mjs` 三类演练：
   - **迁移后续行和重试**：骨架跑完后重载现行 Body/Plan，各存档到达第 2 条的预期终态；同号重试按回执查到原结果（`room.ts:343-349,636-639,660-665`）。
   - **恢复后读回**：`createOfflineBackup` → 改动 → `restoreOfflineBackup`，现行实现读回备份时刻的终态。双恢复、恢复与迁移竞争的互斥直接引用 `concurrency.test.mjs` 和 `settlement.test.mjs` 的已有结论，不重复声称。
   - **崩溃后重跑**：在两次假写入之间抛错，再跑到达目标状态；跳过已完成的步骤，完成凭证只在全部步骤后写。
5. 演练登记为 L2（公开磁盘边界）；骨架自身的单元测试是普通测试，不进清单。

### C 性能和扩展处数基线

1. `tests/measure/room-perf-window.cjs`：复用 A 的窗口装配。页面参数 `q=balanced`（`app.js:30`），只测立绘角色（3D 角色按[决定](../decisions.md#room-2d-character-only)在 1a 删除，不取基线），总览镜头。三个场景：空闲 60 秒、跨三个房间的一条路线、隐藏窗口 5 分钟。每个场景三次，每次先读 `__homeDebug()` 核实实际相机、角色和画质，不符就作废重跑。
2. 帧耗时从实际绘制取样（包住注入页内的 `renderer.render`，或读 `presentation-loop.js:2` 的绘制回调），不用独立 `requestAnimationFrame`——Room 自己把绘制控制在 6/30 fps。首帧等待取窗口创建到第一次实际绘制，不取加载层隐藏（之后还有 250 ms）。`app.getAppMetrics()` 取渲染进程 CPU、空闲唤醒、内存，GPU 进程的 CPU 和内存；不称为 GPU 设备负载（拍板点 4）。
3. `scripts/measure/room-perf-summary.mjs` 汇总中位数和三次波动，原始输出放 `.cache/room-perf/run-*/`，结果标注机器和电源状态，汇总数字写进[产品度量](../product.md#room-空间重做的度量)。容差在评审定。
4. 扩展处数：只读估算「新增一件复用已有坐姿活动的椅子」要手改的处数，逐处列 `file:line`（站位 `home-state.js:76-80`，外观和热点 `world.js:1544,1580-1583` 等），写进产品度量一节（拍板点 6）。
5. 编辑的「校验」和「重建」两项耗时由 D 的原型各记一次，C 汇总。

### D 导航原型对比

1. `prototypes/room-navigation/home.json`：从 `world.js`、`garden-world.js`（小径、菜园门净宽，`:105` 起）和 `home-state.js` 抄录墙、门洞、房间、家具占地、交互点接近点和使用位，注明来源行号。
2. 两个原型共用输入和输出：`path({pos, atPoint?, using?}, pointId) → {segments:[{kind:'approach'|'entry', points}]} | {unreachable}`。`atPoint`/`using` 区分「坐标相同」和「已经在使用该点」；只有 `entry` 段可以穿过所属家具占地。`grid/` 是自写二维占地网格（A* 加视线拉直）；`recast/` 用 npm 包 `recast-navigation`，只装在原型目录（拍板点 1）。
3. `scenarios.mjs` 按[导航验收](../architecture.md#room-extension-navigation)列场景：床、沙发、电视位等各方向进出，书架、室内外门道、菜园门和室外连通；窄门、斜角和拉直后的连续碰撞；从家具内部脱困；堵门编辑后可达性检查拒绝（同时记校验和重建耗时）；已在使用位、不可达两种结果。
4. 恢复与叫醒在路线数据层验：原型路径套进现有路线记录，用 `positionOnRoute`、`advanceHomeState` 求模拟重启后的位置和到达，用 `applyHomeAction('wake')` 验叫醒保留实际位置。**Body 的到达回执只有接进 Body 才产生，归 1c。**
5. `pnpm run check:room-nav` 在 DSH 运行时里完成初始化、建 Context 后加载两个原型（含 recast 的 WASM 初始化）并跑全部场景，输出通过项、代码行数、依赖体积与许可、两项耗时。每个原型最多修正一轮。
6. 两个原型和对比结果合进 main 作评审证据，未选中的在 1c 删除。

### E 真实数据盘点程序

1. `scripts/migrate/room-inventory.mjs --copy <副本根> --installation <副本根>/installation.json`：
   - **先定边界**：在跟随回执、Core 绑定或注册表里的路径之前，把所有解析后的路径、父目录和链接限定在 `--copy` 之内；越界、绑定不符或仍有写入者，拒绝整次盘点。边界成立后，单个文件损坏只报原因码，其余照盘。
   - **读原始结构**，不经 `normalizeHomeState`（旧读取器会把未知站位改成默认值、丢弃路线，`home-state.js:514-519,549-569`）。
   - 两份 `home.json` 分别报「存在」和「当前使用」，不把在途状态相加。钱包已采用时读 `economy.sqlite` 的 `meta.garden` 和 `garden_receipts`（`src/living/economy/store.ts:479` 的 `saveGardenRow` 一带），用带 WAL 的临时副本；有采用证据而库缺失，按运行时同样拒绝的情形报原因码（`adoption.ts:67`）。
   - 待准入、待回执按计划游标、操作号和 Body 凭证组合判断（`LifeStep` 没有 `status`，`plan.ts:17-51`）。
2. **输出分两层**。终端只打印通过与否和原因码（项目规定 Agent 只看这两样，`AGENTS.md:59`）。明细报告写到主人指定的本机文件，只含代码里预定义的字段名、分类、路径模板（不含 ID）和条数；未知键只计条数，不输出键名（`plannedExecutions` 以操作 ID 为键、`lastEventAt` 和 `visitors.counts` 保留输入键）。不透传版本原值，不打印解析异常原文，不输出数据库原表名。
3. `tests/migrate/room-inventory.test.mjs`：在 B 的合成存档上跑，成功的 stdout、失败的 stderr 和明细报告都测——合成哨兵（`tests/migrate/inventory.test.mjs:15-19` 的写法）、操作 ID、带文字的步骤 ID 都不得出现；再测越界链接和越界回执路径被拒。不用「所有 spot 名不出现」做全文匹配（`path` 本身是合法站位名）。
4. 检查点：主人提供停写后的隔离副本，亲自运行；Agent 只看终端输出。发现清单外旧格式，补进[迁移引用表](../architecture.md#room-extension-migration)，在评审报告。

## 执行顺序

A、B、D 三条可以同时开工，各自 `codex/room-stage0-*` worktree。C 从 A 的窗口装配合入后开始；E 先用离线基础夹具写边界和输出部分，B 的生成器合入后再接全量泄露测试；C 的编辑耗时等 D。`package.json` 由 A、C、D 各加一条命令，合并时依次 rebase。

## 特殊情况

- **测不稳**：每条断言最多两轮修正，仍不稳的列为「不可测」，写明原因，交评审。
- **沙箱**：Electron 退出 `SIGABRT`、`mkdtemp EPERM`、回环被拒、`/bin/ps` 被拒都是环境原因，到沙箱外复跑（`AGENTS.md:57`）。性能测量只在沙箱外、接电源、无其他重负载时跑。
- **合成画面源不可用**：本机 Electron 拒绝合成源时，投屏的脚本部分记「未适用」，全部转主人清单，不改 `src/room/`。
- **recast 在 DSH 运行时加载失败**：记为该原型不通过，修一轮仍失败就带结果进评审，不换别的库。
- **截图能否按标签重现**：未验证。首次运行先对同一版本出图两次，固定 Electron、视口、镜头、角色、画质和合成时钟；两次对不上就把外观对比列为「不可测」，交评审。
- **打包**：新增脚本和原型不在 `files` 白名单内，但 `docs/development.md` 在（`package.json:78`），所以包内只有这份文档和清单指纹会变。打包检查走 `pnpm run verify`（`scripts/checks/verify.mjs:19-23`）。
- **个人数据**：除 E 由主人在副本上运行外，所有脚本只用临时目录和合成内容；窗口和性能脚本不读 `~/.dsh` 下的 profile，只借用其中的 Electron。

## 概念与扩展检查

- 新增概念：无运行时概念。原型的路径分段（接近段、进入段）、「已在使用」和「不可达」语义只在原型里，作为 1c 定接口的输入；拥有者已定，见「不做」。
- 新增词表：盘点程序的原因码（沿用 `scripts/migrate/errors.mjs` 的写法）和明细报告的固定字段；清单条目新增 `l1Stage` 值 `空间 0`。行为分类沿用现有 `categories`。
- 复用的声明：清单格式和分级；`arch/storage.json` 的路径（盘点只读）；`HOME_LAYOUT` 的地点表。
- 层间接口：不变。
- 用户场景：[核心场景](../product.md#room-extension-acceptance)的「升级后照常看她生活」。

## 提交

- 每条线按「一类产出一个提交」拆，单提交不超过 15 个文件、600 行。不计阈值但照常提交：`home.json` 抄录样例；recast 原型的锁文件（待拍板点 1 同意）。
- Codex 只在各自 `codex/room-stage0-*` 分支提交，不合并、不推送。全部线集成后，在候选提交上跑一次 `pnpm run verify`（已含 `check:arch`），再由 Claude 验收、问主人后合并。

## 拍板记录

1. 导航原型放哪、recast 怎么装 — 推荐：放 `prototypes/room-navigation/`，npm 包 `recast-navigation` 只装在 `recast/` 自己的 `package.json` 里，锁定版本、`pnpm install --ignore-scripts`，不进根依赖和发行包；锁文件不计提交阈值。理由：选型前不让候选库进主依赖，1c 选定后再锁进主包。决定：按推荐（主人 2026-11-30）
2. 盘点程序放哪、输出给谁 — 推荐：在 `scripts/migrate/` 新增 `room-inventory.mjs`，已有文件不改；终端只给通过与否和原因码，明细报告留主人本机，主人愿意时再给 Claude 看。理由：同一套读回执、报原因码的工具，1b 检查点直接复用；输出按项目「Agent 只看原因码和通过与否」收紧。决定：按推荐（主人 2026-11-30）
3. 旧版外观截图入不入库 — 推荐：不入库，按标签在一次性 worktree 重新出图对比；先验同版本两次出图一致，不一致就列为不可测。决定：按推荐（主人 2026-11-30）
4. GPU 和隐藏耗电怎么测 — 推荐：GPU 只记 GPU 进程的 CPU 和内存，隐藏开销用渲染进程 CPU 时间和空闲唤醒代替，不要求 `powermetrics`（需要 sudo），主人愿意时另跑一次作参照。这改变了原度量口径。决定：按推荐（主人 2026-11-30）
5. 执行方式 — 推荐：A、B、D 先并行，C 跟在 A 的窗口装配后，E 先写边界部分、等 B 的生成器接全量测试；集成后一次跑 `verify`。决定：按推荐（主人 2026-11-30）
6. 扩展处数怎么取 — 推荐：只读估算，逐处列 `file:line`；不在一次性 worktree 试改模板。理由：试改会动禁改的 `vendor/**`，阶段 2 本来就要按新扩展路径实际试做同一类家具对比。决定：按推荐（主人 2026-11-30）
7. 3D 角色（2026-11-30 追加）— 主人提出「只保留 2D 形象，3D 直接去掉」。范围：删除 GLB 模型角色、模型加载失败时退回的程序化角色、立绘／3D 切换按钮、模型画质按钮和拍照里的 3D 角色；立绘角色、房子的 3D 场景、3D 记忆板保留。时机：并进阶段 1 的 1a，接管页面那组搬家后另起改逻辑步骤删除，`vendor/**` 例外到那组再批。阶段 0 随之只对立绘角色出外观截图、取性能基线。决定：主人确认（[决定](../decisions.md#room-2d-character-only)）

## 验收

- 快测（各线自己的）：
  - A：`pnpm run build && pnpm run test:behavior-list`；`pnpm run test:room-window`
  - B：`pnpm run build && node --test tests/room-migration/*.test.mjs`
  - C：`pnpm run build && pnpm run measure:room-perf`（沙箱外），再 `node scripts/measure/room-perf-summary.mjs <run 目录>`
  - D：`pnpm run check:room-nav`
  - E：`pnpm run build && node --test tests/migrate/room-inventory.test.mjs`
- 门禁：集成后的候选提交上跑一次 `pnpm run verify`（[全量门禁](../development.md#全量验证与发布)），确认 `arch/baseline/` 无新增。
- 主人手动：
  1. 按 `docs/development.md` 的已装窗口清单在隔离环境走一遍。
  2. 真实数据检查点：提供停写后的隔离副本，运行 `node scripts/migrate/room-inventory.mjs --copy <副本根> --installation <副本根>/installation.json`，把终端的通过与否和原因码告诉 Claude。
  3. 阶段 0 评审：看行为通过和不可测项、盘点结果、导航对比、性能基线与波动、扩展处数估算和阶段 1 各单位工作量，在继续／缩小／止步里选，确认导航实现、性能容差和真实模型授权。

## 执行结果

## 审查结论
