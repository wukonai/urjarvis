---
description: "贾维斯（URJARVIS）开源版包映射：品牌、BYOK 与双区云端组合包、内置浏览器与 Office 工具，以及多智能体与跨电脑派活工作流。"
kind: "package-group"
---

# jarvis/ — URJARVIS edition

[English](README.md) | 中文

## 概述

`jarvis/` 组包含贾维斯（URJARVIS）开源版的 MIT 许可包。它们作为 `@urjarvis/*` 插件接入 DeepSeek Harness 的扩展点：品牌插件替换默认标识，模型设置页保留开箱即用的 BYOK 自定义密钥与服务商配置，同时提供可选的双区贾维斯云端账号（`wukonai.com` 国际区 OAuth 2.0 + PKCE 与 `wukonai.cn` 中国大陆短信手机号登录），工作流插件提供本机浏览器自动化、GenOffice 文档生成、Git worktree 并行子智能体、议题开工、PR 审查修复闭环、设计模式元素拾取与跨电脑派活。`@urjarvis/dsh-jarvis-bundle` 统一挂载这些包，并关闭遥测与启动强制登录墙。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 角色 | ctx 键 |
|---|---|---|
| [`bundle/`](bundle/README.zh.md) | 组合补丁：挂载贾维斯各个包、保持 BYOK 与双区云端共存并关闭遥测 | — |
| [`account/`](account/README.zh.md) | 双区贾维斯云端账号：国际区 OAuth 2.0 + PKCE（`wukonai.com`）与中国大陆手机号短信登录（`wukonai.cn`） | `ctx.urjarvisAccount` |
| [`llm-urjarvis/`](llm-urjarvis/README.zh.md) | 贾维斯云端模型路由（`/api/urjarvis/model-catalog` 与 `/v1/messages`），与 BYOK 提供方共存 | — |
| [`ui-brand-jarvis/`](ui-brand-jarvis/README.zh.md) | 侧边栏与首页品牌，以及所有界面文本中的产品名称 | — |
| [`browser-urjarvis/`](browser-urjarvis/README.zh.md) | 基于已安装的 Edge 或 Chrome 的 DeepSeek Harness Playwright 提供方 | — |
| [`genoffice/`](genoffice/README.zh.md) | 以本地 MCP 服务器提供 GenOffice 的 Office 工具 | — |
| [`worktree-workers/`](worktree-workers/README.zh.md) | `delegate_in_worktree` 工具：在各自 Git worktree 中运行的 worker agent | — |
| [`review-loop/`](review-loop/README.zh.md) | 拉取请求卡片操作：把失败的检查和评审讨论交给 Agent、起草提交与拉取请求、行批注 | `ctx.urjarvisReviewLoop` |
| [`task-intake/`](task-intake/README.zh.md) | 任务页面：从 GitHub 或 Linear issue 启动 Session | `ctx.urjarvisTaskIntake` |
| [`design-mode/`](design-mode/README.zh.md) | 在预览的网页上选取元素，并在输入框中引用它 | — |
| [`remote-workers/`](remote-workers/README.zh.md) | 多电脑派活：配对多台电脑并在 macOS、Windows 与 Linux 之间派发任务 | `ctx.urjarvisRemoteWorkers` |
| [`external-agents/`](external-agents/README.zh.md) | 零登录本机外部 CLI 智能体自动探测、自定义 CLI 注册表与 OAR/ACP/PTY 混合执行运行时 | `ctx.urjarvisExternalAgents` |
| [`orchestrator-mcp/`](orchestrator-mcp/README.zh.md) | 本机 HTTP MCP 多智能体编排服务、CLI 桥接、可恢复 Worker 管理与共享任务 DAG 看板 | `ctx.urjarvisOrchestrator` |
| [`agent-console/`](agent-console/README.zh.md) | 统一侧边栏「Agent 总控台」面板与输入区引擎切换器，集中管理本机/远程多智能体协作 | `ctx.urjarvisAgentConsole` |
| [`friday/`](friday/README.zh.md) | 「星期五」Skydive 桌面随行伴侣：内嵌 Freefall WebSocket 引擎、三层语音路由、高危确认弹窗与主对话原生 `friday_*` 控屏工具 | `ctx.urjarvisFriday` |
| [`speech-to-text-urjarvis/`](speech-to-text-urjarvis/README.zh.md) | 接入 `ctx.speechToText` 的 OpenAI 兼容云端/网关语音识别提供方（`qwen3-asr-1.7b`） | — |

-----

<a id="related-documentation"></a>
## 相关文档

- [Account 子系统参考](../../docs/subsystems/account.zh.md)——`account` 的凭据生命周期与 Remote 接口。
- [Forge 子系统参考](../../docs/subsystems/forge.zh.md)——`review-loop` 和 `worktree-workers` 所扩展的拉取请求卡片与 worktree。
- [Workspace 子系统参考](../../docs/subsystems/workspace.zh.md)——`task-intake` 在其中启动 Session 的工作区。
- [Subagent 子系统参考](../../docs/subsystems/subagent.zh.md)——`worktree-workers` 和 `remote-workers` 启动的后台 agent。
- [`jarvis/README.md`](../../jarvis/README.md)——配套 Bot、WinBridge 与品牌素材目录说明。

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

`packages/jarvis/` 下的所有包均采用 MIT 许可证，并通过 `apps/desktop/src/jarvis-brand.ts` 组合进桌面端 profile。

</details>
