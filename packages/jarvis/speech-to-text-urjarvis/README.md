---
description: "OpenAI-compatible cloud and custom-gateway speech recognition provider (`qwen3-asr-1.7b`) for `ctx.speechToText`."
kind: "package-reference"
---

# @urjarvis/dsh-speech-to-text-urjarvis

English | [中文](README.zh.md)

## Summary

`@urjarvis/dsh-speech-to-text-urjarvis` registers an OpenAI-compatible `/v1/audio/transcriptions` recognizer into `ctx.speechToText`, defaulting to `qwen3-asr-1.7b`. It supports either an explicit `baseURL` + `apiKeyEnv` gateway (such as `https://api.wukonai.cn/v1`) or automatic credential fallback through `ctx.urjarvisAccount`, letting Web/Desktop voice input and `@urjarvis/dsh-friday` share the same remote ASR backend.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount alongside `@deepseek-ai/dsh-experimental-speech-to-text` to expose `urjarvis-asr`.

```yaml
- id: speech-to-text-urjarvis
  name: '@urjarvis/dsh-speech-to-text-urjarvis'
  config:
    baseURL: https://api.wukonai.cn/v1
    apiKeyEnv: URJARVIS_ASR_API_KEY
    model: qwen3-asr-1.7b
```

When `baseURL` and `apiKeyEnv` are omitted, requests target `${urjarvisAccount.origin}/v1/audio/transcriptions` with the signed-in session token.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

[`src/index.ts`](src/index.ts) validates 16 kHz mono PCM16 WAV input via `@deepseek-ai/dsh-experimental-speech-to-text/wave`, encodes `multipart/form-data` (`file`, `model`, optional `language` and `prompt` hotwords) as a raw `Uint8Array`, validates `https://` or loopback `http://` endpoints without embedded credentials, and maps HTTP status codes to structured `SpeechTranscriptionError` codes.

</details>

-----

<a id="model-experience"></a>
## Model Experience

### Transcription Provider Contributions

#### What the model sees

No system-prompt section or model-visible tool definition is registered by `ctx.speechToText`; only transcript text the user inserts into the composer draft or Freefall voice turns reaches the model as ordinary user input.

#### Token effect

Zero tokens on any model request; only the user-confirmed transcript text itself enters the conversation.

#### KV Cache effect

None; the provider sends no content to a model request and changes no Session history on its own.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Remote recognition requires network access.** Requests go to the configured OpenAI-compatible gateway or the signed-in URJARVIS account origin; offline machines cannot transcribe.
- **Credentials are refused in URLs.** Endpoints with embedded credentials are rejected; use environment or account-provided credentials.
- **No on-device model.** The package performs no local inference and depends on the remote ASR backend.

-----

<a id="dev-note"></a>
### Dev Note

`src/index.ts` owns the recognizer registration; `tests/urjarvis-asr.spec.ts` covers request construction, endpoint validation, and credential fallback.
