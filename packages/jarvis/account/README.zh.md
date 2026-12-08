---
description: "贾维斯分版本隔离云端账号：独立的国际版 OAuth 2.0 + PKCE 登录（wukonai.com）与中国大陆版短信手机号登录（wukonai.cn），启动零强制弹窗。"
kind: "package-reference"
---

# @urjarvis/dsh-account

[English](README.md) | 中文

## 概述

本插件提供 `urjarvisAccount` 服务，在不向开源二进制内置任何 OAuth 客户端密钥的前提下按发行版本（`URJARVIS_EDITION`）严格隔离连接贾维斯云网关：国际版（`https://wukonai.com`，支持 Google、Microsoft、Apple 的 OAuth 2.0 + PKCE 浏览器登录，严格采用预充值额度制且不提供免费试用）与中国大陆版（`https://wukonai.cn`，支持手机号密码登录、短信验证注册与改密、人民币扫码充值与企业邀请码加入）。启动时绝不强制弹出登录框，本地工作区与 BYOK 自有密钥可立即使用。

## 目录

- [使用本包](#use-this-package)
- [网关 OAuth 2.0 + PKCE 协议](#gateway-oauth-protocol)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

Host 插件注入凭据存储并注册 `urjarvisAccount`；`@urjarvis/dsh-jarvis-bundle` 以 `urjarvis-account` 挂载它。

| 配置 | 默认值 | 含义 |
|:--|:--|:--|
| `origin` | `''` | 本地测试或自托管单网关部署的单 origin 覆盖项；为空时分别使用 `cnOrigin` 与 `globalOrigin`。 |
| `cnOrigin` | `https://wukonai.cn` | 提供 `/api/urjarvis` 与 `/v1/messages` 的中国大陆网关 origin。 |
| `globalOrigin` | `https://wukonai.com` | 提供 `/api/urjarvis`（OAuth 2.0 + PKCE）与 `/v1/messages` 的国际网关 origin。 |
| `region` | `undefined` | 锁定的发行版本（`'global'` 或 `'cn'`）；默认读取安装包封入的 `URJARVIS_EDITION`，未设置时取 `'global'`。 |
| `globalBillingUrl` | `''` | 国际区预充值额度管理网页地址；默认取 `${globalOrigin}/billing`。 |
| `allowLoopbackHttp` | `false` | 本地开发与测试期间允许回环地址使用 `http:`。 |
| `requestTimeoutMs` | `15000` | 每次网关 HTTP 请求的超时时间（毫秒）。 |
| `renewBeforeMs` | `300000` | 会话剩余有效期少于该毫秒数时自动续期。 |
| `renewRetryMs` | `60000` | 无法连上网关时重试续期前的等待毫秒数。 |
| `oauthTimeoutMs` | `300000` | 本地回环 OAuth 回调监听器保持等待的最大毫秒数。 |

Remote 方法包括 `getState`、`startOAuth`、`cancelOAuth`、`signIn`、`register`、`sendSmsCode`、`resetPassword`、`changePassword`、`joinEnterprise`、`refresh`、`recharge`、`rechargeStatus` 与 `signOut`，外加 `watch` 与 `signInRequests` 流。Host 插件调用 `requestCredential` 获取单次请求的 Bearer 请求头，并调用 `modelCatalog` 读取锁定版本的模型目录。

-----

<a id="gateway-oauth-protocol"></a>
## 网关 OAuth 2.0 + PKCE 协议

国际区登录遵循 RFC 7636（`S256`）并使用临时 `127.0.0.1` 回环 HTTP 监听器（`http://127.0.0.1:<port>/auth/callback`）：

1. **发起授权（`GET /api/urjarvis/oauth/start`）。** Host 在系统浏览器打开 `${globalOrigin}/api/urjarvis/oauth/start?provider=<google|microsoft|apple>&redirect_uri=<loopback>&state=<base64url>&code_challenge=<S256>&code_challenge_method=S256&client=urjarvis-desktop`。
2. **回环回调（`GET /auth/callback`）。** 上游身份提供方授权完成后，网关将浏览器重定向至 `redirect_uri?code=<one_time_code>&state=<state>`（或 `?error=<code_or_cancelled>&state=<state>`）。Host 以常量时间比对 `state`。
3. **置换会话（`POST /api/urjarvis/oauth/exchange`）。** Host 发送 JSON `{ "provider": "google", "code": "<one_time_code>", "code_verifier": "<pkce_verifier>", "redirect_uri": "<loopback>" }`，网关返回 `{ "success": true, "data": { "session_token": "urj_session_v2_...", "session_expires_at": 1700003600, "effective_at": 1700000000, "user_id": "urj_...", "email": "alice@example.com", "display_name": "Alice", "auth_provider": "google", "plan": "free", "quota_remaining": 0, "account_kind": "personal" } }`。

-----

<a id="understand-the-implementation"></a>
## 理解实现

- `src/gateway.ts` 封装双区 `/api/urjarvis/*` 请求，并将拒绝响应转换为带错误码的 `GatewayError`。
- `src/oauth.ts` 生成 PKCE 校验对并运行临时 `127.0.0.1` 回调 HTTP 服务，负责严格 `state` 校验与自动释放。
- `src/index.ts` 保存携带 `region` 与 `origin` 的版本化会话记录（`urjarvis-account/default`），到期前自动续期，并在退出登录或收到 HTTP 401 时中止 `revoked` 信号。
- `src/client/` 提供按发行版本锁定的登录对话框、侧边栏账号入口与账号设置页，内置八语种界面文案（`src/client/locales.ts`），绝不跨版本展示另一区网关或区域切换开关。

-----

<a id="model-experience"></a>
## 模型体验

无，因为账号插件仅向模型路由提供请求头与模型目录，不添加任何模型输入、工具或 Session 事件。

#### KV Cache 影响

无；本插件不组装任何模型提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **发行版本严格隔离。** 每个安装包在构建时封死为 `'global'`（`wukonai.com`）或 `'cn'`（`wukonai.cn`），以 `edition_locked` 拒绝跨版本 RPC 请求并丢弃异区会话缓存；BYOK 自有密钥提供方不受云端登录状态影响始终可用。
- **国际区通过外部网页充值。** 国际区账号在系统浏览器打开 `wukonai.com/billing` 管理预充值额度，不使用应用内人民币扫码充值弹窗。

-----

<a id="dev-note"></a>
### 开发备注

`tests/fake-gateway.ts` 在回环端口上同时模拟中国大陆手机号短信路由与国际区 `/api/urjarvis/oauth/exchange`。`tests/account.spec.ts`、`tests/gateway.spec.ts`、`tests/membership.spec.ts` 与 `tests/client.spec.tsx` 覆盖 PKCE 置换、state 不匹配拒绝、零弹窗启动、人民币充值轮询、企业邀请码与跨版本隔离。
