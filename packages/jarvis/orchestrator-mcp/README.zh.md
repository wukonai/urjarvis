---
description: "本机 HTTP MCP 多智能体编排服务、CLI 桥接、可恢复 Worker 管理、事件驱动异步唤醒与共享任务 DAG 看板。"
kind: "package-reference"
---

# @urjarvis/dsh-orchestrator-mcp

[English](README.md) | 中文

## 简介

`@urjarvis/dsh-orchestrator-mcp` 为贾维斯（URJARVIS）提供统一的多智能体编排中枢，同时支持零登录外部 CLI 主控与内置贾维斯智能体双轨调用：

- **本机回环 HTTP MCP 服务（`127.0.0.1`）**：使用每次启动随机生成的 Bearer Token 鉴权，并通过 `ctx.urjarvisExternalAgents.registerMcpProvider()` 自动注入支持 MCP 的外部智能体。
  - 主控角色（Coordinator）获得 `list_agents`、`spawn_worker`、`send_to_worker`、`list_workers`、`wait_workers`、`answer_worker_question`、`cancel_worker`、`list_tasks`、`create_task`、`update_task`。
  - 子智能体角色（Worker）获得 `ask_coordinator`、`list_tasks`、`update_task`。
- **CLI 桥接（`cli.ts`）**：针对 PTY 或不支持 MCP 的 CLI，自动注入 `URJARVIS_ORCHESTRATOR_URL`、`URJARVIS_ORCHESTRATOR_TOKEN`、`URJARVIS_ORCHESTRATOR_CLI` 环境变量及精简编排指引。
- **可恢复 Worker 与隔离工作区**：在 Git 仓库中自动为每个 Worker 创建独立 worktree 与分支；在非 Git 目录中自动隔离至 `.urjarvis-workers/<slug>` 子目录；持久化 `nativeSessionId` 以支持 `send_to_worker` 多轮续聊。
- **事件驱动异步唤醒与分级审批**：`wait_workers` 完全基于事件通知挂起（严禁轮询），在 Worker 完成、异常、主动调用 `ask_coordinator` 或触发高危权限审批时立即唤醒主控。
- **共享任务 DAG 看板**：支持 `blockedBy` 前置依赖与 `writeScopes` 写入范围，前置任务未完成时自动阻止下游任务开始或结束。

## 配置项

| 配置项 | 默认值 | 说明 |
|:--|:--|:--|
| `autoInjectMcp` | `true` | 自动向外部智能体注入本机 MCP 服务与 CLI 环境变量。 |
| `defaultWaitTimeoutMs` | `300000` | `wait_workers` 默认等待超时（毫秒）。 |
| `branchPrefix` | `jarvis-worker-` | 隔离工作树默认 Git 分支前缀。 |
| `registerBuiltinTools` | `true` | 同时在 `ctx.tools` 注册编排工具，供内置智能体双轨使用。 |
