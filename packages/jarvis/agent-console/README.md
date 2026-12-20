---
description: "Unified Agent Console sidebar panel and composer engine switcher for local coding/office CLIs, custom agents, orchestrated workers, shared task DAGs, and paired remote computers."
kind: "package-reference"
---

# @urjarvis/dsh-agent-console

English | [中文](README.zh.md)

## Summary

`@urjarvis/dsh-agent-console` provides the unified **Agent Console** sidebar panel (`urjarvis-agent-console`) and the composer **Engine Switcher** (`conversation.input.left`). It aggregates live state from `@urjarvis/dsh-external-agents`, `@urjarvis/dsh-orchestrator-mcp`, and `@urjarvis/dsh-remote-workers` through the `urjarvisAgentConsole` Typert Remote namespace so users can orchestrate local coding agents, office agents, custom CLIs, and paired remote computers with zero sign-in.

## Table of Contents

- [Use this package](#use-this-package)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The URJARVIS bundle (`@urjarvis/dsh-jarvis-bundle`) enables this plugin as row `agent-console`.

```yaml
plugins:
  $patch:
    - id: agent-console
      name: '@urjarvis/dsh-agent-console'
```

- **Dynamic local agent discovery**: Displays only CLIs detected on the current machine (grouped into Coding Agents, Office Agents, and Custom CLIs) along with protocol, version, availability, and auth state.
- **Custom CLI management**: Add or remove custom ACP, stream-json, or PTY CLI agents directly from the UI.
- **Worker questions & tiered approvals**: Surfaces pending `ask_coordinator` questions and permission escalations with quick **Allow** / **Deny** buttons or custom text replies.
- **Local workers & shared Task DAG board**: Inspect active and historical local workers, stop running workers, review task `blockedBy` dependencies and `writeScopes`, and mark tasks completed.
- **Composer engine switcher**: One-click switch between locally detected external agent coordinators (`external-agent/<id>`) and built-in/BYOK models directly from the chat input bar.

## Model Experience

### Agent Console Panel and Engine Switcher

#### What the model sees

The panel and switcher register no prompts or tools of their own; the engine switcher only calls `session.selectModel` to route future turns to `external-agent/<id>` or the built-in model, and worker questions and task views are read and answered through the host services.

#### Token effect

Zero tokens on model requests; switching the model changes the provider route for later turns but adds no prompt text.

#### KV Cache effect

None from the package itself; switching models changes the provider prefix of subsequent requests, which is expected to miss the previous provider cache once.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Host services required.** Worker questions, task DAG entries, and paired remote lists are empty when the corresponding host plugins are not mounted.
- **No direct agent execution.** The panel only inspects and controls state owned by external-agents, orchestrator-mcp, and remote-workers.

-----

<a id="dev-note"></a>
### Dev Note

`src/index.ts` exposes `AgentConsoleService` through the `urjarvisAgentConsole` Typert Remote; `src/client/` renders the sidebar panel and the composer engine switcher, with `locales.ts` holding all eight UI languages. `tests/` covers the service and client.
