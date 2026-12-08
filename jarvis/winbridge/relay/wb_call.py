#!/usr/bin/env python3
"""wb_call.py [--review] TOOL [JSON_ARGS | @FILE]: call one urj-winbridge tool and print the result.
Images are saved under $RELAY_OUT (default /tmp/wb-out). Tokens: $RELAY_TOKENS or ./winbridge-tokens.env."""
import base64, json, os, sys, time, urllib.request

OUT = os.environ.get("RELAY_OUT", "/tmp/wb-out")
args = sys.argv[1:]
review = args and args[0] == "--review"
if review:
    args = args[1:]
tool = args[0]
raw = args[1] if len(args) > 1 else "{}"
params = json.load(open(raw[1:], encoding="utf-8")) if raw.startswith("@") else json.loads(raw)
env = dict(l.split("=", 1) for l in open(os.environ.get("RELAY_TOKENS", "./winbridge-tokens.env")).read().split())
token = env["WINBRIDGE_REVIEW_TOKEN" if review else "WINBRIDGE_FULL_TOKEN"]
body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": tool, "arguments": params}}).encode()
req = urllib.request.Request(os.environ.get("RELAY_GATEWAY", "http://192.0.2.20:8765") + "/" + ("mcp-review" if review else "mcp"), data=body, method="POST",
                             headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"})
resp = json.load(urllib.request.urlopen(req, timeout=1900))
if "error" in resp:
    print("JSON-RPC error:", resp["error"])
    sys.exit(1)
res = resp["result"]
os.makedirs(OUT, exist_ok=True)
for i, c in enumerate(res.get("content", [])):
    if c.get("type") == "text":
        print(c["text"])
    elif c.get("type") == "image":
        p = f"{OUT}/{tool}-{time.strftime('%H%M%S')}-{i}.png"
        open(p, "wb").write(base64.b64decode(c["data"]))
        print("[image saved]", p)
sys.exit(1 if res.get("isError") else 0)
