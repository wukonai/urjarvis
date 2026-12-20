---
description: "本地外部智能体探测、自定义 CLI 注册表、OAR/ACP/PTY 混合执行运行时与零登录主会话路由。"
kind: "package-reference"
---

# @urjarvis/dsh-external-agents

[English](README.md) | 中文

## 概述

`@urjarvis/dsh-external-agents` 让贾维斯（URJARVIS）能够在**不登录云端、不填写 API Key** 的情况下，自动发现并直接驱动本机已安装的外部 CLI 智能体。它扫描 `PATH` 与常见桌面应用包，支持主流编程智能体（`claude`、`codex`、`gemini`、`opencode`、`kimi`、`grok`、`pi`、`antigravity`）、办公智能体（`workbuddy`、`qianwen-work`、`doubao-work`）以及用户自定义 CLI，通过 OAR、ACP、`stream-json` 或 `pty` 驱动，并注册 `external-agent` LLM 路由与子智能体提供方，使本机智能体可作为主控大脑。

## 目录

- [使用本包](#use-this-package)
- [服务接口](#service-api)
- [配置项](#configuration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

核心能力包括：

- **本机自动探测**：仅动态展示本机探测到的可用智能体。
- **多协议混合驱动**：优先使用结构化协议（OAR、`@agentclientprotocol/sdk` ACP、`stream-json`），并对任意自研或普通 CLI 提供 `pty` 回退执行。
- **零登录主会话路由**：在 `ctx.llm` 注册 `external-agent` 路由，自动复用原生会话恢复（`resume`）；绝不覆盖用户已配置的 BYOK 或已登录云端模型。
- **编排注入接缝**：提供 `registerMcpProvider()`，供 `@urjarvis/dsh-orchestrator-mcp` 自动为主控与子智能体注入本地 HTTP MCP 服务及 CLI 桥接环境变量。

<a id="service-api"></a>
## 服务接口

插件提供 `ctx.urjarvisExternalAgents`（`ExternalAgentsService`）：

- `listAgents({ force? })` / `refreshAgents()` / `getAgent(id)`
- `listCustomAgents()` / `upsertCustomAgent(config)` / `removeCustomAgent(id)`
- `listSessions()` / `getSession(id)` / `saveSession(mapping)` / `deleteSession(id)`
- `registerMcpProvider(provider)`
- `run(request)`

<a id="configuration"></a>
## 配置项

| 配置项 | 默认值 | 说明 |
|:--|:--|:--|
| `providerRoute` | `external-agent` | 注册到 `ctx.llm` 的路由标识。 |
| `subagentProvider` | `external-agent` | 注册到 `ctx.subagents` 的后端名称。 |
| `probeCacheMs` | `30000` | 本机安装探测缓存时长（毫秒）。 |
| `probeTimeoutMs` | `8000` | 单次探测超时时间（毫秒）。 |
| `defaultTimeoutMs` | *(未设置)* | 可选默认单轮超时时间。 |
| `checkAuthStatus` | `true` | 探测时查询本地登录就绪状态。 |
| `customAgents` | `[]` | 静态自定义 CLI 配置（与本地持久化列表合并）。 |

<a id="model-experience"></a>
## 模型体验

### 外部智能体路由与子智能体提供方

#### 模型可见内容

用户选择本机 CLI 智能体作为主控时，`external-agent` LLM 路由把提示词转发给该原生 CLI 并返回其回答；`external-agent` 子智能体提供方把同一批 CLI 暴露给子智能体委派。本包自身不注册任何提示文本或工具 Schema；工具列表与系统提示来自所选 CLI 与组合的编排 MCP。

#### Token 影响

本包自身零 Token 增量；每轮按所选本机 CLI 自身的模型用量计费，发送给它的主对话历史仅为已组装请求内的部分。

#### KV Cache 影响

对外层 Session 无影响；普通 Session 历史保持不变，路由只改变由哪个提供方服务下一次请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **仅在已安装时可用。** 只有本机存在匹配可执行文件或桌面应用包时，智能体才会被展示为可用。
- **协议支持因 CLI 而异。** ACP、OAR 与 `stream-json` 需要目标 CLI 支持对应协议；其他 CLI 回退到 `pty`。
- **不内置任何凭据。** 用户需自行配置本机 CLI 登录或 API Key；本包不会向第三方 CLI 提供 URJARVIS 云端鉴权。

-----

<a id="dev-note"></a>
### 开发备注

`src/index.ts` 负责 `ExternalAgentsService`；`src/discovery.ts` 探测已安装智能体，`src/drivers/` 存放 ACP/OAR/PTY 驱动，`src/environment.ts` 构造子进程环境变量覆盖，`src/store.ts` 持久化自定义智能体与会话映射；`tests/` 覆盖探测、驱动与服务。
