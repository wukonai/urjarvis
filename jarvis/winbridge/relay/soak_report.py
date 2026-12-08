#!/usr/bin/env python3
"""Summarize the CAD relay's long run, on the Bot server.

Reads the office bot's queue, drawing register and progress log from its computer, the soak monitor's
records ($RELAY_METRICS or ./soak/metrics.jsonl), and the Windows gateway's tool log (through wb_call.py), and
prints a Markdown report: plates done / failed / in progress, batches with their dispatch-to-verified
time, rework, gateway availability, memory, and Windows-side tool errors.

Usage: soak_report.py [--no-windows]
"""
import csv
import io
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timedelta, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
METRICS = os.environ.get("RELAY_METRICS", "./soak/metrics.jsonl")
CST = timezone(timedelta(hours=8))


def computer():
    names = subprocess.run(["docker", "ps", "--format", "{{.Names}}"], capture_output=True, text=True).stdout.split()
    return next((n for n in names if n.startswith("rakazo-bot-team")), None)


def read(c, path):
    r = subprocess.run(["docker", "exec", "-u", "1000", c, "cat", path], capture_output=True, text=True)
    return r.stdout.lstrip("\ufeff") if r.returncode == 0 else ""


def when(text):
    """The time at the start of a progress-log line, in UTC+8."""
    text = text.strip()
    m = re.match(r"(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(\.\d+)?(\+00:00|\+08:00|\+0800)?", text)
    if not m:
        return None
    t = datetime.fromisoformat(f"{m.group(1)}T{m.group(2)}")
    return t.replace(tzinfo=timezone.utc).astimezone(CST) if m.group(4) == "+00:00" else t.replace(tzinfo=CST)


def main():
    c = computer()
    if not c:
        sys.exit("no office-bot computer container is running")
    queue = list(csv.DictReader(io.StringIO(read(c, "/home/rakazo/cad/队列.csv"))))
    register = list(csv.DictReader(io.StringIO(read(c, "/home/rakazo/cad/图纸目录.csv"))))

    status = {}
    for r in queue:
        status[r["状态"]] = status.get(r["状态"], 0) + 1
    print("# CAD 接力持续运转报告\n")
    print(f"生成时间：{datetime.now(CST):%Y-%m-%d %H:%M}（北京时间）\n")
    print(f"- 队列：{len(queue)} 张；" + "，".join(f"{k} {v}" for k, v in sorted(status.items())))
    print(f"- 图纸目录：{len(register)} 行（含队列开始前的试做批次）")
    failed = [r for r in queue if r["状态"] == "失败"]
    for r in failed:
        print(f"  - 失败：{r['图号']} {r['备注']}")

    # Batches come from the queue the office bot keeps (任务号, 派单时间, 完成时间, 状态, 备注), not from the
    # free-text progress log, whose wording the bot is free to change.
    batches = {}
    for r in queue:
        job = r["任务号"].strip()
        if not job:
            continue
        b = batches.setdefault(job, {"dispatch": None, "verified": None, "plates": 0, "done": 0, "failed": 0, "rework": 0})
        b["plates"] += 1
        d, v = when(r["派单时间"]), when(r["完成时间"])
        if d and (b["dispatch"] is None or d < b["dispatch"]):
            b["dispatch"] = d
        if r["状态"] == "已完成":
            b["done"] += 1
            if v and (b["verified"] is None or v > b["verified"]):
                b["verified"] = v
        elif r["状态"] == "失败":
            b["failed"] += 1
        m = re.search(r"返工\s*(\d+)\s*次", r["备注"])
        b["rework"] += int(m.group(1)) if m else 0
    finished = [(k, v) for k, v in sorted(batches.items()) if v["done"] == v["plates"] and v["dispatch"] and v["verified"]]
    if finished:
        mins = [(v["verified"] - v["dispatch"]).total_seconds() / 60 for _, v in finished]
        print(f"- 批次：{len(batches)} 个；全部通过 {len(finished)} 个；有失败 {sum(1 for v in batches.values() if v['failed'])} 个；"
              f"派单到验收 平均 {sum(mins) / len(mins):.1f} 分钟，最长 {max(mins):.1f} 分钟；带返工 {sum(1 for _, v in finished if v['rework'])} 个")
        first = min(v["dispatch"] for _, v in finished)
        last = max(v["verified"] for _, v in finished)
        print(f"- 持续时间：{first:%m-%d %H:%M} 到 {last:%m-%d %H:%M}，共 {(last - first).total_seconds() / 3600:.1f} 小时")
    print("\n## 批次\n\n| 批次 | 派单 | 验收 | 用时（分钟） | 结果 |\n| --- | --- | --- | --- | --- |")
    for k, v in sorted(batches.items()):
        d = f"{v['dispatch']:%m-%d %H:%M}" if v["dispatch"] else ""
        w = f"{v['verified']:%H:%M}" if v["verified"] and v["done"] == v["plates"] else ""
        m = f"{(v['verified'] - v['dispatch']).total_seconds() / 60:.1f}" if w and v["dispatch"] else ""
        r = "失败" if v["failed"] else ("通过" if v["done"] == v["plates"] else "进行中")
        extra = f"，返工 {v['rework']} 次" if v["rework"] else ""
        print(f"| {k} | {d} | {w} | {m} | {r}{extra} |")

    if os.path.exists(METRICS):
        recs = [json.loads(l) for l in open(METRICS, encoding="utf-8") if l.strip()]
        up = sum(1 for r in recs if r.get("gateway", {}).get("ok"))
        mem = [r["host_mem_avail_mb"] for r in recs if "host_mem_avail_mb" in r]
        print(f"\n## 监测\n\n- 记录 {len(recs)} 条（每 10 分钟一条），网关在线 {up}/{len(recs)}")
        if mem:
            print(f"- Bot 服务器可用内存：最低 {min(mem)} MB，最新 {mem[-1]} MB")
        stalls = 0
        for a, b in zip(recs, recs[1:]):
            if a.get("catalog_rows") == b.get("catalog_rows") and a.get("queue", {}).get("待办") == b.get("queue", {}).get("待办"):
                stalls += 1
        print(f"- 相邻两条记录之间没有任何进展的次数：{stalls}（每批 20 分钟，偶尔一次属正常）")

    if "--no-windows" not in sys.argv:
        script = r"""
$events = Get-ChildItem C:\URJ\logs\winbridge-*.jsonl | ForEach-Object { Get-Content $_.FullName } | ForEach-Object { $_ | ConvertFrom-Json }
$tools = $events | Where-Object { $_.event -eq 'tool' -and $_.job -like 'QB-*' }
$bad = @($tools | Where-Object { -not $_.ok -and $_.error -notlike '*not published yet*' })
"tool calls on queue jobs: $($tools.Count); unexpected failures: $($bad.Count); gateway starts: $(@($events | Where-Object { $_.event -eq 'start' }).Count); CADCraft processes now: $(@(Get-Process cadcraft-cli -ErrorAction SilentlyContinue).Count)"
$bad | Select-Object -Last 10 | ForEach-Object { '  {0} {1} {2}: {3}' -f $_.ts, $_.tool, $_.job, $_.error }
"""
        args = os.path.join("/tmp", "soak-report-ps.json")
        json.dump({"script": script, "timeout_seconds": 120}, open(args, "w", encoding="utf-8"), ensure_ascii=False)
        r = subprocess.run([sys.executable, os.path.join(HERE, "wb_call.py"), "win_powershell", "@" + args],
                           capture_output=True, text=True)
        print("\n## Windows 工作站\n")
        for line in r.stdout.splitlines()[1:]:
            print(f"- {line.strip()}" if line.strip() else "")


if __name__ == "__main__":
    main()
