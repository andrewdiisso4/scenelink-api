#!/usr/bin/env python3
"""Build SceneLink native app assets from the existing brand icon.

Source: web/frontend/images/scenelinkfavicon.png (1024x1024, the real gold
SceneLink pin-and-glass mark on transparency). Nothing is redrawn: the mark is
composited onto SceneLink's dark background.

Outputs (mobile/resources/):
  icon.png             1024x1024 RGB, no alpha  (App Store icon source)
  icon-foreground.png  1024x1024 RGBA           (Android adaptive foreground)
  icon-background.png  1024x1024 RGB            (Android adaptive background)
  splash.png           2732x2732 RGB            (light splash, same dark brand)
  splash-dark.png      2732x2732 RGB            (dark splash)
"""
from pathlib import Path
from PIL import Image

HERE = Path(__file__).resolve().parent
SRC = HERE.parent / 'web' / 'frontend' / 'images' / 'scenelinkfavicon.png'
OUT = HERE / 'resources'
BG = (0x0B, 0x0B, 0x0F)

OUT.mkdir(exist_ok=True)
src = Image.open(SRC).convert('RGBA')
assert src.size == (1024, 1024), src.size

icon = Image.new('RGBA', src.size, BG + (255,))
icon.alpha_composite(src)
icon.convert('RGB').save(OUT / 'icon.png', optimize=True)

Image.new('RGB', (1024, 1024), BG).save(OUT / 'icon-background.png', optimize=True)
# Android adaptive icons crop to the central ~66%; shrink the mark into that safe zone.
fg = Image.new('RGBA', (1024, 1024), (0, 0, 0, 0))
small = src.resize((int(1024 * 0.62), int(1024 * 0.62)), Image.LANCZOS)
off = (1024 - small.size[0]) // 2
fg.alpha_composite(small, (off, off))
fg.save(OUT / 'icon-foreground.png', optimize=True)

S = 2732
for name in ('splash.png', 'splash-dark.png'):
    canvas = Image.new('RGBA', (S, S), BG + (255,))
    mark = src.resize((760, 760), Image.LANCZOS)
    canvas.alpha_composite(mark, ((S - 760) // 2, (S - 760) // 2))
    canvas.convert('RGB').save(OUT / name, optimize=True)

for p in sorted(OUT.glob('*.png')):
    im = Image.open(p)
    print(p.name, im.size, im.mode)
