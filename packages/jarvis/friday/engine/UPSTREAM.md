# Embedded Freefall Engine & Native Clients (MIT)

- Upstream repository: https://github.com/niohoo/freefall (`jarvis/integration`, base commit `3496796`, upstream MIT LICENSE preserved in `LICENSE`).
- Vendors the complete upstream Freefall source stack:
  - `src/freefall/`: Python brain, planner loop, SafetyGate, instant commands, `providers/urjarvis.py`, and loopback WebSocket server (`friday_server.py`).
  - `protocol/`: Freefall WebSocket protocol schema (`freefall-protocol.v1.json`).
  - `app/`: Full macOS Swift 6 native client (`FreefallCore`, `FreefallClient`, `FreefallApp`, `freefall-client`) with full-screen transparent `OverlayPanel`, flying Drop cursor, `DrawOverlay` screen annotations (`draw`/`draw.visible`), `ScreenCaptureKit`, Accessibility element tables (`ax.elements`), `background`/`drive`/`guide` execution, and global `InputTap` (`Esc × 2`).
  - `clients/`: Full Windows and Linux Rust native clients (`core`, `protocol`, `windows`, `linux`, `brain`).
- Local Jarvis integration extensions: Chinese numeric & stutter scroll improvements in `instant.py`, `reasoning_effort` forwarding in `providers/urjarvis.py`, owner-authenticated `/v1/control` bridge in `friday_server.py`, and `FREEFALL_OWNER_TOKEN` support in `app/Sources/freefall-client/Connect.swift`.
