---
description: "Remote workers: cross-computer dispatch over the local network or the user's own overlay network; computers pair from a one-time code that pins the worker's certificate, the dispatch_to_computer tool sends tasks, and a computer runs them, as Sessions in new worktrees on the sending Session's model, only after its user turns accepting on."
kind: "package-reference"
---

# @urjarvis/dsh-remote-workers

English | [中文](README.zh.md)

## Summary

This plugin implements peer-to-peer multi-computer task dispatch (多电脑派活). From the sidebar Multi-computer dispatch page or the Other computers page in Settings, the user turns on accepting tasks on the worker, makes a pairing code there, and pastes it on the sending computer, which pins the worker's certificate. The `dispatch_to_computer` tool then sends the worker tasks; each runs there as a Session in a new worktree of the same repository, on the sending Session's model, and returns as a background agent's notice. No account gateway or relay is involved. The URJARVIS bundle loads it as row `remote-workers`.

## Table of Contents

- [Use this package](#use-this-package)
- [Settings page](#settings-page)
- [Accept tasks](#accept-tasks)
- [Pair from a code](#pair-from-a-code)
- [Unpair](#unpair)
- [Send a task](#send-a-task)
- [Run tasks](#run-tasks)
- [Borrow the sender's model](#borrow-the-senders-model)
- [Protocol v2: Remote Native External Agents & Non-Git Directories](#protocol-v2)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The URJARVIS bundle (`@urjarvis/dsh-jarvis-bundle`) enables the plugin. It needs the credential store (`ctx.credentials`), which keeps its records. To load it without the bundle, add the row to a profile patch:

```yaml
plugins:
  $patch:
    - id: remote-workers
      name: '@urjarvis/dsh-remote-workers'
```

| Config field | Default | Meaning |
| --- | --- | --- |
| `port` | `47615` | TCP port of the listener while the computer accepts tasks; `0` picks a free port at each start, so stored addresses go stale. |
| `host` | `0.0.0.0` | Local address the listener binds. `0.0.0.0` serves every IPv4 network of the computer; `::` also serves IPv6; one address serves only that network. |
| `machineName` | host name | Name the paired computers show. |
| `pairingTtlMs` | `600000` | How long a pairing code stays usable. |
| `requestTimeoutMs` | `30000` | Limit of one request between the computers, and of the TLS handshake while pairing. |
| `maxBodyBytes` | `1048576` | Largest request or reply body between the computers. |
| `toolName` | `dispatch_to_computer` | Model-facing name of the tool that sends a task. |
| `provider` | `remote-computer` | Subagent backend name of tasks on paired computers, and the prefix of a borrowed model's route on the worker, followed by `:` and the sender's ID. |
| `branchPrefix` | `remote-` | Prefix of a generated task branch, followed by the first 8 characters of the task ID. |
| `pollWaitMs` | `20000` | Longest a request for a task's state waits for the task to end; the worker also caps waits at its own value. |
| `unreachableLimitMs` | `600000` | How long a task's computer may stay unreachable, or keep failing, before the task is reported lost. |
| `retryDelayMs` | `1000` | First pause before asking such a computer again; each later pause doubles, up to 30 times this value. |
| `maxModelBytes` | `33554432` | Largest model request or output batch of a borrowed model between the computers. |
| `remoteWorkspaceRoot` | `~/URJARVIS-Remote` | Base directory on the worker where matching peer workspaces are auto-created for non-Git or unmatched tasks. |

The `urjarvisRemoteWorkers` Remote serves the app. `worker`, `setAccepting`, `setPermissionMode`, `createPairingCode`, and `revokeComputer` act on this computer as a worker; `machines`, `pair`, `checkMachine`, `removeMachine`, and `decideApproval` act on the paired computers and relayed approval prompts. Every method that changes pairing, worker permissions, or approval decisions serves the owner of the computer only and fails with `urjarvisRemoteWorkers/owner-only` for any other caller, such as a shared Session's guest. The stream `watch` yields `{ worker, machines, pendingApprovals }` once both are read and again after each change of worker state, paired computers, or pending remote approvals; `machines` is `null` while the stored list cannot be read. The stream ends when the caller stops it or the plugin unloads.

<a id="settings-page"></a>
### Settings page

The browser half adds the Other computers page (其他电脑) to Settings, after Agent presets, in the eight languages of the app. It follows `watch`, so both cards and the pending approvals card update in real time. When a paired worker requests approval while running under default permissions, an approvals card appears at the top with one-click Allow Once / Reject actions (also surfaced in the chat composer dispatch menu, sidebar badge, and Agent Console). The first card is this computer as a worker: the accepting switch, a remote task default permission toggle (`workspace-write` vs unattended `full-access`), the name and addresses other computers see, a button that makes a pairing code with a copy button and the time it stops working, and the computers that may send tasks here, each with Unpair. A code disappears when it expires, when a computer pairs, or when accepting turns off. The second card lists the computers this one may send tasks to, each with Check and Remove, and a form that pairs from a pasted code and an optional address for the user's own overlay network. Each failure shows in place, in the user's language, in the card where it happened.

<a id="accept-tasks"></a>
### Accept tasks

Accepting tasks is off on every computer until its user turns it on with `setAccepting(true)`; no configuration field turns it on. Turning it on the first time generates the worker's identity: a random ID and a self-signed RSA 2048 certificate valid for ten years. The plugin then starts the HTTPS listener and records the choice, so the listener starts again with the app. When the listener cannot start, for example because another program holds the port, the call fails with `urjarvisRemoteWorkers/listen-failed` and the choice is not recorded; after a restart, `worker().failure` names the reason. Turning it off stops the listener and drops unused pairing codes. Paired computers stay paired, and their requests work again when it is back on.

`createPairingCode()` makes a code while accepting is on. A code is the text `urjarvis-pair:` followed by base64url JSON with the worker's ID and name, its `host:port` addresses, its certificate's SHA-256 fingerprint, and a random one-time ticket. The addresses are those of every network interface of the computer that is not internal, so a Tailscale, Headscale, or 蒲公英 address is among them while that network is up. A code works once, until `pairingTtlMs` passes; the worker keeps only the ticket's hash, in memory, so a restart ends every unused code.

<a id="pair-from-a-code"></a>
### Pair from a code

`pair(code, address)` on the sending computer reads the code and tries its addresses in order, or only `address` when the user typed one, such as a MagicDNS name. At each address it first completes a TLS handshake without sending anything and compares the certificate's fingerprint with the code's; another fingerprint means another computer answered there. With a match, it sends the ticket with its own ID and name. The worker answers with a random 256-bit token and keeps only the token's SHA-256 hash; pairing again from the same sender replaces its token. The sender stores the worker's certificate, fingerprint, address, and token. Every later request trusts that certificate alone and checks the fingerprint again, so neither a certificate authority nor a host name is involved.

The failures name the cause: `invalid-code`, `invalid-address`, `certificate-mismatch`, `unreachable` with each address's reason, `code-used` for a used or expired code, and `pair-failed` for any other refusal. `checkMachine(id)` sends an authorized request and answers `reachable` with the worker's name, `refused` when the worker no longer accepts the token, or `unreachable` with the reason, which includes a worker that speaks another protocol version.

<a id="unpair"></a>
### Unpair

`revokeComputer(id)` on the worker deletes the sender's token hash, so its next request is refused. `removeMachine(id)` on the sender forgets the worker and its token, then asks the worker to delete the hash; a worker that does not answer keeps the hash until its user revokes the sender, and the token is gone from the sender either way.

<a id="send-a-task"></a>
### Send a task

The plugin registers `dispatch_to_computer` while at least one computer is paired, and registers it again with each change, because its description names the paired computers. A call names the computer by name, regardless of case, or by ID, and carries a short description and the complete task.

- **Git repository tasks**: When the calling Session works inside a Git checkout with a remote and omits `directory`, the call sends the reduced remote URLs (matching HTTPS and SSH URLs of the same repository). Optional `branch` names the new worktree branch, and `base` names a remote branch to fetch and start from.
- **Direct non-Git / system / Office tasks**: When the calling Session is not in a Git repository with remotes (or specifies `directory`, or no remote repository matches and `base` is omitted), `dispatch_to_computer` sends `workspaceName` (the sender folder name) or `directory` so the paired computer automatically matches or creates and registers a dedicated peer workspace (instead of falling back to an unrelated open project).
- **Native external agent (Protocol v2)**: Passing optional `agent` (or dispatching from a zero-login Session with no model) routes the task through `/v2/tasks/*` onto an external agent installed on the paired computer without borrowing the sender's model.

The task runs as a background child of the calling Session through the `remote-computer` subagent backend. The call returns once the worker has started the task, with the task ID, the child's agent name, the project/workspace, and the branch (empty for direct non-Git tasks). The backend then waits for completion and notifies the parent with the answer, commits/`git diff --stat` (for Git worktree tasks), or SHA-256 artifacts (for v2 tasks). Stopping the child cancels the task on the worker.

A call with `task` set to the ID of an ended task sends `prompt` as a follow-up to the same Session/worktree (or v2 `nativeSessionId`) on the worker, as a new background child. A follow-up of a task that is still running fails until it ends or is stopped.

<a id="run-tasks"></a>
### Run tasks

The worker serves task requests only while accepting is on, and each task only to the computer that started it. For Git repository requests matching an open project's remote, it creates a Session in a new isolated worktree on the task's branch so the user's checkout is untouched. For non-Git direct workspace requests (`remotes: []`, explicit `directory`, or unmatched checkout without `base`), it matches an existing workspace by path or title, creates and registers a peer workspace at `remoteWorkspaceRoot/<workspaceName>` (or at the explicit absolute `directory`), and starts a Session there (falling back to `projects[0]` only when no workspace name or path was supplied). Each Session automatically receives the worker's configured remote `permissionMode` (`workspace-write` + `ask` by default, or `danger-full-access` + `never` in unattended mode), and any `approval/request` under `workspace-write` is pulled back to the coordinator over `/v1/approvals/next` and resolved via `/v1/approvals/decide`.

-----

<a id="borrow-the-senders-model"></a>
### Borrow the sender's model

A task runs on the model of the Session that sent it, with that Session's reasoning effort; the sender's credentials make the model calls, so their cost is charged to the sender's account, and no token leaves the sender. When the tool starts a task or a follow-up, it sends the model's ID, name, context window, default output limit, and reasoning levels. The worker then serves a model route for the sender, named `remote-computer:` and the sender's ID and shown as the sender's name followed by `(paired computer)`, and selects the lent model on that route for the task's Session.

Only the sender opens connections, so the worker queues each model request of that route until the sender collects it. While at least one task runs on a worker, the sender keeps one request to `/v1/model/next` waiting there, up to `pollWaitMs`. For each request it collects, it runs the request on the lent model through its own model service, attributing the worker route's earlier answers to its own route so its adapter can read their replay state, and posts the output to `/v1/model/chunks` in numbered batches, one at a time. A quiet request still gets an empty batch every half `pollWaitMs`, and the sender repeats a batch whose reply it lost; the worker ignores a repeated batch. A worker that answers a batch with `stop`, because its request was stopped or ended, makes the sender stop the request. Stopping the task stops its requests on the sender.

A request fails with code `TRANSPORT` when the sender does not collect it, or goes silent during it, for `pollWaitMs` plus `requestTimeoutMs`, and when the sender is unpaired meanwhile; the worker's model retry policy then applies, and retries happen only on the worker. A failure of the sender's model reaches the worker as that model's failure. The sender refuses a model it did not lend with code `MODEL_UNSUPPORTED`. The routes declare text input only, so the worker's model service turns images into text placeholders before a request leaves the worker. They declare no system prompt or tool updates, so every request carries the complete tool list.

<a id="protocol-v2"></a>
### Protocol v2: Remote Native External Agents & Non-Git Directories

In addition to the v1 borrowed-model Git worktree flow, the worker also exposes Protocol v2 endpoints under `/v2/*` (`src/v2-wire.ts`, `src/v2-tasks.ts`) for zero-login remote orchestration:

- **`POST /v2/agents`**: Lists locally detected external agents (`@urjarvis/dsh-external-agents`) on the worker computer (coding CLIs, office agents, and custom CLIs), so the coordinator can dispatch directly to the worker's native agents without borrowing the sender's model.
- **`POST /v2/tasks/start` & `/v2/tasks/send`**: Starts or resumes a multi-turn task on a remote external agent (`nativeSessionId` preserved across turns). Supports both Git repositories and plain non-Git local directories (`workspace: { kind: 'directory', path }`).
- **`POST /v2/tasks/wait`, `/v2/tasks/cancel`, `/v2/tasks/list`**: Waits for task completion, cancels a running task, or inspects persisted tasks.
- **SHA-256 Artifact Manifest**: On completion, the worker scans declared or newly created output paths and returns an `artifacts` manifest containing relative paths, sizes, and SHA-256 digests.
- **Restart Recovery**: Task snapshots and `nativeSessionId` mappings are persisted in `ctx.credentials` (`v2-tasks`), so tasks survive host restarts and can still be queried or resumed.

<a id="model-experience"></a>
## Model Experience

### Pairing

#### What the model sees

Nothing. Pairing is a settings action of the user on the Other computers page, and the requests between the computers carry no model input.

#### Token effect

Pairing adds no tokens to any model request.

#### KV Cache effect

Pairing changes no request until the paired computers change; then the tool list changes as the next section describes.

### Sending tasks

#### What the model sees

While at least one computer is paired, the tool `dispatch_to_computer` with parameters `computer`, `description`, `prompt`, `task`, `branch`, and `base`. Its description names the paired computers and says that the task runs in the other computer's copy of the repository, in a new Session and worktree, with that computer's tools and approvals, and that the other computer sees nothing of the conversation. The call returns JSON with `computer`, `task`, `agent`, `project`, and `branch`. When the task ends, the parent gets the background agent notice with the task's answer, then the branch, whether it was pushed, its commits, its changed files, and any uncommitted changes left on the worker.

#### Token effect

The tool definition adds about 400 tokens to every request while a computer is paired, and none otherwise. Each ended task adds its notice, which is the worker's answer plus at most about 16,000 characters of Git summary.

#### KV Cache effect

Pairing or unpairing a computer changes the tool list, so the next request of every Session misses the cached prefix from the tool definitions on. Sending a task and its notice append to the history and keep the prefix valid.

### Running tasks

#### What the model sees

The worker's model sees a task as the first user message of a new Session, which starts with `This task comes from` and the sending computer's name, names the branch and the push command, and ends with the task as the sender wrote it. A follow-up arrives as a plain user message in the same Session.

#### Token effect

The task message adds about 80 tokens to the task as written.

#### KV Cache effect

Each task starts its own Session, so it shares no cached prefix with the worker user's Sessions.

### Borrowed model

#### What the model sees

The sender's model receives the worker Session's requests as the worker built them: the worker's system prompt, tools, and history, with images as text placeholders and the complete tool list in every request. The sending Session sees none of them; it sees only the task's notice.

#### Token effect

Borrowing adds no tokens: the request is the worker's, and the sender adds nothing to it. The tokens count on the sender's account, not in any Session of the sender.

#### KV Cache effect

Consecutive requests of one task share their prefix, as the worker's Session grows by appending, so the sender's provider can reuse its cache; they share no prefix with the sending Session. A change of the worker's tool list changes the declarations from that request on, because the routes send the complete list.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Lent only while a task runs.** The sender collects model requests only while one of its tasks runs on the worker, so a user who continues a task's Session on the worker afterwards gets a `TRANSPORT` failure and must pick another model there.
- **Text only.** A borrowed model sees images as text placeholders, because the sender cannot read the worker's attachments.
- **Usage the sender does not show.** The sender's account pays for a task's model calls, but no Session of the sender counts their tokens.
- **One model per model ID.** A sender lends one route per model ID to a worker; two of its Sessions that use the same model ID through different providers lend the provider of the later task.
- **Tasks live in memory.** A restart of either app ends the sender's view of its running tasks; the worker's Sessions and branches stay, and the sender reports the task lost.
- **Changes travel by Git.** The sender gets the branch, not the files: the worker pushes to its remote, and a worker that cannot push leaves the branch only on that computer.
- **Codes carry addresses, not routes.** A worker behind NAT on another network is reachable only through an overlay network the user sets up; the plugin has no relay.
- **One listener address family.** The default bind serves IPv4 only; bind `::` for IPv6 overlay addresses.
- **Unanswered unpairing.** A sender that removes a worker while the worker is off cannot reach it, so the worker keeps the token hash until its user revokes the sender.

-----

<a id="dev-note"></a>
### Dev Note

The worker side is `src/worker.ts`, the sending side `src/sender.ts`; both keep their record in the credential store under scope `urjarvis-remote-workers` (`src/store.ts`) and serialize their writes (`src/serial.ts`). `src/wire.ts` is the request and reply format: POST with a JSON body, `{ result }` on success and `{ error: { code, message } }` with a 4xx or 500 status otherwise, bounded by `maxBodyBytes` both ways, or by `maxModelBytes` for the model requests. The worker authorizes a request before it reads the body, and stops the work of a request whose sender closed it. Requests are `/v1/pair` with the ticket, `/v1/hello`, `/v1/unpair`, the task requests `/v1/tasks/start`, `/v1/tasks/send`, `/v1/tasks/wait`, and `/v1/tasks/cancel`, whose bodies are in `src/task-wire.ts`, and the model requests `/v1/model/next` and `/v1/model/chunks`, whose bodies are in `src/model-wire.ts`; `PROTOCOL_VERSION` is 1. `src/tls.ts` generates the identity with `selfsigned` and pins it: `probeCertificate` reads the certificate before pairing, and `pinnedTls` makes it the only trust anchor and checks its fingerprint in `checkServerIdentity`.

`src/dispatch.ts` registers the tool and the `remote-computer` backend; the tool hands each task to the backend in a `WeakMap` keyed by the prompt array, which the subagent service passes to `start` unchanged. `src/worker-tasks.ts` serves the task requests over `src/session-host.ts`, which runs tasks through the app's `sessionController`, `workspaceRegistry`, and `worktrees` services and refuses tasks when the app has none of them. `src/git.ts` reads remotes and summarizes a task's branch. `src/model-borrow.ts` is the worker's model adapter, whose routes `WorkerTasks` lends and selects; `src/model-lend.ts` is the sender's collecting loop, which `src/dispatch.ts` starts with a task's first loan and stops with its last.

The Settings page is in `src/client/`: `mount.ts` mounts the Remote, follows `watch` into `store.ts`, and registers the page and its icon; `RemoteWorkersSection.tsx` draws the page from the store, and `locales.ts` holds its copy in eight languages under namespace `urjarvis.remoteWorkers`.

`tests/remote-workers.spec.ts` boots two compositions through the Loader, pairs them over loopback, and follows `watch` through pairing changes; `tests/edges.spec.ts` covers parsing, a fake worker that misbehaves, handshakes that never finish, configuration, and a non-owner caller. `tests/tasks.spec.ts` pairs a composition of the agent stack with itself and runs tasks as real agent turns in real worktrees; it stands in for the app's Session controller and Workspace registry (`tests/tasks-composition.ts`). `tests/tasks-edges.spec.ts` covers a fake worker that refuses, garbles, forgets, or stops answering, stopped children, malformed task requests, an app without the services, and the sender's side of lending against a fake worker (`tests/fake-worker.ts`). `tests/models.spec.ts` covers the worker's model adapter on a real model service and the model request bodies. `tests/section.client.spec.tsx` and `tests/mount.client.spec.ts` cover the page and its mounting in jsdom. The recorded-session case `snapshots/session/urjarvis-remote-computer-unreachable` pins the tool's schema with one paired computer and the error the model sees when that computer does not answer.
