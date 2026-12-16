#!/usr/bin/env bash
# Regenerate the Desktop shell's URJARVIS icons from jarvis/brand/source.
#
# Writes apps/desktop/resources/{icon.png,icon-macos.png,icon-windows.png,tray-windows.ico}
# and the three icon SVGs, matching the upstream geometry so nothing else in the shell changes:
#   icon-macos.png    1024 canvas, 824 rounded body at offset 100 (Apple grid), radius 185
#   icon-windows.png  1024 canvas, 960 rounded body at offset 32, radius 170
#   icon.png          1104 canvas, 1024 square body at offset 40
#   tray-windows.ico  7 bitmaps (16-64 px) for the Windows tray, packed by upstream packIco
#   icon*.svg         SVG wrappers around the PNGs, for scripts that start from SVG
# and outside resources/: the Desktop welcome wordmark, the Windows installer brand assets,
# the sidebar mark of packages/jarvis/ui-brand-jarvis, and the apps/web/public favicons and PWA icons.
#
# Requires ffmpeg on PATH. Run from anywhere: bash jarvis/brand/build-desktop-icons.sh
# The current source is the 512 px Tauri icon; a 1024 px or vector master from design
# replaces jarvis/brand/source/urjarvis-icon-512.png and this script picks it up.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source_png="$root/jarvis/brand/source/urjarvis-icon-512.png"
source_ico="$root/jarvis/brand/source/urjarvis-icon.ico"
out="$root/apps/desktop/resources"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# rounded <body> <radius> <canvas> <offset> <output>
rounded() {
  local body="$1" radius="$2" canvas="$3" offset="$4" output="$5"
  cat > "$work/filter.txt" <<FILTER
scale=${body}:${body}:flags=lanczos,format=rgba,
geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='255*clip(${radius}+0.5-hypot(max(max(${radius}-X,X-(W-1-${radius})),0),max(max(${radius}-Y,Y-(H-1-${radius})),0)),0,1)',
pad=${canvas}:${canvas}:${offset}:${offset}:color=0x00000000
FILTER
  ffmpeg -v error -y -i "$source_png" -/vf "$work/filter.txt" -frames:v 1 "$output"
}

rounded 824 185 1024 100 "$out/icon-macos.png"
rounded 960 170 1024 32 "$out/icon-windows.png"
# Windows Explorer and NSIS require classic uncompressed 32-bit DIB+AND-mask entries for <=128 px
# alongside the 256 px PNG entry; an all-PNG ICO breaks small shell/installer icon rendering.
node --input-type=module -e '
import { createRequire } from "node:module"
import { readFileSync, writeFileSync } from "node:fs"
const req = createRequire(process.argv[1])
const sharp = req("sharp")
const input = readFileSync(process.argv[2])
const sizes = [16, 24, 32, 48, 64, 128, 256]
function makeDibEntry(rgba, size) {
  const header = Buffer.alloc(40)
  header.writeUInt32LE(40, 0)
  header.writeInt32LE(size, 4)
  header.writeInt32LE(size * 2, 8)
  header.writeUInt16LE(1, 12)
  header.writeUInt16LE(32, 14)
  header.writeUInt32LE(0, 16)
  header.writeUInt32LE(size * size * 4, 20)
  const xorBuf = Buffer.alloc(size * size * 4)
  const maskStride = Math.ceil(size / 32) * 4
  const andBuf = Buffer.alloc(maskStride * size)
  for (let y = 0; y < size; y++) {
    const srcY = size - 1 - y
    for (let x = 0; x < size; x++) {
      const sOff = (srcY * size + x) * 4
      const dOff = (y * size + x) * 4
      const [r, g, b, a] = [rgba[sOff], rgba[sOff + 1], rgba[sOff + 2], rgba[sOff + 3]]
      xorBuf[dOff] = b
      xorBuf[dOff + 1] = g
      xorBuf[dOff + 2] = r
      xorBuf[dOff + 3] = a
      if (a < 128) andBuf[y * maskStride + (x >> 3)] |= 1 << (7 - (x & 7))
    }
  }
  return Buffer.concat([header, xorBuf, andBuf])
}
const entries = []
for (const size of sizes) {
  entries.push({
    size,
    data: size < 256
      ? makeDibEntry((await sharp(input).resize(size, size).ensureAlpha().raw().toBuffer()), size)
      : await sharp(input).resize(size, size).png().toBuffer(),
  })
}
const header = Buffer.alloc(6 + 16 * entries.length)
header.writeUInt16LE(0, 0)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(entries.length, 4)
let offset = header.length
entries.forEach((entry, idx) => {
  const at = 6 + idx * 16
  const edge = entry.size === 256 ? 0 : entry.size
  header.writeUInt8(edge, at)
  header.writeUInt8(edge, at + 1)
  header.writeUInt16LE(1, at + 4)
  header.writeUInt16LE(32, at + 6)
  header.writeUInt32LE(entry.data.length, at + 8)
  header.writeUInt32LE(offset, at + 12)
  offset += entry.data.length
})
writeFileSync(process.argv[3], Buffer.concat([header, ...entries.map(e => e.data)]))
' "$root/apps/desktop/package.json" "$out/icon-windows.png" "$out/icon-windows.ico"
ffmpeg -v error -y -i "$source_png" \
  -vf "scale=1024:1024:flags=lanczos,format=rgba,pad=1104:1104:40:40:color=0x00000000" \
  -frames:v 1 "$out/icon.png"

# Tray: one bitmap per display scale (TRAY_ICON_SIZES), packed by upstream's packIco so the ICO
# layout stays the one tests/tray-icon.spec.ts checks. Upstream's `render:tray-icon` needs a vector
# `tray-glyph` group and enlarges it 1.2x, which would crop our rounded tile, so it is not used.
tray_sizes=(16 20 24 32 40 48 64)
for size in "${tray_sizes[@]}"; do
  ffmpeg -v error -y -i "$out/icon-windows.png" -vf "scale=${size}:${size}:flags=lanczos" -frames:v 1 "$work/tray-${size}.png"
done
native() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
TRAY_WORK="$(native "$work")" TRAY_SIZES="${tray_sizes[*]}" TRAY_SCRIPT="$(native "$root/apps/desktop/scripts/render-tray-icon.ts")" \
  node --input-type=module -e '
import { readFileSync, writeFileSync } from "node:fs"
import { pathToFileURL } from "node:url"
const { packIco, TRAY_ICON_PATHS, TRAY_ICON_SIZES } = await import(pathToFileURL(process.env.TRAY_SCRIPT).href)
const sizes = process.env.TRAY_SIZES.split(" ").map(Number)
if (sizes.join() !== TRAY_ICON_SIZES.join()) throw new Error(`tray sizes ${sizes} differ from upstream ${TRAY_ICON_SIZES}`)
const entries = sizes.map(size => ({ size, png: readFileSync(`${process.env.TRAY_WORK}/tray-${size}.png`) }))
writeFileSync(TRAY_ICON_PATHS.output, packIco(entries))
'
: "$source_ico" # multi-size reference ICO source

# svg_wrapper <png> <size> <output>: embed a 512 px copy to keep the SVG small.
svg_wrapper() {
  local png="$1" size="$2" output="$3"
  ffmpeg -v error -y -i "$png" -vf "scale=512:512:flags=lanczos" -frames:v 1 "$work/embed.png"
  {
    printf '<svg xmlns="http://www.w3.org/2000/svg" width="%s" height="%s" viewBox="0 0 %s %s">\n' "$size" "$size" "$size" "$size"
    printf '<!-- URJARVIS icon; generated by jarvis/brand/build-desktop-icons.sh -->\n'
    printf '<image width="%s" height="%s" href="data:image/png;base64,' "$size" "$size"
    base64 -w0 "$work/embed.png"
    printf '"/>\n</svg>\n'
  } > "$output"
}

svg_wrapper "$out/icon-macos.png" 1024 "$out/icon-macos.svg"
svg_wrapper "$out/icon-windows.png" 1024 "$out/icon-windows.svg"
# resources/icon.svg stays upstream's: only apps/web/scripts/render-app-icons.ts reads it, apps/web/tests/app-icons.spec.ts
# checks that upstream tile, and the Web icons below are made from the brand PNGs instead. Do not run render:app-icons.

# Welcome-window wordmark: same 472x40 box as upstream (WelcomePage.tsx fixes the <img> size).
# Mark 40 px + "贾维斯" + "URJARVIS", centred; textLength pins each run's width on any font.
welcome="$root/apps/desktop/renderer/assets/welcome-brand.svg"
ffmpeg -v error -y -i "$root/jarvis/brand/source/urjarvis-logo-284.png" -vf "scale=80:80:flags=lanczos" -frames:v 1 "$work/mark.png"
{
  cat <<'SVG'
<svg width="472" height="40" viewBox="0 0 472 40" fill="none" xmlns="http://www.w3.org/2000/svg">
<!-- URJARVIS wordmark; generated by jarvis/brand/build-desktop-icons.sh -->
<style>
  :root { --dsw-alias-label-primary: #0f1115; }
  @media (prefers-color-scheme: dark) { :root { --dsw-alias-label-primary: #f9fafb; } }
  text { fill: var(--dsw-alias-label-primary); font-family: "PingFang SC", "Microsoft YaHei", "Segoe UI", system-ui, sans-serif; font-weight: 600; }
</style>
<defs><clipPath id="mark"><rect x="108" y="0" width="40" height="40" rx="9"/></clipPath></defs>
SVG
  printf '<image x="108" y="0" width="40" height="40" clip-path="url(#mark)" href="data:image/png;base64,'
  base64 -w0 "$work/mark.png"
  printf '"/>\n'
  cat <<'SVG'
<text x="160" y="29" font-size="26" textLength="78" lengthAdjust="spacingAndGlyphs">贾维斯</text>
<text x="252" y="28" font-size="22" textLength="112" lengthAdjust="spacingAndGlyphs">URJARVIS</text>
</svg>
SVG
} > "$welcome"

# Windows NSIS uses PNGs that are converted to BMP on the Windows build host. Keep the
# installer artwork on the same source logo as the application icon so the welcome page
# cannot fall back to the upstream DeepSeek Harness wordmark.
python3 "$root/jarvis/brand/build-installer-assets.py" \
  --icon "$out/icon-windows.png" \
  --output "$root/apps/desktop/installer/assets"

# Sidebar mark for the client brand plugin: 96 px rounded tile (24 px at 4x display scale).
mark_out="$root/packages/jarvis/ui-brand-jarvis/src/client/assets/urjarvis-mark.png"
mkdir -p "$(dirname "$mark_out")"
ffmpeg -v error -y -i "$out/icon-windows.png" -vf "crop=960:960:32:32,scale=96:96:flags=lanczos" -frames:v 1 "$mark_out"

# Web shell (apps/web/public): favicons, home-screen and PWA icons at upstream sizes.
web="$root/apps/web/public"
ffmpeg -v error -y -i "$out/icon-windows.png" -vf "crop=960:960:32:32,scale=180:180:flags=lanczos" -frames:v 1 "$web/apple-touch-icon.png"
ffmpeg -v error -y -i "$out/icon-windows.png" -vf "scale=192:192:flags=lanczos" -frames:v 1 "$web/icon-192.png"
ffmpeg -v error -y -i "$out/icon-windows.png" -vf "scale=512:512:flags=lanczos" -frames:v 1 "$web/icon-512.png"
# Maskable: full-bleed tile, the platform applies its own mask inside the 80 % safe zone.
ffmpeg -v error -y -i "$source_png" -vf "scale=512:512:flags=lanczos" -frames:v 1 "$web/icon-maskable-512.png"
ffmpeg -v error -y -i "$out/icon-windows.png" -vf "scale=64:64:flags=lanczos" -frames:v 1 "$work/favicon.png"
for favicon in favicon.svg favicon-dark.svg; do
  {
    printf '<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50" viewBox="0 0 50 50">\n'
    printf '<!-- URJARVIS favicon; generated by jarvis/brand/build-desktop-icons.sh -->\n'
    printf '<image width="50" height="50" href="data:image/png;base64,'
    base64 -w0 "$work/favicon.png"
    printf '"/>\n</svg>\n'
  } > "$web/$favicon"
done

echo "build-desktop-icons: wrote $(ls "$out" | tr '\n' ' '), installer assets, renderer/assets/welcome-brand.svg, the sidebar mark and apps/web/public icons"
