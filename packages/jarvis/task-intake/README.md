---
description: "Task intake: an Issues page in the sidebar lists the open GitHub issues of a Workspace's repository or the open Linear issues of a stored API key, and Start prepares the Workspace's new Session on one with a worktree on a branch named after the issue, a title, and a drafted first message."
kind: "package-reference"
---

# @urjarvis/dsh-task-intake

English | [中文](README.zh.md)

## Summary

This plugin starts work from an issue the way Orca does. An **Issues** page (议题) in the sidebar lists the open issues of a Workspace's GitHub repository, or of the Linear organization of a personal API key the user connects. **Start** (开工) prepares the Workspace's new Session: a worktree request on a new branch named after the issue, the issue as the Session title, and a drafted first message with the issue's URL for the user to send. The URJARVIS bundle loads it as row `task-intake`.

## Table of Contents

- [Use this package](#use-this-package)
- [Start on an issue](#start)
- [Linear issues](#linear)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The Host plugin injects `forge` and `forgePanel` from the forge bundle and `workspaceRegistry`, uses `sessionTitle` when it is loaded and `credentials` for the Linear API key, and serves the `urjarvisTaskIntake` Remote; when the forge bundle is off, it does not load. The browser plugin mounts that Remote and, while the user may call it, registers the page as the `urjarvis-issues` entry of the `main` slot with its `sidebar.panellist` row (order 30, after Code review), and shows its notices as a Toast in `shell.overlay`.

| Config | Default | Meaning |
|:--|:--|:--|
| `ghCommand` | `gh` | Executable name or absolute Host path of the GitHub CLI. |
| `gitCommand` | `git` | Executable name or absolute Host path of Git. |
| `commandTimeoutMs` | `30000` | Deadline in milliseconds for one `gh` or `git` run. |
| `maxOutputBytes` | `16777216` | Largest output in bytes one `gh` or `git` run may print. |
| `maxIssues` | `36` | Issues one list shows at most, newest first; at most `100`, one GitHub search page. |
| `promptTemplate` | `Complete {{artifact_url}}` | First message Start drafts; `{{artifact_url}}` is the issue URL and `{{issue}}` its number. |
| `branchPrefix` | empty | Text put before each generated branch name, such as `me/`. |
| `linearApiUrl` | `https://api.linear.app/graphql` | Linear GraphQL endpoint. |
| `linearApiKeyEnv` | `LINEAR_API_KEY` | Credential reference of the Linear API key: the name it is stored under and the environment variable read when none is stored. |
| `linearTimeoutMs` | `30000` | Deadline in milliseconds for one Linear request. |
| `linearMaxReplyBytes` | `16777216` | Largest Linear reply in bytes. |
| `linearPromptTemplate` | `Linked Linear issue: {{identifier}}`, a newline, `{{artifact_url}}` | First message Start drafts for a Linear issue; `{{identifier}}` is the identifier, such as `ENG-12`, and `{{artifact_url}}` the issue URL. |

The page reads **GitHub** issues until the user picks the **Linear** source next to Refresh; [Linear issues](#linear) describes that source. The page shows one Workspace at a time, picked from a menu of the registered Workspaces, most recently updated first. Its filter shows **All open** (全部未关闭) issues or those **Assigned to me** (分配给我), the user signed in to `gh`. Each list reads the repository when the user opens the page, changes the Workspace or the filter, or chooses Refresh:

1. The Host runs `git remote -v` in the Workspace's folder and takes the repository of the `upstream` remote, else of `origin`, else of the first other remote that the forge's GitHub provider recognizes. With none, the page says the Workspace has no remote on GitHub and names the remotes it found.
2. The Host runs `gh api --hostname <host> -X GET search/issues` with `q=repo:<owner>/<name> is:issue is:open`, plus `assignee:@me` for the second filter, sorted by creation date, newest first, with `per_page` set to `maxIssues`. `gh` runs in a scrubbed, non-interactive environment and signs in from its own credential store. Pull requests in the reply are left out.
3. Each row shows the number, the title, the labels, the author, a link that opens the issue in the browser, and **Start**. When the search found more issues than the list shows, a line under the list says only the newest are shown.

A Workspace whose folder is gone, a `gh` that does not start, or a failed search shows a notice with Retry in place of the list; a refresh keeps the rows it already shows.

<a id="start"></a>
### Start on an issue

**Start** runs in this order:

1. The browser connects the Workspace and takes its new-conversation Session, a Session without a started turn.
2. The Host reads the repository of the Session's working directory as above and reads the issue with `gh api repos/<owner>/<name>/issues/<n>`. A pull request fails with `urjarvisTaskIntake/not-an-issue`.
3. The Host names the branch the way Orca names a workspace: the issue title without a leading `Issue #12:` or `#12 -` and without `(#12)` or `#12` references, lowercased, with runs of characters other than letters, digits, `.`, `_`, and `-` turned into one `-`, at most 48 characters, after `branchPrefix`. A title with nothing left, such as one in Chinese, gives `issue-<n>`. When a branch of that name exists locally or on any remote, it tries `-2` up to `-100`, and fails with `urjarvisTaskIntake/branch-taken` when all of them exist.
4. The Host asks the forge panel for a worktree on that branch, created from `origin`'s default branch (`refs/remotes/origin/HEAD`, else `origin/main`, `origin/master`, `main`, or `master`), and names the Session `#<n> <title>`. A Session that is already creating a worktree fails with `forgePanel/session-busy`. The worktree is created when the user sends the first message.
5. The browser opens the Session and puts the rendered `promptTemplate` into its input in place of any draft. The Toast names the issue and the branch. Nothing is sent until the user sends the message.

<a id="linear"></a>
### Linear issues

With the **Linear** source, the page reads Linear with a personal API key, as Orca does; the Workspace picker still names the Workspace that Start uses.

1. Without a key, the page shows a **Connect Linear** (连接 Linear) form with a password field and a link to Linear's API key settings. **Connect** sends the key to the Host, which asks Linear for the key's organization and, when Linear accepts the key, stores it under `linearApiKeyEnv` in the credential store; the local store keeps it in `$DSH_HOME/.credentials.yaml`. A refused key shows a notice under the field and stays in it. When no key is stored, the Host reads the environment variable `linearApiKeyEnv` names.
2. Each list posts one GraphQL query to `linearApiUrl` with the key in `Authorization`: the organization's issues for **All open**, or the issues assigned to the key's user for **Assigned to me**, without completed or canceled states, most recently updated first, at most `maxIssues`. Each row shows the identifier, the title, the labels, the state, the assignee, a link to the issue, and **Start**; the organization name links to Linear. A stored key that Linear refuses brings the form back with a notice.
3. **Disconnect** (断开 Linear) removes the stored key, and the page asks for a key again unless the environment variable is set.

**Start** on a Linear issue runs the GitHub steps with these differences: the Host reads the issue by its ID, the branch is the `branchName` Linear gives the issue when `git check-ref-format --branch` accepts it, else `branchPrefix` and the slug of the identifier and title, such as `eng-12-fix-login`, with `-2` up to `-100` as before; the Session title is `<identifier> <title>`, without a leading copy of the identifier in the title; the first message is the rendered `linearPromptTemplate`. A missing issue fails with `urjarvisTaskIntake/linear-missing`.

-----

<a id="model-experience"></a>
## Model Experience

### First message of an issue Session

#### What the model sees

Nothing until the user sends the drafted message. Then the Agent's first turn takes it as an ordinary user message, by default `Complete https://github.com/<owner>/<name>/issues/<n>` for a GitHub issue or `Linked Linear issue: ENG-12` and the issue URL on the next line for a Linear issue, with the text the user changed. The model reads the issue itself, for example with `gh` from the Session's shell or with Linear tools when a Linear connector is installed; the plugin adds no issue body, tool, or system prompt text, and the Linear API key never reaches the model. The worktree and the Session title come from the forge panel's worktree request and the Session title service, which the model does not see as text from this plugin.

#### Token effect

The default message is about 15 tokens for a GitHub issue and about 25 for a Linear issue; a longer template adds its own length.

#### KV Cache effect

The message is the first user message of a new Session, so it changes no earlier prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **One Linear organization.** A personal API key belongs to one organization; reading another one means connecting its key in place of the first.
- **Key in a plain file.** The local credential store keeps the Linear key unencrypted in `$DSH_HOME/.credentials.yaml`, readable by the user's account.
- **Environment key stays.** Disconnect removes the stored key only; a key in the `linearApiKeyEnv` environment variable stays in effect until the Host restarts without it.
- **No Linear OAuth.** The page uses a personal API key, as Orca does; the `@deepseek-ai/dsh-linear` connector's OAuth sign-in gives the model Linear tools and is not shared with the page.
- **One page of results.** A list holds at most 100 issues, the newest; older ones are not reachable from the page.
- **The GitHub CLI.** Reading issues needs `gh` installed on the Host and signed in to the issue's host; the page says so when `gh` does not start.
- **The new-conversation Session.** Start uses the Workspace's one new-conversation Session; starting another issue before sending the first message replaces its draft, title, and worktree request.
- **No issue body.** The first message names the issue URL only, as Orca's does; the agent reads the issue with its own tools.

-----

<a id="dev-note"></a>
### Dev Note

The branch names and the first message follow Orca's `workspace-name.ts`, `new-workspace.ts`, and `worktree-create-candidates.ts`, the search follows its task page, and the Linear queries follow its `linear-issue-query-documents.ts` and `issue-context-graphql.ts`, at commit `4db0a2f4` (MIT, Copyright (c) 2026 Lovecast Inc.); `LICENSE-ORCA` carries the license. Orca's `\b#\d+\b` step misses a `#12` after a space, so `titleSubject` matches the reference after a start or a space instead. `tests/task-intake.spec.ts` boots the Host plugin through the Loader (`tests/composition.ts`) with the Session store, JSON storage and the Workspace registry, the working directory, forge with the GitHub provider, the worktree service, the forge panel, Session titles, real Git checkouts, and a fake `gh`, and checks both lists, a start with its worktree record and title, the failures, cancellation, and configuration errors. `tests/linear.spec.ts` boots the same composition with the local credential store and a fake Linear endpoint (`tests/fake-linear.ts`) and checks connect, disconnect, both lists, a start on Linear's branch name and on the fallback, the failures, and every way one request can end. `tests/naming.spec.ts`, `tests/git.spec.ts`, `tests/github.spec.ts`, and `tests/command.spec.ts` pin the naming, ref and remote readers, the `gh` arguments and reply readers, and the command runner. `tests/actions.client.spec.ts`, `tests/page.client.spec.tsx`, and `tests/mount.client.spec.ts` cover the start action, the page and its states with both sources and the connect form, and the registrations of `mountTaskIntake`. The browser entry `src/client/index.ts` only passes the generated Remote contribution, which exists in built `lib/` alone, to `mountTaskIntake`, so the tests import `src/client/mount.ts` and pass on a checkout without a build.
