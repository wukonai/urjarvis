---
description: "Loopback OpenAI-compatible model and STT proxy plus local MCP server bridge connecting URJARVIS and Freefall."
kind: "package-reference"
---

# @urjarvis/dsh-freefall-bridge

English | [中文](README.zh.md)

## Summary

`@urjarvis/dsh-freefall-bridge` connects URJARVIS to the Freefall desktop companion over a loopback HTTP proxy and stdio MCP registration. It lets agents reuse configured URJARVIS Cloud or BYOK vision models and local speech-to-text providers from Freefall without duplicating API keys. Choose it during Phase 1 alongside native `dsh-cua` when Freefall's floating voice companion, instant commands, or guide overlay are needed. The bridge activates automatically when a `freefall` executable is found, stays dormant otherwise, binds strictly to `127.0.0.1` with a random bearer token, and defaults Freefall to `background` mode (`dry-run` without a desktop client).

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount `@urjarvis/dsh-freefall-bridge` in a Host composition to expose `mcp__freefall__*` tools when a `freefall` binary is present.

### When to choose it

Choose this bridge when integrating the forked Freefall voice-and-screen companion with URJARVIS credentials and local SenseVoice STT. When Freefall is not installed or direct native computer control suffices, `dsh-cua` alone handles OS actions and this plugin remains dormant without failing startup.

### Minimal configuration

```yaml
- name: '@urjarvis/dsh-freefall-bridge'
  config:
    defaultMode: background
    defaultProvider: urjarvis:default
    decider: local
    toolLoading: on-demand
```

All options have safe defaults via `Config` (`127.0.0.1` ephemeral proxy port, per-instance 32-byte hex bearer token, `background` mode, `maxEdge: 1024`, `jpegQuality: 60`, `reasoningEffort: 'off'` / `FREEFALL_REASONING_EFFORT=none`, `cleanupTransientImages: true`, and `allowLocalDrive: false`); `drive` is never permitted as a default bridge configuration. Live fields (`enabled`, `defaultMode`, `sttLanguage`, `maxEdge`, `jpegQuality`, `allowLocalDrive`, `reasoningEffort`) use `.volatile()` and can be persisted through `configure()` without restarting the loopback proxy.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`FreefallBridgeService` starts `FreefallModelProxy` in `[Service.init]` and registers teardown with `this.ctx.effect`. The proxy translates OpenAI `/v1/models`, `/v1/chat/completions` (admitting base64 screenshot `image_url` frames through `ctx.attachments` and deleting proxy-created transient objects once the turn settles), and `/v1/audio/transcriptions` (forwarding WAV uploads to `ctx.speechToText`) into Host service calls. When `resolveFreefallBinary` locates an executable (`freefallBin`, `FREEFALL_BIN`, sibling repo `.venv/bin`, or `PATH`), the service registers `freefall mcp` with `ctx.mcpManager` and adds concise tool guidance under `MCP_SERVERS`.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Cordis service, validated `Config`, prompt section, and `ctx.mcpManager` lifecycle |
| [`src/model-proxy.ts`](src/model-proxy.ts) | Loopback HTTP proxy for models, streaming chat with images, and WAV STT |
| [`src/discovery.ts`](src/discovery.ts) | Executable lookup (`freefallBin`, `FREEFALL_BIN`, sibling repos, `PATH`) |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Jarvis Bundle](../bundle/README.md) — product bundle composition where `@urjarvis/dsh-freefall-bridge` is enabled by default.
- [System Prompt](../../core/system-prompt/README.md) — section ordering (`MCP_SERVERS`) and prompt admission lifecycle.
- [MCP Manager](../../mcp/mcp-manager/README.md) — managed stdio server registration and on-demand tool loading.

-----

<a id="model-experience"></a>
## Model Experience

### System prompt and MCP tools

#### What the model sees

When a `freefall` binary is discovered, the plugin registers the `MCP_SERVERS` guidance block below and registers the stdio MCP server with `ctx.mcpManager` (`mcp__freefall__*` tools: `freefall_observe`, `freefall_run_task`, `freefall_act`, `freefall_decide`, `freefall_point`, `freefall_stop`, `freefall_set_mode`).

##### Freefall bridge guidance (verbatim)

```markdown
Tools named `mcp__freefall__*` connect to the Freefall desktop companion (`freefall_observe`, `freefall_run_task`, `freefall_task_status`, `freefall_tasks`, `freefall_act`, `freefall_decide`, `freefall_stop`, `freefall_set_mode`). Route requests to minimize round-trips and context images: use `freefall_run_task` with `wait_s` (e.g. `5`–`15`) for simple instant commands (scroll, page, open app, tabs, zoom, press, type) and multi-step visual tasks so screenshots stay inside Freefall; use `freefall_observe` to inspect the screen, and `freefall_act` (with `observe: true` when you need visual confirmation) for targeted pixel actions; skip `freefall_point` unless a Dexter pointer lane is configured. Actions default to `dry-run` (`background` with desktop app) through SafetyGate; switch to `drive` via `freefall_set_mode` before real input (calling `freefall_set_mode("drive")` alongside `freefall_observe` in the same turn when live input is enabled avoids an extra round-trip), and call `freefall_stop` (or press Esc twice) to halt.
```

#### Token effect

One short guidance paragraph in the system prompt plus on-demand MCP tool discovery (`toolLoading: 'on-demand'` by default); zero overhead when dormant (`binaryPath` unset).

#### KV Cache effect

The static prompt section sits at fixed `MCP_SERVERS` order and preserves prefix caching across turns once mounted.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These constraints reflect Phase 1 of the Freefall integration.

- **Local binary required for MCP tools** — if `freefall` is not installed or discoverable, the loopback proxy starts cleanly while MCP registration stays dormant without failing the Host.
- **No `drive` default** — `defaultMode` is restricted to `background`, `dry-run`, or `guide`; `drive` input injection requires explicit user consent inside Freefall.
- **Screenshot ingestion requires `ctx.attachments`** — chat completions carrying `image_url` frames return HTTP `503` if `@deepseek-ai/dsh-attachment` is not mounted.
- **Native Phase 2 convergence deferred** — migrating Freefall features natively into `dsh-cua` and wrapping Linux CUA remain future work after Phase 1 UX validation.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
