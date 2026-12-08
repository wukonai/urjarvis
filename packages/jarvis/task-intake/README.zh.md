---
description: "任务领取：侧边栏中的议题页面列出工作区仓库中未关闭的 GitHub 议题，或已保存 API 密钥对应的未关闭 Linear 议题；开工会为其中一个议题准备工作区的新 Session，包括以议题命名的分支上的 worktree、标题和一条起草好的第一条消息。"
kind: "package-reference"
---

# @urjarvis/dsh-task-intake

[English](README.md) | 中文

## 概述

本插件像 Orca 一样从议题开始工作。侧边栏中的**议题**页面列出工作区 GitHub 仓库中未关闭的议题，或用户连接的个人 API 密钥所属 Linear 组织中未关闭的议题。**开工**会准备工作区的新 Session：在以议题命名的新分支上创建 worktree 的请求、作为 Session 标题的议题，以及一条带议题 URL、供用户发送的起草好的第一条消息。URJARVIS 组合包以 `task-intake` 行加载本插件。

## 目录

- [使用本包](#use-this-package)
- [从议题开工](#start)
- [Linear 议题](#linear)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

Host 插件从 forge 组合包注入 `forge` 和 `forgePanel`，并注入 `workspaceRegistry`；加载了 `sessionTitle` 时使用它，用 `credentials` 保存 Linear API 密钥，并提供 `urjarvisTaskIntake` Remote；forge 组合包关闭时，本插件不加载。浏览器插件挂载该 Remote，在用户可以调用它时，把页面注册为 `main` slot 的 `urjarvis-issues` 条目及其 `sidebar.panellist` 行（顺序 30，位于代码评审之后），并在 `shell.overlay` 中以 Toast 显示通知。

| 配置 | 默认值 | 含义 |
|:--|:--|:--|
| `ghCommand` | `gh` | GitHub CLI 的可执行文件名或 Host 上的绝对路径。 |
| `gitCommand` | `git` | Git 的可执行文件名或 Host 上的绝对路径。 |
| `commandTimeoutMs` | `30000` | 单次 `gh` 或 `git` 运行的时限，单位为毫秒。 |
| `maxOutputBytes` | `16777216` | 单次 `gh` 或 `git` 运行可输出的最大字节数。 |
| `maxIssues` | `36` | 一个列表最多显示的议题数，最新的在前；最多 `100`，即 GitHub 搜索的一页。 |
| `promptTemplate` | `Complete {{artifact_url}}` | 开工起草的第一条消息；`{{artifact_url}}` 是议题 URL，`{{issue}}` 是议题编号。 |
| `branchPrefix` | 空 | 放在每个生成的分支名之前的文本，例如 `me/`。 |
| `linearApiUrl` | `https://api.linear.app/graphql` | Linear GraphQL 端点。 |
| `linearApiKeyEnv` | `LINEAR_API_KEY` | Linear API 密钥的凭据引用：保存密钥所用的名称，以及没有保存密钥时读取的环境变量。 |
| `linearTimeoutMs` | `30000` | 单个 Linear 请求的时限，单位为毫秒。 |
| `linearMaxReplyBytes` | `16777216` | Linear 回复的最大字节数。 |
| `linearPromptTemplate` | `Linked Linear issue: {{identifier}}`、一个换行、`{{artifact_url}}` | 开工为 Linear 议题起草的第一条消息；`{{identifier}}` 是标识符，例如 `ENG-12`，`{{artifact_url}}` 是议题 URL。 |

页面读取 **GitHub** 议题，直到用户在刷新按钮旁选择 **Linear** 来源；[Linear 议题](#linear)介绍该来源。页面一次显示一个工作区，从已注册工作区的菜单中选择，最近更新的在前。筛选可以显示**全部未关闭**的议题，或**分配给我**的议题，其中“我”指登录 `gh` 的用户。用户打开页面、切换工作区或筛选、或选择刷新时，每个列表都会读取仓库：

1. Host 在工作区的目录中运行 `git remote -v`，取 `upstream` 远程的仓库，否则取 `origin` 的，否则取 forge 的 GitHub 提供方能识别的第一个其他远程的。都没有时，页面说明该工作区没有 GitHub 上的远程，并列出它找到的远程。
2. Host 运行 `gh api --hostname <host> -X GET search/issues`，参数为 `q=repo:<owner>/<name> is:issue is:open`，第二种筛选再加上 `assignee:@me`，按创建日期排序、最新的在前，`per_page` 设为 `maxIssues`。`gh` 在清理过的非交互环境中运行，并从自己的凭据存储登录。回复中的拉取请求会被排除。
3. 每行显示编号、标题、标签、作者、在浏览器中打开议题的链接，以及**开工**。搜索找到的议题多于列表显示的数量时，列表下方有一行说明只显示了最新的议题。

工作区的目录不存在、`gh` 无法启动或搜索失败时，列表位置显示带重试按钮的通知；刷新会保留已显示的行。

<a id="start"></a>
### 从议题开工

**开工**按以下顺序运行：

1. 浏览器连接工作区，并取得其新对话 Session，即尚未开始轮次的 Session。
2. Host 按上述方式读取该 Session 工作目录的仓库，并用 `gh api repos/<owner>/<name>/issues/<n>` 读取议题。拉取请求以 `urjarvisTaskIntake/not-an-issue` 失败。
3. Host 按 Orca 命名工作区的方式命名分支：取议题标题，去掉开头的 `Issue #12:` 或 `#12 -` 以及 `(#12)` 或 `#12` 引用，转为小写，把字母、数字、`.`、`_` 和 `-` 以外的连续字符替换为一个 `-`，最多 48 个字符，前面加上 `branchPrefix`。处理后不剩任何内容的标题（例如中文标题）得到 `issue-<n>`。本地或任何远程上已存在同名分支时，依次尝试 `-2` 到 `-100`，全部存在时以 `urjarvisTaskIntake/branch-taken` 失败。
4. Host 向 forge 面板请求该分支上的 worktree，从 `origin` 的默认分支创建（`refs/remotes/origin/HEAD`，否则依次为 `origin/main`、`origin/master`、`main` 或 `master`），并把 Session 命名为 `#<n> <title>`。已在创建 worktree 的 Session 以 `forgePanel/session-busy` 失败。worktree 在用户发送第一条消息时创建。
5. 浏览器打开该 Session，把渲染后的 `promptTemplate` 放入其输入框，替换已有的草稿。Toast 显示议题和分支。用户发送消息之前不会发送任何内容。

<a id="linear"></a>
### Linear 议题

选择 **Linear** 来源时，页面像 Orca 一样用个人 API 密钥读取 Linear；工作区选择器仍决定开工使用的工作区。

1. 没有密钥时，页面显示**连接 Linear** 表单，包含一个密码字段和一个指向 Linear API 密钥设置的链接。**连接**把密钥发送到 Host，Host 向 Linear 查询该密钥所属的组织，Linear 接受密钥时以 `linearApiKeyEnv` 为名把它保存到凭据存储；本地存储把它保存在 `$DSH_HOME/.credentials.yaml` 中。被拒绝的密钥会在字段下方显示通知，并保留在字段中。没有保存密钥时，Host 读取 `linearApiKeyEnv` 指定的环境变量。
2. 每个列表向 `linearApiUrl` 发送一个 GraphQL 查询，密钥放在 `Authorization` 中：**全部未关闭**查询组织的议题，**分配给我**查询分配给密钥所属用户的议题，不含已完成或已取消状态，最近更新的在前，最多 `maxIssues` 个。每行显示标识符、标题、标签、状态、负责人、议题链接，以及**开工**；组织名称链接到 Linear。Linear 拒绝已保存的密钥时，表单重新出现并显示通知。
3. **断开 Linear** 删除已保存的密钥，此后页面再次要求输入密钥，除非设置了环境变量。

Linear 议题上的**开工**运行 GitHub 的步骤，区别如下：Host 按 ID 读取议题；`git check-ref-format --branch` 接受 Linear 为议题给出的 `branchName` 时，分支就用它，否则是 `branchPrefix` 加标识符和标题的 slug，例如 `eng-12-fix-login`，同样依次尝试 `-2` 到 `-100`；Session 标题为 `<identifier> <title>`，标题开头重复的标识符会被去掉；第一条消息是渲染后的 `linearPromptTemplate`。找不到议题时以 `urjarvisTaskIntake/linear-missing` 失败。

-----

<a id="model-experience"></a>
## 模型体验

### 议题 Session 的第一条消息

#### 模型看到的内容

用户发送起草的消息之前，模型什么也看不到。发送后，Agent 的第一个轮次把它作为普通用户消息接收：默认情况下，GitHub 议题为 `Complete https://github.com/<owner>/<name>/issues/<n>`，Linear 议题为 `Linked Linear issue: ENG-12` 加下一行的议题 URL，其中包含用户修改过的文本。模型自己读取议题，例如在 Session 的 shell 中使用 `gh`，或在安装了 Linear 连接器时使用 Linear 工具；插件不添加议题正文、工具或系统提示词文本，Linear API 密钥也绝不会到达模型。worktree 和 Session 标题来自 forge 面板的 worktree 请求和 Session 标题服务，模型不会把它们看作本插件提供的文本。

#### Token 影响

默认消息对 GitHub 议题约 15 个 token，对 Linear 议题约 25 个；更长的模板会增加其自身的长度。

#### KV Cache 影响

该消息是新 Session 的第一条用户消息，因此不改变任何先前的前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **一个 Linear 组织。** 个人 API 密钥属于一个组织；要读取另一个组织，需要用它的密钥替换第一个密钥。
- **密钥存放在明文文件中。** 本地凭据存储把 Linear 密钥未加密地保存在 `$DSH_HOME/.credentials.yaml` 中，用户的系统账户可以读取。
- **环境变量中的密钥保持有效。** 断开只删除已保存的密钥；`linearApiKeyEnv` 环境变量中的密钥在 Host 不带它重启之前一直有效。
- **没有 Linear OAuth。** 页面像 Orca 一样使用个人 API 密钥；`@deepseek-ai/dsh-linear` 连接器的 OAuth 登录为模型提供 Linear 工具，不与页面共享。
- **只有一页结果。** 一个列表最多容纳最新的 100 个议题；更早的议题无法从页面访问。
- **GitHub CLI。** 读取议题需要在 Host 上安装 `gh` 并登录议题所在的主机；`gh` 无法启动时页面会说明这一点。
- **新对话 Session。** 开工使用工作区唯一的新对话 Session；在发送第一条消息前开工另一个议题，会替换其草稿、标题和 worktree 请求。
- **不含议题正文。** 第一条消息只写明议题 URL，与 Orca 相同；agent 用自己的工具读取议题。

-----

<a id="dev-note"></a>
### 开发备注

分支名和第一条消息沿用 Orca 的 `workspace-name.ts`、`new-workspace.ts` 和 `worktree-create-candidates.ts`，搜索沿用其任务页面，Linear 查询沿用其 `linear-issue-query-documents.ts` 和 `issue-context-graphql.ts`，均基于提交 `4db0a2f4`（MIT，Copyright (c) 2026 Lovecast Inc.）；`LICENSE-ORCA` 附带该许可证。Orca 的 `\b#\d+\b` 步骤会漏掉空格后的 `#12`，因此 `titleSubject` 改为匹配位于开头或空格之后的引用。`tests/task-intake.spec.ts` 通过 Loader 启动 Host 插件（`tests/composition.ts`），组合中包含 Session 存储、JSON 存储和工作区注册表、工作目录、带 GitHub 提供方的 forge、worktree 服务、forge 面板、Session 标题、真实的 Git checkout 以及假的 `gh`，并检查两种列表、带 worktree 记录和标题的开工、各种失败、取消以及配置错误。`tests/linear.spec.ts` 用本地凭据存储和假的 Linear 端点（`tests/fake-linear.ts`）启动同一组合，检查连接、断开、两种列表、按 Linear 分支名和按回退名开工、各种失败，以及单个请求的每种结束方式。`tests/naming.spec.ts`、`tests/git.spec.ts`、`tests/github.spec.ts` 和 `tests/command.spec.ts` 固定命名、引用与远程读取器、`gh` 参数与回复读取器，以及命令运行器。`tests/actions.client.spec.ts`、`tests/page.client.spec.tsx` 和 `tests/mount.client.spec.ts` 覆盖开工操作、页面在两种来源下的各种状态和连接表单，以及 `mountTaskIntake` 的注册。浏览器入口 `src/client/index.ts` 只把生成的 Remote 贡献（只存在于构建后的 `lib/` 中）传给 `mountTaskIntake`，因此测试导入 `src/client/mount.ts`，在未构建的 checkout 上也能通过。
