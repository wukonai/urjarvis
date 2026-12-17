"""Tests for the embedded Friday native WebSocket engine (`freefall.friday_server`)."""

from __future__ import annotations

import asyncio
import json
from io import BytesIO
from pathlib import Path
import sys
import uuid

from PIL import Image
import pytest
from websockets.asyncio.client import connect
from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

import brain_host
from freefall.act.executor import Executor
from freefall.clock import SessionClock
from freefall.config import load_config
from freefall.friday_server import make_router
from freefall.server import Hub, OWNER_APP_ROLE, OWNER_BRAIN_ROLE, owner_proof
from freefall.types import DisplayGeometry, Frame


def _sample_frame(seq: int = 1, display: DisplayGeometry | None = None) -> Frame:
    buf = BytesIO()
    Image.new("RGB", (640, 400), color=(20, 24, 32)).save(buf, format="JPEG", quality=70)
    return Frame(jpeg=buf.getvalue(), width=640, height=400, t=0.1, seq=seq, display=display)


class _DummyBackend:
    def __init__(self) -> None:
        self.events = []

    def post(self, ev) -> None:
        self.events.append(ev)


async def _recv_until(ws, predicate, timeout: float = 5.0):
    seen = []
    async with asyncio.timeout(timeout):
        while True:
            raw = await ws.recv()
            if isinstance(raw, bytes):
                continue
            ev = json.loads(raw)
            seen.append(ev)
            if predicate(ev):
                return ev, seen


def test_friday_ws_owner_auth_mode_memory_confirm_and_instant(monkeypatch):
    brain_host.as_brain_host(monkeypatch, "macos")
    monkeypatch.setenv("FREEFALL_CONFIG", "/nonexistent/freefall.toml")
    dummy_backend = _DummyBackend()
    monkeypatch.setattr("freefall.server.dispatch.make_input_backend", lambda _live: dummy_backend)

    async def scenario():
        cfg = load_config()
        cfg.risk_check = "all"
        token = "f" * 64
        hub = Hub(cfg, owner_token=token)
        async with serve(hub.websocket, "127.0.0.1", 0, max_size=16 << 20) as server:
            port = server.sockets[0].getsockname()[1]
            ws_url = f"ws://127.0.0.1:{port}/v1/session"

            # Unauthenticated client must be rejected.
            async with connect(ws_url) as bad_ws:
                await bad_ws.send(
                    json.dumps(
                        {
                            "type": "session.create",
                            "data": {"modes": ["dry-run", "drive"], "mode": "drive", "drive_consent": True},
                        }
                    )
                )
                with pytest.raises(ConnectionClosed):
                    await bad_ws.recv()

            # Valid owner proof connects cleanly in drive mode with local_io.
            nonce = uuid.uuid4().hex + uuid.uuid4().hex
            app_hmac = owner_proof(token, OWNER_APP_ROLE, nonce)
            expected_brain_hmac = owner_proof(token, OWNER_BRAIN_ROLE, nonce)

            async with connect(ws_url) as ws:
                await ws.send(
                    json.dumps(
                        {
                            "type": "session.create",
                            "data": {
                                "modes": ["dry-run", "guide", "drive"],
                                "mode": "drive",
                                "drive_consent": True,
                                "confirmations": True,
                                "capabilities": ["local_io", "no_input_monitor"],
                                "platform": "macos",
                                "owner_nonce": nonce,
                                "owner_proof": app_hmac,
                            },
                        }
                    )
                )
                created, _ = await _recv_until(ws, lambda e: e["type"] == "session.created")
                assert created["data"]["mode"] == "drive"
                assert created["data"]["local_io"] is True
                assert created["data"]["owner_proof"] == expected_brain_hmac

                session = next(iter(hub.sessions))
                session.ring.push(_sample_frame(1), seq=1)

                # Enable conversation memory over WS.
                await ws.send(json.dumps({"type": "memory.set", "data": {"text": "Friday active"}}))

                # Switch modes drive -> guide -> drive.
                await ws.send(json.dumps({"type": "mode.set", "data": {"mode": "guide"}}))
                changed, _ = await _recv_until(ws, lambda e: e["type"] == "mode.changed")
                assert changed["data"]["mode"] == "guide"

                await ws.send(json.dumps({"type": "mode.set", "data": {"mode": "drive"}}))
                changed2, _ = await _recv_until(ws, lambda e: e["type"] == "mode.changed")
                assert changed2["data"]["mode"] == "drive"

                # Instant command over WS runs with fake backend in drive mode without LLM.
                await ws.send(json.dumps({"type": "input.text.append", "data": {"text": "往下滚动两下"}}))
                done_ev, _ = await _recv_until(
                    ws, lambda e: e["type"] == "task.updated" and e["data"]["state"] == "done"
                )
                assert any(note.startswith("instant: scroll") for note in done_ev["data"]["notes"])
                assert len(dummy_backend.events) > 0
                assert session.history  # memory.set preserved task history

                # Risky local.act (`press return` on unknown focus) triggers confirm.request!
                req_id = uuid.uuid4().hex
                await ws.send(
                    json.dumps(
                        {
                            "type": "local.act",
                            "data": {"request_id": req_id, "lines": ["press return"], "observe": False},
                        }
                    )
                )
                confirm_ev, _ = await _recv_until(ws, lambda e: e["type"] == "confirm.request")
                confirm_id = confirm_ev["data"]["confirm_id"]
                await ws.send(
                    json.dumps(
                        {"type": "confirm.reply", "data": {"confirm_id": confirm_id, "approved": False}}
                    )
                )
                act_res, _ = await _recv_until(
                    ws, lambda e: e["type"] == "local.act.result" and e["data"]["request_id"] == req_id
                )
                assert act_res["data"]["ok"] is True
                assert "denied" in act_res["data"]["result"][0]

                # Approving confirm.request lets the same action execute cleanly.
                req_id_ok = uuid.uuid4().hex
                before_events = len(dummy_backend.events)
                await ws.send(
                    json.dumps(
                        {
                            "type": "local.act",
                            "data": {"request_id": req_id_ok, "lines": ["press return"], "observe": False},
                        }
                    )
                )
                confirm_ev_2, _ = await _recv_until(ws, lambda e: e["type"] == "confirm.request")
                await ws.send(
                    json.dumps(
                        {
                            "type": "confirm.reply",
                            "data": {"confirm_id": confirm_ev_2["data"]["confirm_id"], "approved": True},
                        }
                    )
                )
                act_res_ok, _ = await _recv_until(
                    ws, lambda e: e["type"] == "local.act.result" and e["data"]["request_id"] == req_id_ok
                )
                assert act_res_ok["data"]["ok"] is True
                assert len(dummy_backend.events) > before_events

                # Explicit task.stop returns task.stopped.
                await ws.send(json.dumps({"type": "task.stop", "data": {}}))
                stopped_ev, _ = await _recv_until(ws, lambda e: e["type"] == "task.stopped")
                assert stopped_ev["data"]["stopped"] is True

    asyncio.run(scenario())


def test_friday_ws_mouse_click_drag_and_post_observe(monkeypatch):
    brain_host.as_brain_host(monkeypatch, "macos")
    monkeypatch.setenv("FREEFALL_CONFIG", "/nonexistent/freefall.toml")
    dummy_backend = _DummyBackend()
    monkeypatch.setattr("freefall.server.dispatch.make_input_backend", lambda _live: dummy_backend)

    async def scenario():
        cfg = load_config()
        cfg.risk_check = "off"
        token = "e" * 64
        hub = Hub(cfg, owner_token=token)
        async with serve(hub.websocket, "127.0.0.1", 0, max_size=16 << 20) as server:
            port = server.sockets[0].getsockname()[1]
            ws_url = f"ws://127.0.0.1:{port}/v1/session"
            nonce = uuid.uuid4().hex + uuid.uuid4().hex
            app_hmac = owner_proof(token, OWNER_APP_ROLE, nonce)

            async with connect(ws_url) as ws:
                await ws.send(
                    json.dumps(
                        {
                            "type": "session.create",
                            "data": {
                                "modes": ["dry-run", "guide", "drive"],
                                "mode": "drive",
                                "drive_consent": True,
                                "confirmations": False,
                                "capabilities": ["local_io", "no_input_monitor"],
                                "platform": "macos",
                                "owner_nonce": nonce,
                                "owner_proof": app_hmac,
                            },
                        }
                    )
                )
                created, _ = await _recv_until(ws, lambda e: e["type"] == "session.created")
                assert created["data"]["mode"] == "drive"

                display = DisplayGeometry(0, 0.0, 0.0, 1280.0, 800.0, 2.0)
                session = next(iter(hub.sessions))
                session.ring.push(_sample_frame(1, display=display), seq=1)

                # 1. Move + click with post-action observation.
                req_click = uuid.uuid4().hex
                await ws.send(
                    json.dumps(
                        {
                            "type": "local.act",
                            "data": {
                                "request_id": req_click,
                                "lines": ["move 100 100", "click 150 200"],
                                "observe": True,
                                "settle_ms": 0,
                            },
                        }
                    )
                )
                click_res, _ = await _recv_until(
                    ws, lambda e: e["type"] == "local.act.result" and e["data"]["request_id"] == req_click
                )
                assert click_res["data"]["ok"] is True
                click_payload = click_res["data"]["result"]
                assert click_payload["width"] == 640
                assert click_payload["height"] == 400
                assert isinstance(click_payload.get("jpeg"), str) and len(click_payload["jpeg"]) > 0
                assert [(e.kind, e.x, e.y) for e in dummy_backend.events] == [
                    ("mouse_move", 201.0, 201.0),
                    ("mouse_move", 301.0, 401.0),
                    ("mouse_down", 301.0, 401.0),
                    ("mouse_up", 301.0, 401.0),
                ]

                # 2. Drag: move to start -> press -> 8 interpolated mouse_drag steps -> release at end.
                dummy_backend.events.clear()
                req_drag = uuid.uuid4().hex
                await ws.send(
                    json.dumps(
                        {
                            "type": "local.act",
                            "data": {
                                "request_id": req_drag,
                                "lines": ["drag 100 100 300 200"],
                                "observe": True,
                                "settle_ms": 0,
                            },
                        }
                    )
                )
                drag_res, _ = await _recv_until(
                    ws, lambda e: e["type"] == "local.act.result" and e["data"]["request_id"] == req_drag
                )
                assert drag_res["data"]["ok"] is True
                drag_payload = drag_res["data"]["result"]
                assert isinstance(drag_payload.get("jpeg"), str) and len(drag_payload["jpeg"]) > 0
                kinds = [e.kind for e in dummy_backend.events]
                assert kinds[0:2] == ["mouse_move", "mouse_down"]
                assert kinds[2:10] == ["mouse_drag"] * 8
                assert kinds[10] == "mouse_up"
                assert (dummy_backend.events[0].x, dummy_backend.events[0].y) == (201.0, 201.0)
                assert (dummy_backend.events[-1].x, dummy_backend.events[-1].y) == (601.0, 401.0)
                drag_xs = [e.x for e in dummy_backend.events[2:10]]
                assert drag_xs == sorted(drag_xs)
                assert drag_xs[-1] == 601.0

                # 3a. Safety check: lone `hold mouse` without a prior pointer point is refused.
                dummy_backend.events.clear()
                req_hold_refused = uuid.uuid4().hex
                await ws.send(
                    json.dumps(
                        {
                            "type": "local.act",
                            "data": {
                                "request_id": req_hold_refused,
                                "lines": ["hold mouse"],
                                "observe": False,
                            },
                        }
                    )
                )
                refused_res, _ = await _recv_until(
                    ws, lambda e: e["type"] == "local.act.result" and e["data"]["request_id"] == req_hold_refused
                )
                assert refused_res["data"]["ok"] is True
                assert "hold mouse needs a move or click first" in refused_res["data"]["result"][0]
                assert dummy_backend.events == []

                # 3b. Move -> hold mouse -> move (becomes drag) -> release mouse.
                req_hold = uuid.uuid4().hex
                await ws.send(
                    json.dumps(
                        {
                            "type": "local.act",
                            "data": {
                                "request_id": req_hold,
                                "lines": ["move 120 120", "hold mouse", "move 250 180", "release mouse"],
                                "observe": False,
                            },
                        }
                    )
                )
                hold_res, _ = await _recv_until(
                    ws, lambda e: e["type"] == "local.act.result" and e["data"]["request_id"] == req_hold
                )
                assert hold_res["data"]["ok"] is True
                assert [e.kind for e in dummy_backend.events] == ["mouse_move", "mouse_down", "mouse_drag", "mouse_up"]
                assert (dummy_backend.events[0].x, dummy_backend.events[0].y) == (241.0, 241.0)
                assert (dummy_backend.events[2].x, dummy_backend.events[2].y) == (501.0, 361.0)

        # 4. Executor release_all drags held button back to pressed_at before releasing.
        unit_backend = _DummyBackend()
        executor = Executor(unit_backend, SessionClock(), live=True)
        frame = _sample_frame(2, display=DisplayGeometry(0, 0.0, 0.0, 1280.0, 800.0, 2.0))
        from freefall.commands import parse_line

        for line in ["move 120 120", "hold mouse", "move 220 160"]:
            cmd = parse_line(line)
            assert not isinstance(cmd, Exception)
            res = await executor.execute(cmd, frame)
            assert res.error is None
        released = executor.release_all()
        assert [(e.kind, e.x, e.y) for e in released] == [
            ("mouse_drag", 241.0, 241.0),
            ("mouse_up", 241.0, 241.0),
        ]

    asyncio.run(scenario())


def test_friday_ws_control_bridge_over_native_session(monkeypatch):
    brain_host.as_brain_host(monkeypatch, "macos")
    monkeypatch.setenv("FREEFALL_CONFIG", "/nonexistent/freefall.toml")

    async def scenario():
        cfg = load_config()
        token = "c" * 64
        hub = Hub(cfg, owner_token=token)
        async with serve(make_router(hub), "127.0.0.1", 0, max_size=16 << 20) as server:
            port = server.sockets[0].getsockname()[1]
            session_url = f"ws://127.0.0.1:{port}/v1/session"
            control_url = f"ws://127.0.0.1:{port}/v1/control"

            # Native client connects to /v1/session advertising full macOS capabilities (draw + ax.elements).
            n_nonce = uuid.uuid4().hex + uuid.uuid4().hex
            async with connect(session_url) as native_ws:
                await native_ws.send(
                    json.dumps(
                        {
                            "type": "session.create",
                            "data": {
                                "modes": ["dry-run", "background", "guide", "drive"],
                                "mode": "drive",
                                "drive_consent": True,
                                "confirmations": False,
                                "capabilities": ["ax.query", "ax.elements", "draw", "draw.visible"],
                                "platform": "macos",
                                "owner_nonce": n_nonce,
                                "owner_proof": owner_proof(token, OWNER_APP_ROLE, n_nonce),
                            },
                        }
                    )
                )
                created_native, _ = await _recv_until(native_ws, lambda e: e["type"] == "session.created")
                assert created_native["data"]["mode"] == "drive"

                session = next(iter(hub.sessions))
                session.ring.push(_sample_frame(1, display=DisplayGeometry(0, 0.0, 0.0, 1280.0, 800.0, 2.0)), seq=1)

                # Unauthorized /v1/control attach must be rejected.
                async with connect(control_url) as bad_ctrl:
                    await bad_ctrl.send(json.dumps({"type": "control.attach", "data": {"owner_nonce": "bad", "owner_proof": "bad"}}))
                    with pytest.raises(ConnectionClosed):
                        await bad_ctrl.recv()

                # Authorized /v1/control attaches to the live native session.
                c_nonce = uuid.uuid4().hex + uuid.uuid4().hex
                expected_ctrl_proof = owner_proof(token, OWNER_BRAIN_ROLE, c_nonce)
                async with connect(control_url) as ctrl_ws:
                    await ctrl_ws.send(
                        json.dumps(
                            {
                                "type": "control.attach",
                                "data": {
                                    "owner_nonce": c_nonce,
                                    "owner_proof": owner_proof(token, OWNER_APP_ROLE, c_nonce),
                                },
                            }
                        )
                    )
                    ctrl_created, _ = await _recv_until(ctrl_ws, lambda e: e["type"] == "session.created")
                    assert ctrl_created["data"]["owner_proof"] == expected_ctrl_proof
                    assert "draw" in ctrl_created["data"]["capabilities"]
                    assert "ax.elements" in ctrl_created["data"]["capabilities"]

                    # local.observe over /v1/control returns the native session's live frame.
                    req_obs = uuid.uuid4().hex
                    await ctrl_ws.send(json.dumps({"type": "local.observe", "data": {"request_id": req_obs}}))
                    obs_res, _ = await _recv_until(
                        ctrl_ws, lambda e: e["type"] == "local.observe.result" and e["data"]["request_id"] == req_obs
                    )
                    assert obs_res["data"]["ok"] is True
                    assert obs_res["data"]["result"]["width"] == 640

                    # mode.set over /v1/control switches the native session and mirrors mode.changed.
                    await ctrl_ws.send(json.dumps({"type": "mode.set", "data": {"mode": "guide"}}))
                    mode_ev, _ = await _recv_until(ctrl_ws, lambda e: e["type"] == "mode.changed")
                    assert mode_ev["data"]["mode"] == "guide"

                    # Session emit mirrors computer.say back to /v1/control.
                    await session.emit("computer.say", text="已在屏幕上标注目标")
                    say_ev, _ = await _recv_until(ctrl_ws, lambda e: e["type"] == "computer.say")
                    assert say_ev["data"]["text"] == "已在屏幕上标注目标"

                    # task.stop over /v1/control stops cleanly.
                    await ctrl_ws.send(json.dumps({"type": "task.stop", "data": {}}))
                    stop_ev, _ = await _recv_until(ctrl_ws, lambda e: e["type"] == "task.stopped")
                    assert stop_ev["data"]["stopped"] is True

    asyncio.run(scenario())
