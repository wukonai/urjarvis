---
description: "GenOffice，贾维斯版本内置的 Office 引擎：在本机创建、读取、编辑和检查 .docx、.xlsx 与 .pptx 文件的工具。"
kind: "package-reference"
---

# @urjarvis/dsh-genoffice

[English](README.md) | 中文

## 概述

本插件把贾维斯版本内置的 Office 引擎 GenOffice 注册为 MCP 服务器 `genoffice`。其工具可以创建、读取、编辑和检查 .docx、.xlsx 与 .pptx 文件，逐页构建演示文稿，读取 PDF 并合并文档。服务器是 `pack/` 中的包，由 GenOffice（Apache-2.0）构建，在当前可执行文件下通过 stdio 运行，因此一切都留在本机。本插件还添加一个系统提示词段落，引导模型使用这些工具。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

本插件注入 `mcpManager` 与 `systemPrompt`；`@urjarvis/dsh-jarvis-bundle` 以 `genoffice` 挂载它。

| 配置 | 默认值 | 含义 |
|:--|:--|:--|
| `toolLoading` | `on-demand` | `on-demand` 让 GenOffice 的工具在 agent 加载之前不进入其工具列表；`eager` 发送全部工具。 |
| `compactSchemas` | `false` | 以普通数组而非按 op 区分的类型化 schema 声明 op 参数，适合较小的上下文预算。 |
| `toolCallTimeoutMs` | 未设置 | 单次 GenOffice 工具调用的超时；未设置时使用 MCP 客户端默认值。 |
| `packDirectory` | `''` | 存放包的目录；为空表示使用本包附带的包。 |

23 个工具命名为 `mcp__genoffice__<tool>`：`convert`、`create_docx`、`create_pptx`、`create_xlsx`、`deck_build`、`deck_page`、`deck_replace`、`deck_start`、`docs_apply`、`docs_check`、`docs_read`、`guide`、`info`、`merge`、`pdf_read`、`sheet_apply`、`sheet_check`、`sheet_read`、`slides_apply`、`slides_audit`、`slides_check`、`slides_read` 与 `slides_replace`。DeepSeek Harness 自身的 `office_render`、`office_convert` 与 `office_recalculate` 保持不变，仍是查看页面和转换为 PDF 的方式。

-----

<a id="understand-the-implementation"></a>
## 理解实现

`jarvis/scripts/build-genoffice-pack.mjs` 从不含 `ee/` 目录的 GenOffice 构建 `pack/`，并写入 `pack/manifest.json`，其中记录每个文件的大小、SHA-256 以及工具列表。`serverEntry()` 以 `ELECTRON_RUN_AS_NODE=1` 运行 `pack/genoffice-mcp.cjs`，使桌面应用的可执行文件以 Node 方式运行它，并设置 `GENOFFICE_AUDIT_LOG=off`，因为 Session 已记录每次工具调用。

-----

<a id="model-experience"></a>
## 模型体验

### GenOffice 系统提示词段落

#### 模型看到的内容

本插件已加载且包存在时，每个系统提示词都在 MCP 服务器段落的位置携带 `genoffice` 段落。

##### GenOffice 指引

```markdown
Tools named `mcp__genoffice__*` come from GenOffice, the Office engine built into URJARVIS (贾维斯); call it GenOffice in replies, not MCP. Prefer them to writing Python for .docx, .xlsx and .pptx files: a create_* tool for a new file, the matching *_read tool then *_apply to edit one, and deck_start, deck_page and deck_build for a longer presentation someone will present. Call `guide` for the op reference before writing ops, and give absolute paths. To look at the pages, or to convert to PDF, use office_render and office_convert; load the office skill when they are not in your tools.
```

#### Token 影响

该段落为每个系统提示词增加一个固定段落。

#### KV Cache 影响

本插件保持加载期间该段落稳定；加载或卸载本插件会改变系统提示词，并可能使前缀复用失效。

### GenOffice 工具

#### 模型看到的内容

在默认的 `on-demand` 加载方式下，agent 加载工具之前只按名称列出这些工具；已加载的工具以 `mcp__genoffice__<tool>` 携带 GenOffice 自己的描述与 JSON schema。结果是经由常规工具结果管道传回的 GenOffice 文本。

#### Token 影响

已加载的工具定义会把其 schema 加入每个请求；`compactSchemas` 把 op 参数改为普通数组以缩短 schema。调用会把参数与结果加入历史。

#### KV Cache 影响

加载工具会改变一次工具列表；列表不变时保持其前缀。结果追加到历史中。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **包需单独构建。** 没有已构建包的检出不注册任何内容并记录一条警告；`jarvis/scripts/build-genoffice-pack.mjs` 负责构建它。
- **省略的工具。** 包在构建时不含 GenOffice 的 `ee/` 目录，并丢弃 `pack/manifest.json` 中 `dropped_tools` 所列的工具，包括 `create_pdf`、`render`、`slides_render` 与 `search`。
- **通用工具卡片。** 客户端以通用 MCP 工具卡片显示 GenOffice 调用。

-----

<a id="dev-note"></a>
### 开发备注

`tests/genoffice.spec.ts` 对照包中的文件检查服务器入口与清单，然后在 MCP 管理器上运行该包：它写入并读回一个 Word 文档和一个工作簿，构建并审核一个演示文稿，并检查工具与指引会随插件卸载而消失，以及缺少包时不提供任何内容。
