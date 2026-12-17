"""Tests for the URJARVIS (`urjarvis:`) model provider and egress integration."""

from __future__ import annotations

import asyncio
import json

import httpx
import pytest

from freefall.config import Config
from freefall.providers import _http, get_provider
from freefall.providers.base import Message, ProviderError
from freefall.safety import egress
from freefall.types import Frame

FRAME = Frame(b"jpg", 4, 2, 0.0)
MSGS = [Message("system", "sys"), Message("user", "do it")]


def sse(events):
    body = "".join(f"data: {json.dumps(e)}\n\n" for e in events) + "data: [DONE]\n\n"
    return httpx.Response(200, content=body.encode(), headers={"content-type": "text/event-stream"})


@pytest.fixture
def mock(monkeypatch):
    seen = []

    def install(handler):
        def wrapped(request):
            seen.append(request)
            return handler(request)

        c = httpx.AsyncClient(transport=httpx.MockTransport(wrapped))
        monkeypatch.setattr(_http, "client", lambda base_url="": c)
        return seen

    return install


def collect(provider, images=(FRAME,)):
    async def go():
        return [c async for c in provider.stream(MSGS, images=images, max_tokens=50)]

    return asyncio.run(go())


def test_urjarvis_default_and_explicit_model_streaming(mock, monkeypatch):
    seen = mock(
        lambda r: sse(
            [
                {"choices": [{"delta": {"content": "say \"hello\"\n"}}]},
                {"choices": [{"delta": {"content": "done \"ok\"\n"}}], "usage": {"prompt_tokens": 11, "completion_tokens": 5}},
            ]
        )
    )
    monkeypatch.setenv("FREEFALL_URJARVIS_BASE_URL", "http://127.0.0.1:41234/v1")
    monkeypatch.setenv("FREEFALL_URJARVIS_TOKEN", "tok-secret-value-123456")

    p_default = get_provider("urjarvis:", Config())
    assert p_default.model == "default"
    assert "".join(collect(p_default)) == 'say "hello"\ndone "ok"\n'

    p_named = get_provider("urjarvis:anthropic/claude-sonnet-4", Config())
    assert "".join(collect(p_named)) == 'say "hello"\ndone "ok"\n'

    req0 = seen[0]
    assert str(req0.url) == "http://127.0.0.1:41234/v1/chat/completions"
    assert req0.headers["authorization"] == "Bearer tok-secret-value-123456"
    body0 = json.loads(req0.content)
    assert body0["model"] == "default"
    assert body0["stream"] is True
    assert body0["messages"][-1]["content"][0]["image_url"]["url"].startswith("data:image/jpeg;base64,")
    assert (p_default.timing.input_tokens, p_default.timing.output_tokens) == (11, 5)
    assert json.loads(seen[1].content)["model"] == "anthropic/claude-sonnet-4"


def test_urjarvis_requires_url_and_token(monkeypatch):
    monkeypatch.delenv("FREEFALL_URJARVIS_BASE_URL", raising=False)
    monkeypatch.delenv("FREEFALL_URJARVIS_TOKEN", raising=False)
    p = get_provider("urjarvis:default", Config())
    with pytest.raises(ProviderError, match="FREEFALL_URJARVIS_BASE_URL"):
        asyncio.run(anext(p.stream(MSGS)))

    monkeypatch.setenv("FREEFALL_URJARVIS_BASE_URL", "http://127.0.0.1:41234/v1")
    p2 = get_provider("urjarvis:default", Config())
    with pytest.raises(ProviderError, match="FREEFALL_URJARVIS_TOKEN"):
        asyncio.run(anext(p2.stream(MSGS)))


@pytest.mark.parametrize(
    "bad_url,match",
    [
        ("http://example.com/v1", "cleartext http://"),
        ("https://evil.example.com/v1", "allowlist"),
        ("https://user:pass@wukonai.com/v1", "credentials"),
        ("ftp://127.0.0.1:8080/v1", "http:// or https://"),
    ],
)
def test_urjarvis_rejects_unsafe_urls(monkeypatch, bad_url, match):
    monkeypatch.setenv("FREEFALL_URJARVIS_BASE_URL", bad_url)
    monkeypatch.setenv("FREEFALL_URJARVIS_TOKEN", "tok-secret-value-123456")
    with pytest.raises(ProviderError, match=match):
        get_provider("urjarvis:default", Config())


@pytest.mark.parametrize(
    "ok_url",
    [
        "http://127.0.0.1:9000/v1",
        "http://[::1]:9000/v1",
        "https://wukonai.cn/v1",
        "https://api.wukonai.cn/v1",
        "https://wukonai.com/v1",
        "https://api.wukonai.com/v1",
    ],
)
def test_urjarvis_accepts_loopback_and_official_https(monkeypatch, ok_url):
    monkeypatch.setenv("FREEFALL_URJARVIS_BASE_URL", ok_url)
    monkeypatch.setenv("FREEFALL_URJARVIS_TOKEN", "tok-secret-value-123456")
    p = get_provider("urjarvis:default", Config())
    assert p.base_url == ok_url


def test_urjarvis_redacts_token_on_error(mock, monkeypatch):
    secret = "jarvis_secret_token_987654321"
    mock(lambda r: httpx.Response(500, json={"error": {"message": f"bad token {secret}"}}))
    monkeypatch.setenv("FREEFALL_URJARVIS_BASE_URL", "http://127.0.0.1:41234/v1")
    monkeypatch.setenv("FREEFALL_URJARVIS_TOKEN", secret)
    p = get_provider("urjarvis:default", Config())
    with pytest.raises(ProviderError) as exc:
        collect(p)
    assert secret not in str(exc.value)


def test_urjarvis_egress_locality(monkeypatch):
    monkeypatch.setenv("FREEFALL_URJARVIS_BASE_URL", "http://127.0.0.1:41234/v1")
    assert egress.is_local("provider", "urjarvis:default", Config()) is True
    monkeypatch.setenv("FREEFALL_URJARVIS_BASE_URL", "https://wukonai.com/v1")
    assert egress.is_local("provider", "urjarvis:default", Config()) is False


def test_urjarvis_forwards_reasoning_effort(mock, monkeypatch):
    seen = mock(lambda r: sse([{"choices": [{"delta": {"content": 'done "ok"\n'}}]}]))
    monkeypatch.setenv("FREEFALL_URJARVIS_BASE_URL", "http://127.0.0.1:41234/v1")
    monkeypatch.setenv("FREEFALL_URJARVIS_TOKEN", "tok-secret-value-123456")

    p_off = get_provider("urjarvis:default", Config(reasoning_effort="none"))
    assert "".join(collect(p_off)) == 'done "ok"\n'
    body_off = json.loads(seen[0].content)
    assert body_off["reasoning_effort"] == "none"

    p_default = get_provider("urjarvis:default", Config())
    assert "".join(collect(p_default)) == 'done "ok"\n'
    body_default = json.loads(seen[1].content)
    assert "reasoning_effort" not in body_default
