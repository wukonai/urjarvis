---
description: "本地外部智能体探测、自定义 CLI 注册表、OAR/ACP/PTY 混合执行运行时与零登录主会话路由。"
kind: "package-reference"
---

# @urjarvis/dsh-external-agents

[English](README.md) | 中文

## 简介

`@urjarvis/dsh-external-agents` 让贾维斯（URJARVIS）能够在**不登录云端、不填写 API Key** 的情况下，自动发现并直接驱动本机已安装的外部 CLI 智能体。

核心能力包括：

- **本机自动探测**：扫描 `PATH` 与常见桌面应用包，支持主流编程智能体（`claude`、`codex`、`gemini`、`opencode`、`kimi`、`grok`、`pi`、`antigravity`）、办公智能体（`workbuddy` / 腾讯、`qianwen-work` / 阿里千问办公、`doubao-work` / 字节豆包办公）以及用户自定义 CLI；仅动态展示本机探测到的可用智能体。
- **多协议混合驱动**：优先使用结构化协议（OAR、`@agentclientprotocol/sdk` ACP、`stream-json`），并对任意自研或普通 CLI 提供 `pty` 回退执行。
- **零登录主会话路由**：在 `ctx.llm` 注册 `external-agent` 路由，支持直接在对话输入区选择本机外部智能体作为主控大脑，并通过轻量级映射自动复用原生会话恢复（`resume`）；绝不覆盖用户已配置的 BYOK 或已登录云端模型。
- **编排注入接缝**：提供 `registerMcpProvider()`，供 `@urjarvis/dsh-orchestrator-mcp` 自动为主控与子智能体注入本地 HTTP MCP 服务及 CLI 桥接环境变量。

## 服务接口

插件提供 `ctx.urjarvisExternalAgents`（`ExternalAgentsService`）：

- `listAgents({ force? })` / `refreshAgents()` / `getAgent(id)`
- `listCustomAgents()` / `upsertCustomAgent(config)` / `removeCustomAgent(id)`
- `listSessions()` / `getSession(id)` / `saveSession(mapping)` / `deleteSession(id)`
- `registerMcpProvider(provider)`
- `run(request)`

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
