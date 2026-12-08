#!/usr/bin/env python3
"""Write the CAD relay's drawing queue: 216 plates (24 hours at 3 every 20 minutes), reproducible.

Four kinds in turn: 4 holes, 4 holes with a centre hole, 6 holes, 8 holes; clearance holes for M5-M12.
Every plate is checked before it is written: holes inside the plate, no two holes closer than 1.5 d,
a centre hole clear of the others. Usage: make_queue.py [OUT.csv] [COUNT]
"""
import csv
import math
import random
import sys

HOLES = [(5.5, "M5"), (6.6, "M6"), (9.0, "M8"), (11.0, "M10"), (13.5, "M12")]
KINDS = ["4孔", "4孔+中心孔", "6孔", "8孔"]
NAMES = {"4孔": "安装板", "4孔+中心孔": "法兰安装板", "6孔": "支架板", "8孔": "底座板"}
COLUMNS = ["序号", "图号", "名称", "长", "宽", "孔径", "孔位", "中心孔径", "状态", "任务号", "派单时间", "完成时间", "备注"]


def up10(v):
    return int(math.ceil(v / 10.0) * 10)


def plates(count, seed=20261125):
    rng = random.Random(seed)
    for i in range(1, count + 1):
        kind = KINDS[(i - 1) % 4]
        d, m = rng.choice(HOLES)
        e = max(10.0, math.ceil(d * 1.8 * 2) / 2)
        cols = {"4孔": 2, "4孔+中心孔": 2, "6孔": 3, "8孔": 4}[kind]
        gap = 2 * d + 6
        min_l, min_w = up10(2 * e + (cols - 1) * gap), up10(2 * e + gap)
        if kind == "4孔+中心孔":
            min_l, min_w = max(min_l, up10(2 * e + 60)), max(min_w, up10(2 * e + 40))
        L = rng.randrange(max(min_l, 80), 260, 10)
        W = rng.randrange(max(min_w, 50), max(max(min_w, 50) + 10, min(L, 180)), 10)
        xs = [round(e + k * (L - 2 * e) / (cols - 1), 2) for k in range(cols)]
        pts = [(x, y) for y in (e, W - e) for x in xs]
        center = ""
        if kind == "4孔+中心孔":
            reach = math.hypot(L / 2 - e, W / 2 - e) - d / 2 - 5
            fit = [c for c in (16, 20, 25, 30) if c / 2 < reach and c < W - 2 * e]
            center = str(rng.choice(fit)) if fit else ""
        yield {"序号": i, "图号": f"QB-{i:04d}", "名称": f"{NAMES[kind]}（{len(pts)}×{m} 过孔）", "长": L, "宽": W,
               "孔径": d, "孔位": ";".join(f"{x:g},{y:g}" for x, y in pts), "中心孔径": center,
               "状态": "待办", "任务号": "", "派单时间": "", "完成时间": "", "备注": ""}


def sound(r):
    L, W, d = float(r["长"]), float(r["宽"]), float(r["孔径"])
    pts = [tuple(map(float, p.split(","))) for p in r["孔位"].split(";")]
    ok = all(d / 2 + 3 <= x <= L - d / 2 - 3 and d / 2 + 3 <= y <= W - d / 2 - 3 for x, y in pts)
    ok = ok and all(math.dist(a, b) >= 1.5 * d for k, a in enumerate(pts) for b in pts[k + 1:])
    if r["中心孔径"]:
        c = float(r["中心孔径"])
        ok = ok and all(math.dist(p, (L / 2, W / 2)) >= c / 2 + d / 2 + 3 for p in pts)
    return ok


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else "队列.csv"
    rows = list(plates(int(sys.argv[2]) if len(sys.argv) > 2 else 216))
    bad = [r["图号"] for r in rows if not sound(r)]
    if bad:
        sys.exit(f"unsound plates: {bad}")
    with open(out, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=COLUMNS)
        w.writeheader()
        w.writerows(rows)
    print(f"{out}: {len(rows)} plates, {sum(1 for r in rows if r['中心孔径'])} with a centre hole")


if __name__ == "__main__":
    main()
