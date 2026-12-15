---
description: "Local external agent discovery, custom CLI registry, hybrid OAR/ACP/PTY execution runtime, and zero-login main-session LLM routing."
kind: "package-reference"
---

# @urjarvis/dsh-external-agents

English | [中文](README.zh.md)

## Summary

`@urjarvis/dsh-external-agents` lets URJARVIS (贾维斯) discover and run external CLI agents already installed on the user's computer — without requiring URJARVIS Cloud sign-in or any API key.

It combines:

- **Local Discovery**: Probes `PATH` and desktop app bundles for coding agents (`claude`, `codex`, `gemini`, `opencode`, `kimi`, `grok`, `pi`, `antigravity`), office agents (`workbuddy`, `qianwen-work`, `doubao-work`), and user-registered custom CLIs. Only locally detected agents are advertised as available.
- **Hybrid Protocol Drivers**: Drives agents over OAR (`@botiverse/oar`), ACP (`@agentclientprotocol/sdk`), `stream-json`, or `pty` fallback via `ctx.subprocess`.
- **Zero-Login Main-Session Routing**: Registers the `external-agent` LLM route so users can pick any ready local external agent as the coordinator in the main chat, preserving native session resume across turns without overwriting user-configured BYOK or signed-in Cloud models.
- **Orchestrator Injection Seam**: Exposes `registerMcpProvider()` so `@urjarvis/dsh-orchestrator-mcp` can attach local HTTP MCP servers and CLI bridge environment variables to coordinator and worker runs.

## Service API

The plugin provides `ctx.urjarvisExternalAgents` (`ExternalAgentsService`):

- `listAgents({ force? })` / `refreshAgents()` / `getAgent(id)`
- `listCustomAgents()` / `upsertCustomAgent(config)` / `removeCustomAgent(id)`
- `listSessions()` / `getSession(id)` / `saveSession(mapping)` / `deleteSession(id)`
- `registerMcpProvider(provider)`
- `run(request)`

## Configuration

| Option | Default | Description |
|:--|:--|:--|
| `providerRoute` | `external-agent` | Route id registered on `ctx.llm`. |
| `subagentProvider` | `external-agent` | Backend name registered on `ctx.subagents`. |
| `probeCacheMs` | `30000` | Cache lifetime for local installation probes. |
| `probeTimeoutMs` | `8000` | Per-probe timeout in milliseconds. |
| `defaultTimeoutMs` | *(unset)* | Optional default per-turn timeout. |
| `checkAuthStatus` | `true` | Query local native auth status during discovery. |
| `customAgents` | `[]` | Static custom CLI agent entries layered before stored entries. |
