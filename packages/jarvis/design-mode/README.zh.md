---
description: "设计模式：在桌面应用中，输入框旁的按钮可在右侧边栏浏览器的页面中选取元素，并以引用形式把页面 URL、元素选择器、React 源码位置与文本加入消息，供用户评论。"
kind: "package-reference"
---

# @urjarvis/dsh-design-mode

[English](README.md) | 中文

## 概述

本插件把 Orca 的设计模式带到桌面应用。输入框模式控件旁的选取按钮（从边栏浏览器选取元素）会在右侧边栏浏览器显示的页面中启用 Orca 的元素选取器。用户悬停时看到轮廓，点击一个元素后，输入框会得到一段引用，包含页面 URL、选择器、React 源码位置与文本；评论是用户在其后输入的内容。贾维斯 bundle 以 `design-mode` 行加载它。

## 目录

- [使用本包](#use-this-package)
- [选取元素](#pick-elements)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

贾维斯 bundle（`@urjarvis/dsh-jarvis-bundle`）启用本插件。它的 Host 部分不做任何事；浏览器部分只在页面运行于带有边栏浏览器桥接（`dshDesktop.browser`，协议版本 1）的桌面应用中时才注册按钮。Web 应用的边栏浏览器在跨源 frame 中显示页面，应用的任何脚本都无法进入，因此 Web 输入框没有该按钮。不通过 bundle 加载时，把该行加入 profile 补丁：

```yaml
plugins:
  $patch:
    - id: design-mode
      name: '@urjarvis/dsh-design-mode'
```

它没有配置项。

<a id="pick-elements"></a>
### 选取元素

在右侧边栏的浏览器标签页中打开页面，然后在同一 Session 的输入框中按下按钮。选取器启用期间按钮保持按下状态，页面显示十字光标、指针下方元素的轮廓，以及包含其标签、角色、文本与尺寸的标注。单击会把该元素作为引用加入输入框，并把键盘焦点交还输入框以便输入评论。按住 Shift、Ctrl 或 Cmd 单击会加入元素并继续选取。在页面中按 Escape、再次按下按钮、页面导航或关闭其标签页都会停止选取。选取期间的点击不会到达页面。

每段引用在输入框中显示页面地址与元素，并以 Markdown 引用块中的以下各行到达模型：

```text
**Browser element:** <Pricing> button "Start trial"
**URL:** https://shop.example/pricing
**Selector:** `main > section.plans > button.cta`
**Source:** src/components/Pricing.tsx:42:7
**Text:** "Start trial"
```

页面是带源码位置的 React 开发构建时，才会出现 `Source` 与尖括号中的组件名。用户在元素中选中了文本时，`Selected text` 取代 `Text`。URL 只保留协议、主机与路径，并且只适用于 `http` 和 `https` 页面。

输入框提示会指出以下失败：当前边栏标签页中没有浏览器页面、页面拒绝了脚本、选取器无法读取元素，以及输入框在发送期间不接受引用。

-----

<a id="model-experience"></a>
## 模型体验

### 选取元素的引用

#### 模型看到的内容

用户发送消息前，模型看不到任何内容。之后消息以 Markdown 引用块携带每个选取的元素，内容为上述各行，后接用户自己的文本。本插件不添加自己的工具、系统提示词文本或会话事件；输入框把引用作为用户消息的一部分发送，由会话日志记录。页面中的选取器还会收集计算样式、附近文本与一段 HTML 片段；浏览器部分会丢弃它们，因此只有上述字段进入消息。

##### 发送消息示例

```markdown
> **Browser element:** <Pricing> button "Start trial"
> **URL:** https://shop.example/pricing
> **Selector:** `main > section.plans > button.cta`
> **Source:** src/components/Pricing.tsx:42:7
> **Text:** "Start trial"

Make this button the brand color.
```

#### Token 影响

一段引用约 40 到 120 个 token，主要是选择器与文本；选取器把选择器限制在 720 个字符以内，文本限制在 220 个字符以内。

#### KV Cache 影响

引用属于最新的用户消息，因此不改变任何更早的前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **仅限桌面应用。** Web 应用的边栏浏览器无法注入脚本，而 agent 自己的浏览器（`@deepseek-ai/dsh-browser-use`）没有用户能在应用中看到的页面。
- **每次点击一个元素，不支持区域。** Orca 的区域截取与截图附件没有移植；引用只携带文本。
- **页面执行环境。** 选取器运行在页面自身脚本所在的环境中，因此页面可以改变它返回的内容；浏览器部分只保留引用的字段，限制每个字段的长度，并丢弃不寻常的 URL。
- **仅支持开放的 shadow root。** 命中检测会进入开放的 shadow root；位于封闭 shadow root 和嵌套 frame 中的元素会被选取为其宿主元素或 frame 元素。
- **Escape 需要页面获得焦点。** 按下按钮会把焦点移入页面；用户点回输入框后，在那里按 Escape 不会停止选取，按钮可以停止。
- **没有自动化的 Electron 测试。** `tests/pick-script.e2e.ts` 在 Chromium 中运行选取器脚本，jsdom 测试用替身 guest 元素覆盖浏览器部分；从按钮到 Electron `<webview>` 这一步是在桌面应用中手动检查的。

-----

<a id="dev-note"></a>
### 开发备注

`src/client/guest/` 存放选取器脚本：foundation、composed-tree、content、element-context 与 React 部分复制自 Orca 在提交 `4db0a2f4` 时的 `src/main/browser/element-grab/` 与 `src/shared/browser/element-grab/`（MIT，Copyright (c) 2026 Lovecast Inc.；`LICENSE-ORCA` 载有该许可证）。`overlay.ts` 沿用 Orca 的 overlay 脚本，并加入本包的单次启用结果、Escape、取消事件与标注位置。引用沿用 Orca 的 `browser-annotation-output.ts`，但不含页面详情。浏览器部分在 `@deepseek-ai/dsh-client-ui-sidebar-right` 的当前标签页主体 `[data-sidebar-right-tab="<tab id>"]` 内以 `webview[data-sidebar-browser-frame="webview"]` 查找 guest 元素，二者都由本包不修改的上游包设置，然后调用 Electron 的 `executeJavaScript`。`tests/picker.client.spec.ts` 用替身 guest 固定该查找方式与选取器的运行；`tests/mount.client.spec.tsx` 固定注册、桌面应用门控与按钮；`tests/quote.client.spec.ts` 固定接受的结果字段与引用文本。`tests/pick-script.e2e.ts` 在 `pnpm run test:e2e` 中运行；已安装的 Playwright 浏览器与工作区 Playwright 不匹配时，设置 `DSH_PLAYWRIGHT_EXECUTABLE_PATH`。
