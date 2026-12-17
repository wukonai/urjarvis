---
description: "Package map for the URJARVIS (贾维斯) open-source edition: brand, BYOK + dual-region Cloud profile bundle, built-in browser and Office tools, and multi-agent / multi-computer workflows."
kind: "package-group"
---

# jarvis/ — URJARVIS edition

English | [中文](README.zh.md)

## Summary

The `jarvis/` group holds the open-source MIT packages of URJARVIS (贾维斯). They plug into DeepSeek Harness's extension points as `@urjarvis/*` packages: the brand replaces the official identity, BYOK model configuration stays enabled on the Models page alongside optional dual-region URJARVIS Cloud accounts (`wukonai.com` Global OAuth 2.0 + PKCE and `wukonai.cn` Mainland China SMS/phone), and the workflow packages add local browser automation, GenOffice document authoring, isolated Git worktree workers, issue intake, pull request review actions, visual element picking, and cross-computer task dispatch. `@urjarvis/dsh-jarvis-bundle` mounts them and turns off telemetry and forced startup login walls.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`bundle/`](bundle/README.md) | Composition patch that mounts the URJARVIS packages, keeps BYOK enabled alongside dual-region Cloud, and disables telemetry | — |
| [`account/`](account/README.md) | Dual-region URJARVIS Cloud account: Global OAuth 2.0 + PKCE (`wukonai.com`) and Mainland China phone/SMS (`wukonai.cn`) | `ctx.urjarvisAccount` |
| [`llm-urjarvis/`](llm-urjarvis/README.md) | URJARVIS Cloud model route (`/api/urjarvis/model-catalog` and `/v1/messages`), coexisting with BYOK providers | — |
| [`ui-brand-jarvis/`](ui-brand-jarvis/README.md) | Sidebar and home brand, and the product name in every interface text | — |
| [`browser-urjarvis/`](browser-urjarvis/README.md) | DeepSeek Harness's Playwright provider on the installed Edge or Chrome | — |
| [`genoffice/`](genoffice/README.md) | GenOffice's Office tools as a local MCP server | — |
| [`worktree-workers/`](worktree-workers/README.md) | The `delegate_in_worktree` tool: worker agents in their own Git worktrees | — |
| [`review-loop/`](review-loop/README.md) | Pull request card actions: hand failing checks and review threads to the agent, draft commits and pull requests, line notes | `ctx.urjarvisReviewLoop` |
| [`task-intake/`](task-intake/README.md) | Tasks page: start a Session from a GitHub or Linear issue | `ctx.urjarvisTaskIntake` |
| [`design-mode/`](design-mode/README.md) | Pick an element on a previewed web page and quote it in the composer | — |
| [`remote-workers/`](remote-workers/README.md) | Multi-computer dispatch: pair computers and dispatch tasks across macOS, Windows, and Linux | `ctx.urjarvisRemoteWorkers` |
| [`external-agents/`](external-agents/README.md) | Zero-login local external CLI agent discovery, custom CLI registry, and hybrid OAR/ACP/PTY runtime | `ctx.urjarvisExternalAgents` |
| [`orchestrator-mcp/`](orchestrator-mcp/README.md) | Local HTTP MCP orchestrator, CLI bridge, resumable multi-agent workers, and shared task DAG board | `ctx.urjarvisOrchestrator` |
| [`agent-console/`](agent-console/README.md) | Unified Agent Console sidebar panel and composer engine switcher for local/remote multi-agent orchestration | `ctx.urjarvisAgentConsole` |
| [`friday/`](friday/README.md) | Skydive always-on desktop companion (`星期五` / Friday) over embedded Freefall WebSocket engine, three-tier voice router, and native `friday_*` Jarvis tools | `ctx.urjarvisFriday` |
| [`speech-to-text-urjarvis/`](speech-to-text-urjarvis/README.md) | OpenAI-compatible cloud/gateway ASR provider (`qwen3-asr-1.7b`) for `ctx.speechToText` | — |

-----

<a id="related-documentation"></a>
## Related documentation

- [Account subsystem reference](../../docs/subsystems/account.md) — credential lifecycle and Remote surfaces for `account`.
- [Forge subsystem reference](../../docs/subsystems/forge.md) — pull request cards and worktrees that `review-loop` and `worktree-workers` extend.
- [Workspace subsystem reference](../../docs/subsystems/workspace.md) — the workspaces that `task-intake` starts Sessions in.
- [Subagent subsystem reference](../../docs/subsystems/subagent.md) — the background agents that `worktree-workers` and `remote-workers` start.
- [`jarvis/README.md`](../../jarvis/README.md) — overview of the companion Bot, WinBridge, and brand directories.

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

All packages in `packages/jarvis/` are licensed under MIT and composed into the Desktop profile through `apps/desktop/src/jarvis-brand.ts`.

</details>
