---
description: "Local external agent discovery, custom CLI registry, hybrid OAR/ACP/PTY execution runtime, and zero-login main-session LLM routing."
kind: "package-reference"
---

# @urjarvis/dsh-external-agents

English | [中文](README.zh.md)

## Summary

`@urjarvis/dsh-external-agents` lets URJARVIS (贾维斯) discover and run external CLI agents already installed on the user's computer, without requiring URJARVIS Cloud sign-in or an API key. It probes `PATH` and desktop app bundles for coding agents (`claude`, `codex`, `gemini`, `opencode`, `kimi`, `grok`, `pi`, `antigravity`), office agents (`workbuddy`, `qianwen-work`, `doubao-work`), and custom CLIs, drives them over OAR, ACP, `stream-json`, or `pty`, and registers the `external-agent` LLM route plus subagent provider so a local agent can act as the main coordinator.

## Table of Contents

- [Use this package](#use-this-package)
- [Service API](#service-api)
- [Configuration](#configuration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

It combines:

- **Local Discovery**: Only locally detected agents are advertised as available.
- **Hybrid Protocol Drivers**: Drives agents over OAR (`@botiverse/oar`), ACP (`@agentclientprotocol/sdk`), `stream-json`, or `pty` fallback via `ctx.subprocess`.
- **Zero-Login Main-Session Routing**: Preserves native session resume across turns without overwriting user-configured BYOK or signed-in Cloud models.
- **Orchestrator Injection Seam**: Exposes `registerMcpProvider()` so `@urjarvis/dsh-orchestrator-mcp` can attach local HTTP MCP servers and CLI bridge environment variables to coordinator and worker runs.

<a id="service-api"></a>
## Service API

The plugin provides `ctx.urjarvisExternalAgents` (`ExternalAgentsService`):

- `listAgents({ force? })` / `refreshAgents()` / `getAgent(id)`
- `listCustomAgents()` / `upsertCustomAgent(config)` / `removeCustomAgent(id)`
- `listSessions()` / `getSession(id)` / `saveSession(mapping)` / `deleteSession(id)`
- `registerMcpProvider(provider)`
- `run(request)`

<a id="configuration"></a>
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

## Model Experience

### External Agent Route and Subagent Provider

#### What the model sees

When a user selects a local CLI agent as the coordinator, the `external-agent` LLM route forwards prompts to that native CLI and returns its answer; the `external-agent` subagent provider exposes the same CLIs to subagent delegation. The package registers no prompt text or tool schema of its own; tool lists and system prompts come from the chosen CLI and the composed orchestrator MCP.

#### Token effect

Zero tokens are added by the package itself; each turn is billed as the chosen local CLI's own model usage, and the main conversation history sent to it is limited to the assembled request.

#### KV Cache effect

None on the outer Session; ordinary Session history stays intact while the route changes which provider serves the next request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Only installed CLIs work.** Agents are advertised as available only when a matching executable or desktop bundle exists on the local machine.
- **Protocol support varies.** ACP, OAR, and `stream-json` require the target CLI to speak that protocol; other CLIs fall back to `pty`.
- **No credentials are bundled.** Users must configure their own local CLI login or API key; the package never supplies URJARVIS Cloud auth to third-party CLIs.

-----

<a id="dev-note"></a>
### Dev Note

`src/index.ts` owns `ExternalAgentsService`; `src/discovery.ts` probes installed agents, `src/drivers/` holds the ACP/OAR/PTY drivers, `src/environment.ts` builds subprocess env overlays, and `src/store.ts` persists custom agents and session mappings. `tests/` covers discovery, drivers, and the service.
