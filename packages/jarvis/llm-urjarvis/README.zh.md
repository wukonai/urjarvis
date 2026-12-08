---
description: "贾维斯云端模型路由：将已登录的双区贾维斯账号（wukonai.com 与 wukonai.cn）接入 /v1/messages，并与 BYOK 自有密钥提供方共存。"
kind: "package-reference"
---

# @urjarvis/dsh-llm-urjarvis

[English](README.md) | 中文

## 概述

本插件注册模型路由 `urjarvis`，在模型选择器中显示为 `URJARVIS Cloud`。它通过 `urjarvisAccount` 读取已登录账号的模型目录，并经由 DeepSeek Harness 的 Messages 适配器，携带会话 token 将请求发送至当前所属区域的 `/v1/messages` 网关（`https://wukonai.com` 或 `https://wukonai.cn`）。未登录时它不列出云端模型，且完全不影响用户自行配置的 BYOK 提供方（`llm-pi-ai`、`llm-deepseek` 与本地端点）。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

本插件注入 `llm` 与 `urjarvisAccount`。

| 配置 | 默认值 | 含义 |
|:--|:--|:--|
| `maxTokens` | `16384` | 每个请求的输出上限。 |
| `defaultContextWindow` | `128000` | 为每个目录模型假定的上下文容量，目录本身不声明该值。 |
| `thinking` | `enabled` | `enabled` 在输入框下方提供思考强度 Off、Low、High 与 Max；`disabled` 只提供 Off。 |
| `reasoningEffort` | `off` | 尚未选择思考强度的会话所用的默认强度。 |
| `catalogMaxAgeMs` | `300000` | 超过该毫秒数后重新读取目录。 |
| `adoptDefaultModel` | `true` | 仅在尚未将任何 BYOK 提供方保存为默认模型时采用目录默认模型；绝不覆盖已有的 BYOK 选择。 |

模型选择器为每个目录模型显示其价格徽标，例如 `¥2/8/M` 或 `$2/8/M`。未登录时向 `urjarvis` 发起请求会以 `ACCOUNT_SIGN_IN_REQUIRED` 失败并唤起登录对话框；网关以 HTTP 401 拒绝的会话会被移除并以 `ACCOUNT_TOKEN_INVALID` 失败。

-----

<a id="understand-the-implementation"></a>
## 理解实现

`src/catalog.ts` 解析网关目录，按网关排序保留启用模型，并转换为 Messages 适配器模型。`src/index.ts` 通过 `@deepseek-ai/dsh-llm-deepseek` 的 `registerDeepSeekProvider` 注册路由，针对当前云端区域动态解析 `account.origin`，登录时刷新目录、退出时清空目录，并严格仅向 `account.origin` 发送 Bearer 请求头。

-----

<a id="model-experience"></a>
## 模型体验

### 贾维斯请求

#### 模型看到的内容

所选目录模型接收 `@deepseek-ai/dsh-llm-deepseek` 的 Messages 适配器组装的请求：harness 系统提示词、消息历史与工具 schema，不包含路由额外编写的提示词文本。思考强度以 `output_config.effort` 发送，网关将其作为 `reasoning_effort` 传给 OpenAI 系列上游；Off 发送 `thinking: {type: "disabled"}`。

#### Token 影响

网关的上游模型对请求进行分词，并从已登录云端账号余额计费；`maxTokens` 限制单次回复上限。

#### KV Cache 影响

前缀复用取决于网关路由到的上游模型；切换模型或思考强度会改变请求配置并可能阻止前缀复用。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **统一上下文窗口回退值。** 网关目录 schema `1.0.0` 未声明单模型上下文窗口，因此每个目录模型均报告 `defaultContextWindow` 个 token。
- **图像能力取决于能力标签。** 仅当目录能力标签包含 `vision`、`image`、`images` 或 `multimodal` 时，模型才接收图像输入块。

-----

<a id="dev-note"></a>
### 开发备注

`tests/route.spec.ts` 结合 `UrjarvisAccount` 与回环模拟网关验证该路由：登录后读取目录、保留已有 BYOK 默认模型不被覆盖、未配置时升级占位默认模型、携带 Bearer 凭据与思考强度流式请求 `/v1/messages`，以及收到 HTTP 401 时自动登出。
