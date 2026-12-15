---
description: "Local HTTP MCP orchestrator, CLI bridge, resumable multi-agent worker manager, event-driven wake-up, and shared task DAG board."
kind: "package-reference"
---

# @urjarvis/dsh-orchestrator-mcp

English | [中文](README.zh.md)

## Summary

`@urjarvis/dsh-orchestrator-mcp` turns URJARVIS (贾维斯) into a unified multi-agent control plane for both external CLI coordinators (zero-login) and built-in URJARVIS agents:

- **Loopback HTTP MCP Server (`127.0.0.1`)**: Protected by a per-instance random Bearer token and auto-injected into MCP-capable external agents via `ctx.urjarvisExternalAgents.registerMcpProvider()`.
  - Coordinators receive `list_agents`, `spawn_worker`, `send_to_worker`, `list_workers`, `wait_workers`, `answer_worker_question`, `cancel_worker`, `list_tasks`, `create_task`, and `update_task`.
  - Workers receive `ask_coordinator`, `list_tasks`, and `update_task`.
- **CLI Bridge (`cli.ts`)**: For PTY / non-MCP CLIs, injects `URJARVIS_ORCHESTRATOR_URL`, `URJARVIS_ORCHESTRATOR_TOKEN`, and `URJARVIS_ORCHESTRATOR_CLI` along with concise orchestration instructions.
- **Resumable Workers & Isolation**: Runs each worker in an isolated Git worktree (or a dedicated `.urjarvis-workers/<slug>` subdirectory outside Git repos), persists `nativeSessionId`, and supports multi-turn follow-ups via `send_to_worker`.
- **Event-Driven Wake-Up & Escalations**: `wait_workers` suspends on internal event notifications (never busy polling) and wakes immediately when a worker finishes, fails, calls `ask_coordinator`, or escalates a high-risk permission request.
- **Shared Task DAG Board**: Tracks `blockedBy` dependencies and `writeScopes`, enforcing dependency readiness before tasks move to `in_progress` or `completed`.

## Configuration

| Option | Default | Description |
|:--|:--|:--|
| `autoInjectMcp` | `true` | Automatically attach the local MCP server and CLI env to external agent runs. |
| `defaultWaitTimeoutMs` | `300000` | Default timeout (ms) for `wait_workers`. |
| `branchPrefix` | `jarvis-worker-` | Git branch prefix for isolated worker worktrees. |
| `registerBuiltinTools` | `true` | Also expose coordinator tools on `ctx.tools` for built-in URJARVIS agents. |
