---
description: "远程 worker：通过局域网或用户自己的组网跨电脑派活；电脑凭一次性配对码配对，配对码锁定 worker 的证书；dispatch_to_computer 工具发送任务；电脑的用户打开接受派活后，它才运行任务，每个任务作为新 worktree 中的 Session 运行，使用发送方 Session 的模型。"
kind: "package-reference"
---

# @urjarvis/dsh-remote-workers

[English](README.md) | 中文

## 概述

本插件提供点对点多电脑派活功能。用户在左侧栏的多电脑派活页面或设置的其他电脑页面上，先在 worker 上打开接受派活并生成配对码，再把配对码粘贴到发送任务的电脑上，发送方由此锁定 worker 的证书。之后 `dispatch_to_computer` 工具向 worker 发送任务；每个任务在那里作为 Session 运行，位于同一仓库的新 worktree 中，使用发送方 Session 的模型，并以后台 agent 通知的形式返回。整个过程不经过账号网关或中继。URJARVIS 组合包以 `remote-workers` 行加载本插件。

## 目录

- [使用本包](#use-this-package)
- [设置页面](#settings-page)
- [接受派活](#accept-tasks)
- [凭配对码配对](#pair-from-a-code)
- [解除配对](#unpair)
- [发送任务](#send-a-task)
- [运行任务](#run-tasks)
- [借用发送方的模型](#borrow-the-senders-model)
- [协议 v2：远程原生外部 Agent 与非 Git 目录](#protocol-v2)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

URJARVIS 组合包（`@urjarvis/dsh-jarvis-bundle`）启用本插件。它需要凭据存储（`ctx.credentials`），用来保存自己的记录。不通过组合包加载时，在 profile patch 中加入这一行：

```yaml
plugins:
  $patch:
    - id: remote-workers
      name: '@urjarvis/dsh-remote-workers'
```

| 配置字段 | 默认值 | 含义 |
| --- | --- | --- |
| `port` | `47615` | 电脑接受派活期间监听器的 TCP 端口；`0` 在每次启动时选一个空闲端口，因此已保存的地址会失效。 |
| `host` | `0.0.0.0` | 监听器绑定的本机地址。`0.0.0.0` 服务电脑的所有 IPv4 网络；`::` 还服务 IPv6；单个地址只服务该网络。 |
| `machineName` | 主机名 | 已配对电脑显示的名称。 |
| `pairingTtlMs` | `600000` | 配对码保持可用的时长。 |
| `requestTimeoutMs` | `30000` | 两台电脑之间单个请求的时限，也是配对时 TLS 握手的时限。 |
| `maxBodyBytes` | `1048576` | 两台电脑之间请求或回复正文的最大字节数。 |
| `toolName` | `dispatch_to_computer` | 发送任务的工具面向模型的名称。 |
| `provider` | `remote-computer` | 已配对电脑上任务的 subagent 后端名称；也是 worker 上借用模型的路由名前缀，后接 `:` 和发送方的 ID。 |
| `branchPrefix` | `remote-` | 生成的任务分支名前缀，后接任务 ID 的前 8 个字符。 |
| `pollWaitMs` | `20000` | 查询任务状态的请求等待任务结束的最长时间；worker 也会按自己的值限制等待时间。 |
| `unreachableLimitMs` | `600000` | 任务所在电脑保持无法连接或持续失败多久后，任务报告为丢失。 |
| `retryDelayMs` | `1000` | 再次询问这类电脑前的首次停顿；之后每次停顿翻倍，最多为该值的 30 倍。 |
| `maxModelBytes` | `33554432` | 两台电脑之间借用模型的单个模型请求或输出批次的最大字节数。 |
| `remoteWorkspaceRoot` | `~/URJARVIS-Remote` | 当非 Git 或未匹配仓库的任务未显式传入绝对目录时，受控端自动创建对等工作区的根目录。 |

`urjarvisRemoteWorkers` Remote 为应用提供服务。`worker`、`setAccepting`、`setPermissionMode`、`createPairingCode` 和 `revokeComputer` 以 worker 身份作用于这台电脑；`machines`、`pair`、`checkMachine`、`removeMachine` 和 `decideApproval` 作用于已配对的电脑与远程审批请求。每个修改配对、权限档位或处理远程审批的方法只服务这台电脑的主人，其他调用方（例如共享 Session 的访客）调用时以 `urjarvisRemoteWorkers/owner-only` 失败。流 `watch` 在读取后产出 `{ worker, machines, pendingApprovals }`，此后任一方或待审批列表变化时再次产出；无法读取已保存的列表时 `machines` 为 `null`。调用方停止流或插件卸载时，流结束。

<a id="settings-page"></a>
### 设置页面

浏览器部分在设置中加入其他电脑页面，位于 Agent 预设之后，提供应用的八种语言。页面跟随 `watch`，因此两张卡片及顶部待审批卡片都会实时更新。当受控电脑在默认权限下请求提权时，页面顶部会弹出待审批卡片支持一键「允许一次 / 拒绝」（同时在聊天输入框「多电脑派活」菜单、侧边栏角标及 Agent 总控台中同步提醒）。第一张卡片是作为 worker 的这台电脑：接受派活开关、远程任务默认权限切换（工作区内修改 vs 无人值守完全权限）、其他电脑看到的名称和地址、生成配对码的按钮（附复制按钮和配对码的失效时间），以及可以向这里派活的电脑，每台都带解除配对按钮。配对码在过期、有电脑完成配对或接受派活关闭时消失。第二张卡片列出这台电脑可以派活的电脑，每台都带检查连接和移除按钮，还有一个表单，凭粘贴的配对码和可选的地址（用于用户自己的组网）完成配对。每项失败都以用户的语言显示在发生失败的卡片中。

<a id="accept-tasks"></a>
### 接受派活

每台电脑的接受派活都处于关闭状态，直到其用户用 `setAccepting(true)` 打开；没有配置字段能打开它。首次打开时生成 worker 的身份：一个随机 ID 和一张有效期十年的自签名 RSA 2048 证书。随后插件启动 HTTPS 监听器并记录这一选择，因此监听器会随应用再次启动。监听器无法启动时（例如另一个程序占用了端口），调用以 `urjarvisRemoteWorkers/listen-failed` 失败，选择不会被记录；重启后，`worker().failure` 给出原因。关闭它会停止监听器并丢弃未使用的配对码。已配对的电脑保持配对，重新打开后它们的请求恢复生效。

`createPairingCode()` 在接受派活打开时生成配对码。配对码是文本 `urjarvis-pair:` 后接 base64url JSON，内容包括 worker 的 ID 和名称、它的 `host:port` 地址、其证书的 SHA-256 指纹，以及一张随机的一次性票据。地址取自电脑所有非内部的网络接口，因此 Tailscale、Headscale 或蒲公英网络在线时，其地址也在其中。配对码只能用一次，在 `pairingTtlMs` 过去之前有效；worker 只在内存中保存票据的哈希，因此重启会使所有未使用的配对码失效。

<a id="pair-from-a-code"></a>
### 凭配对码配对

发送方电脑上的 `pair(code, address)` 读取配对码并按顺序尝试其中的地址；用户填写了地址（例如 MagicDNS 名称）时，只尝试 `address`。在每个地址上，它先完成一次不发送任何内容的 TLS 握手，并把证书指纹与配对码中的指纹比较；指纹不同说明应答的是另一台电脑。指纹匹配时，它发送票据以及自己的 ID 和名称。worker 回复一个随机的 256 位令牌，只保存令牌的 SHA-256 哈希；同一发送方再次配对会替换其令牌。发送方保存 worker 的证书、指纹、地址和令牌。之后的每个请求只信任该证书，并再次检查指纹，因此不涉及证书颁发机构或主机名。

失败会指出原因：`invalid-code`、`invalid-address`、`certificate-mismatch`、附带每个地址原因的 `unreachable`、配对码已用过或已过期时的 `code-used`，以及其他任何拒绝对应的 `pair-failed`。`checkMachine(id)` 发送一个已授权的请求，回答附带 worker 名称的 `reachable`；worker 不再接受令牌时回答 `refused`；否则回答附带原因的 `unreachable`，其中包括 worker 使用另一个协议版本的情况。

<a id="unpair"></a>
### 解除配对

worker 上的 `revokeComputer(id)` 删除发送方的令牌哈希，因此发送方的下一个请求会被拒绝。发送方上的 `removeMachine(id)` 忘记 worker 及其令牌，然后请 worker 删除哈希；没有应答的 worker 会保留哈希，直到其用户撤销该发送方，而令牌无论如何都已从发送方删除。

<a id="send-a-task"></a>
### 发送任务

至少有一台电脑已配对时，插件注册 `dispatch_to_computer`，并在每次变化时重新注册，因为其描述列出了已配对的电脑。调用按名称（不区分大小写）或 ID 指定电脑，并携带简短描述和完整任务。

- **Git 仓库任务**：当发起调用的 Session 位于带远程的 Git checkout 中且未指定 `directory` 时，调用会发送缩减为主机和路径的远程 URL（匹配同一仓库的 HTTPS 与 SSH 地址）；可选 `branch` 指定新分支名，`base` 指定拉取并作为起点的远程分支。
- **非 Git / 系统运维 / 办公直连任务**：当本机工作目录不是 Git 仓库（或未配置 `git remote`）、传入了 `directory`、或未指定 `base` 且远端无匹配 Git 仓库时，`dispatch_to_computer` 会自动携带发送方工作区名称 `workspaceName` 或目标 `directory`，受控电脑优先匹配已有同名/同路径工作区，否则自动在本地创建并注册一个对等工作区执行，不再错落进无关项目。
- **远端原生外部 Agent（协议 v2）**：传入可选 `agent`（或在无内置模型的零登录 Session 中派活）时，直接通过 `/v2/tasks/*` 调度受控电脑上已安装的外部 Agent 执行，无需借用发送方模型。

任务通过 `remote-computer` subagent 后端作为后台子 agent 运行，启动后返回任务 ID、子 agent 名称、项目/工作区和分支（非 Git 直连任务分支为空）。任务结束时，父 agent 会收到回答及分支提交统计（Git 任务）或 SHA-256 产物清单（v2 任务）。停止子 agent 会通知 worker 取消对应任务。

`task` 设为已结束任务 ID 时，会把 `prompt` 作为后续消息发送到同一工作区 Session（或延续 v2 `nativeSessionId`）继续执行。

<a id="run-tasks"></a>
### 运行任务

worker 只在接受派活打开时服务任务请求，且每个任务只服务启动它的电脑。若为匹配远程 URL 的 Git 仓库请求，则在对应已打开项目中创建新 worktree 和分支，不修改用户正在编辑的工作树；若为非 Git 直连工作区请求（`remotes: []`、指定 `directory` 或未指定 `base` 的回退），则按路径/名称匹配或自动在 `remoteWorkspaceRoot/<workspaceName>`（或显式绝对路径）创建并注册对等工作区新建 Session 运行（仅当未提供任何名称或路径且无工作区打开时才拒绝）。每个远程 Session 会自动应用受控端配置的远程默认权限（默认「工作区内修改 + ask」，无人值守模式为「完全权限 + never」），默认模式下触发的 `approval/request` 会经 `/v1/approvals/next` 透传回主控端并用 `/v1/approvals/decide` 回传结果。

-----

<a id="borrow-the-senders-model"></a>
### 借用发送方的模型

任务使用发送它的 Session 的模型运行，并沿用该 Session 的推理强度；模型调用使用发送方的凭据，因此费用计入发送方的账号，且没有令牌离开发送方。工具启动任务或后续消息时，会发送模型的 ID、名称、上下文窗口、默认输出上限和推理级别。随后 worker 为发送方提供一条模型路由，名称为 `remote-computer:` 加发送方的 ID，显示为发送方名称后接 `(paired computer)`，并在该路由上为任务的 Session 选择借出的模型。

只有发送方建立连接，因此 worker 会把该路由的每个模型请求排入队列，直到发送方取走。只要至少有一个任务在 worker 上运行，发送方就在那里保持一个等待中的 `/v1/model/next` 请求，最长 `pollWaitMs`。对取走的每个请求，它通过自己的模型服务在借出的模型上运行该请求，把 worker 路由之前的回答归到自己的路由，使其适配器能读取它们的重放状态，并把输出按编号批次逐个发送到 `/v1/model/chunks`。没有输出的请求每隔半个 `pollWaitMs` 仍会收到一个空批次；发送方会重发丢失回复的批次，worker 忽略重复的批次。worker 以 `stop` 回复某个批次（因为其请求已停止或结束）时，发送方停止该请求。停止任务会停止发送方上该任务的请求。

发送方在 `pollWaitMs` 加 `requestTimeoutMs` 的时间内没有取走请求或在请求期间没有动静，以及发送方在此期间被解除配对时，请求以代码 `TRANSPORT` 失败；随后适用 worker 的模型重试策略，重试只在 worker 上发生。发送方模型的失败以该模型失败的形式到达 worker。发送方以代码 `MODEL_UNSUPPORTED` 拒绝它未借出的模型。这些路由只声明文本输入，因此 worker 的模型服务在请求离开 worker 前把图片转为文本占位符。它们不声明系统提示词或工具更新，因此每个请求都携带完整的工具列表。

<a id="protocol-v2"></a>
### 协议 v2：远程原生外部 Agent 与非 Git 目录

在保留 v1 借用模型 + Git worktree 派活流程的同时，worker 还通过 `/v2/*` 端点（`src/v2-wire.ts`、`src/v2-tasks.ts`）提供面向零登录多电脑总控的协议 v2 能力：

- **`POST /v2/agents`**：返回远程电脑本机已探测到的外部 Agent 列表（编程 CLI、办公 Agent 与自定义 CLI），主控可直接调度远程原生 Agent，无需借用发送方模型。
- **`POST /v2/tasks/start` 与 `/v2/tasks/send`**：在远程外部 Agent 上启动或继续多轮任务（跨轮保留 `nativeSessionId`），同时支持 Git 仓库与非 Git 普通本地目录（`workspace: { kind: 'directory', path }`）。
- **`POST /v2/tasks/wait`、`/v2/tasks/cancel`、`/v2/tasks/list`**：等待任务完成、取消运行中任务或查询已持久化的任务列表。
- **SHA-256 产物清单**：任务完成时扫描产出文件并返回 `artifacts` 清单（包含相对路径、字节大小与 SHA-256 摘要）。
- **重启状态恢复**：任务快照与 `nativeSessionId` 映射持久化在 `ctx.credentials`（`v2-tasks`）中，宿主机重启后仍可恢复查询与续跑。

<a id="model-experience"></a>
## 模型体验

### 配对

#### 模型看到的内容

无。配对是用户在其他电脑页面上进行的设置操作，两台电脑之间的请求不携带模型输入。

#### Token 影响

配对不会给任何模型请求增加 token。

#### KV Cache 影响

在已配对电脑变化之前，配对不改变任何请求；变化后工具列表按下一节所述改变。

### 发送任务

#### 模型看到的内容

至少有一台电脑已配对时，模型看到工具 `dispatch_to_computer`，参数为 `computer`、`description`、`prompt`、`task`、`branch` 和 `base`。它的描述列出已配对的电脑，并说明任务在另一台电脑的仓库副本中、在新的 Session 和 worktree 里运行，使用那台电脑的工具和审批，且另一台电脑看不到对话的任何内容。调用返回包含 `computer`、`task`、`agent`、`project` 和 `branch` 的 JSON。任务结束时，父 agent 收到后台 agent 通知，其中包含任务的回答，然后是分支、是否已推送、它的提交、更改的文件，以及留在 worker 上的未提交更改。

#### Token 影响

有电脑已配对时，工具定义给每个请求增加约 400 个 token，否则不增加。每个结束的任务会增加其通知，即 worker 的回答加上最多约 16,000 个字符的 Git 摘要。

#### KV Cache 影响

配对或解除配对一台电脑会改变工具列表，因此每个 Session 的下一个请求从工具定义起无法命中缓存前缀。发送任务及其通知追加到历史中，前缀保持有效。

### 运行任务

#### 模型看到的内容

worker 的模型把任务看作新 Session 的第一条用户消息，该消息以 `This task comes from` 和发送方电脑的名称开头，写明分支和推送命令，最后是发送方写下的任务原文。后续消息作为同一 Session 中的普通用户消息到达。

#### Token 影响

任务消息在任务原文之外增加约 80 个 token。

#### KV Cache 影响

每个任务启动自己的 Session，因此与 worker 用户的 Session 不共享缓存前缀。

### 借用的模型

#### 模型看到的内容

发送方的模型按 worker 构建的原样接收 worker Session 的请求：worker 的系统提示词、工具和历史，图片为文本占位符，每个请求都带完整工具列表。发送方 Session 看不到这些请求；它只看到任务的通知。

#### Token 影响

借用不增加 token：请求属于 worker，发送方不向其添加任何内容。这些 token 计入发送方的账号，而不计入发送方的任何 Session。

#### KV Cache 影响

同一任务的连续请求共享前缀，因为 worker 的 Session 以追加方式增长，所以发送方的提供方可以复用其缓存；它们与发送方 Session 不共享前缀。worker 工具列表的变化会从该请求起改变声明，因为路由发送完整列表。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **只在任务运行期间借出。** 发送方只在它的某个任务在 worker 上运行时收取模型请求，因此用户之后在 worker 上继续任务的 Session 时会得到 `TRANSPORT` 失败，必须在那里另选模型。
- **仅文本。** 借用的模型把图片看作文本占位符，因为发送方无法读取 worker 的附件。
- **发送方不显示的用量。** 任务的模型调用由发送方的账号付费，但发送方的任何 Session 都不统计这些 token。
- **每个模型 ID 一个模型。** 发送方对一个 worker 每个模型 ID 只借出一条路由；它的两个 Session 通过不同提供方使用同一模型 ID 时，借出的是较晚任务的提供方。
- **任务保存在内存中。** 任一应用重启都会结束发送方对其运行中任务的跟踪；worker 的 Session 和分支保留，发送方报告任务丢失。
- **更改通过 Git 传递。** 发送方得到的是分支，而不是文件：worker 推送到它的远程，无法推送的 worker 只把分支留在那台电脑上。
- **配对码携带地址，而非路由。** 位于另一个网络 NAT 之后的 worker 只能通过用户自建的组网连接；插件没有中继。
- **监听器只有一个地址族。** 默认绑定只服务 IPv4；要服务 IPv6 组网地址，请绑定 `::`。
- **无人应答的解除配对。** worker 关闭时移除它的发送方连不上它，因此 worker 会保留令牌哈希，直到其用户撤销该发送方。

-----

<a id="dev-note"></a>
### 开发备注

worker 端是 `src/worker.ts`，发送端是 `src/sender.ts`；两者都在凭据存储的作用域 `urjarvis-remote-workers` 下保存各自的记录（`src/store.ts`），并串行执行写入（`src/serial.ts`）。`src/wire.ts` 是请求与回复格式：POST 携带 JSON 正文，成功时为 `{ result }`，否则为带 4xx 或 500 状态的 `{ error: { code, message } }`，双向都受 `maxBodyBytes` 限制，模型请求则受 `maxModelBytes` 限制。worker 在读取正文前授权请求，并在发送方关闭请求时停止该请求的工作。请求包括携带票据的 `/v1/pair`、`/v1/hello`、`/v1/unpair`，任务请求 `/v1/tasks/start`、`/v1/tasks/send`、`/v1/tasks/wait` 和 `/v1/tasks/cancel`（正文定义在 `src/task-wire.ts`），以及模型请求 `/v1/model/next` 和 `/v1/model/chunks`（正文定义在 `src/model-wire.ts`）；`PROTOCOL_VERSION` 为 1。`src/tls.ts` 用 `selfsigned` 生成身份并锁定它：`probeCertificate` 在配对前读取证书，`pinnedTls` 使其成为唯一的信任锚，并在 `checkServerIdentity` 中检查其指纹。

`src/dispatch.ts` 注册工具和 `remote-computer` 后端；工具通过以 prompt 数组为键的 `WeakMap` 把每个任务交给后端，subagent 服务会把该数组原样传给 `start`。`src/worker-tasks.ts` 基于 `src/session-host.ts` 服务任务请求，后者通过应用的 `sessionController`、`workspaceRegistry` 和 `worktrees` 服务运行任务，应用没有这些服务时拒绝任务。`src/git.ts` 读取远程并汇总任务的分支。`src/model-borrow.ts` 是 worker 的模型适配器，其路由由 `WorkerTasks` 借出并选择；`src/model-lend.ts` 是发送方的收取循环，`src/dispatch.ts` 在任务的第一次借出时启动它，在最后一次借出结束时停止它。

设置页面位于 `src/client/`：`mount.ts` 挂载 Remote，把 `watch` 的结果写入 `store.ts`，并注册页面及其图标；`RemoteWorkersSection.tsx` 根据 store 绘制页面，`locales.ts` 在命名空间 `urjarvis.remoteWorkers` 下保存八种语言的文案。

`tests/remote-workers.spec.ts` 通过 Loader 启动两个组合，经 loopback 配对，并在配对变化中跟随 `watch`；`tests/edges.spec.ts` 覆盖解析、行为异常的假 worker、永不完成的握手、配置以及非主人调用方。`tests/tasks.spec.ts` 让一个 agent 栈组合与自身配对，并在真实 worktree 中以真实 agent 轮次运行任务；它替代应用的 Session 控制器和工作区注册表（`tests/tasks-composition.ts`）。`tests/tasks-edges.spec.ts` 覆盖拒绝、返回乱码、遗忘或停止应答的假 worker，被停止的子 agent，格式错误的任务请求，缺少这些服务的应用，以及发送方针对假 worker 的借出流程（`tests/fake-worker.ts`）。`tests/models.spec.ts` 覆盖真实模型服务上 worker 的模型适配器以及模型请求正文。`tests/section.client.spec.tsx` 和 `tests/mount.client.spec.ts` 在 jsdom 中覆盖页面及其挂载。录制 Session 用例 `snapshots/session/urjarvis-remote-computer-unreachable` 固定了只有一台已配对电脑时工具的 schema，以及那台电脑不应答时模型看到的错误。
