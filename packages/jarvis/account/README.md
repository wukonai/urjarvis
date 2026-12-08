---
description: "URJARVIS edition-locked cloud account: separate Global OAuth 2.0 + PKCE edition (wukonai.com) and Mainland China SMS/phone edition (wukonai.cn), with zero forced startup login."
kind: "package-reference"
---

# @urjarvis/dsh-account

English | [中文](README.zh.md)

## Summary

This plugin provides the `urjarvisAccount` service for optional URJARVIS Cloud access sealed per distribution edition (`URJARVIS_EDITION`) without embedding any OAuth client secrets in the open-source binary: the Global edition (`https://wukonai.com`, OAuth 2.0 + PKCE with Google, Microsoft, and Apple; strictly prepaid credits with no free trial) and the Mainland China edition (`https://wukonai.cn`, phone/password login, SMS verification, CNY QR top-up, and enterprise invitation redeem). Startup never forces a sign-in modal open, leaving local workspaces and BYOK providers usable immediately.

## Table of Contents

- [Use this package](#use-this-package)
- [Gateway OAuth 2.0 + PKCE protocol](#gateway-oauth-protocol)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The Host plugin injects the credential store and registers `urjarvisAccount`; `@urjarvis/dsh-jarvis-bundle` mounts it as `urjarvis-account`.

| Config | Default | Meaning |
|:--|:--|:--|
| `origin` | `''` | Single-origin override for local tests or self-hosted gateways; empty uses `cnOrigin` and `globalOrigin`. |
| `cnOrigin` | `https://wukonai.cn` | Mainland China gateway origin serving `/api/urjarvis` and `/v1/messages`. |
| `globalOrigin` | `https://wukonai.com` | Global gateway origin serving `/api/urjarvis` (OAuth 2.0 + PKCE) and `/v1/messages`. |
| `region` | `undefined` | Locked edition (`'global'` or `'cn'`); defaults to `URJARVIS_EDITION` (sealed into each installer) or `'global'` when unset. |
| `globalBillingUrl` | `''` | Web billing URL for Global prepaid credit top-ups; defaults to `${globalOrigin}/billing`. |
| `allowLoopbackHttp` | `false` | Allow `http:` for a loopback origin during local development and tests. |
| `requestTimeoutMs` | `15000` | Deadline of each gateway HTTP request in milliseconds. |
| `renewBeforeMs` | `300000` | Renew the session when less than this many milliseconds remain. |
| `renewRetryMs` | `60000` | Wait before retrying a renewal that could not reach the gateway. |
| `oauthTimeoutMs` | `300000` | Maximum milliseconds to keep the local loopback OAuth callback listener open. |

The Remote methods are `getState`, `startOAuth`, `cancelOAuth`, `signIn`, `register`, `sendSmsCode`, `resetPassword`, `changePassword`, `joinEnterprise`, `refresh`, `recharge`, `rechargeStatus`, and `signOut`, plus the `watch` and `signInRequests` streams. Host plugins call `requestCredential` for per-request bearer headers and `modelCatalog` for the locked edition's model catalog.

-----

<a id="gateway-oauth-protocol"></a>
## Gateway OAuth 2.0 + PKCE protocol

Global sign-in uses RFC 7636 (`S256`) and an ephemeral `127.0.0.1` loopback HTTP listener (`http://127.0.0.1:<port>/auth/callback`):

1. **Authorization start (`GET /api/urjarvis/oauth/start`).** The Host opens `${globalOrigin}/api/urjarvis/oauth/start?provider=<google|microsoft|apple>&redirect_uri=<loopback>&state=<base64url>&code_challenge=<S256>&code_challenge_method=S256&client=urjarvis-desktop` in the system browser.
2. **Loopback redirect (`GET /auth/callback`).** After upstream provider consent, the gateway redirects the browser to `redirect_uri?code=<one_time_code>&state=<state>` (or `?error=<code_or_cancelled>&state=<state>`). The Host verifies `state` in constant time.
3. **Code exchange (`POST /api/urjarvis/oauth/exchange`).** The Host posts JSON `{ "provider": "google", "code": "<one_time_code>", "code_verifier": "<pkce_verifier>", "redirect_uri": "<loopback>" }` and receives `{ "success": true, "data": { "session_token": "urj_session_v2_...", "session_expires_at": 1700003600, "effective_at": 1700000000, "user_id": "urj_...", "email": "alice@example.com", "display_name": "Alice", "auth_provider": "google", "plan": "free", "quota_remaining": 0, "account_kind": "personal" } }`.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

- `src/gateway.ts` speaks `/api/urjarvis/*` for both regions and normalizes refusals into coded `GatewayError` values.
- `src/oauth.ts` generates PKCE verifiers/challenges and runs the ephemeral `127.0.0.1` callback HTTP server with strict `state` validation and automatic teardown.
- `src/index.ts` stores one versioned session record (`urjarvis-account/default`) carrying its `region` and `origin`, renews it before expiry, and aborts `revoked` signals on sign-out or HTTP 401.
- `src/client/` renders the edition-locked sign-in dialog, sidebar launcher, and Account settings page across eight UI languages (`src/client/locales.ts`), never exposing cross-edition gateways or region switchers.

-----

<a id="model-experience"></a>
## Model Experience

None, as the account supplies request headers and a model catalog that model routes use; it adds no model input, tools, or Session events.

#### KV Cache effect

None; the plugin assembles no provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Strict edition isolation.** Each packaged installer is sealed to either `'global'` (`wukonai.com`) or `'cn'` (`wukonai.cn`), refuses cross-edition RPC calls with `edition_locked`, and discards stored sessions from another edition; BYOK providers remain active regardless of cloud sign-in state.
- **External billing for Global accounts.** Global accounts manage prepaid credits in the system browser at `wukonai.com/billing` rather than through an in-app CNY QR order dialog.

-----

<a id="dev-note"></a>
### Dev Note

`tests/fake-gateway.ts` serves both Mainland China phone/SMS routes and Global `/api/urjarvis/oauth/exchange` on loopback ports. `tests/account.spec.ts`, `tests/gateway.spec.ts`, `tests/membership.spec.ts`, and `tests/client.spec.tsx` cover PKCE code exchange, state-mismatch rejection, zero-popup startup, CNY recharge polling, enterprise redeem, and cross-edition isolation.
