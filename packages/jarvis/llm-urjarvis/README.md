---
description: "The URJARVIS Cloud model route: connects signed-in dual-region URJARVIS accounts (wukonai.com and wukonai.cn) to /v1/messages while coexisting with BYOK providers."
kind: "package-reference"
---

# @urjarvis/dsh-llm-urjarvis

English | [中文](README.zh.md)

## Summary

This plugin registers the model route `urjarvis`, displayed as `URJARVIS Cloud` in the model selector. It reads the signed-in account's model catalog through `urjarvisAccount` and sends each request through DeepSeek Harness's Messages adapter to the active region's `/v1/messages` gateway (`https://wukonai.com` or `https://wukonai.cn`) with the account's session token. While signed out it lists no cloud models and leaves user-configured BYOK providers (`llm-pi-ai`, `llm-deepseek`, local endpoints) completely unaffected.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The plugin injects `llm` and `urjarvisAccount`.

| Config | Default | Meaning |
|:--|:--|:--|
| `maxTokens` | `16384` | Output cap per request. |
| `defaultContextWindow` | `128000` | Context capacity assumed for every catalog model, which states none. |
| `thinking` | `enabled` | `enabled` offers the thinking efforts Off, Low, High and Max under the composer; `disabled` offers Off only. |
| `reasoningEffort` | `off` | Effort of a conversation that has not picked one. |
| `catalogMaxAgeMs` | `300000` | Re-read the catalog after this time in milliseconds. |
| `adoptDefaultModel` | `true` | Adopt the catalog's default model only when no BYOK provider is saved as the default; existing BYOK selections are never overwritten. |

The model selector shows each catalog model with its price badge, such as `¥2/8/M` or `$2/8/M`. A request to `urjarvis` made while signed out fails with `ACCOUNT_SIGN_IN_REQUIRED` and asks the interface to open the sign-in dialog; a session rejected with HTTP 401 is removed and fails with `ACCOUNT_TOKEN_INVALID`.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

`src/catalog.ts` parses the gateway's catalog, keeps enabled models in gateway order, and converts each entry into a Messages adapter model. `src/index.ts` registers the route via `registerDeepSeekProvider` from `@deepseek-ai/dsh-llm-deepseek`, resolves `account.origin` dynamically for the active cloud region, refreshes the catalog on sign-in, clears it on sign-out, and sends bearer headers strictly to `account.origin`.

-----

<a id="model-experience"></a>
## Model Experience

### URJARVIS request

#### What the model sees

The selected catalog model receives the request that `@deepseek-ai/dsh-llm-deepseek`'s Messages adapter assembles: the harness system prompt, message history, and tool schemas, with no route-authored prompt text. The thinking effort is sent as `output_config.effort`, which the gateway passes to OpenAI-family upstreams as `reasoning_effort`; Off sends `thinking: {type: "disabled"}`.

#### Token effect

The gateway's upstream model tokenizes the request and bills the signed-in cloud account's balance; `maxTokens` caps each reply.

#### KV Cache effect

Prefix reuse depends on the upstream model the gateway routes to; changing the model or the thinking effort selects a different request configuration and may prevent reuse.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Uniform context window fallback.** The gateway catalog schema `1.0.0` states no per-model context window, so every catalog model reports `defaultContextWindow` tokens.
- **Images from capability tags.** A model accepts image blocks only when its catalog capabilities include `vision`, `image`, `images`, or `multimodal`.

-----

<a id="dev-note"></a>
### Dev Note

`tests/route.spec.ts` verifies the route against `UrjarvisAccount` and a loopback fake gateway: catalog loading on sign-in, preservation of existing BYOK default selections, placeholder upgrade when unconfigured, `/v1/messages` streaming with bearer auth and reasoning effort, and session invalidation on HTTP 401.
