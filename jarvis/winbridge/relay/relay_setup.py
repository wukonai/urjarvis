#!/usr/bin/env python3
"""Set up and operate the Linux→Windows CAD relay on a URJARVIS Bot (Rakazo) install.

Two bots in the account's space:
  办公主管   office work; delegates CAD jobs with message_bot and verifies them itself
             (read-only "Windows 成果审阅" MCP server, /mcp-review on urj-winbridge)
  CAD 工程师  draws on the Windows CAD workstation (full "Windows CAD 工作站" MCP server, /mcp)
and a routine on 办公主管 that works through ~/cad/队列.csv every 10 minutes.

Usage (on the Bot server, standard library only):
  relay_setup.py check            read-only: bots, MCP servers (with a live test), the routine
  relay_setup.py apply            create or update everything above (idempotent)
  relay_setup.py run-now          start one routine run now
  relay_setup.py pause | resume   switch the routine off / on
  relay_setup.py say BOT TEXT|@FILE  send a message to a bot as the account's user

Files (override with environment variables):
  RELAY_BASE      http://127.0.0.1:5173            the Bot web origin
  RELAY_ACCOUNT   ./winbridge-account.env          email=..., password=... of the Bot account to use
  RELAY_TOKENS    ./winbridge-tokens.env           WINBRIDGE_FULL_TOKEN / WINBRIDGE_REVIEW_TOKEN
  RELAY_GATEWAY   http://192.0.2.20:8765           urj-winbridge
  RELAY_PROMPT    routine-prompt.txt next to this script
Nothing secret is printed.
"""
import http.cookiejar
import json
import os
import sys
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
BASE = os.environ.get("RELAY_BASE", "http://127.0.0.1:5173").rstrip("/")
ACCOUNT = os.environ.get("RELAY_ACCOUNT", "./winbridge-account.env")
TOKENS = os.environ.get("RELAY_TOKENS", "./winbridge-tokens.env")
GATEWAY = os.environ.get("RELAY_GATEWAY", "http://192.0.2.20:8765").rstrip("/")
PROMPT = os.environ.get("RELAY_PROMPT", os.path.join(HERE, "routine-prompt.txt"))

OFFICE = "办公主管"
CAD = "CAD 工程师"
ROUTINE = "CAD 出图巡检（每 10 分钟）"
ROUTINE_PREFIX = "CAD 出图巡检"

CAD_BOT = {
    "name": CAD,
    "description": "在 Windows CAD 工作站上用 CADCraft 画二维零件图，出 DXF/DWG/PDF，并发布带 SHA-256 的成果清单。",
    "instructions": """你是贾维斯的「CAD 工程师」。你的工作电脑是一台 Windows CAD 工作站，工具来自「Windows CAD 工作站」应用（名字以 job_、cad_、win_ 开头）。出图只在这台工作站上做，不要在你自己的 Linux 电脑上画。

接到出图任务时：
1. 用 job_open 开任务。任务号用对方给的；没给就用 cad-年月日-两位序号。
2. 每张图先 cad_new_drawing {"metric": true}，再把外形、全部孔和长宽标注写成一个多行脚本，用一次 cad_script 画完（每行一条 AutoCAD 风格命令，例如：rectang 0,0 120,80 / circle 15,15 4.5 / dimlinear 0,0 120,0 60,-12 / dimlinear 0,0 0,80 -14,40）。cad_command_line 只用来补画或修改单个图元。命令参数不确定时用 cad_list_commands 查。
3. 画完用 cad_inspect_drawing 或 cad_query_entities 核对图元数量、外形尺寸和每个孔的圆心、半径，再用 cad_render 看一眼。
4. 按要求的文件名保存 DXF、DWG、PDF（cad_save 的 path 只写文件名，例如 MP-01.dxf）。一张存完再画下一张。
5. 全部完成后调用 job_publish，summary 写清每张图的文件名、外形尺寸、孔数、孔径和你核对过的结果。
6. 回复派活的人：任务号、每张图的文件名、核对结果。做不到的地方直接说明原因。

只汇报真正做过、核对过的事。工具报错时照实说明；能重试的重试一次。
有中心孔的图：在 (长/2, 宽/2) 画中心孔，并在 summary 里写明中心孔径。
job_publish 之后调用 job_close 关闭这个任务的 CADCraft 会话（文件会保留）。""",
}

OFFICE_BOT = {
    "name": OFFICE,
    "description": "日常办公：整理需求、写文档、做表格、跟进进度；CAD 出图交给 CAD 工程师并负责验收。",
    "instructions": """你是贾维斯的「办公主管」，负责日常办公：整理需求、写文档、做表格、跟进进度。你的电脑是 Linux。

CAD 出图只能在 Windows 工作站上做，交给「CAD 工程师」：用 message_bot 发给它，写清任务号、每张图的图号、外形尺寸、孔位（圆心坐标）、孔径、文件名和要的格式。

它回复以后，你自己验收，不要只听它说：
1. 用「Windows 成果审阅」应用的 job_manifest 看清单，用 job_file_link 拿每个 DXF 的下载链接，在你自己的电脑上用 curl 下载到 ~/cad/<任务号>/，并核对 SHA-256 和清单一致。
2. 在你的电脑上用 Python 的 ezdxf 独立核对外形尺寸、孔数、孔径、孔位（没有就 pip install -i https://pypi.tuna.tsinghua.edu.cn/simple ezdxf）。DWG 也要核对几何：用 ~/.local/libredwg/bin/dwg2dxf -y -o <临时文件>.dxf <图号>.dwg（GNU LibreDWG，和出图用的 CADCraft 无关）转成 DXF，再按同一标准核对；DXF 和 DWG 都通过才算通过。转换时提示 DIMASSOC、TABLESTYLE、MLEADERSTYLE 不稳定或未处理，属于正常，不影响几何。
3. 把每张图记进 ~/cad/图纸目录.csv（列：任务号,图号,名称,外形,孔数,孔径,文件,SHA-256,核对结论,时间），过程写进 ~/cad/进度日志.md。
4. 有差异就把具体问题发回 CAD 工程师返工，直到通过；同一张图三次不过就停下，写明原因。

最后给用户一个简短汇报：做了哪些图、各自的核对结论、目录文件在哪。""",
}


def kv(path):
    out = {}
    for line in open(path, encoding="utf-8").read().splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            out[k.strip()] = v.strip()
    return out


class Client:
    def __init__(self):
        self.jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))

    def post(self, path, payload):
        req = urllib.request.Request(BASE + path, data=json.dumps(payload).encode(), method="POST", headers={
            "content-type": "application/json", "origin": BASE})
        try:
            with self.opener.open(req, timeout=120) as r:
                return r.status, json.loads(r.read() or b"null")
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"null")

    def sign_in(self):
        acct = kv(ACCOUNT)
        status, body = self.post("/api/auth/sign-in/email", {"email": acct["email"], "password": acct["password"]})
        if status != 200:
            sys.exit(f"sign-in failed: HTTP {status}")

    def rpc(self, path, value=None):
        status, body = self.post("/rpc/" + path, {} if value is None else {"json": value})
        if status != 200:
            raise RuntimeError(f"{path}: HTTP {status} {json.dumps(body, ensure_ascii=False)[:500]}")
        return (body or {}).get("json")


def find(items, **match):
    return next((i for i in items if all(i.get(k) == v for k, v in match.items())), None)


def bots(c):
    all_bots = c.rpc("bots/list")
    return find(all_bots, name=OFFICE) or find(all_bots, name="Chief"), find(all_bots, name=CAD)


def check(c):
    office, cad = bots(c)
    print("bots:", {OFFICE: office and office["id"], CAD: cad and cad["id"]})
    for s in c.rpc("mcp/servers/list"):
        if s["slug"].startswith("win-cad"):
            tested = c.rpc("mcp/servers/test", {"id": s["id"]})
            print(f"mcp {s['slug']}: {s['endpoint']} health={tested['health']['status']} tools={tested['health']['toolCount']}")
    if office:
        for r in c.rpc("routines/list", {"botId": office["id"]}):
            print(f"routine {r['name']}: active={r['active']} crons={r['crons']} last={r['lastRunAt']} next={r['nextRunAt']}")
    print("approval mode:", c.rpc("autoReview/get", {})["mode"])


def apply(c):
    tokens = kv(TOKENS)
    office, cad = bots(c)
    if not office:
        sys.exit("no 办公主管/Chief bot in this space")
    if cad:
        c.rpc("bots/update", {"botId": cad["id"], "description": CAD_BOT["description"], "instructions": CAD_BOT["instructions"]})
    else:
        cad = c.rpc("bots/create", dict(CAD_BOT, notifyOnFinish=True))
    c.rpc("bots/update", dict(OFFICE_BOT, botId=office["id"]))
    servers = c.rpc("mcp/servers/list")
    for slug, name, path, token, bot, desc in [
        ("win-cad-full", "Windows CAD 工作站", "/mcp", tokens["WINBRIDGE_FULL_TOKEN"], cad["id"],
         "Windows CAD 工作站：CADCraft 出图、任务目录、PowerShell、截图。"),
        ("win-cad-review", "Windows 成果审阅", "/mcp-review", tokens["WINBRIDGE_REVIEW_TOKEN"], office["id"],
         "Windows CAD 工作站的成果只读查看：任务列表、清单、图纸检查、下载链接。"),
    ]:
        config = {"transport": "streamable_http", "slug": slug, "name": name, "description": desc,
                  "endpoint": GATEWAY + path, "headers": {}, "secret": token, "enabled": True}
        cur = find(servers, slug=slug)
        if cur:
            c.rpc("mcp/servers/save", {"id": cur["id"], "config": config, "access": {"allBots": False, "botIds": [bot]}})
        else:
            c.rpc("mcp/servers/createForBots", {"config": config, "botIds": [bot]})
    c.rpc("autoReview/set", {"mode": "never"})
    prompt = open(PROMPT, encoding="utf-8").read().strip()
    settings = {"name": ROUTINE, "prompt": prompt, "crons": ["*/10 * * * *"], "timezone": "Asia/Shanghai",
                "notify": False, "inChat": False, "active": True}
    cur = routine_of(c, office)
    if cur:
        c.rpc("routines/update", dict(settings, routineId=cur["id"]))
    else:
        c.rpc("routines/create", dict(settings, botId=office["id"]))
    check(c)


def routine_of(c, office):
    # Matched by prefix, so a routine saved under an older name (every 20 minutes) is found too.
    return next((r for r in c.rpc("routines/list", {"botId": office["id"]}) if r["name"].startswith(ROUTINE_PREFIX)), None)


def routine(c):
    office, _ = bots(c)
    r = routine_of(c, office) if office else None
    if not r:
        sys.exit("routine not found; run apply first")
    return r


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else "check"
    c = Client()
    c.sign_in()
    if cmd == "check":
        check(c)
    elif cmd == "apply":
        apply(c)
    elif cmd == "run-now":
        print(c.rpc("routines/testRun", {"routineId": routine(c)["id"]}))
    elif cmd == "say":
        # relay_setup.py say BOT_NAME TEXT_OR_@FILE: send a message to a bot as the account's user.
        name, text = sys.argv[2], sys.argv[3]
        if text.startswith("@"):
            text = open(text[1:], encoding="utf-8").read().strip()
        bot = find(c.rpc("bots/list"), name=name)
        if not bot:
            sys.exit(f"no bot named {name}")
        print(c.rpc("threads/send", {"botId": bot["id"], "text": text}))
    elif cmd in ("pause", "resume"):
        r = c.rpc("routines/update", {"routineId": routine(c)["id"], "active": cmd == "resume"})
        print(f"routine active={r['active']} next={r['nextRunAt']}")
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main()
