---
description: "The delegate_in_worktree tool: starts a worker agent in its own Git worktree and branch, so workers running at the same time never edit the same files."
kind: "package-reference"
---

# @urjarvis/dsh-worktree-workers

English | [中文](README.zh.md)

## Summary

This plugin adds the `delegate_in_worktree` tool. The tool starts a worker agent, a background subagent on the delegating agent's model, and gives the worker its own Git worktree on a new branch before the worker's first model request. Workers that run at the same time therefore never edit the same checkout. Each worker commits on its branch, and the delegating agent reviews and merges the branch with Git. The URJARVIS bundle loads it (`packages/jarvis/bundle/cordis.patch.yml`, row `worktree-workers`).

## Table of Contents

- [Use this package](#use-this-package)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The plugin injects `tools`, `subagents` and `worktrees`. The `worktrees` service is `@deepseek-ai/dsh-experimental-worktree` from the forge bundle; when the forge bundle is off, the plugin does not load and the tool is not offered.

| Config | Default | Meaning |
|:--|:--|:--|
| `provider` | `spawn` | Subagent provider that runs each worker. It must run local children, because the worktree is entered at the child's first step. |
| `toolName` | `delegate_in_worktree` | Model-facing tool name. |
| `branchPrefix` | `worker-` | Prefix of a generated branch name: `worker-` followed by the first eight characters of the worker's Session id, a hyphen, and four random hex digits. |
| `setupCommand` | `""` | Optional shell command executed inside each newly created worktree before the worker's first step (e.g., installing dependencies or running repo bootstrap). |
| `setupTimeoutMs` | `120000` | Timeout in milliseconds for `setupCommand`. |

In addition to `delegate_in_worktree`, the plugin registers three lifecycle tools:

- **`list_worktree_workers`**: Lists active Git worktrees in the repository with branch, path, HEAD commit, and dirty status.
- **`merge_worktree_worker`**: Safely merges a finished worker branch into current HEAD (supports `squash` and custom commit `message`). Automatically aborts and reports conflicting files if a merge conflict occurs.
- **`cleanup_worktree_worker`**: Removes a worker worktree checkout, prunes stale Git worktree metadata, and optionally deletes the merged branch.

A call runs in this order:

1. The tool reserves the worker's Session id and branch name (`name`, or a generated one) and starts the worker with the delegating agent's model and the user's delegation depth setting.
2. At the worker's first step, the plugin creates the worktree from the delegating agent's HEAD in `<repository>/.agents/worktrees/<branch>` and moves the worker into it, so the worker's first request already names the worktree.
3. The call returns `{ name, branch, path }` once the worktree exists. When creation fails, the call fails with the worktree error, for example a folder outside a Git repository or an existing branch, and the worker's turn ends before any model request, so it never works in the delegating agent's checkout.
4. The delegating agent receives the usual background-subagent notice when the worker finishes.

A worker that ends before its first step fails the call with `WorkerEndedError` (`WORKER_ENDED_BEFORE_WORKTREE`). Stopping the call stops only the wait: the worker keeps running and still gets its worktree.

-----

<a id="model-experience"></a>
## Model Experience

### `delegate_in_worktree` tool

#### What the model sees

The tool takes `description` (required, a few words shown with the worker), `prompt` (required, the complete task) and `name` (optional, the worker, branch and worktree directory name). Its result is the JSON text `{"name":"<worker>","branch":"<branch>","path":"<worktree>"}`, or a tool error naming the failure.

##### Tool description

```markdown
Start a worker agent on a task in its own Git worktree, so workers running at the same time never edit the same files. This session must work inside a Git repository with at least one commit. The worktree gets a new branch from this session's current HEAD; uncommitted changes here are not included. The call returns once the worktree exists, with the worker's name, branch, and worktree path, and you are notified when the worker finishes. The worker commits its changes on that branch: review them with git (for example `git log HEAD..<branch>` and `git diff HEAD...<branch>`) and merge them with `git merge <branch>`.
```

#### Token effect

The tool definition adds a fixed schema to every request of an agent that can use it. Each call adds its arguments and a short JSON result, and each finished worker adds one background-subagent notice with the worker's closing message.

#### KV Cache effect

The definition is stable while the plugin stays loaded. Loading or unloading the plugin changes the tool list and may invalidate prefix reuse. Results and notices append to the conversation.

### Worker's first message

#### What the model sees

The worker receives the worktree instructions, a blank line, and the delegating agent's `prompt`, with `<branch>` replaced by the worker's branch. Its first request also carries the working-directory notice of the worktree it was moved into.

##### Worktree instructions

```markdown
You work in your own Git worktree on branch <branch>, created from the delegating agent's HEAD; its uncommitted changes are not here.
Commit your changes on <branch> before you finish, and do not push, merge, or switch branches. End with a short summary of what you changed.
```

#### Token effect

The instructions add two fixed sentences to each worker's first message.

#### KV Cache effect

The worker's conversation is independent of the delegating agent's and starts its own prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Restart before the first step.** The plugin keeps started workers that have not taken their first step in memory. A worker resumed after a restart in that interval runs in the delegating agent's folder without a worktree.
- **Generic tool card.** The client shows the call as a generic tool card with its raw arguments.
- **Local workers only.** Workers run on this computer; use `@urjarvis/dsh-remote-workers` (`dispatch_to_computer`) to run workers on paired remote computers.

-----

<a id="dev-note"></a>
### Dev Note

`tests/worktree-workers.spec.ts` boots the plugin through the Loader with the session store, JSONL persistence, the spawn provider, the worktree service and a scripted model, and checks the worktree, the branch, the requests the model receives, and each failure path in a temporary Git repository. JSONL persistence locks its files through the host native addon, so a clean checkout runs `pnpm run build:native-system` before this spec.
