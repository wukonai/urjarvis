---
description: "delegate_in_worktree 工具：在独立的 Git worktree 与分支中启动 worker agent，使同时运行的 worker 不会编辑相同的文件。"
kind: "package-reference"
---

# @urjarvis/dsh-worktree-workers

[English](README.md) | 中文

## 概述

本插件添加 `delegate_in_worktree` 工具。该工具启动一个 worker agent，即使用委派 agent 模型的后台 subagent，并在 worker 的首个模型请求之前为它提供新分支上的独立 Git worktree。因此同时运行的 worker 从不编辑同一个检出。每个 worker 在自己的分支上提交，委派 agent 用 Git 审查并合并该分支。贾维斯 bundle 加载本插件（`packages/jarvis/bundle/cordis.patch.yml`，`worktree-workers` 行）。

## 目录

- [使用本包](#use-this-package)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

本插件注入 `tools`、`subagents` 与 `worktrees`。`worktrees` 服务是 forge bundle 中的 `@deepseek-ai/dsh-experimental-worktree`；forge bundle 关闭时，本插件不加载，也不提供该工具。

| 配置 | 默认值 | 含义 |
|:--|:--|:--|
| `provider` | `spawn` | 运行每个 worker 的 subagent 提供方。它必须运行本地子进程，因为 worktree 在子 agent 的第一步进入。 |
| `toolName` | `delegate_in_worktree` | 面向模型的工具名称。 |
| `branchPrefix` | `worker-` | 生成分支名的前缀：`worker-` 后接 worker 的 Session id 前八个字符、一个连字符和四个随机十六进制数字。 |
| `setupCommand` | `""` | 可选：在每个新建 worktree 中、worker 首步执行前运行的初始化命令（例如安装依赖或环境引导脚本）。 |
| `setupTimeoutMs` | `120000` | `setupCommand` 的执行超时时间（毫秒）。 |

除 `delegate_in_worktree` 外，本插件还注册了三个生命周期工具：

- **`list_worktree_workers`**：列出当前仓库中的 Git worktree，包括分支名、路径、HEAD 提交与脏状态。
- **`merge_worktree_worker`**：将已完成的 worker 分支安全合并回当前 HEAD（支持 `squash` 与自定义提交说明）；发生合并冲突时自动回滚并报告冲突文件列表。
- **`cleanup_worktree_worker`**：移除 worker worktree 检出目录、清理过期元数据，并可选删除已合并分支。

一次调用按以下顺序运行：

1. 工具预留 worker 的 Session id 与分支名（`name`，或生成的名称），并以委派 agent 的模型和用户的委派深度设置启动 worker。
2. 在 worker 的第一步，本插件从委派 agent 的 HEAD 在 `<repository>/.agents/worktrees/<branch>` 创建 worktree 并把 worker 移入其中，因此 worker 的首个请求已指明该 worktree。
3. worktree 存在后，调用返回 `{ name, branch, path }`。创建失败时，调用以 worktree 错误失败，例如文件夹不在 Git 仓库中或分支已存在，worker 的轮次在任何模型请求之前结束，因此它从不在委派 agent 的检出中工作。
4. worker 完成时，委派 agent 收到通常的后台 subagent 通知。

在第一步之前结束的 worker 会使调用以 `WorkerEndedError`（`WORKER_ENDED_BEFORE_WORKTREE`）失败。停止调用只停止等待：worker 继续运行，仍会获得其 worktree。

-----

<a id="model-experience"></a>
## 模型体验

### `delegate_in_worktree` 工具

#### 模型看到的内容

该工具接受 `description`（必填，随 worker 显示的几个词）、`prompt`（必填，完整任务）与 `name`（可选，worker、分支与 worktree 目录的名称）。其结果是 JSON 文本 `{"name":"<worker>","branch":"<branch>","path":"<worktree>"}`，或指明失败的工具错误。

##### 工具描述

```markdown
Start a worker agent on a task in its own Git worktree, so workers running at the same time never edit the same files. This session must work inside a Git repository with at least one commit. The worktree gets a new branch from this session's current HEAD; uncommitted changes here are not included. The call returns once the worktree exists, with the worker's name, branch, and worktree path, and you are notified when the worker finishes. The worker commits its changes on that branch: review them with git (for example `git log HEAD..<branch>` and `git diff HEAD...<branch>`) and merge them with `git merge <branch>`.
```

#### Token 影响

工具定义为可使用它的 agent 的每个请求增加一个固定 schema。每次调用增加其参数与一个简短的 JSON 结果，每个完成的 worker 增加一条携带 worker 结束消息的后台 subagent 通知。

#### KV Cache 影响

本插件保持加载期间定义稳定。加载或卸载本插件会改变工具列表，并可能使前缀复用失效。结果与通知追加到会话中。

### worker 的首条消息

#### 模型看到的内容

worker 收到 worktree 指令、一个空行和委派 agent 的 `prompt`，其中 `<branch>` 替换为 worker 的分支。它的首个请求还携带其被移入的 worktree 的工作目录通知。

##### worktree 指令

```markdown
You work in your own Git worktree on branch <branch>, created from the delegating agent's HEAD; its uncommitted changes are not here.
Commit your changes on <branch> before you finish, and do not push, merge, or switch branches. End with a short summary of what you changed.
```

#### Token 影响

指令为每个 worker 的首条消息增加两句固定文本。

#### KV Cache 影响

worker 的会话独立于委派 agent 的会话，并开始自己的前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **第一步之前重启。** 本插件把已启动但尚未执行第一步的 worker 保存在内存中。在此期间重启后恢复的 worker 会在委派 agent 的文件夹中运行，没有 worktree。
- **通用工具卡片。** 客户端以通用工具卡片显示该调用及其原始参数。
- **仅限本地 worker。** worker 在本机运行；要在已配对的其他计算机上运行 worker，请使用 `@urjarvis/dsh-remote-workers`（`dispatch_to_computer`）。

-----

<a id="dev-note"></a>
### 开发备注

`tests/worktree-workers.spec.ts` 通过 Loader 启动本插件，搭配会话存储、JSONL 持久化、spawn 提供方、worktree 服务与脚本化模型，并在临时 Git 仓库中检查 worktree、分支、模型收到的请求以及每条失败路径。JSONL 持久化通过 Host 原生扩展锁定其文件，因此干净的检出需要在运行该 spec 之前执行 `pnpm run build:native-system`。
