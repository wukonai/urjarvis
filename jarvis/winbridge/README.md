# urj-winbridge — Windows Workstation MCP Bridge for URJARVIS Bot

Some professional engineering and office applications run only on Windows (such as desktop CAD software), while URJARVIS Bot agents run inside Linux containers. `urj-winbridge` is a zero-dependency Go MCP gateway (MIT License) that exposes a Windows workstation to URJARVIS Bot over streamable HTTP with strict read/write token separation.

## Multi-Agent Relay Architecture

Two bots collaborate in the same URJARVIS Bot space:

| Bot | Host | Responsibilities | MCP Endpoint |
| --- | --- | --- | --- |
| Office Supervisor (`办公主管`) | Linux container | Coordinates tasks, delegates CAD jobs via `message_bot`, downloads deliverables, independently verifies DXF/DWG geometry and SHA-256 checksums, and maintains the drawing ledger | `/mcp-review` (read-only `review_token`) |
| CAD Engineer (`CAD 工程师`) | Windows workstation via `urj-winbridge` | Draws parts in CADCraft, exports DXF/DWG/PDF, and publishes signed job manifests | `/mcp` (full `full_token`) |

## HTTP & MCP Endpoints

`urj-winbridge` is built with the Go standard library only (`*.go`, `go.mod`) and runs inside the logged-on Windows desktop session so screen capture and desktop applications have access to the interactive session.

| Route | Auth | Exposed Tools |
| --- | --- | --- |
| `POST /mcp` | `Bearer <full_token>` | `job_open`, `job_publish`, `job_close`; CADCraft MCP tools namespaced as `cad_*` (`cad_command_line`, `cad_execute`, `cad_inspect_drawing`, `cad_render`, `cad_save`, etc.); `win_powershell`, `win_screenshot`, `win_start_app`, `win_system_info`; plus all read-only tools |
| `POST /mcp-review` | `Bearer <review_token>` | `jobs_list`, `job_manifest`, `job_files`, `job_file_link`, `review_inspect`, `review_render` |
| `GET /dl/<token>` | One-time link token | Ephemeral artifact download issued by `job_file_link` (30-minute TTL, max 5 downloads) |
| `GET /healthz` | None | Service version, uptime, and active CAD session count |

## Security Boundaries

- **Dual bearer tokens**: `full_token` and `review_token` must each be at least 32 characters and distinct. Presenting `review_token` to `/mcp` returns HTTP 401.
- **Job-scoped paths**: `cad_open` and `cad_save` reject `..` traversal and absolute paths, and restrict saved extensions to `.dxf`, `.dwg`, `.pdf`, `.png`, and `.svg`.
- **Network isolation**: `urj-winbridge` serves HTTP for private LAN or WireGuard/Tailscale overlay networks. `windows/install-winbridge.ps1` creates both port and program inbound Windows Firewall rules scoped to `-BotServerIp`.
- **Audit logging**: Every tool invocation and file download appends a JSONL record under `C:\URJ\logs\winbridge-<YYYYMMDD>.jsonl`.

## Quick Start

### 1. Windows Workstation

Run from an elevated PowerShell prompt:

```powershell
# 1. Install CADCraft 0.20.1 portable under C:\URJ\cadcraft\0.20.1
.\windows\setup-cadcraft.ps1 -DesktopUser $env:USERNAME

# 2. (Optional) Install Go toolchain under C:\URJ\tools if Go is not installed
.\windows\setup-go.ps1

# 3. Copy *.go and go.mod into C:\URJ\winbridge\src, then create C:\URJ\winbridge\config.json
#    from windows\config.example.json with two fresh 32-byte hex tokens (openssl rand -hex 32).

# 4. Build winbridge.exe, restrict config ACLs, add firewall rules, and start the scheduled task
.\windows\install-winbridge.ps1 -BotServerIp "<BOT_SERVER_IP>" -DesktopUser $env:USERNAME
```

To uninstall cleanly:

```powershell
Unregister-ScheduledTask "URJ WinBridge" -Confirm:$false
Remove-NetFirewallRule -Name URJ-WinBridge, URJ-WinBridge-app
Remove-Item -Recurse C:\URJ
```

### 2. URJARVIS Bot Server (Linux)

1. Set `MCP_ALLOW_PRIVATE_ENDPOINT=true` in your Bot `.env` when connecting over a private LAN or overlay IP.
2. Create `winbridge-account.env` (`email=...`, `password=...`) and `winbridge-tokens.env` (`WINBRIDGE_FULL_TOKEN=...`, `WINBRIDGE_REVIEW_TOKEN=...`, `chmod 600`).
3. Provision the two bots, MCP bindings, and inspection routine:

```bash
RELAY_BASE=http://127.0.0.1:5173 \
RELAY_GATEWAY=http://<WINDOWS_WORKSTATION_IP>:8765 \
RELAY_ACCOUNT=./winbridge-account.env \
RELAY_TOKENS=./winbridge-tokens.env \
python3 relay/relay_setup.py apply
```

4. Run `python3 relay/smoke_test.py` to verify end-to-end drawing, manifest publishing, read-only download verification, and token boundary enforcement.

## License

MIT License — see [`LICENSE`](LICENSE).
