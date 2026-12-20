"""Loopback WebSocket entrypoint for URJARVIS Friday's embedded Freefall engine.

Starts a Hub bound strictly to loopback with owner HMAC authentication, prints a
single readiness JSON line on stdout, and serves:
- `/v1/session`: native Freefall client (macOS Swift `freefall-client --overlay`,
  Windows/Linux Rust clients) or direct `local_io` fallback.
- `/v1/control`: owner-authenticated Jarvis host controller bridge that mirrors
  events and dispatches text/mode/stop/observe/act commands to the active native
  client session.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import signal
import sys
import uuid

from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed

from .config import load_config
from .redact import error_text
from .server import Hub, take_owner_token, ws_logger

MIRRORED_EVENTS = frozenset(
    {
        "mode.changed",
        "task.updated",
        "task.stopped",
        "confirm.request",
        "action.ok",
        "say",
        "answer",
        "computer.say",
        "computer.answer",
        "computer.label.updated",
        "error",
    }
)

CONTROL_FORWARDED_EVENTS = frozenset(
    {
        "input.text.append",
        "mode.set",
        "task.stop",
        "confirm.reply",
        "memory.set",
        "instructions.set",
        "confirmations.set",
        "coordinate_space.set",
        "overlay.text",
        "overlay.clear",
    }
)


async def _send_control(ws, session_id: str, ts: float, kind: str, **data) -> None:
    await ws.send(
        json.dumps(
            dict(
                type=kind,
                id="evt_" + uuid.uuid4().hex,
                session=session_id,
                ts=ts,
                data=data,
            ),
            allow_nan=False,
        )
    )


async def _wait_for_session(hub: Hub, timeout_s: float = 20.0, session_id: str | None = None):
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout_s
    while loop.time() < deadline:
        if session_id:
            for session in list(hub.sessions):
                if session.id == session_id:
                    return session
        elif hub.sessions:
            return next(iter(hub.sessions))
        await asyncio.sleep(0.05)
    return None


async def handle_control(hub: Hub, ws) -> None:
    """Owner-authenticated `/v1/control` bridge onto the active native Freefall session."""
    try:
        async with asyncio.timeout(10):
            raw = await ws.recv()
        if not isinstance(raw, str):
            raise ValueError("expected JSON text")
        first = json.loads(raw)
        if not isinstance(first, dict) or first.get("type") != "control.attach":
            raise ValueError("expected control.attach")
        data = first.get("data")
        if not isinstance(data, dict):
            raise ValueError("expected data dict")
        proof = hub.owner_proof(data)
        if proof is None:
            await ws.close(1008, "unauthorized control.attach")
            return
        requested_session = data.get("session_id")
        if requested_session is not None and (not isinstance(requested_session, str) or not requested_session):
            raise ValueError("invalid session_id")
        if not isinstance(requested_session, str):
            requested_session = None
    except (ValueError, TypeError, KeyError, TimeoutError):
        await ws.close(1008, "invalid control.attach")
        return
    except ConnectionClosed:
        return

    session = await _wait_for_session(hub, timeout_s=20.0, session_id=requested_session)
    if session is None:
        await ws.close(1011, "native freefall client did not connect in time")
        return

    async def observer(kind: str, payload: str) -> None:
        if kind in MIRRORED_EVENTS:
            await ws.send(payload)

    session._observers.append(observer)
    pending_tasks: set[asyncio.Task] = set()
    try:
        await _send_control(
            ws,
            session.id,
            session.clock.now(),
            "session.created",
            session=session.id,
            brain="freefall/0.2",
            provider=session.cfg.provider,
            decider=session.cfg.decider,
            mode=session.mode,
            modes=sorted(session.modes),
            local_io=session.local_io,
            killswitch=session.killswitch_status(),
            capabilities=sorted(session.capabilities),
            owner_proof=proof,
        )
        await _send_control(ws, session.id, session.clock.now(), "computer.label.updated", label=session.status)

        async for msg in ws:
            if not isinstance(msg, str):
                continue
            try:
                ev = json.loads(msg)
                kind = ev.get("type")
                d = ev.get("data") if isinstance(ev.get("data"), dict) else {}
            except Exception:
                await _send_control(ws, session.id, session.clock.now(), "error", code="bad_event", message="Invalid JSON")
                continue

            if kind == "local.observe":
                req_id = str(d.get("request_id") or "")

                async def _do_observe(rid: str = req_id) -> None:
                    try:
                        obs = await session.call("observe")
                        await _send_control(ws, session.id, session.clock.now(), "local.observe.result", request_id=rid, ok=True, result=obs)
                    except Exception as exc:
                        await _send_control(ws, session.id, session.clock.now(), "local.observe.result", request_id=rid, ok=False, error=error_text(exc))

                task = asyncio.create_task(_do_observe())
                pending_tasks.add(task)
                task.add_done_callback(pending_tasks.discard)
                continue

            if kind == "local.act":
                req_id = str(d.get("request_id") or "")
                lines = d.get("lines")
                if not isinstance(lines, list) or not all(isinstance(line, str) for line in lines):
                    await _send_control(
                        ws,
                        session.id,
                        session.clock.now(),
                        "local.act.result",
                        request_id=req_id,
                        ok=False,
                        error="lines must be a list of strings",
                    )
                    continue
                observe_after = bool(d.get("observe", False))
                settle_raw = d.get("settle_ms", 300)
                if isinstance(settle_raw, bool) or not isinstance(settle_raw, int) or not 0 <= settle_raw <= 2000:
                    await _send_control(
                        ws,
                        session.id,
                        session.clock.now(),
                        "local.act.result",
                        request_id=req_id,
                        ok=False,
                        error="settle_ms must be an integer between 0 and 2000",
                    )
                    continue
                settle_ms = settle_raw

                async def _do_act(
                    rid: str = req_id,
                    act_lines: list[str] = lines,
                    obs_after: bool = observe_after,
                    s_ms: int = settle_ms,
                ) -> None:
                    try:
                        res = await session.call("act", lines=act_lines, observe=obs_after, settle_ms=s_ms)
                        await _send_control(ws, session.id, session.clock.now(), "local.act.result", request_id=rid, ok=True, result=res)
                    except Exception as exc:
                        await _send_control(ws, session.id, session.clock.now(), "local.act.result", request_id=rid, ok=False, error=error_text(exc))

                task = asyncio.create_task(_do_act())
                pending_tasks.add(task)
                task.add_done_callback(pending_tasks.discard)
                continue

            if kind in CONTROL_FORWARDED_EVENTS:
                try:
                    await session.receive(msg)
                except Exception as exc:
                    await _send_control(ws, session.id, session.clock.now(), "error", code="control_error", message=error_text(exc))
            else:
                await _send_control(ws, session.id, session.clock.now(), "error", code="bad_event", message="Unsupported control event")
    except ConnectionClosed:
        pass
    finally:
        if observer in session._observers:
            session._observers.remove(observer)
        for task in list(pending_tasks):
            task.cancel()
        if pending_tasks:
            await asyncio.gather(*list(pending_tasks), return_exceptions=True)


def make_router(hub: Hub):
    """Create the WebSocket router serving `/v1/session` and `/v1/control`."""

    async def route(ws) -> None:
        if ws.request.path == "/v1/control":
            await handle_control(hub, ws)
            return
        await hub.websocket(ws)

    return route


async def run_server(host: str, port: int) -> None:
    """Bind the loopback Hub WebSocket server and serve until terminated."""
    owner_token = take_owner_token()
    if owner_token is None:
        raise SystemExit("FREEFALL_OWNER_TOKEN (32+ chars) is required")
    cfg = load_config()
    hub = Hub(cfg, owner_token=owner_token)
    stop_event = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        try:
            loop.add_signal_handler(sig, stop_event.set)
        except NotImplementedError:
            pass

    async with serve(
        make_router(hub),
        host,
        port,
        max_size=16 << 20,
        logger=ws_logger(),
    ) as server:
        sock = server.sockets[0]
        bound_host, bound_port = sock.getsockname()[:2]
        sys.stdout.write(
            json.dumps(
                {
                    "ready": True,
                    "host": bound_host,
                    "port": bound_port,
                    "ws_url": f"ws://{bound_host}:{bound_port}/v1/session",
                    "control_url": f"ws://{bound_host}:{bound_port}/v1/control",
                }
            )
            + "\n"
        )
        sys.stdout.flush()
        await stop_event.wait()


def main(argv: list[str] | None = None) -> int:
    """CLI entrypoint (`python -m freefall.friday_server`)."""
    parser = argparse.ArgumentParser(prog="freefall.friday_server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=0)
    args = parser.parse_args(argv)
    if args.host not in ("127.0.0.1", "::1", "localhost"):
        raise SystemExit("friday_server binds loopback addresses only")
    try:
        asyncio.run(run_server(args.host, args.port))
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
