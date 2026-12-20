---
description: "统一 Agent 总控台侧边栏面板与输入区引擎切换器：管理本机编程/办公/自定义 CLI、编排 Worker、共享任务 DAG 与已配对远程电脑。"
kind: "package-reference"
---

# @urjarvis/dsh-agent-console

[English](README.md) | 中文

## 概述

`@urjarvis/dsh-agent-console` 提供统一的 **Agent 总控台** 侧边栏面板（`urjarvis-agent-console`）与输入区 **引擎切换器**（`conversation.input.left`）。它通过 `urjarvisAgentConsole` Typert Remote 命名空间聚合 `@urjarvis/dsh-external-agents`、`@urjarvis/dsh-orchestrator-mcp` 与 `@urjarvis/dsh-remote-workers` 的实时状态，让用户在零登录状态下统一指挥本机编程 Agent、办公 Agent、自定义 CLI 与已配对远程电脑并行干活。

## 目录

- [使用本包](#use-this-package)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

URJARVIS 组合包（`@urjarvis/dsh-jarvis-bundle`）已以 `agent-console` 行启用本插件。

```yaml
plugins:
  $patch:
    - id: agent-console
      name: '@urjarvis/dsh-agent-console'
```

- **动态本机 Agent 展示**：仅显示本机实际探测到的可用 CLI（按编程 Agent / 办公 Agent / 自定义 CLI 分组）及协议、版本与登录就绪状态。
- **自定义 CLI 管理**：支持在总控台前端直接新增或移除 ACP / stream-json / PTY 自定义 CLI Agent。
- **Worker 提问与分级审批**：集中展示待处理的 `ask_coordinator` 提问和权限升级卡片，支持一键允许/拒绝或输入自定义回复。
- **本地 Worker 与共享任务 DAG 看板**：实时查看运行中与历史 Worker、停止异常 Worker、查看任务 `blockedBy` 依赖与 `writeScopes` 写范围并标记任务完成。
- **输入区一键引擎切换**：在对话输入框左侧直接将当前会话一键切换为本机外部 Agent 主控（`external-agent/<id>`）或切回内置/BYOK 模型。

<a id="model-experience"></a>
## 模型体验

### Agent 总控台面板与引擎切换器

#### 模型可见内容

面板与切换器本身不注册任何提示词或工具；引擎切换器只调用 `session.selectModel` 把后续轮次路由到 `external-agent/<id>` 或内置模型，Worker 提问与任务视图通过宿主服务读取与回复。

#### Token 影响

对模型请求零 Token 增量；切换模型会改变后续轮次的提供方路由，但不增加任何提示文本。

#### KV Cache 影响

本包自身无影响；切换模型会改变后续请求的提供方前缀，预期会让原提供方缓存命中一次失效。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **依赖宿主服务。** 对应宿主插件未挂载时，Worker 提问、任务 DAG 条目与已配对远程列表为空。
- **不直接执行智能体。** 面板只查看和操作 external-agents、orchestrator-mcp 与 remote-workers 拥有的状态。

-----

<a id="dev-note"></a>
### 开发备注

`src/index.ts` 通过 `urjarvisAgentConsole` Typert Remote 暴露 `AgentConsoleService`；`src/client/` 渲染侧边栏面板与输入区引擎切换器，`locales.ts` 保存八种界面语言；`tests/` 覆盖服务与客户端。
