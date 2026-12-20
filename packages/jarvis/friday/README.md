---
description: "Skydive desktop companion (星期五 / Friday) integrating the embedded Freefall MIT engine over owner-authenticated WebSocket with a three-tier voice router, SafetyGate confirmations, and native Jarvis tools."
kind: "package-reference"
---

# @urjarvis/dsh-friday

English | [中文](README.zh.md)

## Summary

`@urjarvis/dsh-friday` integrates Freefall's MIT Python planning, safety, and OS input engine directly into `engine/` without any MCP bridge, communicating strictly over an owner-authenticated loopback WebSocket (`/v1/session`). It adds the **Friday** (**星期五**) pill beside the sidebar brand mark, morphing Electron's main window into a translucent always-on-top capture-protected floating bar while registering native `friday_*` desktop tools in main Jarvis conversations.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount `@urjarvis/dsh-friday` in `@urjarvis/dsh-jarvis-bundle` or a custom profile alongside `ctx.speechToText`.

```yaml
- id: friday
  name: '@urjarvis/dsh-friday'
  config:
    defaultMode: drive
    defaultListeningMode: natural
```

<a id="understand-the-implementation"></a>
## Understand the implementation

`FridayService` runs a loopback `FridayModelProxy` backed by `ctx.llm`, `ctx.attachments`, and `ctx.speechToText` with automatic cleanup of transient screenshots, spawns `python -u -m freefall.friday_server`, verifies mutual HMAC `owner_proof` over `/v1/session`, defaults to `drive` mode with interactive SafetyGate `confirm.request` prompts and `guide` switching, and routes open-mic speech through Tier-1 instant/stop/wake rules and a lightweight Tier-2 JSON intent router; self-identity questions such as `你是什么模型？` are answered in Tier 1 with a fixed local reply (`我是星期五（Friday），贾维斯的桌面助手`) without a model call.

<a id="model-experience"></a>
## Model Experience

### Native Friday Desktop Tools and Companion Execution

#### What the model sees

In Skydive voice companion mode, confirmed voice or typed tasks run inside the isolated Friday session without loading main conversation history or coding tools. In main Jarvis conversations, native tools `friday_observe`, `friday_run_task`, `friday_act`, and `friday_stop` expose Friday's screen observation and execution while keeping multi-step planning frames inside Freefall rather than accumulating transient screenshots in chat history.

#### Token effect

Skydive companion mode adds zero tokens to outer coding Sessions, executing unambiguous instant commands with 0 LLM tokens and lightweight Tier-2 routing with bounded 256-token `reasoning: 'off'` turns.

#### KV Cache effect

None on outer Session prefixes during Skydive voice usage; main Jarvis sessions pay only compact JSON tool schemas for the four native `friday_*` declarations.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **macOS only.** The embedded Freefall overlay client and native tools target macOS; other desktops rely on the browser-side companion.
- **Local model key required.** Skydive voice turns and Tier-2 routing call the configured model provider and need working provider credentials.
- **Long overlay text is clamped.** Screen text replies are capped at 3,800 characters and control/format characters are stripped before reaching the overlay or the model.
- **Real pointer control needs Private mode.** The pointer model runs only for a remote client capturing one target app; whole-screen capture and local sessions never expose a pointer lane.

-----

<a id="dev-note"></a>
### Dev Note

`src/index.ts` owns `FridayService`, the loopback `FridayModelProxy`, and the native `friday_*` tools; `engine/src/freefall/` holds the Python planning, safety, and input engine with its server at `freefall/friday_server.py`. `tests/` covers the service, router, and UI client, and `engine/tests/` runs the Python engine suite.
