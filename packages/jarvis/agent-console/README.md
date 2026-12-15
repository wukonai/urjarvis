---
description: "Unified Agent Console sidebar panel and composer engine switcher for local coding/office CLIs, custom agents, orchestrated workers, shared task DAGs, and paired remote computers."
kind: "package-reference"
---

# @urjarvis/dsh-agent-console

English | [中文](README.zh.md)

## Summary

`@urjarvis/dsh-agent-console` provides the unified **Agent Console** sidebar panel (`urjarvis-agent-console`) and the composer **Engine Switcher** (`conversation.input.left`). It aggregates live state from `@urjarvis/dsh-external-agents`, `@urjarvis/dsh-orchestrator-mcp`, and `@urjarvis/dsh-remote-workers` through the `urjarvisAgentConsole` Typert Remote namespace so users can orchestrate local coding agents, office agents, custom CLIs, and paired remote computers with zero sign-in.

## Features

- **Dynamic local agent discovery**: Displays only CLIs detected on the current machine (grouped into Coding Agents, Office Agents, and Custom CLIs) along with protocol, version, availability, and auth state.
- **Custom CLI management**: Add or remove custom ACP, stream-json, or PTY CLI agents directly from the UI.
- **Worker questions & tiered approvals**: Surfaces pending `ask_coordinator` questions and permission escalations with quick **Allow** / **Deny** buttons or custom text replies.
- **Local workers & shared Task DAG board**: Inspect active and historical local workers, stop running workers, review task `blockedBy` dependencies and `writeScopes`, and mark tasks completed.
- **Composer engine switcher**: One-click switch between locally detected external agent coordinators (`external-agent/<id>`) and built-in/BYOK models directly from the chat input bar.

## Use this package

The URJARVIS bundle (`@urjarvis/dsh-jarvis-bundle`) enables this plugin as row `agent-console`.

```yaml
plugins:
  $patch:
    - id: agent-console
      name: '@urjarvis/dsh-agent-console'
```
