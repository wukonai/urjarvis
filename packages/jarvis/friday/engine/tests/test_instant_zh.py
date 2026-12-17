"""Chinese bilingual Instant Commands tests and negative fall-through guards."""

from __future__ import annotations

import pytest

from freefall import instant


@pytest.mark.parametrize(
    "text, kind, extra",
    [
        ("向下滚", "scroll", dict(dy=360)),
        ("帮我往下滚动。", "scroll", dict(dy=360)),
        ("往上滚动下", "scroll", dict(dy=-360)),
        ("向下滚一下", "scroll", dict(dy=360)),
        ("往上滑一下", "scroll", dict(dy=-360)),
        ("往下滚多一点", "scroll", dict(dy=600)),
        ("请向上滚动5下", "scroll", dict(dy=-600)),
        ("往下滚动两下。", "scroll", dict(dy=240)),
        ("上上滚动两下。", "scroll", dict(dy=-240)),
        ("往上滑五下", "scroll", dict(dy=-600)),
        ("朝下滚三下", "scroll", dict(dy=360)),
        ("往下滑一点", "scroll", dict(dy=120)),
        ("向上滚很多！", "scroll", dict(dy=-960)),
        ("向下翻一页", "scroll", dict(pages=1.0)),
        ("向下滚动一屏", "scroll", dict(pages=1.0)),
        ("往上翻半屏", "scroll", dict(pages=-0.5)),
        ("向上滚2页", "scroll", dict(pages=-2.0)),
        ("下一页", "scroll", dict(pages=1.0)),
        ("下一屏", "scroll", dict(pages=1.0)),
        ("上一页", "scroll", dict(pages=-1.0)),
        ("上一屏", "scroll", dict(pages=-1.0)),
        ("向下翻半页", "scroll", dict(pages=0.5)),
        ("下半屏", "scroll", dict(pages=0.5)),
        ("下一个标签页", "press", dict(keys=("control", "tab"))),
        ("切到上一个标签", "press", dict(keys=("control", "shift", "tab"))),
        ("放大", "press", dict(keys=("cmd", "="))),
        ("缩小", "press", dict(keys=("cmd", "-"))),
        ("点击", "click", dict(count=1, button="left")),
        ("点一下", "click", dict(count=1, button="left")),
        ("双击", "click", dict(count=2)),
        ("右键点击", "click", dict(button="right")),
        ("输入 hello world", "type", dict(text="hello world")),
        ('输入 "你好，贾维斯"', "type", dict(text="你好，贾维斯")),
        ("打字 测试", "type", dict(text="测试")),
        ("按回车", "press", dict(keys=("return",))),
        ("按下空格键", "press", dict(keys=("space",))),
        ("按退出", "press", dict(keys=("escape",))),
        ("按 cmd+t", "press", dict(keys=("cmd", "t"))),
        ("撤销", "press", dict(keys=("cmd", "z"))),
        ("打开 Safari", "open", dict(text="Safari")),
        ("帮我打开微信。", "open", dict(text="微信")),
        ("打开 下载文件夹", "open", dict(text="下载")),
        ("打开 github.com。", "open", dict(text="https://github.com")),
    ],
)
def test_zh_grammar_matches(text, kind, extra):
    m = instant.match(text, platform="macos")
    assert m is not None and m.kind == kind
    for k, v in extra.items():
        assert getattr(m, k) == v


def test_zh_browser_only_shortcuts():
    assert instant.match("刷新页面", platform="macos", app="Google Chrome") == instant.Intent(
        "press", keys=("cmd", "r")
    )
    assert instant.match("新建标签页", platform="windows", app="msedge.exe") == instant.Intent(
        "press", keys=("control", "t")
    )
    assert instant.match("后退", platform="macos", app="Safari") == instant.Intent("press", keys=("cmd", "["))
    assert instant.match("前进", platform="windows", app="chrome") == instant.Intent("press", keys=("alt", "right"))
    assert instant.match("页面查找", platform="macos", app="Arc") == instant.Intent("press", keys=("cmd", "f"))

    # Outside a known browser, BROWSER_ONLY commands must fall through to the planner.
    assert instant.match("刷新页面", platform="macos", app="Xcode") is None
    assert instant.match("新建标签页", platform="macos", app="Notes") is None
    assert instant.match("页面查找", platform="macos", app=None) is None


def test_zh_repeat_within_window():
    last = (100.0, 0, 360)
    again = instant.match("再来一次", last_scroll=last, now=110.0)
    assert again is not None and again.kind == "repeat" and again.scale == 1.0
    half = instant.match("再滚一点", last_scroll=last, now=110.0)
    assert half is not None and half.kind == "repeat" and half.scale == 0.5
    assert instant.match("再滚一下", last_scroll=last, now=110.0) == instant.Intent(
        "repeat", dx=0, dy=360, scale=1.0
    )
    assert instant.match("再滑一下", last_scroll=last, now=110.0) == instant.Intent(
        "repeat", dx=0, dy=360, scale=1.0
    )
    assert instant.match("再来一次", last_scroll=last, now=116.0) is None


@pytest.mark.parametrize(
    "text",
    [
        "打开 Safari 搜索天气",
        "打开设置并开启深色模式",
        "打开微信发消息给张三",
        "输入一句问候然后发送",
        "向下滚然后点击购买",
        "帮我看看屏幕",
        "点击发送按钮",
        "按下确认支付按钮",
        "滚动左边的反重力软件",
        "将屏幕上左边的反重力软件往下滚动两下",
        "再来一次",  # no scroll yet
    ],
)
def test_zh_complex_tasks_fall_through_to_planner(text):
    assert instant.match(text, platform="macos", app="Safari") is None
