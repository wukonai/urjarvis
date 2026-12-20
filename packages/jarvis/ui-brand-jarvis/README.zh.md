---
description: "浏览器界面的贾维斯品牌：侧边栏标志与名称、所有界面文本中的产品名称，首页不显示鲸鱼。"
kind: "package-reference"
---

# @urjarvis/dsh-client-ui-brand-jarvis

[English](README.md) | 中文

## 概述

本插件用贾维斯品牌代替 `@deepseek-ai/dsh-client-ui-brand-official`，为浏览器界面提供品牌。它填充侧边栏和首页主视觉的品牌插槽，在所有界面文本中改换产品名称，并且不显示 DeepSeek 鲸鱼。`@urjarvis/dsh-jarvis-bundle` 挂载它，并禁用官方品牌。

## 目录

- [使用本包](#use-this-package)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

- 它用 URJARVIS 标志和 贾维斯 / URJARVIS 名称填充侧边栏品牌插槽（`sidebar.brand.mark`、`sidebar.brand.name`）。
- 它填充 `conversation.hero.brand.mark`，使首页标题以 URJARVIS 标志开头，标题写出产品名称，而不是 DeepSeek 的标语。
- 它在所有界面文本中写出产品名称：它注册一个 `ctx.locale.transformText` 改写，因此无论文本由哪个插件、在何时注册，“DeepSeek Harness”和“Harness”在中文中都变为贾维斯，在其他语言中变为 URJARVIS；`DSH 本地构建` / `DSH Local Build` 兜底标题和页面初始标题也会同步替换。单独的“DeepSeek”指 DeepSeek 本身，保持不变。
- 它不显示首页鲸鱼，聊天的运行状态只显示文本，不带 DeepSeek 的鲸鱼。
- 它提供「设置 → 模型」一键快填与秒切面板（顶部本地隐私保障声明、已配置模型秒切栏、按国内/国际发行版排序的原厂直连预设及 Coding 专线、智能剪贴板导入、`llm-pi-ai` 统一写入与测速拉取模型）。
- 它提供「设置 → 外观皮肤」（3 套精选皮肤：`obsidian` 曜石工坊默认、`editorial-ivory` 象牙画廊、`classic` 极简原生，以及首页微网格和输入框聚焦高光精修）。
- 它提供「设置 → 用户协议与免责声明」（按国内版/国际版隔离双轨协议正文、MIT 开源声明与本地密钥隐私承诺）。

-----

<a id="model-experience"></a>
## 模型体验

无，因为本包只提供浏览器呈现和界面文本；这里的任何内容都不会进入模型请求。

#### KV Cache 影响

无；本包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 首页标题旁的 Preview 徽标保留上游的文本。

-----

<a id="dev-note"></a>
### 开发备注

`src/client/assets/urjarvis-mark.png` 处的标志由 `jarvis/brand/build-desktop-icons.sh` 生成。产品命名与 `apps/desktop/src/jarvis-brand.ts` 保持一致，后者在 Electron 外壳中写出产品名称。
