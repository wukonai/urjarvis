---
description: "位于 dsh-base 与 dsh-web-app 之上的贾维斯 profile 层：品牌、BYOK 模型设置、Office、浏览器与跨电脑工作流行，并关闭手机账号登录与遥测。"
kind: "package-bundle"
---

# @urjarvis/dsh-jarvis-bundle

[English](README.md) | 中文

## 概述

本 bundle 把桌面 profile 变为贾维斯（URJARVIS）。桌面应用依次加载 `dsh-base`、`dsh-web-app`、上游可选的 `@deepseek-ai/dsh-experimental-forge-bundle`（worktree、变更视图、拉取请求状态），然后加载本 bundle；后加载的行会替换先前具有相同 id 的行，因此上游 bundle 保持不变。它应用贾维斯品牌，保留模型设置页的 BYOK 自定义模型配置，关闭手机账号登录门禁与遥测，并添加浏览器、Office、worktree worker、议题接入、审查循环、设计模式与跨电脑派活工具。只有贾维斯桌面 profile（`apps/desktop/src/jarvis-brand.ts`）加载它。

## 目录

- [使用本包](#use-this-package)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

`apps/desktop/src/project-manager.ts` 在上游 Web bundle 之后追加 `apps/desktop/src/jarvis-brand.ts` 中 `bundles` 指定的 bundle，`apps/desktop/src/jarvis-profile-bundles.ts` 会为在某个版本列出品牌 bundle 之前创建的 profile 添加一次该 bundle。本 bundle 的 `cordis.patch.yml` 修改以下行：

- **品牌。** 关闭 `ui-brand-official`，改为加载 `@urjarvis/dsh-client-ui-brand-jarvis`。
- **遥测。** 关闭 DeepSeek 的遥测行：`session-telemetry-otel`、`desktop-product-telemetry` 与 `product-analytics`。
- **账号与模型（BYOK + 双区云端）。** 关闭 DeepSeek 的手机账号登录行（`deepseek-account`、`llm-deepseek-account`、`web-search-deepseek`、`ui-settings-account`、`ui-account-notifications`），保持 `ui-settings-models`（`credentialOnboarding: false`）、`llm-pi-ai`、`llm-deepseek` 与 `web-deepseek-api` 启用以支持在**设置 → 模型**中自由配置 BYOK 自有密钥与本地模型，同时挂载 `@urjarvis/dsh-account`（`urjarvis-account`）与 `@urjarvis/dsh-llm-urjarvis`（`llm-urjarvis`），在零启动强制登录的前提下提供可选的双区贾维斯云端接入（`wukonai.com` 国际区 OAuth 2.0 + PKCE 与 `wukonai.cn` 中国大陆短信手机号登录）。
- **浏览器。** 加载 `browser-use` 与 `@urjarvis/dsh-browser-urjarvis`，后者在本机自带的 Edge 或 Chrome 上运行 DeepSeek 的 Playwright 提供方，不下载任何内容。
- **Office。** 加载 `@urjarvis/dsh-genoffice`，即 GenOffice 基于其附带包提供的 docx、xlsx 与 pptx 工具。DeepSeek 的 `office_render` 与 `office_convert` 仍是查看页面和转换为 PDF 的方式。
- **Worker。** 加载 `@urjarvis/dsh-worktree-workers`，其 `delegate_in_worktree` 工具在独立的 Git worktree 与分支中启动 worker agent。它使用 forge bundle 的 worktree 服务，因此 forge bundle 关闭时没有该工具。
- **审查循环。** 加载 `@urjarvis/dsh-review-loop`，它为 Session 面板中每张打开的拉取请求卡片添加一个按钮。该按钮把失败的检查（附带失败的 GitHub Actions 作业日志摘录）或未解决的审查讨论放入 Session agent 的聊天输入框。Session 检出的变更视图中的一个按钮会用 Session 当前的模型起草提交信息或新的变更请求，并放入空的聊天输入框，供用户检查后发送。在同一视图中保存的行批注保留在 Session 日志中对应行之下，作为一条消息发给 agent，并在 agent 的轮次完成时标记为已处理。它使用 forge bundle 的 forge 服务与 forge 面板，因此 forge bundle 关闭时不加载。
- **任务接入。** 加载 `@urjarvis/dsh-task-intake`，它在侧边栏添加一个 Issues 页面。该页面通过用户的 `gh` 列出某个 Workspace 仓库中打开的 GitHub issue，或列出用户在该页面连接的个人 API 密钥下打开的 Linear issue。开始操作会打开该 Workspace 的新 Session，带有在以 issue 命名的分支（Linear issue 使用 Linear 自己的分支名）上的 worktree 请求，以 issue 作为标题，并在输入框中起草一条包含 issue URL 的首条消息供用户发送。它使用 forge bundle 的 forge 服务与 forge 面板，因此 forge bundle 关闭时不加载。
- **设计模式。** 加载 `@urjarvis/dsh-design-mode`，它在桌面应用中为输入框添加一个选取按钮。该按钮在右侧边栏浏览器显示的页面中启用 Orca 的元素选取器；被点击的元素以引用形式进入输入框，附带页面 URL、选择器、React 源码位置与文本，用户的评论跟在其后。Web 应用的边栏浏览器无法注入脚本，因此 Web 输入框没有该按钮。
- **远程 worker。** 加载 `@urjarvis/dsh-remote-workers`，把本机与局域网或覆盖网络（例如 Tailscale）上的其他计算机配对，可通过左侧栏**多电脑派活**页面、聊天输入框派活菜单以及**设置 → 其他电脑**直接管理与派发。接受已配对计算机的任务默认关闭，用户开启后才在端口 47615 上监听。配对期间，`dispatch_to_computer` 工具向对方发送任务，在对方电脑同一仓库的新 worktree 中运行 Session，并在不暴露 API 密钥的前提下借用发送方 Session 的模型。

-----

<a id="model-experience"></a>
## 模型体验

### 服务与模型身份

#### 模型看到的内容

该 profile 省略默认的 Harness 身份，并把 `{{model}}` 展开为所选模型 ID。

##### 贾维斯人设

```markdown
You are 贾维斯智能体 (URJARVIS Agent), a coding agent. The selected model is `{{model}}`. When asked what you are or what model you use, name the selected model and explain that 贾维斯智能体 provides the service. Do not guess the upstream model or provider behind a model alias.
```

#### Token 影响

人设与所选模型 ID 取代每个请求中两句默认身份文本。

#### KV Cache 影响

模型选择相同时，渲染后的人设保持稳定。不同的模型 ID 会在提示词开头附近改变内容，并可能使前缀复用失效。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 配套的贾维斯 Bot（`jarvis/bot/`）作为独立服务栈运行，不作为本桌面 bundle 内的 Cordis 行挂载。

-----

<a id="dev-note"></a>
### 开发备注

`tests/patch.spec.ts` 按加载顺序叠加四个补丁文件并检查得到的行，包括每个行 id 只出现一次。
