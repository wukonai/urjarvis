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

No system-prompt text or model-visible tool definition; only transcripts inserted into the user draft or Freefall voice turns reach the model.
