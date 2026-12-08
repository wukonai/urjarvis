#!/usr/bin/env bash
# watch_once.sh [SECONDS]: watch the CAD relay for up to SECONDS (default 560), checking every minute.
# Prints one status line at the end, or returns early with "ALERT ..." when something needs a look:
# no new progress-log line for 45 minutes, a plate marked 失败, the Windows gateway down twice in a
# row, or the Bot server short of memory or disk. Read-only.
limit=${1:-560}
c=$(docker ps --format '{{.Names}}' | grep rakazo-bot-team | head -1)
L=/home/rakazo/cad/进度日志.md
start=$(date +%s); gw_bad=0
status() {
  docker exec -i -u 1000 "$c" python3 - <<'PY' 2>/dev/null
import csv, os, time
rows = list(csv.DictReader(open("/home/rakazo/cad/队列.csv", encoding="utf-8-sig")))
n = {}
for r in rows:
    n[r["状态"]] = n.get(r["状态"], 0) + 1
age = (time.time() - os.path.getmtime("/home/rakazo/cad/进度日志.md")) / 60
last = [l for l in open("/home/rakazo/cad/进度日志.md", encoding="utf-8", errors="replace") if "｜" in l][-1]
batch = next((w for w in last.replace("：", " ").replace("｜", " ").split() if w.startswith("QB-") and len(w) >= 6), "")
print(f"done={n.get('已完成', 0)} doing={n.get('进行中', 0)} todo={n.get('待办', 0)} failed={n.get('失败', 0)} log_age_min={age:.0f} last={batch[:6]}")
PY
}
while :; do
  s=$(status)
  if ! curl -s -m 10 "${RELAY_GATEWAY:-http://192.0.2.20:8765}/healthz" | grep -q '"ok":true'; then gw_bad=$((gw_bad + 1)); else gw_bad=0; fi
  mem=$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo)
  disk=$(df -BG --output=avail / | tail -1 | tr -dc 0-9)
  age=$(echo "$s" | sed -n 's/.*log_age_min=\([0-9]*\).*/\1/p')
  failed=$(echo "$s" | sed -n 's/.*failed=\([0-9]*\).*/\1/p')
  alert=""
  [ -z "$s" ] && alert="cannot read the office bot's files"
  [ "${age:-0}" -ge 45 ] && alert="no progress-log line for ${age} minutes"
  [ "${failed:-0}" -gt 0 ] && alert="${failed} plate(s) marked 失败"
  [ "$gw_bad" -ge 2 ] && alert="Windows gateway not answering"
  [ "${mem:-9999}" -lt 1024 ] && alert="Bot server memory low: ${mem} MB"
  [ "${disk:-99}" -lt 5 ] && alert="Bot server disk low: ${disk} GB"
  now=$(date +%H:%M)
  if [ -n "$alert" ]; then echo "$now ALERT $alert | $s | mem=${mem}MB disk=${disk}G"; exit 2; fi
  if [ $(( $(date +%s) - start )) -ge "$limit" ]; then echo "$now ok | $s | mem=${mem}MB disk=${disk}G"; exit 0; fi
  sleep 60
done
