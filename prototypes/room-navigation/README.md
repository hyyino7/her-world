# Room 导航原型对比

下面是普通 Node.js 24.21.0 直接加载 `compare.mjs` 的结果。两套原型各跑 24 个场景。DSH Electron 内的复验使用 `pnpm run check:room-nav`。命令会输出完整报告，并在有场景未通过时返回退出码 1。[开发说明](../../docs/development.md#room-导航原型对比)

在仓库根目录复跑普通 Node 对比：

```sh
node --input-type=module -e 'import { compareNavigation } from "./prototypes/room-navigation/compare.mjs"; console.log(JSON.stringify(await compareNavigation(), null, 2))'
```

| 原型 | 场景 | 原型代码行数 | 安装依赖 | 堵门重建 | 堵门校验 |
| --- | ---: | ---: | --- | ---: | ---: |
| 网格 A* 和视线拉直 | 23/24 | 112 | 0 B | 51.05 ms | 58.45 ms |
| Recast 平面导航网格 | 16/24 | 63 | 2,276,339 B | 35.92 ms | 0.31 ms |

两套原型共用 113 行几何与进出段处理。普通 Node 的 ESM 实测中，`recast-navigation` 和 `recast-navigation/generators` 均从 `recast/node_modules` 下的 `recast-navigation@0.44.0` 载入。依赖体积是四个 npm 包的已安装文件之和。四个包均为 MIT，WASM 中的 Recast/Detour 为 Zlib，FastLZ 为 MIT。[npm 包](https://www.npmjs.com/package/recast-navigation/v/0.44.0) · [WASM 编译清单](https://github.com/isaac-mason/recast-navigation-js/blob/8a2ece9f8b4947fcb328e17c7ac76c41744021b3/packages/recast-navigation-wasm/CMakeLists.txt#L25-L32) · [Recast 许可](https://github.com/recastnavigation/recastnavigation/blob/main/License.txt)

耗时取同一次运行中的一个合成编辑。重建含候选布局的几何处理和图构建。编辑前从玄关逐一验证床、床边和书架的完整路径。校验耗时覆盖编辑后的三项检查，两套原型均对床和床边返回 `no-route`，到书架的路径仍完整有效。

| 场景 | 网格 | Recast |
| --- | --- | --- |
| 玄关到阳台躺椅 | 穿过阳台门并绕开花盆 | 穿过阳台门并绕开花盆 |
| 玄关到卫生间洗手台、马桶、淋浴 | 三个目标均 `no-route`，计 1 个未通过 | 三个目标均 `no-route`，计 1 个未通过 |
| 同一合成布局下 0.42–0.48 m 门宽，每隔 0.01 m 一项 | 7 项均抵达 | 7 项均 `no-route` |
| 合成门宽对照 | 0.28 m 返回 `no-route`，0.56 m 抵达 | 0.28 m 返回 `no-route`，0.56 m 抵达 |

卫生间门洞宽 0.80 m。墙按角色 0.18 m 半宽留边后，门净宽对应横轴 `[12.13, 12.57]`。走廊边柜扩张后的矩形为 `[11.52, 5.20, 12.78, 5.76]`，在门轴 `z = 5.60` 处覆盖全部净宽。原型沿用现有家具和门洞坐标。旧 `buildRoute` 经 `[12.35, 5.40]` 到 `[12.35, 5.95]` 穿门，可抵达三个使用位。

[布局样本](home.json)沿用原站位和旧路点，按场景几何补充家具外侧的接近点。墙和家具共用 0.18 m 半宽，参考旧室外落点留边。Recast 另留一格 0.04 m 的栅格裕量。开放地面的边缘按中心轨迹检查。阳台四盆植物取盆底的外接矩形，半径为 `0.20 × scale`（`vendor/feiyu-room-template/public/room/world.js:102–103,1563–1566,1627–1631`）。

重启和叫醒的预期坐标按路径累计长度独立插值。叫醒高度比较的是重读后、叫醒前后的现行视图。旧读取器会把路线记录中的零高度归一为床位高度（`vendor/feiyu-room-template/home-state.js:533`）。实际 Body 到达回执归 1c。
