#!/usr/bin/env bash
# Read-only soak monitor for the Linux→Windows CAD relay. Every 10 minutes it appends one JSON line
# to ${SOAK_OUT:-./soak}/metrics.jsonl: queue counts, catalog rows, the newest progress-log line, the
# Windows gateway's health, and memory use. Stop it with: pkill -f soak-monitor.sh
SOAK_DIR="${SOAK_OUT:-./soak}"
mkdir -p "$SOAK_DIR"
while true; do
  c=$(docker ps --format '{{.Names}}' | grep rakazo-bot-team | head -1)
  python3 - "$c" >> "$SOAK_DIR/metrics.jsonl" 2>> "$SOAK_DIR/monitor.err" <<'PY'
import csv, io, json, os, subprocess, sys, time, urllib.request
c = sys.argv[1]
def sh(cmd):
    return subprocess.run(["docker", "exec", "-u", "1000", c, "sh", "-c", cmd], capture_output=True, text=True, timeout=60).stdout
rec = {"ts": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "computer": c}
try:
    rows = list(csv.DictReader(io.StringIO(sh("cat /home/rakazo/cad/队列.csv").lstrip("﻿"))))
    counts = {}
    for r in rows:
        counts[r["状态"]] = counts.get(r["状态"], 0) + 1
    rec["queue"] = counts
    rec["catalog_rows"] = max(0, len(sh("cat /home/rakazo/cad/图纸目录.csv").strip().splitlines()) - 1)
    lines = [l for l in sh("tail -5 /home/rakazo/cad/进度日志.md").splitlines() if "｜" in l]
    rec["last_log"] = lines[-1][:300] if lines else ""
except Exception as e:
    rec["computer_error"] = str(e)[:200]
try:
    rec["gateway"] = json.load(urllib.request.urlopen(os.environ.get("RELAY_GATEWAY", "http://192.0.2.20:8765").rstrip("/") + "/healthz", timeout=10))
except Exception as e:
    rec["gateway_error"] = str(e)[:200]
stats = subprocess.run(["docker", "stats", "--no-stream", "--format", "{{.Name}} {{.MemUsage}}"], capture_output=True, text=True, timeout=60).stdout
rec["mem"] = {l.split()[0]: l.split()[1] for l in stats.splitlines() if l.split()}
rec["host_mem_avail_mb"] = int(open("/proc/meminfo").read().split("MemAvailable:")[1].split()[0]) // 1024
print(json.dumps(rec, ensure_ascii=False))
PY
  sleep 600
done
