# URJARVIS Companion Modules (`jarvis/`)

This directory holds the companion applications, workstation bridges, brand assets, and build helpers of the open-source **URJARVIS (贾维斯)** release, alongside the Cordis plugins in [`../packages/jarvis/`](../packages/jarvis/README.md).

## Directory Layout

| Path | Description | License |
| --- | --- | --- |
| [`../packages/jarvis/`](../packages/jarvis/README.md) | The 9 URJARVIS Cordis packages mounted by the Desktop & Web harness (brand, BYOK bundle, local browser, GenOffice, worktree workers, task intake, review loop, design mode, and peer-to-peer multi-computer dispatch) | MIT |
| [`bot/`](bot/README.md) | **URJARVIS Bot** — self-hosted multi-agent collaboration server with isolated per-agent workspaces, routines, messaging connectors, and MCP integration, built on [Rakazo](https://github.com/elie222/rakazo) | Apache-2.0 |
| [`winbridge/`](winbridge/README.md) | **`urj-winbridge`** — zero-dependency Go MCP bridge that lets Linux Bot agents drive Windows CAD and desktop applications with read/write token separation | MIT |
| `brand/` | URJARVIS vector/raster brand sources and icon generators for Desktop (`build-desktop-icons.sh`, `build-installer-assets.py`) and Bot (`build-bot-icons.py`) | MIT |
| `scripts/` | Build and CI helpers: `build-genoffice-pack.mjs` (rebuilds `packages/jarvis/genoffice/pack/` from upstream GenOffice) and `ci-changed-areas.sh` (path-based GitHub Actions job selector) | MIT |
