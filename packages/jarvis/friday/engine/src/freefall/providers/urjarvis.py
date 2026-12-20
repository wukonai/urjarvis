"""URJARVIS (贾维斯) provider: routes Freefall turns through URJARVIS's loopback
model proxy (supporting both URJARVIS Cloud dual-region models and BYOK vision
models) or an explicit wukonai.com / wukonai.cn gateway endpoint.

Model specs:
  urjarvis:default              use URJARVIS's currently selected default model
  urjarvis:<provider>/<model>   target a specific URJARVIS provider and model
"""

from __future__ import annotations

import os
from typing import Sequence
from urllib.parse import urlsplit

from ..config import _is_loopback
from ..redact import redact_provider_text
from ._http import sse_json
from .base import Frame, Message, ProviderError, StreamTiming, ToolSpec
from .openai_compatible import OpenAICompatibleProvider

ALLOWED_HTTPS_HOSTS = frozenset(
    {
        "wukonai.com",
        "www.wukonai.com",
        "api.wukonai.com",
        "wukonai.cn",
        "www.wukonai.cn",
        "api.wukonai.cn",
    }
)


def validate_urjarvis_url(url: str) -> str:
    """Validate and normalize the URJARVIS proxy or gateway base URL.

    Security invariant: allow only loopback ``http://`` (127.0.0.1, ::1,
    localhost) or ``https://`` on loopback / official wukonai.* domains unless
    ``FREEFALL_ALLOW_CLEARTEXT_BASE_URL=1`` is explicitly set for testing.
    Never allow embedded URL credentials.
    """
    raw = (url or "").strip().rstrip("/")
    if not raw:
        raise ProviderError("no URJARVIS base URL (set FREEFALL_URJARVIS_BASE_URL)")
    try:
        parts = urlsplit(raw)
        host = (parts.hostname or "").strip("[]").lower().rstrip(".")
        _ = parts.port
    except ValueError:
        raise ProviderError("URJARVIS base URL is not a valid URL") from None
    if parts.username is not None or parts.password is not None or "@" in parts.netloc:
        raise ProviderError("URJARVIS base URL must not contain credentials")
    if parts.scheme not in ("http", "https") or not host:
        raise ProviderError("URJARVIS base URL must be http:// or https://")
    if parts.scheme == "http":
        cleartext_ok = os.environ.get("FREEFALL_ALLOW_CLEARTEXT_BASE_URL") == "1"
        if not _is_loopback(host) and not cleartext_ok:
            raise ProviderError(
                f"URJARVIS base URL uses cleartext http:// to {host!r}; only loopback http:// or https:// is allowed"
            )
    elif not (_is_loopback(host) or host in ALLOWED_HTTPS_HOSTS):
        raise ProviderError(f"URJARVIS https:// host {host!r} is not in the URJARVIS allowlist")
    return raw


class UrjarvisProvider(OpenAICompatibleProvider):
    vendor = "urjarvis"

    def __init__(self, model: str, api_key: str | None, base_url: str, *, reasoning_effort: str = ""):
        resolved_model = (model or "default").strip() or "default"
        super().__init__(resolved_model, api_key, base_url, vendor="urjarvis", reasoning_effort=reasoning_effort)

    def headers(self) -> dict[str, str]:
        if not self._key:
            raise ProviderError("no URJARVIS bearer token (set FREEFALL_URJARVIS_TOKEN)")
        return {"content-type": "application/json", "authorization": f"Bearer {self._key}"}

    def payload(self, messages: list[Message], images: Sequence[Frame], max_tokens: int) -> dict:
        p = super().payload(messages, images, max_tokens)
        p.pop("stream_options", None)
        return p

    async def stream(
        self,
        messages: list[Message],
        *,
        images: Sequence[Frame] = (),
        tools: Sequence[ToolSpec] = (),
        max_tokens: int = 2048,
    ):
        base = validate_urjarvis_url(self.base_url)
        if not self._key:
            raise ProviderError("no URJARVIS bearer token (set FREEFALL_URJARVIS_TOKEN)")
        self.timing = StreamTiming()
        async for ev in sse_json(
            f"{base}/chat/completions",
            headers=self.headers(),
            payload=self.payload(messages, images, max_tokens),
            timing=self.timing,
            base_url=base,
        ):
            if "error" in ev:
                err = ev["error"]
                msg = err.get("message", "") if isinstance(err, dict) else str(err)
                raise ProviderError(f"urjarvis error: {redact_provider_text(msg)[:200]}")
            for choice in ev.get("choices") or []:
                text = (choice.get("delta") or {}).get("content")
                if text:
                    self.timing.mark_token()
                    yield text
            usage = ev.get("usage")
            if usage:
                self.timing.input_tokens = usage.get("prompt_tokens")
                self.timing.output_tokens = usage.get("completion_tokens")
        self.timing.mark_done()


def create(model: str, config) -> UrjarvisProvider:
    base_url = config.base_url_unchecked("urjarvis")
    if base_url:
        base_url = validate_urjarvis_url(base_url)
    return UrjarvisProvider(
        model,
        config.api_key("urjarvis"),
        base_url,
        reasoning_effort=getattr(config, "reasoning_effort", ""),
    )
