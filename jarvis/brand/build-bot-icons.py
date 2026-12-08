"""Regenerate the Bot web app's URJARVIS icons (jarvis/bot/apps/web/public) from jarvis/brand/source.

Writes the seven files Rakazo ships, at its sizes, so nothing else in the web app changes, plus
urjarvis-mark.png (256, rounded tile) for the sign-in pages' logo (apps/web/src/components/urjarvis/):
  icon-192.png, icon-512.png   PWA icons; the manifest uses them both as "any" and as "maskable",
                               so they stay full-bleed squares like the source
  apple-touch-icon.png (180)   full-bleed too; iOS rounds the corners itself
  favicon.png (128), favicon-16x16.png, favicon-32x32.png, favicon.ico (16 and 32)
                               the rounded tile of the desktop app's Windows icon
                               (jarvis/brand/build-desktop-icons.sh: 960 px body, radius 170)

Requires Pillow. Run from anywhere: python jarvis/brand/build-bot-icons.py
"""

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "jarvis" / "brand" / "source" / "urjarvis-icon-512.png"
OUT = ROOT / "jarvis" / "bot" / "apps" / "web" / "public"
# Rounded tile geometry of the desktop app's Windows icon, as a share of the tile's side.
RADIUS_SHARE = 170 / 960
# Draw the rounded mask at 4x and scale it down, for smooth corners.
SUPERSAMPLE = 4


def square(size: int) -> Image.Image:
    return Image.open(SOURCE).convert("RGBA").resize((size, size), Image.Resampling.LANCZOS)


def rounded(size: int) -> Image.Image:
    big = size * SUPERSAMPLE
    mask = Image.new("L", (big, big), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, big - 1, big - 1), radius=round(big * RADIUS_SHARE), fill=255)
    tile = square(big)
    tile.putalpha(mask)
    return tile.resize((size, size), Image.Resampling.LANCZOS)


def main() -> None:
    square(512).save(OUT / "icon-512.png", optimize=True)
    square(192).save(OUT / "icon-192.png", optimize=True)
    square(180).save(OUT / "apple-touch-icon.png", optimize=True)
    rounded(128).save(OUT / "favicon.png", optimize=True)
    rounded(32).save(OUT / "favicon-32x32.png", optimize=True)
    rounded(16).save(OUT / "favicon-16x16.png", optimize=True)
    rounded(32).save(OUT / "favicon.ico", sizes=[(16, 16), (32, 32)])
    # Ours, not Rakazo's: the mark on the sign-in pages (UrjarvisMark, shown at 74 px, so 256 covers 3x).
    rounded(256).save(OUT / "urjarvis-mark.png", optimize=True)
    print(f"build-bot-icons: wrote 8 icons to {OUT.relative_to(ROOT).as_posix()}")


if __name__ == "__main__":
    main()
