---
description: "贾维斯版的浏览器工具：在电脑已有的 Edge 或 Chrome 上运行 DeepSeek Harness 的 Playwright 提供方。"
kind: "package-reference"
---

# @urjarvis/dsh-browser-urjarvis

[English](README.md) | 中文

## 概述

本插件把 DeepSeek Harness 的 Playwright 提供方（`@deepseek-ai/dsh-experimental-browser-use-playwright-mcp`，未经修改）挂载到电脑已有的 Chromium 系浏览器上，因此不会下载浏览器。它在 Windows 上优先查找 Microsoft Edge，在 macOS 和 Linux 上优先查找 Chrome。没有这类浏览器时，不挂载该提供方，也不提供浏览器工具。`@urjarvis/dsh-jarvis-bundle` 把它挂载在 `@deepseek-ai/dsh-browser-use` 旁边。

## 目录

- [使用本包](#use-this-package)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

| 配置 | 默认值 | 含义 |
|:--|:--|:--|
| `headless` | `true` | 不显示窗口运行浏览器。 |
| `toolCallTimeoutMs` | 未设置 | 单个浏览器工具每次调用的超时；未设置时使用 MCP 客户端的默认值。 |

`findBrowser()` 返回 `browserCandidates()` 中第一个已安装的可执行文件：在 Windows 上，依次查找 `ProgramFiles(x86)`、`ProgramFiles` 和 `LOCALAPPDATA` 下的 Edge 和 Chrome；在 macOS 上，依次查找 `/Applications` 和 `~/Applications` 下的 Chrome、Edge 和 Chromium；在 Linux 上，依次查找 `/usr/bin` 下的 Chrome、Chromium 和 Edge。

-----

<a id="model-experience"></a>
## 模型体验

间接地，通过 Playwright 提供方：它的浏览器工具、服务器说明和截图原样到达模型。

#### KV Cache 影响

是否挂载该提供方决定请求中是否包含其工具定义；其工具的影响见该提供方自己的 README。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **固定的安装位置。** 只搜索标准安装目录；安装在其他位置的浏览器找不到，也没有设置可以指定它。
- **在加载时查找。** 插件加载时查找浏览器；之后安装的浏览器在下次重启后才会使用。

-----

<a id="dev-note"></a>
### 开发备注

`tests/browser.spec.ts` 检查每个平台的候选路径，以及只有找到浏览器时才挂载该提供方。
