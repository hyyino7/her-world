# 第三方声明

## sh2234113/feiyu-room-template

来源：https://github.com/sh2234113/feiyu-room-template/tree/9df0a6b76b563abc738b6d4b7ae137381c425424

`vendor/feiyu-room-template/home-state.js` 改编自固定版本的 `src/home-state.js`（上游 Git blob `7fda4d0d16430a861a20d30c88f26a3026030219`）。来源记录保留该标识，并列出适配文件的散列和改动。Body 负责身体执行和持久操作事实，原生 Life 适配器提供绑定 Repo 及生命周期。Room 沿用上游场景、菜园、电视及原始菜园和访客状态，通过原生 DSH 对话并读取其历史。

随包保存的模板包括上游群互动中的好感、短语、角色卡、贴图和转发格式代码。照料状态和结果文案采用中性身份，宿主投影适配上游角色标签，保留原始伙伴记录。

原始代码和 Three.js 保留 MIT 许可证。2D 角色素材沿用 CC BY-NC-SA 4.0 及其署名。模型按作者条款随模板用于个人非商业房间展示。
[上游声明](vendor/feiyu-room-template/THIRD_PARTY_NOTICES.md) ·
[模型条款](vendor/feiyu-room-template/public/room/assets/models/README.md) ·
[来源记录](vendor/feiyu-room-template/origin.json)

Core 与 Memory 复用或适配以下固定版本的组件。普通会话由 DSH 执行，Core 提供配置及原生接点，选定的 Memory provider 拥有 Bank 和来源资格。

## canyueY/dsh-mnemosyne

来源：https://github.com/canyueY/dsh-mnemosyne.git

固定提交 `796dc292367667d2f453885c12d09bec49f8327b`（2.0.0）。

`vendor/mnemosyne/` 内保存上游 Python 服务、REST 客户端及进程宿主。上游的 DSH 会话采集器、插件、预设及安装器未随包采用。适配覆盖进程退出、依赖版本校验、部分撤回的持久结算、带作用域的检索和巩固，以及一处循环导入。巩固保留带归属的互动投影，将标记过的送达信封保留为证据，不重复计作体验。伙伴作用域和原生接线在 `src/memory/` 与 `src/core/native/memory.ts`。

该组件采用 Apache-2.0。[许可证](vendor/mnemosyne/LICENSE)、[NOTICE](vendor/mnemosyne/NOTICE)、[第三方声明](vendor/mnemosyne/THIRD_PARTY_NOTICES.md)和[来源与改动](vendor/mnemosyne/ORIGIN.md)均随包提供。

## Alterssss/dsh-bili-whale

来源：https://github.com/Alterssss/dsh-bili-whale.git

固定提交 `8b0009f8ce2ebdc421afcb2e727b19ac18912ec6`。

`lib/session-delivery.js` 曾为 Core 的串行投递适配器提供实现参考。该适配器及执行器已退役。

MIT License

Copyright (c) 2026 ALTERSSSS

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## wz20/dsh-dafeiyu-dot

`src/console/client.js` 的浏览器工厂与设置组装沿用上游 `client.js`。设置页挂在 DSH 原生槽位，由宿主及业务模块持有运行时与数据。

来源：https://github.com/wz20/dsh-dafeiyu-dot.git

固定提交 `ff288f57a25becfe195201b02e4fc4726ae71a5b`。

- `lib/session.js` → `src/core/upstream/messages.ts`，适配最终非工具回复的投影，去掉人设、唱歌和全会话呈现耦合。
- 已退役的 Core 事项适配器参考了上游原生工具登记。上游的记忆提取器和人设规则未启用。

MIT License

Copyright (c) 2026 dsh-dafeiyu-dot contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## chenkezhen480/dsh-world

来源：https://github.com/chenkezhen480/dsh-world.git

World 基础组件固定使用 0.7.4（`49bc2c9bb8183e3dbed9257404099946e0c97a1d`）。选用的运行模块、声明和模板按 MIT 许可证再分发，[发布完整性和文件散列](vendor/dsh-world/origin.json)及[上游许可证](vendor/dsh-world/LICENSE)随包提供。

`lib/life/` 已接管到 `src/world/life/`，来源记录见包内 [`dist/src/world/life/origin.json`](dist/src/world/life/origin.json)。

Life 保留未完成的回顾日期，通过既有调度器和存储核对原生日记回执，限制重试并保护历史记录。日记守卫允许原生主人会话补写待处理日期的缺失文件。Core 的作用域提示登记、请求系列重开和旧提示退休适配 `src/promptSection.ts`、`src/worldScope.ts` 与 `src/runtime.ts`，Emotion 沿用这套登记位置。

固定提交 `d0b0ba7116ce1f186eb7f7a31ac849d55214bf7f`。

`src/life/tools.ts` 的旧写法曾为已退役的 Core 事项适配器提供参考。Life 使用选定的 World 运行时及带作用域的工具，普通聊天由 DSH 执行。

MIT License

Copyright (c) 2026 ckz

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## 桌宠动画和贴图

`vendor/dsh-pet/` 保存 PC2005-cloud/dsh-pet 提交 `c7ea8b28e2a8b04a495a3b472a871dff6969ccca` 的 PetSprite 外壳、输入、播放、动作、窗口适配、几何、指针命中及共享模块（MIT），散列见 `origin.json`。`scripts/build/build-desktop-animation.mjs` 核对来源后把运行模块复制到 `src/desktop/helper/upstream/`，并把上游共享 TypeScript 编译为普通脚本 `shared-core.js`。

构建时接入 Compact 聊天的语音取消和手动朗读停止，原生语音路由及队列传播调用方取消。录音、编码、队列、缓存及提供方算法沿用上游。适配的 `body.html` 保留原布局和样式，`shell.js` 把 PetSprite 接到本地素材与原生 Core／Emotion。构建不运行上游安装或构建钩子，MIT 许可证保存在 vendor 目录并随辅助程序打包。早期自制鱼身保留作回退材料。

`src/desktop/assets/` 的透明动画和互动图片来自 [PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet) 同一提交，素材目录将原名映射到播放标识。上游允许非商业使用，适配时须保留署名。社区角色溟月由上善无形创作，鲸尾设计由 ZipZipPipe 提供，适用 [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)。参见[上游素材声明](https://github.com/PC2005-cloud/dsh-pet/blob/0e6465f29bb89b386390ba0f14fb86fa1bc656d0/README.md#许可)。

## dsh-chatbot 批量整理参考

`src/memory/batch.ts` 的完成轮次、闲置、最短间隔和重试策略改编自 MIT dsh-chatbot 0.5.0-local.1 的 `src/host/native-chat.ts`。压缩和记忆仍分别由原生 DSH 和 Mnemosyne 持有。此处沿用 PC2005-cloud 的 MIT 署名。

## chenkezhen480/dsh-world

`src/memory/batch.ts` 的隔离预设服务查找改编自提交 `d0b0ba7116ce1f186eb7f7a31ac849d55214bf7f` 的 `src/console/homeApply.ts`（`compactionFor`）。该 World 插件未激活。

MIT License

Copyright (c) 2026 ckz

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## dsh-pet 桌宠扩展

MIT 提交 `0e6465f29bb89b386390ba0f14fb86fa1bc656d0` 提供碎碎念和模型选择、余额登记与提供方、待办存储和路由、提醒策略及共享面板。原文与散列见 `vendor/dsh-pet/origin.json` 的 `nativeFiles`。本地适配器接到 DSH 服务和伙伴 Repo。原始三段睡眠动画、点击音、字体、指针图片及互动话术沿用上游条款和署名，来源及散列也在同一文件。

0.4.7 发行包提供录音器、识别及合成适配器、语音登记、队列和缓存。已发布的浏览器客户端与呈现运行时记录在 `vendor/dsh-pet/platform/origin.json`，原生宿主按绑定的伙伴限定作用域。

## 小汐生活动画补充素材

仓内原创的 `src/desktop/assets/life-*.webm`、成对的 PNG 相册备用图和 `life-animations.json` 为现有角色增加喝水、阅读、园艺和交易画面。动画图集用内置图像生成工具及现有 `cute.png` 作为角色参考，原有 dsh-pet 署名继续保留。开发用源图和提示词在 `art/life-animation-sources/`，运行包只包含生成好的媒体。

## DeepSeek Harness

`src/core/companion-compaction.ts` 的摘要请求、模型策略选择及结果处理改编自 `@deepseek-ai/dsh-compaction-basic` 0.2.2-rc.5 的 `src/summarizer.ts`、`src/config.ts` 和 `src/index.ts`。

MIT License

Copyright (c) 2026 DeepSeek

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
