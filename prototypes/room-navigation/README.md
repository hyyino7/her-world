# Room 导航原型对比

在 DSH 0.2.2-rc.5、Electron 44.7.0 的临时 profile 中，两套原型都通过 15 个场景。运行方法见[开发说明](../../docs/development.md#room-导航原型对比)。

| 原型 | 场景 | 原型代码行数 | 安装依赖 | 堵门重建 | 堵门校验 |
| --- | ---: | ---: | --- | ---: | ---: |
| 网格 A* 和视线拉直 | 15/15 | 112 | 0 B | 58.82 ms | 48.94 ms |
| Recast 平面导航网格 | 15/15 | 63 | 2,276,339 B | 36.48 ms | 0.24 ms |

两套原型共用 113 行几何与进出段处理。依赖体积为四个 npm 包的已安装文件之和。四个包均为 MIT，WASM 中的 Recast/Detour 为 Zlib，FastLZ 为 MIT。[npm 包](https://www.npmjs.com/package/recast-navigation/v/0.44.0) · [WASM 编译清单](https://github.com/isaac-mason/recast-navigation-js/blob/8a2ece9f8b4947fcb328e17c7ac76c41744021b3/packages/recast-navigation-wasm/CMakeLists.txt#L25-L32) · [Recast 许可](https://github.com/recastnavigation/recastnavigation/blob/main/License.txt)

耗时取同一次运行中的一个合成编辑。重建含候选布局的几何处理和图构建，校验从玄关查询床、床边和书架三个目标是否可达。两套都拒绝遮住卧室门的布置，书架保持可达。这一组数字供性能线汇总。

[布局样本](home.json)沿用原站位和旧路点，按场景几何补充家具外侧的接近点。墙和家具共用 0.18 m 半宽，参考旧室外落点留边。Recast 在此基础上另留一格 0.04 m 的栅格裕量。开放地面的边缘按中心轨迹检查。走廊边柜缩窄了卫生间门内通道，卫生间的完整通行留待阶段 1 核对。

叫醒高度比较的是重读后、叫醒前后的现行视图。旧读取器会把路线记录中的零高度归一为床位高度（`vendor/feiyu-room-template/home-state.js:533`）。实际 Body 到达回执归 1c。
