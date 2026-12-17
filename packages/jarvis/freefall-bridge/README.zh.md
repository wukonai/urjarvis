---
description: "连接贾维斯（URJARVIS）与 Freefall 的本机回环 OpenAI 兼容模型/语音代理及 MCP 桥接插件。"
kind: "package-reference"
---

# @urjarvis/dsh-freefall-bridge

[English](README.md) | 中文

## 简介

`@urjarvis/dsh-freefall-bridge` 通过本机回环 HTTP 代理与 stdio MCP 注册将贾维斯（URJARVIS）与 Freefall 桌面伴侣打通。它让智能体复用贾维斯已配置的云端或 BYOK 视觉模型以及本地语音识别能力，无需在 Freefall 中重复配置密钥。阶段一可与原生 `dsh-cua` 并行使用以验证悬浮语音伴侣、极速指令与教学标注模式。插件在发现 `freefall` 可执行文件后自动启用，未安装时保持静默降级；代理严格绑定 `127.0.0.1` 并采用随机 Bearer Token 鉴权，默认模式为 `background`（无桌面端时为 `dry-run`）。

## 目录

- [使用该包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发说明](#dev-note)

-----

<a id="use-this-package"></a>
## 使用该包

在 Host 组合中挂载 `@urjarvis/dsh-freefall-bridge`，即可在检测到 `freefall` 二进制文件时向模型暴露 `mcp__freefall__*` 工具。

### 适用场景

需要将定制版 Freefall 桌面伴侣与贾维斯凭证体系及本地 SenseVoice STT 打通时启用本桥接插件；若未安装 Freefall 或仅需原生桌面操作，`dsh-cua` 可独立运行，本插件会保持静默而不阻断启动。

### 最小配置

```yaml
- name: '@urjarvis/dsh-freefall-bridge'
  config:
    defaultMode: background
    defaultProvider: urjarvis:default
    decider: local
    toolLoading: on-demand
```

所有配置项均通过 `Config` 提供安全默认值（`127.0.0.1` 随机端口、单实例 32 字节十六进制 Bearer Token、`background` 模式、`maxEdge: 1024`、`jpegQuality: 60`、`reasoningEffort: 'off'` / `FREEFALL_REASONING_EFFORT=none`、`cleanupTransientImages: true` 与 `allowLocalDrive: false`），绝不允许将 `drive` 作为默认配置。动态字段（`enabled`、`defaultMode`、`sttLanguage`、`maxEdge`、`jpegQuality`、`allowLocalDrive`、`reasoningEffort`）声明为 `.volatile()`，可通过 `configure()` 持久化并在不重启回环代理的前提下刷新 MCP 环境。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>内部实现细节 — 点击展开</summary>

`FreefallBridgeService` 在 `[Service.init]` 中启动 `FreefallModelProxy` 并通过 `this.ctx.effect` 注册清理逻辑。代理将 OpenAI 协议的 `/v1/models`、`/v1/chat/completions`（经 `ctx.attachments` 接入 base64 截屏 `image_url`，并在请求结束后自动删除代理新建的瞬态对象）以及 `/v1/audio/transcriptions`（将 WAV 音频转发给 `ctx.speechToText`）转发至 Host 服务。当 `resolveFreefallBinary` 探测到可执行文件（`freefallBin`、`FREEFALL_BIN`、相邻仓库 `.venv/bin` 或 `PATH`）时，向 `ctx.mcpManager` 注册 `freefall mcp` 并在 `MCP_SERVERS` 段注入简要工具说明。

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | Cordis 服务、校验后的 `Config`、系统提示段与 `ctx.mcpManager` 生命周期 |
| [`src/model-proxy.ts`](src/model-proxy.ts) | 本机回环 HTTP 代理，负责模型路由、带图流式补全与 WAV 语音转写 |
| [`src/discovery.ts`](src/discovery.ts) | 可执行文件发现逻辑（`freefallBin`、`FREEFALL_BIN`、相邻仓库、`PATH`） |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [Jarvis 组合包](../bundle/README.zh.md) — 默认启用 `@urjarvis/dsh-freefall-bridge` 的产品组合。
- [系统提示词](../../core/system-prompt/README.zh.md) — `MCP_SERVERS` 排序与系统提示段生命周期。
- [MCP 管理器](../../mcp/mcp-manager/README.zh.md) — stdio MCP 服务管理与按需工具加载。

-----

<a id="model-experience"></a>
## 模型体验

### 系统提示词与 MCP 工具

#### 模型可见内容

检测到 `freefall` 可执行文件后，插件会在 `MCP_SERVERS` 位置注册下方工具指引，并向 `ctx.mcpManager` 注册 stdio MCP 服务（提供 `freefall_observe`、`freefall_run_task`、`freefall_act`、`freefall_decide`、`freefall_point`、`freefall_stop`、`freefall_set_mode`）。

##### Freefall 桥接指引（原文）

```markdown
Tools named `mcp__freefall__*` connect to the Freefall desktop companion (`freefall_observe`, `freefall_run_task`, `freefall_task_status`, `freefall_tasks`, `freefall_act`, `freefall_decide`, `freefall_stop`, `freefall_set_mode`). Route requests to minimize round-trips and context images: use `freefall_run_task` with `wait_s` (e.g. `5`–`15`) for simple instant commands (scroll, page, open app, tabs, zoom, press, type) and multi-step visual tasks so screenshots stay inside Freefall; use `freefall_observe` to inspect the screen, and `freefall_act` (with `observe: true` when you need visual confirmation) for targeted pixel actions; skip `freefall_point` unless a Dexter pointer lane is configured. Actions default to `dry-run` (`background` with desktop app) through SafetyGate; switch to `drive` via `freefall_set_mode` before real input (calling `freefall_set_mode("drive")` alongside `freefall_observe` in the same turn when live input is enabled avoids an extra round-trip), and call `freefall_stop` (or press Esc twice) to halt.
```

#### Token 影响

系统提示中增加一段简短说明，配合默认的按需工具加载（`toolLoading: 'on-demand'`）；未找到二进制文件处于静默状态时零 Token 开销。

#### KV Cache 影响

静态指引固定位于 `MCP_SERVERS` 段内，挂载后在多轮对话间保持前缀缓存稳定。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

以下约束对应 Freefall 接入第一阶段的边界设计。

- **MCP 工具依赖本机 Freefall 可执行文件** — 未安装或未发现 `freefall` 时，回环代理仍可启动但 MCP 工具保持静默，不阻断 Host 启动。
- **默认禁止 `drive` 模式** — `defaultMode` 仅允许 `background`、`dry-run` 或 `guide`；进入 `drive` 实操必须由用户在 Freefall 客户端内显式授权。
- **截屏注入依赖 `ctx.attachments`** — 若未挂载 `@deepseek-ai/dsh-attachment`，携带 `image_url` 的对话请求将返回 HTTP `503`。
- **原生化（Phase 2）延后收敛** — 将 Freefall 能力沉淀为 `dsh-cua` 原生插件并封装 Linux CUA 将在第一阶段验证后推进。

<a id="dev-note"></a>
### 开发说明

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
