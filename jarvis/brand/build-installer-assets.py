#!/usr/bin/env python3
"""Generate the Windows installer artwork from the URJARVIS application icon."""

from __future__ import annotations

import argparse
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


def load_font(paths: tuple[str, ...], size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    """Load the first available font, with Pillow's bitmap font as a last resort."""
    for path in paths:
        if Path(path).is_file():
            try:
                return ImageFont.truetype(path, size, index=0)
            except OSError:
                continue
    return ImageFont.load_default()


def draw_brand(icon_path: Path, output_path: Path, dark: bool) -> None:
    """Draw one 600x196 installer brand image and its 2x variant."""
    icon = Image.open(icon_path).convert('RGBA').resize((112, 112), Image.Resampling.LANCZOS)
    chinese = load_font((
        '/System/Library/Fonts/Hiragino Sans GB.ttc',
        '/System/Library/Fonts/Supplemental/Arial Unicode.ttf',
        'C:/Windows/Fonts/msyh.ttc',
    ), 33)
    latin = load_font((
        '/System/Library/Fonts/Avenir Next.ttc',
        '/System/Library/Fonts/HelveticaNeue.ttc',
        'C:/Windows/Fonts/segoeui.ttf',
    ), 24)
    image = Image.new('RGBA', (600, 196), (0, 0, 0, 0))
    image.alpha_composite(icon, (244, 8))
    draw = ImageDraw.Draw(image)
    chinese_width = draw.textbbox((0, 0), '贾维斯', font=chinese)[2]
    latin_width = draw.textbbox((0, 0), 'URJARVIS', font=latin)[2]
    gap = 16
    left = (600 - chinese_width - gap - latin_width) // 2
    color = (249, 250, 251, 255) if dark else (15, 17, 21, 255)
    draw.text((left, 137), '贾维斯', font=chinese, fill=color)
    draw.text((left + chinese_width + gap, 141), 'URJARVIS', font=latin, fill=color)
    image.save(output_path)
    image.resize((1200, 392), Image.Resampling.LANCZOS).save(output_path.with_name(output_path.stem + '-2x.png'))


def draw_uninstaller_sidebar(icon_path: Path, output_path: Path) -> None:
    """Draw the 164x314 NSIS MUI uninstaller sidebar graphic from the URJARVIS icon."""
    icon = Image.open(icon_path).convert('RGBA').resize((116, 116), Image.Resampling.LANCZOS)
    sidebar = Image.new('RGBA', (164, 314), (245, 246, 248, 255))
    sidebar.alpha_composite(icon, (24, 99))
    sidebar.save(output_path)


def main() -> None:
    """Parse paths and generate the light and dark installer brand assets."""
    parser = argparse.ArgumentParser()
    parser.add_argument('--icon', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    draw_brand(args.icon, args.output / 'brand.png', dark=False)
    draw_brand(args.icon, args.output / 'brand-dark.png', dark=True)
    draw_uninstaller_sidebar(args.icon, args.output / 'uninstaller-sidebar.png')


if __name__ == '__main__':
    main()
