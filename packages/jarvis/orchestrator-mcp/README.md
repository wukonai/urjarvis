---
description: "Local HTTP MCP orchestrator, CLI bridge, resumable multi-agent worker manager, event-driven wake-up, and shared task DAG board."
kind: "package-reference"
---

# @urjarvis/dsh-orchestrator-mcp

English | [中文](README.zh.md)

## Summary

`@urjarvis/dsh-orchestrator-mcp` turns URJARVIS (贾维斯) into a unified multi-agent control plane for both external CLI coordinators (zero-login) and built-in URJARVIS agents. It serves a token-authenticated loopback HTTP MCP server and CLI bridge for workers, runs resumable workers in isolated Git worktrees or `.urjarvis-workers/<slug>` directories, wakes on events instead of polling, and enforces a shared task DAG board.

## Table of Contents

- [Use this package](#use-this-package)
- [Configuration](#configuration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

- **Loopback HTTP MCP Server (`127.0.0.1`)**: Protected by a per-instance random Bearer token and auto-injected into MCP-capable external agents via `ctx.urjarvisExternalAgents.registerMcpProvider()`.
  - Coordinators receive `list_agents`, `spawn_worker`, `send_to_worker`, `list_workers`, `wait_workers`, `answer_worker_question`, `cancel_worker`, `list_tasks`, `create_task`, and `update_task`.
  - Workers receive `ask_coordinator`, `list_tasks`, and `update_task`.
- **CLI Bridge (`cli.ts`)**: For PTY / non-MCP CLIs, injects `URJARVIS_ORCHESTRATOR_URL`, `URJARVIS_ORCHESTRATOR_TOKEN`, and `URJARVIS_ORCHESTRATOR_CLI` along with concise orchestration instructions.
- **Resumable Workers & Isolation**: Runs each worker in an isolated Git worktree (or a dedicated `.urjarvis-workers/<slug>` subdirectory outside Git repos), persists `nativeSessionId`, and supports multi-turn follow-ups via `send_to_worker`.
- **Event-Driven Wake-Up & Escalations**: `wait_workers` suspends on internal event notifications (never busy polling) and wakes immediately when a worker finishes, fails, calls `ask_coordinator`, or escalates a high-risk permission request.
- **Shared Task DAG Board**: Tracks `blockedBy` dependencies and `writeScopes`, enforcing dependency readiness before tasks move to `in_progress` or `completed`.

<a id="configuration"></a>
## Configuration

| Option | Default | Description |
|:--|:--|:--|
| `autoInjectMcp` | `true` | Automatically attach the local MCP server and CLI env to external agent runs. |
| `defaultWaitTimeoutMs` | `300000` | Default timeout (ms) for `wait_workers`. |
| `branchPrefix` | `jarvis-worker-` | Git branch prefix for isolated worker worktrees. |
| `registerBuiltinTools` | `true` | Also expose coordinator tools on `ctx.tools` for built-in URJARVIS agents. |

## Model Experience

### Coordinator Tools and Worker Provider

#### What the model sees

Coordinators reach `list_agents`, `spawn_worker`, `send_to_worker`, `list_workers`, `wait_workers`, `answer_worker_question`, `cancel_worker`, `list_tasks`, `create_task`, and `update_task` through the injected MCP server or the built-in `ctx.tools` registration; workers reach `ask_coordinator`, `list_tasks`, and `update_task`. The CLI bridge adds the orchestration instructions and three environment variables for PTY CLIs.

#### Token effect

The ten coordinator tool schemas (and the three worker tools) enter the request context only for agents that connect to the orchestrator; worker follow-ups and `wait_workers` results add their returned JSON to the conversation.

#### KV Cache effect

Tool definitions stay stable while the MCP server is mounted, so prefixes stay cacheable for the coordinator; task results and worker answers append once and do not rewrite earlier history.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Requires external-agents.** MCP injection depends on `ctx.urjarvisExternalAgents.registerMcpProvider()`; without it, agents must connect manually.
- **Workers run where the host allows.** Git worktree isolation requires a Git repository; otherwise workers fall back to `.urjarvis-workers/<slug>` directories.
- **No background persistence of live workers.** Worker sessions and native IDs are persisted, but running workers depend on the host process.

-----

<a id="dev-note"></a>
### Dev Note

`src/index.ts` owns `OrchestratorMcpService`; `src/mcp-server.ts` builds the shared tool table and HTTP server, `src/cli.ts` and `src/cli-bridge.ts` handle the CLI bridge, `src/worker-manager.ts` manages workers and tasks, and `src/tools.ts` registers the built-in tool parity. `tests/` covers the server, workers, and tools.
