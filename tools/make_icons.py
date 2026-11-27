"""Иконки Quasar: космическое хранилище — куб-сейф со светящимися ящиками и звездой на крышке.

Запуск (нужен Pillow):  python tools/make_icons.py
Пишет в src-tauri/icons/: icon.png (1024), 128x128@2x.png, 128x128.png, 32x32.png,
icon.icns (через iconutil) и tray.png (монохромный шаблон для строки меню, 44×44).
"""
import math
import random
import subprocess
import tempfile
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

OUT = Path(__file__).resolve().parent.parent / "src-tauri" / "icons"
S = 2048  # рисуем с запасом и уменьшаем — так края гладкие
M, R = S * 100 // 1024, S * 185 // 1024  # поля и радиус «скруглённого квадрата» macOS
BOX = [M, M, S - M, S - M]


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(len(a)))


def vgrad(w, h, top, bottom):
    g = Image.new("RGBA", (1, h))
    for y in range(h):
        g.putpixel((0, y), lerp(top, bottom, y / max(1, h - 1)))
    return g.resize((w, h))


def space_bg(seed, tint=(30, 26, 70)):
    small = Image.new("RGBA", (256, 256))
    px = small.load()
    for y in range(256):
        for x in range(256):
            d = min(1, math.hypot(x - 110, y - 90) / 230)
            px[x, y] = lerp(tint + (255,), (4, 4, 12, 255), d ** 0.8)
    bg = small.resize((S, S), Image.BICUBIC)
    rnd = random.Random(seed)
    st = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(st)
    for _ in range(110):
        x, y = rnd.uniform(M, S - M), rnd.uniform(M, S - M)
        r = rnd.choice([1.5, 2, 2.5, 3]) if rnd.random() < 0.9 else rnd.uniform(4, 6)
        d.ellipse([x - r, y - r, x + r, y + r], fill=(240, 238, 255, rnd.randint(50, 170)))
    bg.alpha_composite(st)
    return bg


def glow(layer, radius, strength=1.0):
    g = layer.filter(ImageFilter.GaussianBlur(radius))
    if strength != 1.0:
        a = g.split()[3].point(lambda v: min(255, int(v * strength)))
        g.putalpha(a)
    return g


def finish(bg):
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle(BOX, R, fill=255)
    edge = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(edge).rounded_rectangle(BOX, R, outline=(255, 255, 255, 40), width=6)
    bg.alpha_composite(edge)
    out = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    out.paste(bg, (0, 0), mask)
    sh = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle([BOX[0], BOX[1] + 20, BOX[2], BOX[3] + 20], R, fill=(0, 0, 0, 110))
    sh = sh.filter(ImageFilter.GaussianBlur(30))
    sh.alpha_composite(out)
    return sh.resize((1024, 1024), Image.LANCZOS)


def iso(cx, cy, x, y, z, k):
    return (cx + (x - y) * k * 0.866, cy + (x + y) * k * 0.5 - z * k)


def app_icon():
    """Куб-хранилище: ящики-слоты светятся, на крышке — звезда."""
    bg = space_bg(5, (24, 30, 72))
    cx, cy, k = S / 2, S * 0.5, S * 0.255
    P = lambda x, y, z: iso(cx, cy, x, y, z, k)
    top = [P(0, 0, 1), P(1, 0, 1), P(1, 1, 1), P(0, 1, 1)]
    left = [P(0, 1, 1), P(1, 1, 1), P(1, 1, 0), P(0, 1, 0)]
    right = [P(1, 0, 1), P(1, 1, 1), P(1, 1, 0), P(1, 0, 0)]
    sh = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(sh).ellipse([cx - k * 1.0, cy + k * 0.95, cx + k * 1.0, cy + k * 1.25], fill=(120, 150, 255, 70))
    bg.alpha_composite(sh.filter(ImageFilter.GaussianBlur(50)))
    lay = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(lay)
    d.polygon(top, fill=(70, 78, 130, 255))
    d.polygon(left, fill=(34, 38, 74, 255))
    d.polygon(right, fill=(22, 24, 50, 255))
    bg.alpha_composite(lay)
    lines = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ld = ImageDraw.Draw(lines)
    cols = [(156, 201, 255), (184, 168, 240), (134, 212, 192)]
    for i, z in enumerate((0.78, 0.5, 0.22)):
        for face in ("l", "r"):
            if face == "l":
                a, b = P(0.15, 1, z), P(0.85, 1, z)
            else:
                a, b = P(1, 0.15, z), P(1, 0.85, z)
            ld.line([a, b], fill=cols[i] + (255,), width=9)
    for poly in (top, left, right):
        ld.line(poly + [poly[0]], fill=(200, 210, 255, 150), width=4)
    bg.alpha_composite(glow(lines, 12, 1.5))
    bg.alpha_composite(lines)
    st = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    sx, sy = P(0.5, 0.5, 1)
    L, w = k * 0.32, k * 0.06
    ImageDraw.Draw(st).polygon([(sx, sy - L * 0.6), (sx + w, sy - w * 0.5), (sx + L, sy), (sx + w, sy + w * 0.5), (sx, sy + L * 0.6), (sx - w, sy + w * 0.5), (sx - L, sy), (sx - w, sy - w * 0.5)], fill=(255, 230, 190, 255))
    bg.alpha_composite(glow(st, 26, 2.0))
    bg.alpha_composite(st)
    return finish(bg)


def tray_icon():
    """Шаблон для строки меню: только чёрный + прозрачность (macOS сам красит под тему)."""
    T = 44 * 8
    img = Image.new("L", (T, T), 0)
    d = ImageDraw.Draw(img)
    # контур изометрического куба
    c, k, lw = T / 2, T * 0.42, int(T * 0.07)
    P = lambda x, y, z: (c + (x - y) * k * 0.866, c - k * 0.0 + (x + y - 1) * k * 0.5 - (z - 0.5) * k)
    hexagon = [P(0, 0, 1), P(1, 0, 1), P(1, 0, 0), P(1, 1, 0), P(0, 1, 0), P(0, 1, 1)]
    d.line(hexagon + [hexagon[0]], fill=255, width=lw, joint="curve")
    d.line([P(0, 1, 1), P(1, 1, 1), P(1, 0, 1)], fill=255, width=lw, joint="curve")
    d.line([P(1, 1, 1), P(1, 1, 0)], fill=255, width=lw)
    # прорези-ящики на боковых гранях
    z = 0.48
    d.line([P(0.25, 1, z), P(0.75, 1, z)], fill=255, width=int(lw * 0.8))
    d.line([P(1, 0.25, z), P(1, 0.75, z)], fill=255, width=int(lw * 0.8))
    small = img.resize((44, 44), Image.LANCZOS)
    out = Image.new("RGBA", (44, 44), (0, 0, 0, 0))
    out.putalpha(small)
    return out


def main():
    icon = app_icon()
    icon.save(OUT / "icon.png")
    icon.resize((256, 256), Image.LANCZOS).save(OUT / "128x128@2x.png")
    icon.resize((128, 128), Image.LANCZOS).save(OUT / "128x128.png")
    icon.resize((32, 32), Image.LANCZOS).save(OUT / "32x32.png")
    with tempfile.TemporaryDirectory() as tmp:
        iconset = Path(tmp) / "icon.iconset"
        iconset.mkdir()
        for size in (16, 32, 128, 256, 512):
            icon.resize((size, size), Image.LANCZOS).save(iconset / f"icon_{size}x{size}.png")
            icon.resize((size * 2, size * 2), Image.LANCZOS).save(iconset / f"icon_{size}x{size}@2x.png")
        subprocess.run(["iconutil", "-c", "icns", str(iconset), "-o", str(OUT / "icon.icns")], check=True)
    tray_icon().save(OUT / "tray.png")
    print("ok:", ", ".join(sorted(p.name for p in OUT.iterdir())))


if __name__ == "__main__":
    main()
