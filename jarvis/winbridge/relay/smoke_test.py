#!/usr/bin/env python3
"""Smoke test of urj-winbridge over MCP, run from the Bot server: draws, saves, publishes, downloads, and
checks that the review endpoint and token cannot do more. Tokens: $RELAY_TOKENS or ./winbridge-tokens.env."""
import base64, hashlib, json, os, sys, time, urllib.request

BASE = os.environ.get("RELAY_GATEWAY", "http://192.0.2.20:8765")
env = dict(l.split("=", 1) for l in open(os.environ.get("RELAY_TOKENS", "./winbridge-tokens.env")).read().split())
OUT = os.environ.get("RELAY_OUT", "/tmp/winbridge-smoke")
os.makedirs(OUT, exist_ok=True)
_id = 0


def rpc(path, token, method, params=None):
    global _id
    _id += 1
    body = json.dumps({"jsonrpc": "2.0", "id": _id, "method": method, "params": params or {}}).encode()
    req = urllib.request.Request(BASE + path, data=body, method="POST", headers={
        "Authorization": "Bearer " + token, "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream"})
    t = time.time()
    with urllib.request.urlopen(req, timeout=600) as r:
        resp = json.load(r)
    return resp, time.time() - t


def call(path, token, name, args):
    resp, dt = rpc(path, token, "tools/call", {"name": name, "arguments": args})
    if "error" in resp:
        print(f"  {name}: JSON-RPC error {resp['error']} ({dt:.1f}s)")
        return resp
    res = resp["result"]
    texts = [c["text"] for c in res.get("content", []) if c.get("type") == "text"]
    images = [c for c in res.get("content", []) if c.get("type") == "image"]
    flag = "ERROR " if res.get("isError") else ""
    summary = (" | ".join(texts))[:300].replace("\n", " ")
    print(f"  {name}: {flag}{dt:.1f}s {summary}{f' [+{len(images)} image]' if images else ''}")
    for i, img in enumerate(images):
        raw = base64.b64decode(img["data"])
        path = os.path.join(OUT, f"{name}-{i}.png")
        open(path, "wb").write(raw)
        print(f"    saved {path} ({len(raw)} bytes)")
    return res


full, review = env["WINBRIDGE_FULL_TOKEN"], env["WINBRIDGE_REVIEW_TOKEN"]
print("healthz:", urllib.request.urlopen(BASE + "/healthz", timeout=10).read().decode())
resp, dt = rpc("/mcp", full, "initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "smoke", "version": "1"}})
print("initialize:", resp["result"]["serverInfo"], resp["result"]["protocolVersion"], f"{dt:.1f}s")
resp, dt = rpc("/mcp", full, "tools/list")
names = [t["name"] for t in resp["result"]["tools"]]
print(f"full tools ({len(names)}, {dt:.1f}s):", ", ".join(names))
resp, _ = rpc("/mcp-review", review, "tools/list")
print("review tools:", ", ".join(t["name"] for t in resp["result"]["tools"]))

job = "smoke-" + time.strftime("%Y%m%d-%H%M%S")
call("/mcp", full, "win_system_info", {})
call("/mcp", full, "job_open", {"job": job, "title": "冒烟测试：安装板 100×60，4 孔 Ø8"})
call("/mcp", full, "cad_new_drawing", {"job": job, "metric": True})
for text in ["rectang 0,0 100,60", "circle 10,10 4", "circle 90,10 4", "circle 10,50 4", "circle 90,50 4",
             "dimlinear 0,0 100,0 50,-10", "dimlinear 0,0 0,60 -12,30"]:
    call("/mcp", full, "cad_command_line", {"job": job, "text": text})
call("/mcp", full, "cad_execute", {"job": job, "command": "text", "params": {"position": [0, 70], "height": 4, "text": "安装板 100×60 mm 4-Ø8"}})
call("/mcp", full, "cad_inspect_drawing", {"job": job})
call("/mcp", full, "cad_render", {"job": job, "background": "white"})
for f in ["plate.dxf", "plate.dwg", "plate.pdf"]:
    call("/mcp", full, "cad_save", {"job": job, "path": f})
call("/mcp", full, "cad_save", {"job": job, "path": "..\\escape.dxf"})          # must be refused
call("/mcp", full, "job_publish", {"job": job, "summary": "冒烟测试：100×60 板，4 个 Ø8 孔，两道尺寸，DXF/DWG/PDF。"})
call("/mcp", full, "win_screenshot", {"max_width": 1280})
print("review side:")
call("/mcp-review", review, "jobs_list", {})
call("/mcp-review", review, "review_inspect", {"job": job, "file": "plate.dwg"})
call("/mcp-review", review, "review_render", {"job": job, "file": "plate.dwg"})
res = call("/mcp-review", review, "job_file_link", {"job": job, "file": "plate.dxf"})
link = json.loads(res["content"][0]["text"])
data = urllib.request.urlopen(link["url"], timeout=60).read()
print("  download:", len(data), "bytes, sha256 match:", hashlib.sha256(data).hexdigest() == link["sha256"])
call("/mcp-review", review, "win_powershell", {"script": "whoami"})       # must be refused on review
try:
    rpc("/mcp", review, "tools/list")
    print("  review token on /mcp: ACCEPTED (bad)")
except urllib.error.HTTPError as e:
    print("  review token on /mcp:", e.code)
print("job:", job)
