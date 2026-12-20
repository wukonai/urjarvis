---
description: "本机 HTTP MCP 多智能体编排服务、CLI 桥接、可恢复 Worker 管理、事件驱动异步唤醒与共享任务 DAG 看板。"
kind: "package-reference"
---

# @urjarvis/dsh-orchestrator-mcp

[English](README.md) | 中文

## 概述

`@urjarvis/dsh-orchestrator-mcp` 为贾维斯（URJARVIS）提供统一的多智能体编排中枢，同时支持零登录外部 CLI 主控与内置贾维斯智能体双轨调用。它提供带令牌鉴权的本机回环 HTTP MCP 服务与 CLI 桥接，在隔离 worktree 或 `.urjarvis-workers/<slug>` 目录中运行可恢复 Worker，通过事件通知而非轮询唤醒，并维护共享任务 DAG 看板。

## 目录

- [使用本包](#use-this-package)
- [配置项](#configuration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

- **本机回环 HTTP MCP 服务（`127.0.0.1`）**：使用每次启动随机生成的 Bearer Token 鉴权，并通过 `ctx.urjarvisExternalAgents.registerMcpProvider()` 自动注入支持 MCP 的外部智能体。
  - 主控角色（Coordinator）获得 `list_agents`、`spawn_worker`、`send_to_worker`、`list_workers`、`wait_workers`、`answer_worker_question`、`cancel_worker`、`list_tasks`、`create_task`、`update_task`。
  - 子智能体角色（Worker）获得 `ask_coordinator`、`list_tasks`、`update_task`。
- **CLI 桥接（`cli.ts`）**：针对 PTY 或不支持 MCP 的 CLI，自动注入 `URJARVIS_ORCHESTRATOR_URL`、`URJARVIS_ORCHESTRATOR_TOKEN`、`URJARVIS_ORCHESTRATOR_CLI` 环境变量及精简编排指引。
- **可恢复 Worker 与隔离工作区**：在 Git 仓库中自动为每个 Worker 创建独立 worktree 与分支；在非 Git 目录中自动隔离至 `.urjarvis-workers/<slug>` 子目录；持久化 `nativeSessionId` 以支持 `send_to_worker` 多轮续聊。
- **事件驱动异步唤醒与分级审批**：`wait_workers` 完全基于事件通知挂起（严禁轮询），在 Worker 完成、异常、主动调用 `ask_coordinator` 或触发高危权限审批时立即唤醒主控。
- **共享任务 DAG 看板**：支持 `blockedBy` 前置依赖与 `writeScopes` 写入范围，前置任务未完成时自动阻止下游任务开始或结束。

<a id="configuration"></a>
## 配置项

| 配置项 | 默认值 | 说明 |
|:--|:--|:--|
| `autoInjectMcp` | `true` | 自动向外部智能体注入本机 MCP 服务与 CLI 环境变量。 |
| `defaultWaitTimeoutMs` | `300000` | `wait_workers` 默认等待超时（毫秒）。 |
| `branchPrefix` | `jarvis-worker-` | 隔离工作树默认 Git 分支前缀。 |
| `registerBuiltinTools` | `true` | 同时在 `ctx.tools` 注册编排工具，供内置智能体双轨使用。 |

<a id="model-experience"></a>
## 模型体验

### 主控工具与 Worker 提供方

#### 模型可见内容

主控通过注入的 MCP 服务或内置 `ctx.tools` 注册访问 `list_agents`、`spawn_worker`、`send_to_worker`、`list_workers`、`wait_workers`、`answer_worker_question`、`cancel_worker`、`list_tasks`、`create_task` 与 `update_task`；Worker 访问 `ask_coordinator`、`list_tasks` 与 `update_task`。CLI 桥接为 PTY CLI 追加编排指引与三个环境变量。

#### Token 影响

十个主控工具 Schema（以及三个 Worker 工具）只会进入连接到编排器的智能体请求上下文；Worker 续聊与 `wait_workers` 结果会将其返回的 JSON 追加到对话中。

#### KV Cache 影响

MCP 服务挂载期间工具定义保持稳定，主控前缀可被缓存；任务结果与 Worker 回答只追加一次，不会改写更早的历史。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **依赖 external-agents。** MCP 注入依赖 `ctx.urjarvisExternalAgents.registerMcpProvider()`；未挂载时需手动连接。
- **Worker 运行受宿主约束。** Git worktree 隔离需要 Git 仓库，否则回退到 `.urjarvis-workers/<slug>` 目录。
- **运行中的 Worker 无持久化。** Worker 会话与原生 ID 会被持久化，但运行中的 Worker 依赖宿主进程。

-----

<a id="dev-note"></a>
### 开发备注

`src/index.ts` 负责 `OrchestratorMcpService`；`src/mcp-server.ts` 构建共享工具表与 HTTP 服务，`src/cli.ts` 与 `src/cli-bridge.ts` 处理 CLI 桥接，`src/worker-manager.ts` 管理 Worker 与任务，`src/tools.ts` 注册内置工具对齐；`tests/` 覆盖服务、Worker 与工具。
