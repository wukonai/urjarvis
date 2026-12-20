"""Regression tests for the Friday engine hardening changes.

Covers overlay text cleaning, planner note sanitization, stale target
detection across hue changes, recovery matrix, failure messages, catalog
stream bounds, observer timeouts, and control/WS event validation.
"""

from __future__ import annotations

import asyncio
import json
import time
import types
from io import BytesIO

import httpx
import pytest
from PIL import Image

from freefall import catalog
from freefall.brain.loop import BrainConfig, RunResult
from freefall.brain.prompt import MAX_CUSTOM_INSTRUCTIONS_CHARS, _custom_instructions_hint, plain_note
from freefall.commands import Command, parse_line
from freefall.config import Config
from freefall.friday_server import _wait_for_session
from freefall.safety.gate import Verdict
from freefall.server import Hub
from freefall.server.dispatch import _DRIVE_RECOVERABLE, WireGate, recoverable, stale
from freefall.server.session import OBSERVER_TIMEOUT, Session, _overlay_text, failure_message
from freefall.types import Frame


# ------------------------------------------------------------------ overlay text
def test_overlay_text_drops_controls_and_format_characters():
    text = "Hi\x00\x07\x7f\x85\u200b\u2028 there\tok\nline2"
    assert _overlay_text(text) == "Hi there\tok\nline2"
    assert _overlay_text("  \u200b \n ") == ""


def test_overlay_text_truncates_with_ellipsis():
    assert _overlay_text("abcdefgh", limit=5) == "abcd…"
    long_text = _overlay_text("é" * 10000)
    assert len(long_text) <= 3800
    assert long_text.endswith("…")


def test_overlay_answer_line_parses_with_reply_id():
    cleaned = _overlay_text("Hi\x7f there\nsecond line")
    line = "answer " + json.dumps(cleaned, ensure_ascii=False) + " @reply"
    cmd = parse_line(line, width=640, height=400)
    assert isinstance(cmd, Command)
    assert cmd.verb == "answer"
    assert cmd.args.get("id") == "reply"
    assert "\x7f" not in cmd.args["text"]

    long_line = "answer " + json.dumps(_overlay_text("é" * 10000), ensure_ascii=False) + " @reply"
    assert isinstance(parse_line(long_line, width=640, height=400), Command)


# ------------------------------------------------------------------ prompt notes
def test_plain_note_removes_controls_and_markers():
    assert plain_note("a\x00b\u200bc\nd") == "abc d"
    assert plain_note("```rm -rf```") == "rm -rf"


def test_custom_instructions_hint_is_bounded():
    hint = _custom_instructions_hint("a" * (MAX_CUSTOM_INSTRUCTIONS_CHARS + 500))
    body = hint.splitlines()[-1]
    assert len(body) <= MAX_CUSTOM_INSTRUCTIONS_CHARS


# ------------------------------------------------------------------ stale target
def _jpeg(color: tuple[int, int, int], width: int = 64, height: int = 48) -> bytes:
    buf = BytesIO()
    Image.new("RGB", (width, height), color).save(buf, "JPEG", quality=100)
    return buf.getvalue()


def _frame(jpeg: bytes, t: float, seq: int = 1) -> Frame:
    return Frame(jpeg=jpeg, width=64, height=48, t=t, seq=seq, meta={"display": 7})


def test_stale_detects_equal_luminance_hue_change():
    # Red (255,0,0) and dark green (0,130,0) share almost the same luma, so a
    # grayscale diff would miss the change; per-channel RGB diff must catch it.
    red = _frame(_jpeg((255, 0, 0)), 0.0)
    green = _frame(_jpeg((0, 130, 0)), 10.0, seq=2)
    red_luma = Image.open(BytesIO(red.jpeg)).convert("L").getpixel((10, 10))
    green_luma = Image.open(BytesIO(green.jpeg)).convert("L").getpixel((10, 10))
    assert abs(red_luma - green_luma) <= 2
    cmd = parse_line("click 32 24", width=64, height=48)
    assert isinstance(cmd, Command)
    assert stale(cmd, red, green, now=10.0) is True
    assert stale(cmd, red, _frame(red.jpeg, 10.0, seq=2), now=10.0) is False


def test_stale_respects_2_5_second_grace_window():
    red = _frame(_jpeg((255, 0, 0)), 0.0)
    green = _frame(_jpeg((0, 130, 0)), 10.0, seq=2)
    cmd = parse_line("click 32 24", width=64, height=48)
    assert stale(cmd, red, green, now=2.5) is False
    assert stale(cmd, red, green, now=2.6) is True


# ------------------------------------------------------------------ recovery matrix
def test_recoverable_matrix():
    assert recoverable("open_not_found", "background") is not None
    assert recoverable("open_not_found: detail", "background") is not None
    assert recoverable("open_not_found", "drive") is not None
    assert recoverable("off_target_app", "drive") is None
    assert recoverable("background_focus", "drive") is None
    assert recoverable("off_target_app", "background") is not None
    assert recoverable("secret_gate", "background") is None
    assert recoverable(123, "background") is None
    for code in _DRIVE_RECOVERABLE:
        assert recoverable(code, "drive") is not None


# ------------------------------------------------------------------ failure messages
def test_failure_message_counts_only_issued_commands():
    with_cmds = failure_message(RunResult(status="max_turns", turns=2, commands=3))
    assert "2 turns" in with_cmds and "3 commands were issued" in with_cmds
    without = failure_message(RunResult(status="max_turns", turns=1))
    assert without == "Stopped after 1 turn without finishing"


# ------------------------------------------------------------------ catalog bounds
def test_catalog_fetch_bounds_stream(monkeypatch):
    monkeypatch.setattr(catalog, "MAX_BYTES", 16)
    url = "https://openrouter.ai/api/v1/models"

    def big(request):
        return httpx.Response(200, content=b"[" + b"1," * 20 + b"1]")

    with pytest.raises(catalog.CatalogError, match="larger than"):
        catalog.fetch(url, httpx.MockTransport(big))

    def bad_json(request):
        return httpx.Response(200, content=b"not-json")

    with pytest.raises(catalog.CatalogError, match="not JSON"):
        catalog.fetch(url, httpx.MockTransport(bad_json))


# ------------------------------------------------------------------ session controls
def _ws_session(cfg: Config | None = None):
    sent: list[dict] = []

    class WS:
        async def send(self, payload: str) -> None:
            sent.append(json.loads(payload))

    return Session(cfg or Config(confirmations=True), ws=WS()), sent


def test_confirm_reply_requires_pending_confirm_request():
    async def run():
        s, _ = _ws_session()
        loop = asyncio.get_running_loop()
        future = loop.create_future()
        s.pending["k"] = future
        s._pending_kinds["k"] = "confirm.request"
        await s.receive(json.dumps({"type": "confirm.reply", "data": {"confirm_id": "k", "approved": True}}))
        assert future.result() is True

        other = loop.create_future()
        s.pending["c1"] = other
        s._pending_kinds["c1"] = "computer.commands"
        await s.receive(json.dumps({"type": "confirm.reply", "data": {"confirm_id": "c1", "approved": True}}))
        assert not other.done()

        with pytest.raises(ValueError):
            await s.receive(json.dumps({"type": "confirm.reply", "data": {"confirm_id": "k", "approved": "yes"}}))

    asyncio.run(run())


def test_settings_events_validate_and_respect_owner():
    async def run():
        s, _ = _ws_session()
        with pytest.raises(ValueError):
            await s.receive(json.dumps({"type": "instructions.set", "data": {"text": "x" * 2001}}))

        planning = types.SimpleNamespace(cfg=BrainConfig())
        s.planning = planning
        await s.receive(json.dumps({"type": "instructions.set", "data": {"text": "  be brief "}}))
        assert s.custom_instructions == "be brief"
        assert planning.cfg.custom_instructions == "be brief"

        # Non-owners can turn confirmations on but never off.
        await s.receive(json.dumps({"type": "confirmations.set", "data": {"enabled": True}}))
        assert s.confirmations is True
        with pytest.raises(ValueError):
            await s.receive(json.dumps({"type": "confirmations.set", "data": {"enabled": False}}))
        with pytest.raises(ValueError):
            await s.receive(json.dumps({"type": "coordinate_space.set", "data": {"space": "pixels"}}))

        s.owner = True
        await s.receive(json.dumps({"type": "confirmations.set", "data": {"enabled": False}}))
        assert s.confirmations is False
        await s.receive(json.dumps({"type": "coordinate_space.set", "data": {"space": "pixels"}}))
        assert s.coordinate_space_override == "pixels"
        await s.receive(json.dumps({"type": "coordinate_space.set", "data": {"space": "auto"}}))
        assert s.coordinate_space_override is None
        with pytest.raises(ValueError):
            await s.receive(json.dumps({"type": "coordinate_space.set", "data": {"space": "bogus"}}))

    asyncio.run(run())


def test_nack_scope_validation_and_note():
    async def run():
        s, _ = _ws_session()
        with pytest.raises(ValueError):
            await s.receive(json.dumps({"type": "computer.input.nack", "data": {"scope": "user_input"}}))
        task = s.tasks.add("demo")
        s.current = task.id
        await s.receive(json.dumps({"type": "computer.input.nack", "data": {"scope": "user-input"}}))
        assert any("操作了鼠标或键盘" in note for note in s.tasks.notes(task.id))
        assert s.current is None

    asyncio.run(run())


def test_local_act_rejects_bad_settle_ms():
    async def run():
        s, sent = _ws_session()
        s.owner = True
        await s.create({"modes": ["dry-run"], "capabilities": ["local_io", "no_input_monitor"]})
        sent.clear()
        await s.receive(
            json.dumps(
                {
                    "type": "local.act",
                    "data": {"request_id": "r1", "lines": ["click 1 1"], "settle_ms": "fast"},
                }
            )
        )
        results = [e for e in sent if e["type"] == "local.act.result"]
        assert len(results) == 1
        assert results[0]["data"]["ok"] is False
        assert "settle_ms" in results[0]["data"]["error"]
        assert not s._local_requests

    asyncio.run(run())


def test_pointer_lane_requires_private_capture(monkeypatch):
    sentinel = object()
    monkeypatch.setattr("freefall.point.get_pointer", lambda spec, cfg: sentinel)
    cfg = Config(pointer="dexter", dexter_url="ws://127.0.0.1:8770/ws", dexter_allow_cleartext=True)
    s = Session(cfg, ws=object())
    s.capabilities = {"ax.elements"}
    s.target_app = None
    assert s.pointer() is None
    s.target_app = "Safari"
    s.capture_mode = "app"
    assert s.pointer() is sentinel


# ------------------------------------------------------------------ observer / control
def test_emit_times_out_slow_observer():
    async def run():
        class WS:
            async def send(self, payload: str) -> None:
                pass

        s = Session(Config(), ws=WS())

        async def slow(kind: str, payload: str) -> None:
            await asyncio.sleep(5)

        s._observers.append(slow)
        started = time.monotonic()
        await s.emit("say", text="hi")
        elapsed = time.monotonic() - started
        assert elapsed < OBSERVER_TIMEOUT + 1.0

    asyncio.run(run())


def test_wait_for_session_binds_requested_id():
    async def run():
        hub = Hub(Config())
        first, second = Session(Config()), Session(Config())
        hub.sessions.update({first, second})
        assert await _wait_for_session(hub, timeout_s=1.0, session_id=second.id) is second
        assert await _wait_for_session(hub, timeout_s=0.1, session_id="missing") is None

    asyncio.run(run())


def test_wire_gate_finalize_emits_final_outcome_once():
    async def run():
        sent: list[dict] = []

        class WS:
            async def send(self, payload: str) -> None:
                sent.append(json.loads(payload))

        s = Session(Config(confirmations=True), ws=WS())
        s.cmd_id = "c_000000000001"
        gate = WireGate(s, None)
        cmd = parse_line("scroll 10 10 0 120", width=640, height=400)
        assert isinstance(cmd, Command)

        final = await gate.finalize(cmd, Verdict("allow", "safe"))
        assert final.action == "allow"
        events = [e for e in sent if e["type"] == "computer.safety.finished"]
        assert len(events) == 1
        assert events[0]["data"]["outcome"] == "allow"

        sent.clear()
        denied = await gate.finalize(cmd, Verdict("deny", "refused"))
        assert denied.action == "deny"
        events = [e for e in sent if e["type"] == "computer.safety.finished"]
        assert len(events) == 1
        assert events[0]["data"]["outcome"] == "block"
        assert events[0]["data"]["reason"] == "refused"

    asyncio.run(run())
