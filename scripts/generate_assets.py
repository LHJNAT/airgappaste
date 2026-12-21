#!/usr/bin/env python3
"""Studio-quality visual asset generator for AirgapPaste.

Generates all extension icons, Microsoft Edge Store 300x300 logo, and three
1280x800 promo screenshots for Edge Add-ons, Firefox AMO, and launch kits.

Compatible with Python 3.8+ and Pillow 7.2+ (no Pillow 8/9-only APIs), with
a clean pure-Python zlib PNG fallback if Pillow is unavailable.
"""
from __future__ import annotations

import math
import os
import struct
import sys
import zlib
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

try:
    from PIL import Image, ImageDraw, ImageFilter, ImageFont

    HAS_PIL = True
except ImportError:
    HAS_PIL = False


ROOT_DIR = Path(__file__).resolve().parent.parent
STORE_DIR = ROOT_DIR / "store_assets"
ICONS_DIR = STORE_DIR / "icons"

# Brand color palette (Dark Slate + Emerald + High-Contrast Semantic Tokens)
C_BG_DEEP = (7, 13, 25)
C_BG_TOP = (11, 20, 38)
C_BG_BOT = (6, 11, 22)
C_WIN_BG = (13, 22, 39)
C_CARD = (18, 30, 52)
C_CARD_ALT = (22, 36, 62)
C_CODE_BG = (9, 15, 28)
C_BORDER = (38, 56, 88)
C_BORDER_SUBTLE = (28, 43, 70)

C_EMERALD = (16, 185, 129)
C_EMERALD_BRIGHT = (52, 211, 153)
C_EMERALD_DARK = (6, 78, 59)
C_EMERALD_BG = (11, 46, 42)
C_TEAL = (20, 184, 166)

C_SKY = (56, 189, 248)
C_SKY_BG = (12, 42, 68)
C_VIOLET = (167, 139, 250)
C_VIOLET_BG = (38, 28, 72)
C_AMBER = (245, 158, 11)
C_AMBER_BRIGHT = (251, 191, 36)
C_AMBER_BG = (62, 42, 14)
C_ROSE = (251, 113, 133)
C_ROSE_BG = (68, 24, 38)

C_TEXT = (248, 250, 252)
C_TEXT_SEC = (203, 213, 225)
C_TEXT_MUTED = (148, 163, 184)
C_TEXT_DIM = (100, 116, 139)

RESAMPLE_LANCZOS = (
    getattr(getattr(Image, "Resampling", Image), "LANCZOS", Image.ANTIALIAS)
    if HAS_PIL
    else 1
)


def read_png_dimensions(path: Path) -> Optional[Tuple[int, int]]:
    """Read exact width and height from a PNG IHDR chunk."""
    if not path.is_file():
        return None
    data = path.read_bytes()
    if len(data) < 24 or data[:8] != b"\x89PNG\r\n\x1a\n" or data[12:16] != b"IHDR":
        return None
    w, h = struct.unpack(">II", data[16:24])
    return int(w), int(h)


class FontRegistry:
    """Resolves clean UI, monospace, and CJK TrueType fonts across platforms."""

    def __init__(self) -> None:
        self._cache: Dict[Tuple[str, int], object] = {}
        self._paths: Dict[str, Optional[str]] = {
            "sans": self._find_first(
                [
                    r"C:\Windows\Fonts\segoeui.ttf",
                    r"C:\Windows\Fonts\arial.ttf",
                    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
                    "/System/Library/Fonts/Supplemental/Arial.ttf",
                ]
            ),
            "sans_bold": self._find_first(
                [
                    r"C:\Windows\Fonts\segoeuib.ttf",
                    r"C:\Windows\Fonts\arialbd.ttf",
                    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
                    "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
                ]
            ),
            "mono": self._find_first(
                [
                    r"C:\Windows\Fonts\CascadiaMono.ttf",
                    r"C:\Windows\Fonts\consola.ttf",
                    "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
                    "/System/Library/Fonts/Supplemental/Courier New.ttf",
                ]
            ),
            "mono_bold": self._find_first(
                [
                    r"C:\Windows\Fonts\consolab.ttf",
                    r"C:\Windows\Fonts\CascadiaMono.ttf",
                    "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf",
                ]
            ),
            "cjk": self._find_first(
                [
                    r"C:\Windows\Fonts\msjh.ttc",
                    r"C:\Windows\Fonts\segoeui.ttf",
                    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
                ]
            ),
            "cjk_bold": self._find_first(
                [
                    r"C:\Windows\Fonts\msjhbd.ttc",
                    r"C:\Windows\Fonts\msjh.ttc",
                    r"C:\Windows\Fonts\segoeuib.ttf",
                ]
            ),
        }

    @staticmethod
    def _find_first(candidates: Sequence[str]) -> Optional[str]:
        for path_str in candidates:
            if os.path.isfile(path_str):
                return path_str
        return None

    def get(self, style: str, size: int) -> object:
        key = (style, size)
        if key in self._cache:
            return self._cache[key]
        path = self._paths.get(style) or self._paths.get("sans")
        if path:
            try:
                font = ImageFont.truetype(path, size=size)
                self._cache[key] = font
                return font
            except OSError:
                pass
        font = ImageFont.load_default()
        self._cache[key] = font
        return font


def measure_text(draw: "ImageDraw.ImageDraw", text: str, font: object) -> Tuple[int, int]:
    """Measure rendered text width and height safely on Pillow 7.2+."""
    if hasattr(draw, "textbbox"):
        box = draw.textbbox((0, 0), text, font=font)
        return int(box[2] - box[0]), int(box[3] - box[1])
    w, h = draw.textsize(text, font=font)
    return int(w), int(h)


def draw_rounded_rect(
    draw: "ImageDraw.ImageDraw",
    xy: Tuple[int, int, int, int],
    radius: int,
    fill: Optional[Tuple[int, ...]] = None,
    outline: Optional[Tuple[int, ...]] = None,
    width: int = 1,
) -> None:
    """Draw a rounded rectangle compatible with Pillow 7.2.0 and newer."""
    x0, y0, x1, y1 = xy
    if x1 <= x0 or y1 <= y0:
        return
    r = max(0, min(int(radius), (x1 - x0) // 2, (y1 - y0) // 2))

    if r == 0:
        if fill is not None:
            draw.rectangle([x0, y0, x1, y1], fill=fill)
        if outline is not None and width > 0:
            for i in range(width):
                draw.rectangle([x0 + i, y0 + i, x1 - i, y1 - i], outline=outline)
        return

    if fill is not None:
        draw.rectangle([x0 + r, y0, x1 - r, y1], fill=fill)
        draw.rectangle([x0, y0 + r, x1, y1 - r], fill=fill)
        draw.pieslice([x0, y0, x0 + 2 * r, y0 + 2 * r], 180, 270, fill=fill)
        draw.pieslice([x1 - 2 * r, y0, x1, y0 + 2 * r], 270, 360, fill=fill)
        draw.pieslice([x0, y1 - 2 * r, x0 + 2 * r, y1], 90, 180, fill=fill)
        draw.pieslice([x1 - 2 * r, y1 - 2 * r, x1, y1], 0, 90, fill=fill)

    if outline is not None and width > 0:
        for i in range(width):
            ri = max(1, r - i)
            ax0, ay0, ax1, ay1 = x0 + i, y0 + i, x1 - i, y1 - i
            draw.arc([ax0, ay0, ax0 + 2 * ri, ay0 + 2 * ri], 180, 270, fill=outline)
            draw.arc([ax1 - 2 * ri, ay0, ax1, ay0 + 2 * ri], 270, 360, fill=outline)
            draw.arc([ax0, ay1 - 2 * ri, ax0 + 2 * ri, ay1], 90, 180, fill=outline)
            draw.arc([ax1 - 2 * ri, ay1 - 2 * ri, ax1, ay1], 0, 90, fill=outline)
            draw.line([ax0 + ri, ay0, ax1 - ri, ay0], fill=outline)
            draw.line([ax0 + ri, ay1, ax1 - ri, ay1], fill=outline)
            draw.line([ax0, ay0 + ri, ax0, ay1 - ri], fill=outline)
            draw.line([ax1, ay0 + ri, ax1, ay1 - ri], fill=outline)


def make_vertical_gradient(
    width: int,
    height: int,
    top_rgb: Tuple[int, int, int],
    bot_rgb: Tuple[int, int, int],
) -> "Image.Image":
    """Create a smooth vertical RGBA gradient image."""
    strip = Image.new("RGBA", (1, height))
    pixels = []
    denom = max(1, height - 1)
    for y in range(height):
        t = y / denom
        r = int(top_rgb[0] + (bot_rgb[0] - top_rgb[0]) * t)
        g = int(top_rgb[1] + (bot_rgb[1] - top_rgb[1]) * t)
        b = int(top_rgb[2] + (bot_rgb[2] - top_rgb[2]) * t)
        pixels.append((r, g, b, 255))
    strip.putdata(pixels)
    return strip.resize((width, height), Image.BILINEAR)


def composite_radial_glow(
    base: "Image.Image",
    center: Tuple[int, int],
    radius: int,
    rgb: Tuple[int, int, int],
    max_alpha: int,
) -> None:
    """Blend a soft radial glow onto base RGBA image in-place (Pillow 7.2+ safe)."""
    cx, cy = center
    diameter = radius * 2
    small = min(96, max(24, diameter // 8))
    glow_small = Image.new("RGBA", (small, small), (0, 0, 0, 0))
    px = glow_small.load()
    half = small / 2.0
    for y in range(small):
        dy = (y - half) / half
        for x in range(small):
            dx = (x - half) / half
            dist = math.sqrt(dx * dx + dy * dy)
            if dist < 1.0:
                falloff = (1.0 - dist) ** 2.2
                a = int(max_alpha * falloff)
                px[x, y] = (rgb[0], rgb[1], rgb[2], a)
    glow = glow_small.resize((diameter, diameter), Image.BILINEAR)

    x0 = cx - radius
    y0 = cy - radius
    dest_x = max(0, x0)
    dest_y = max(0, y0)
    src_x0 = max(0, -x0)
    src_y0 = max(0, -y0)
    src_x1 = min(diameter, src_x0 + (base.width - dest_x))
    src_y1 = min(diameter, src_y0 + (base.height - dest_y))
    if src_x1 > src_x0 and src_y1 > src_y0:
        cropped = glow.crop((src_x0, src_y0, src_x1, src_y1))
        base.alpha_composite(cropped, (dest_x, dest_y))


def draw_pill(
    draw: "ImageDraw.ImageDraw",
    x: int,
    y: int,
    text: str,
    font: object,
    fg: Tuple[int, int, int],
    bg: Tuple[int, int, int],
    border: Optional[Tuple[int, int, int]] = None,
    pad_x: int = 12,
    pad_y: int = 5,
    dot_color: Optional[Tuple[int, int, int]] = None,
) -> int:
    """Draw a rounded pill badge and return its total width."""
    tw, th = measure_text(draw, text, font)
    dot_space = 14 if dot_color is not None else 0
    w = tw + pad_x * 2 + dot_space
    h = th + pad_y * 2
    r = h // 2
    draw_rounded_rect(draw, (x, y, x + w, y + h), r, fill=bg, outline=border, width=1)
    tx = x + pad_x
    if dot_color is not None:
        cy = y + h // 2
        draw.ellipse([x + pad_x, cy - 4, x + pad_x + 8, cy + 4], fill=dot_color)
        tx += dot_space
    ty = y + (h - th) // 2 - 1
    draw.text((tx, ty), text, font=font, fill=fg)
    return w


def draw_pill_right(
    draw: "ImageDraw.ImageDraw",
    right_x: int,
    y: int,
    text: str,
    font: object,
    fg: Tuple[int, int, int],
    bg: Tuple[int, int, int],
    border: Optional[Tuple[int, int, int]] = None,
    pad_x: int = 10,
    pad_y: int = 4,
    dot_color: Optional[Tuple[int, int, int]] = None,
) -> int:
    """Right-aligned pill helper anchored to right_x."""
    tw, _ = measure_text(draw, text, font)
    dot_space = 14 if dot_color is not None else 0
    w = tw + pad_x * 2 + dot_space
    return draw_pill(
        draw,
        right_x - w,
        y,
        text,
        font,
        fg=fg,
        bg=bg,
        border=border,
        pad_x=pad_x,
        pad_y=pad_y,
        dot_color=dot_color,
    )


def draw_button(
    draw: "ImageDraw.ImageDraw",
    xy: Tuple[int, int, int, int],
    text: str,
    font: object,
    fg: Tuple[int, int, int],
    bg: Tuple[int, int, int],
    outline: Optional[Tuple[int, int, int]] = None,
    radius: int = 7,
) -> None:
    """Draw a cleanly centered rounded button."""
    x0, y0, x1, y1 = xy
    draw_rounded_rect(draw, xy, radius, fill=bg, outline=outline, width=1 if outline else 0)
    tw, th = measure_text(draw, text, font)
    tx = x0 + (x1 - x0 - tw) // 2
    ty = y0 + (y1 - y0 - th) // 2 - 1
    draw.text((tx, ty), text, font=font, fill=fg)


def render_brand_icon(size: int, full_bleed_bg: bool = False) -> "Image.Image":
    """Render anti-aliased AirgapPaste geometric shield emblem at exact size."""
    ss = 4 if size >= 48 else 8
    canvas_sz = size * ss
    img = Image.new("RGBA", (canvas_sz, canvas_sz), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    # Outer badge or full-bleed background
    pad = 0 if full_bleed_bg else int(canvas_sz * 0.04)
    radius = 0 if full_bleed_bg else int(canvas_sz * 0.22)

    bg_grad = make_vertical_gradient(canvas_sz, canvas_sz, (15, 29, 54), (7, 13, 26))
    composite_radial_glow(
        bg_grad,
        (int(canvas_sz * 0.30), int(canvas_sz * 0.24)),
        int(canvas_sz * 0.58),
        C_EMERALD,
        70,
    )
    composite_radial_glow(
        bg_grad,
        (int(canvas_sz * 0.78), int(canvas_sz * 0.80)),
        int(canvas_sz * 0.50),
        C_SKY,
        42,
    )

    if full_bleed_bg:
        img.alpha_composite(bg_grad, (0, 0))
        # Subtle inner frame for Edge 300x300 store tile
        inset = int(canvas_sz * 0.06)
        draw_rounded_rect(
            draw,
            (inset, inset, canvas_sz - inset, canvas_sz - inset),
            int(canvas_sz * 0.16),
            fill=None,
            outline=(36, 68, 92, 180),
            width=max(2, int(canvas_sz * 0.008)),
        )
    else:
        mask = Image.new("L", (canvas_sz, canvas_sz), 0)
        mdraw = ImageDraw.Draw(mask)
        draw_rounded_rect(
            mdraw,
            (pad, pad, canvas_sz - pad, canvas_sz - pad),
            radius,
            fill=255,
        )
        img.paste(bg_grad, (0, 0), mask)
        rim_w = max(2, int(canvas_sz * (0.045 if size <= 32 else 0.024)))
        draw_rounded_rect(
            draw,
            (pad, pad, canvas_sz - pad, canvas_sz - pad),
            radius,
            fill=None,
            outline=C_EMERALD,
            width=rim_w,
        )

    # Geometric Shield Silhouette (split into crisp left/right airgap halves)
    cx = canvas_sz * 0.50
    top_y = canvas_sz * 0.17
    shoulder_y = canvas_sz * 0.27
    mid_y = canvas_sz * 0.56
    bot_y = canvas_sz * 0.84
    half_w = canvas_sz * 0.31
    gap = canvas_sz * (0.030 if size <= 32 else 0.022)

    # Left half of shield (bright emerald)
    left_poly = [
        (cx - gap, top_y),
        (cx - half_w, shoulder_y),
        (cx - half_w * 0.94, mid_y),
        (cx - half_w * 0.54, bot_y - canvas_sz * 0.08),
        (cx - gap, bot_y),
    ]
    # Right half of shield (emerald-teal sheen)
    right_poly = [
        (cx + gap, top_y),
        (cx + half_w, shoulder_y),
        (cx + half_w * 0.94, mid_y),
        (cx + half_w * 0.54, bot_y - canvas_sz * 0.08),
        (cx + gap, bot_y),
    ]

    draw.polygon(left_poly, fill=C_EMERALD_BRIGHT)
    draw.polygon(right_poly, fill=C_EMERALD)

    # Inner dark facet for crisp depth (scales cleanly across all icon sizes)
    inner_scale = 0.68 if size >= 48 else 0.58
    iw = half_w * inner_scale
    itop = top_y + (bot_y - top_y) * 0.14
    ishoulder = shoulder_y + (bot_y - top_y) * 0.10
    imid = mid_y - (bot_y - top_y) * 0.02
    ibot = bot_y - (bot_y - top_y) * 0.14

    inner_left = [
        (cx - gap, itop),
        (cx - iw, ishoulder),
        (cx - iw * 0.92, imid),
        (cx - iw * 0.52, ibot - canvas_sz * 0.05),
        (cx - gap, ibot),
    ]
    inner_right = [
        (cx + gap, itop),
        (cx + iw, ishoulder),
        (cx + iw * 0.92, imid),
        (cx + iw * 0.52, ibot - canvas_sz * 0.05),
        (cx + gap, ibot),
    ]
    draw.polygon(inner_left, fill=(9, 21, 38))
    draw.polygon(inner_right, fill=(7, 17, 32))

    # Crisp architectural airgap chevron/lock core (zero face-like pareidolia, sharp at 16px-300px)
    # Upper split chevron pointing up (symbolic airgap barrier)
    chev_w = iw * 0.68
    chev_t = canvas_sz * (0.068 if size <= 32 else 0.052)
    cy_top = canvas_sz * 0.36
    cy_mid = canvas_sz * 0.49
    # Left wing of chevron
    draw.polygon(
        [
            (cx - gap, cy_top),
            (cx - chev_w, cy_mid),
            (cx - chev_w, cy_mid + chev_t),
            (cx - gap, cy_top + chev_t),
        ],
        fill=C_TEXT,
    )
    # Right wing of chevron
    draw.polygon(
        [
            (cx + gap, cy_top),
            (cx + chev_w, cy_mid),
            (cx + chev_w, cy_mid + chev_t),
            (cx + gap, cy_top + chev_t),
        ],
        fill=C_SKY,
    )

    # Lower crisp shield-lock base bar (solid horizontal airgap seal)
    if size >= 32:
        lock_y = canvas_sz * 0.58
        lock_h = canvas_sz * (0.082 if size == 32 else 0.064)
        lock_w = iw * 0.48
        draw_rounded_rect(
            draw,
            (
                int(cx - lock_w),
                int(lock_y),
                int(cx - gap * 1.15),
                int(lock_y + lock_h),
            ),
            int(lock_h * 0.25),
            fill=C_EMERALD_BRIGHT,
        )
        draw_rounded_rect(
            draw,
            (
                int(cx + gap * 1.15),
                int(lock_y),
                int(cx + lock_w),
                int(lock_y + lock_h),
            ),
            int(lock_h * 0.25),
            fill=C_EMERALD,
        )

    return img.resize((size, size), RESAMPLE_LANCZOS)


def create_screenshot_base(
    fonts: FontRegistry,
    title: str,
    subtitle: str,
    badge_text: str,
    badge_fg: Tuple[int, int, int],
    badge_bg: Tuple[int, int, int],
    badge_border: Tuple[int, int, int],
    badge_dot: Optional[Tuple[int, int, int]],
    url_text: str,
    right_chips: Sequence[Tuple[str, Tuple[int, int, int], Tuple[int, int, int]]],
) -> Tuple["Image.Image", "ImageDraw.ImageDraw"]:
    """Create the shared 1280x800 marketing frame + browser chrome."""
    img = make_vertical_gradient(1280, 800, C_BG_TOP, C_BG_BOT)
    composite_radial_glow(img, (180, 80), 420, C_EMERALD, 36)
    composite_radial_glow(img, (1120, 120), 380, C_SKY, 24)
    composite_radial_glow(img, (640, 760), 460, C_VIOLET, 18)

    draw = ImageDraw.Draw(img)

    # Subtle dot matrix background for depth
    dot_color = (30, 46, 74, 110)
    for gx in range(24, 1280, 32):
        for gy in range(20, 800, 32):
            draw.point((gx, gy), fill=dot_color)

    # Header logo + title + subtitle
    logo = render_brand_icon(52, full_bleed_bg=False)
    img.alpha_composite(logo, (36, 26))
    draw = ImageDraw.Draw(img)

    f_title = fonts.get("sans_bold", 26)
    f_sub = fonts.get("sans", 14)
    f_badge = fonts.get("sans_bold", 12)

    draw.text((102, 24), title, font=f_title, fill=C_TEXT)
    draw.text((102, 60), subtitle, font=f_sub, fill=C_TEXT_MUTED)

    # Right header status pill
    bw, _ = measure_text(draw, badge_text, f_badge)
    dot_extra = 14 if badge_dot is not None else 0
    pill_w = bw + 28 + dot_extra
    draw_pill(
        draw,
        1244 - pill_w,
        36,
        badge_text,
        f_badge,
        fg=badge_fg,
        bg=badge_bg,
        border=badge_border,
        pad_x=14,
        pad_y=7,
        dot_color=badge_dot,
    )

    # Main Application Window Container (x=34..1246, y=102..776)
    draw_rounded_rect(draw, (34, 102, 1246, 776), 14, fill=C_WIN_BG, outline=C_BORDER, width=2)

    # Browser / Window Top Chrome Bar (y=102..144)
    draw_rounded_rect(draw, (36, 104, 1244, 144), 12, fill=(16, 26, 46))
    draw.rectangle([36, 130, 1244, 144], fill=(16, 26, 46))
    draw.line([36, 144, 1244, 144], fill=C_BORDER, width=1)

    # Window traffic lights
    draw.ellipse([54, 118, 66, 130], fill=(239, 68, 68))
    draw.ellipse([74, 118, 86, 130], fill=(245, 158, 11))
    draw.ellipse([94, 118, 106, 130], fill=(16, 185, 129))

    # Address bar pill
    draw_rounded_rect(draw, (124, 111, 740, 137), 8, fill=C_CODE_BG, outline=C_BORDER_SUBTLE, width=1)
    f_url = fonts.get("mono", 12)
    draw.ellipse([136, 120, 144, 128], fill=C_EMERALD)
    draw.text((152, 117), url_text, font=f_url, fill=C_TEXT_SEC)

    # Right chrome chips
    f_chip = fonts.get("sans_bold", 11)
    cx = 1230
    for label, fg, bg in reversed(right_chips):
        tw, _ = measure_text(draw, label, f_chip)
        w = tw + 20
        cx -= w
        draw_pill(draw, cx, 113, label, f_chip, fg=fg, bg=bg, border=C_BORDER, pad_x=10, pad_y=4)
        cx -= 8

    return img, draw


def build_screenshot_1_workbench(fonts: FontRegistry) -> "Image.Image":
    """Screenshot 1: Offline Structured File Workbench (CSV/DOCX/XLSX + Airplane Mode)."""
    img, draw = create_screenshot_base(
        fonts=fonts,
        title="AirgapPaste — Offline Structured File Workbench",
        subtitle="100% Local RAM Sanitization for CSV, TSV, JSON, YAML, .env, .log, .sql, DOCX & XLSX",
        badge_text="AIRPLANE MODE VERIFIED  ·  0 BYTES SENT",
        badge_fg=C_EMERALD_BRIGHT,
        badge_bg=C_EMERALD_BG,
        badge_border=C_EMERALD,
        badge_dot=C_EMERALD_BRIGHT,
        url_text="https://airgappaste.pages.dev   [Offline Service Worker Cached]",
        right_chips=[
            ("Zero CDNs", C_EMERALD_BRIGHT, C_EMERALD_BG),
            ("Analytics OFF", C_SKY, C_SKY_BG),
            ("RAM Vault Only", C_VIOLET, C_VIOLET_BG),
        ],
    )

    f_lbl = fonts.get("sans_bold", 11)
    f_kpi = fonts.get("sans_bold", 22)
    f_ksub = fonts.get("sans", 12)
    f_sec = fonts.get("sans_bold", 14)
    f_mono = fonts.get("mono", 12)
    f_mono_b = fonts.get("mono_bold", 12)
    f_sm = fonts.get("sans", 12)
    f_sm_b = fonts.get("sans_bold", 12)

    # KPI Metric Cards Row (y=158..224)
    kpis = [
        ("SECRETS REDACTED", "14 Items", "6 emails/IDs · 4 UBN · 4 keys/orgs", C_EMERALD_BRIGHT),
        ("NETWORK EGRESS", "0 Bytes", "DevTools Network tab: 0 requests", C_EMERALD_BRIGHT),
        ("STRUCTURED FILES", "9 Formats", "payroll_q4.xlsx + memo.docx loaded", C_SKY),
        ("SESSION VAULT", "RAM Only", "Zero cloud upload · wiped on close", C_VIOLET),
    ]
    kx = 52
    kw = 282
    for heading, value, sub, accent in kpis:
        draw_rounded_rect(draw, (kx, 158, kx + kw, 226), 10, fill=C_CARD, outline=C_BORDER, width=1)
        draw.rectangle([kx + 1, 170, kx + 4, 214], fill=accent)
        draw.text((kx + 16, 166), heading, font=f_lbl, fill=C_TEXT_MUTED)
        draw.text((kx + 16, 182), value, font=f_kpi, fill=accent)
        draw.text((kx + 16, 207), sub, font=f_ksub, fill=C_TEXT_DIM)
        kx += kw + 16

    # Left Pane: Original Local File (x=52..616, y=240..666)
    draw_rounded_rect(draw, (52, 240, 616, 666), 12, fill=C_CARD, outline=C_BORDER, width=1)
    draw.text((68, 254), "LOCAL SOURCE FILE  ·  payroll_q4.xlsx", font=f_sec, fill=C_TEXT)
    draw_pill_right(draw, 602, 251, "STAYS IN BROWSER RAM", f_lbl, C_ROSE, C_ROSE_BG, C_ROSE, pad_x=10, pad_y=4)
    draw.line([52, 286, 616, 286], fill=C_BORDER_SUBTLE, width=1)

    # Table inside Left Pane
    lx0, ly0 = 66, 298
    draw_rounded_rect(draw, (lx0, ly0, 602, 474), 8, fill=C_CODE_BG, outline=C_BORDER_SUBTLE, width=1)
    cols_l = [78, 162, 314, 412, 502]
    headers = ["Employee", "Email", "TW_ID", "UBN", "Salary"]
    draw.rectangle([lx0 + 1, ly0 + 1, 601, ly0 + 30], fill=(17, 29, 50))
    for cx_pos, htxt in zip(cols_l, headers):
        draw.text((cx_pos, ly0 + 8), htxt, font=f_lbl, fill=C_TEXT_MUTED)

    raw_rows = [
        ("Alice Lin", "alice@acme.tw", "A123456789", "22099136", "145000"),
        ("Bob Wu", "bob@acme.tw", "F234567898", "10458574", "162000"),
        ("Eva Chen", "eva@acme.tw", "B120987654", "22099131", "138500"),
        ("Date Ref", "order-ok", "20261220", "non-ubn", "998877"),
    ]
    ry = ly0 + 38
    for idx, row in enumerate(raw_rows):
        if idx % 2 == 1:
            draw.rectangle([lx0 + 2, ry - 4, 600, ry + 26], fill=(13, 22, 38))
        for col_i, val in enumerate(row):
            is_secret = (idx < 3 and col_i in (1, 2, 3))
            cx_pos = cols_l[col_i]
            if is_secret:
                tw, _ = measure_text(draw, val, f_mono)
                draw_rounded_rect(draw, (cx_pos - 4, ry - 2, cx_pos + tw + 6, ry + 20), 4, fill=C_ROSE_BG, outline=(136, 36, 60))
                draw.text((cx_pos + 1, ry + 1), val, font=f_mono, fill=C_ROSE)
            else:
                draw.text((cx_pos, ry + 1), val, font=f_mono, fill=C_TEXT_SEC)
        ry += 34

    # Sub-card inside Left Pane: DOCX & .env snippet
    draw.text((68, 488), "ATTACHED  ·  memo.docx (split runs) & .env", font=f_lbl, fill=C_TEXT_MUTED)
    draw_rounded_rect(draw, (66, 510, 602, 650), 8, fill=C_CODE_BG, outline=C_BORDER_SUBTLE, width=1)
    raw_lines = [
        ("Engagement for ", "Acme & Co", " — NDA ", "Project Titan", ""),
        ("STRIPE_KEY=", "sk_" + "live_51NxYzAbCdEfGhIjKlMnOpQr", "", "", ""),
        ("AWS_ACCESS_KEY_ID=", "AKIAIOSFODNN7EXAMPLE", "", "", ""),
        ("DATABASE_URL=", "postgres://admin:Pass$&$$@10.0.1.5/app", "", "", ""),
    ]
    sy = 524
    for p1, sec1, p2, sec2, p3 in raw_lines:
        cur_x = 80
        for txt, highlight in ((p1, False), (sec1, True), (p2, False), (sec2, True), (p3, False)):
            if not txt:
                continue
            tw, _ = measure_text(draw, txt, f_mono)
            if highlight:
                cur_x += 4
                draw_rounded_rect(draw, (cur_x - 3, sy - 2, cur_x + tw + 5, sy + 19), 4, fill=C_ROSE_BG)
                draw.text((cur_x + 1, sy), txt, font=f_mono, fill=C_ROSE)
                cur_x += tw + 9
            else:
                draw.text((cur_x, sy), txt, font=f_mono, fill=C_TEXT_SEC)
                cur_x += tw
        sy += 30

    # Center Transform Arrow Badge
    draw.ellipse([619, 430, 661, 472], fill=C_EMERALD, outline=C_EMERALD_BRIGHT, width=2)
    draw.text((630, 441), "->", font=fonts.get("mono_bold", 16), fill=C_BG_DEEP)

    # Right Pane: Sanitized Output (x=664..1228, y=240..666)
    draw_rounded_rect(draw, (664, 240, 1228, 666), 12, fill=C_CARD, outline=C_EMERALD, width=1)
    draw.text((680, 254), "SANITIZED OUTPUT  ·  READY FOR AI", font=f_sec, fill=C_EMERALD_BRIGHT)
    draw_pill_right(draw, 1214, 251, "0 LEAKS  ·  VALID XML", f_lbl, C_EMERALD_BRIGHT, C_EMERALD_BG, C_EMERALD, pad_x=10, pad_y=4)
    draw.line([664, 286, 1228, 286], fill=C_BORDER_SUBTLE, width=1)

    rx0, ry0 = 678, 298
    draw_rounded_rect(draw, (rx0, ry0, 1214, 474), 8, fill=C_CODE_BG, outline=C_BORDER_SUBTLE, width=1)
    cols_r = [690, 774, 898, 1012, 1130]
    draw.rectangle([rx0 + 1, ry0 + 1, 1213, ry0 + 30], fill=(17, 29, 50))
    for cx_pos, htxt in zip(cols_r, headers):
        draw.text((cx_pos, ry0 + 8), htxt, font=f_lbl, fill=C_TEXT_MUTED)

    san_rows = [
        ("Alice Lin", ("[EMAIL_01]", C_EMERALD_BRIGHT, C_EMERALD_BG), ("[TW_ID_01]", C_VIOLET, C_VIOLET_BG), ("[TW_UBN_01]", C_VIOLET, C_VIOLET_BG), "145000"),
        ("Bob Wu", ("[EMAIL_02]", C_EMERALD_BRIGHT, C_EMERALD_BG), ("[TW_ID_02]", C_VIOLET, C_VIOLET_BG), ("[TW_UBN_02]", C_VIOLET, C_VIOLET_BG), "162000"),
        ("Eva Chen", ("[EMAIL_03]", C_EMERALD_BRIGHT, C_EMERALD_BG), ("[TW_ID_03]", C_VIOLET, C_VIOLET_BG), ("[TW_UBN_03]", C_VIOLET, C_VIOLET_BG), "138500"),
        ("Date Ref", ("order-ok", None, None), ("20261220", None, None), ("non-ubn", None, None), "998877"),
    ]
    ry = ry0 + 38
    for idx, row in enumerate(san_rows):
        if idx % 2 == 1:
            draw.rectangle([rx0 + 2, ry - 4, 1212, ry + 26], fill=(13, 22, 38))
        for col_i, cell in enumerate(row):
            cx_pos = cols_r[col_i]
            if isinstance(cell, tuple):
                txt, fg, bg = cell
                if fg is not None and bg is not None:
                    tw, _ = measure_text(draw, txt, f_mono_b)
                    draw_rounded_rect(draw, (cx_pos - 4, ry - 2, cx_pos + tw + 6, ry + 20), 4, fill=bg, outline=fg)
                    draw.text((cx_pos + 1, ry + 1), txt, font=f_mono_b, fill=fg)
                else:
                    draw.text((cx_pos, ry + 1), txt, font=f_mono, fill=C_TEXT_SEC)
            else:
                draw.text((cx_pos, ry + 1), cell, font=f_mono, fill=C_TEXT_SEC)
        ry += 34

    # Sanitized DOCX / .env output card
    draw.text((680, 488), "SANITIZED  ·  memo.sanitized.docx & .env (EXACT ROUND-TRIP)", font=f_lbl, fill=C_TEXT_MUTED)
    draw_rounded_rect(draw, (678, 510, 1214, 608), 8, fill=C_CODE_BG, outline=C_BORDER_SUBTLE, width=1)
    san_lines = [
        ("Engagement for ", ("[ORG_01]", C_SKY, C_SKY_BG), " — NDA ", ("[ORG_02]", C_SKY, C_SKY_BG)),
        ("STRIPE_KEY=", ("[SECRET_01]", C_AMBER_BRIGHT, C_AMBER_BG), "   AWS=", ("[SECRET_02]", C_AMBER_BRIGHT, C_AMBER_BG)),
        ("DATABASE_URL=", ("[DB_URI_01]", C_EMERALD_BRIGHT, C_EMERALD_BG), "   ($&/$$ safe)", None),
    ]
    sy = 522
    for p1, tok1, p2, tok2 in san_lines:
        cur_x = 692
        for item in (p1, tok1, p2, tok2):
            if item is None or item == "":
                continue
            if isinstance(item, tuple):
                txt, fg, bg = item
                tw, _ = measure_text(draw, txt, f_mono_b)
                cur_x += 5
                draw_rounded_rect(draw, (cur_x - 3, sy - 2, cur_x + tw + 5, sy + 19), 4, fill=bg, outline=fg)
                draw.text((cur_x + 1, sy), txt, font=f_mono_b, fill=fg)
                cur_x += tw + 11
            else:
                tw, _ = measure_text(draw, item, f_mono)
                draw.text((cur_x, sy), item, font=f_mono, fill=C_TEXT_SEC)
                cur_x += tw
        sy += 28

    # Right Pane Action Buttons (y=620..654)
    draw_button(draw, (678, 620, 882, 654), "Download Sanitized .xlsx", f_sm_b, C_BG_DEEP, C_EMERALD)
    draw_button(draw, (894, 620, 1066, 654), "Re-Hydrate AI Reply", f_sm_b, C_SKY, C_CARD_ALT, outline=C_SKY)
    draw_button(draw, (1078, 620, 1214, 654), "Audit Receipt", f_sm_b, C_TEXT_SEC, C_CARD_ALT, outline=C_BORDER)

    # Bottom DevTools Network Verification Bar (y=680..758)
    draw_rounded_rect(draw, (52, 680, 1228, 758), 10, fill=(10, 16, 29), outline=C_BORDER, width=1)
    draw.rectangle([53, 681, 1227, 709], fill=(15, 23, 40))
    draw.line([53, 709, 1227, 709], fill=C_BORDER_SUBTLE, width=1)

    tabs = [("DevTools:", False), ("Elements", False), ("Console", False), ("Network", True), ("Application", False)]
    tx = 68
    for tname, active in tabs:
        draw.text((tx, 688), tname, font=f_sm_b if active else f_sm, fill=C_EMERALD_BRIGHT if active else C_TEXT_MUTED)
        tw, _ = measure_text(draw, tname, f_sm_b if active else f_sm)
        if active:
            draw.line([tx, 708, tx + tw, 708], fill=C_EMERALD_BRIGHT, width=2)
        tx += tw + 22

    draw_pill_right(draw, 1214, 684, "OFFLINE MODE: ON", f_lbl, C_EMERALD_BRIGHT, C_EMERALD_BG, C_EMERALD, pad_x=10, pad_y=3)
    draw.text(
        (68, 724),
        "0 requests   |   0 B transferred   |   0 B resources   |   Service Worker: sw.js (activated)   |   Turn off Wi-Fi to verify locally",
        font=f_mono,
        fill=C_EMERALD_BRIGHT,
    )

    return img


def build_screenshot_2_chat_shield(fonts: FontRegistry) -> "Image.Image":
    """Screenshot 2: AI Chat Shield + Closed-Shadow-DOM Unmask Side-Drawer."""
    img, draw = create_screenshot_base(
        fonts=fonts,
        title="AI Chat Shield + Closed-Shadow-DOM Unmask Drawer",
        subtitle="Capture-Phase Paste & Drop Interception  ·  Host Page DOM Never Exposes Raw Secrets",
        badge_text="SHADOW ROOT  ·  MODE: CLOSED",
        badge_fg=C_VIOLET,
        badge_bg=C_VIOLET_BG,
        badge_border=C_VIOLET,
        badge_dot=C_EMERALD_BRIGHT,
        url_text="https://chatgpt.com/c/q4-nda-review   [AirgapPaste MV3 Guard Active]",
        right_chips=[
            ("ChatGPT", C_EMERALD_BRIGHT, C_EMERALD_BG),
            ("Claude", C_TEXT_SEC, C_CARD_ALT),
            ("Gemini", C_TEXT_SEC, C_CARD_ALT),
            ("Perplexity + 2", C_TEXT_MUTED, C_CARD_ALT),
        ],
    )

    f_lbl = fonts.get("sans_bold", 11)
    f_sec = fonts.get("sans_bold", 14)
    f_body = fonts.get("sans", 13)
    f_body_b = fonts.get("sans_bold", 13)
    f_mono = fonts.get("mono", 12)
    f_mono_b = fonts.get("mono_bold", 12)

    # Left Column: Host AI Chat DOM (x=52..768, y=158..758)
    draw_rounded_rect(draw, (52, 158, 768, 758), 12, fill=C_CARD, outline=C_BORDER, width=1)
    draw.rectangle([53, 159, 767, 198], fill=(16, 27, 47))
    draw.line([53, 198, 767, 198], fill=C_BORDER_SUBTLE, width=1)
    draw.text((68, 171), "AI CHAT HOST PAGE DOM", font=f_sec, fill=C_TEXT)
    draw_pill_right(draw, 750, 167, "0 RAW SECRETS IN HOST DOM", f_lbl, C_EMERALD_BRIGHT, C_EMERALD_BG, C_EMERALD, pad_x=10, pad_y=4)

    # User Message Bubble (right aligned inside host pane)
    draw_rounded_rect(draw, (148, 214, 750, 336), 12, fill=(23, 39, 68), outline=C_BORDER, width=1)
    draw.text((166, 224), "YOU  (Intercepted synchronously in capture-phase before host JS)", font=f_lbl, fill=C_SKY)
    user_lines = [
        ("Review the Q4 vendor NDA for", ("[ORG_01]", C_SKY, C_SKY_BG), "and verify billing."),
        ("Primary contact:", ("[EMAIL_01]", C_EMERALD_BRIGHT, C_EMERALD_BG), " |  UBN:", ("[TW_UBN_01]", C_VIOLET, C_VIOLET_BG)),
        ("Signatory TW ID:", ("[TW_ID_01]", C_VIOLET, C_VIOLET_BG), " |  Attached: leads.sanitized.csv"),
    ]
    uy = 248
    for line in user_lines:
        cur_x = 166
        for item in line:
            if isinstance(item, tuple):
                txt, fg, bg = item
                tw, _ = measure_text(draw, txt, f_mono_b)
                cur_x += 7
                draw_rounded_rect(draw, (cur_x - 3, uy - 2, cur_x + tw + 5, uy + 19), 4, fill=bg, outline=fg)
                draw.text((cur_x + 1, uy), txt, font=f_mono_b, fill=fg)
                cur_x += tw + 11
            else:
                tw, _ = measure_text(draw, item, f_body)
                draw.text((cur_x, uy), item, font=f_body, fill=C_TEXT)
                cur_x += tw
        uy += 27

    # Assistant Reply Bubble (left aligned inside host pane)
    draw_rounded_rect(draw, (68, 352, 728, 534), 12, fill=C_CODE_BG, outline=C_BORDER_SUBTLE, width=1)
    draw.text((86, 364), "AI ASSISTANT RESPONSE  (Host DOM stays tokenized — React safe)", font=f_lbl, fill=C_TEXT_MUTED)
    ai_lines = [
        ("Summary for", ("[ORG_01]", C_SKY, C_SKY_BG), ":"),
        ("1. Billing recipient", ("[EMAIL_01]", C_EMERALD_BRIGHT, C_EMERALD_BG), "aligns with tax ID", ("[TW_UBN_01]", C_VIOLET, C_VIOLET_BG), "."),
        ("2. Confirm authorized signatory", ("[TW_ID_01]", C_VIOLET, C_VIOLET_BG), "before countersigning."),
        ("3. Found 2 duplicate invoice rows in leads.sanitized.csv (rows 14 & 29)."),
    ]
    ay = 388
    for line in ai_lines:
        cur_x = 86
        if isinstance(line, str):
            draw.text((cur_x, ay), line, font=f_body, fill=C_TEXT_SEC)
        else:
            for item in line:
                if isinstance(item, tuple):
                    txt, fg, bg = item
                    tw, _ = measure_text(draw, txt, f_mono_b)
                    cur_x += 7
                    draw_rounded_rect(draw, (cur_x - 3, ay - 2, cur_x + tw + 5, ay + 19), 4, fill=bg, outline=fg)
                    draw.text((cur_x + 1, ay), txt, font=f_mono_b, fill=fg)
                    cur_x += tw + 11
                else:
                    tw, _ = measure_text(draw, item, f_body)
                    draw.text((cur_x, ay), item, font=f_body, fill=C_TEXT_SEC)
                    cur_x += tw
        ay += 28
    draw_pill(draw, 86, 502, "Host DOM Untouched  ·  Streamed Split Tokens Rehydrated Safely", f_lbl, C_EMERALD_BRIGHT, C_EMERALD_BG, C_EMERALD, pad_x=10, pad_y=3)

    # Fail-Closed Binary File Drop Banner (y=550..612)
    draw_rounded_rect(draw, (68, 550, 750, 612), 10, fill=C_AMBER_BG, outline=C_AMBER, width=1)
    draw.text((86, 560), "FAIL-CLOSED FILE DROP GUARD", font=f_lbl, fill=C_AMBER_BRIGHT)
    draw.text((86, 579), "Blocked raw drop of contract_v3.docx before upload to host page.", font=f_body, fill=C_TEXT)
    draw_button(draw, (552, 565, 736, 597), "Open in Workbench ->", f_lbl, C_BG_DEEP, C_AMBER, radius=6)

    # Composer Bar (y=628..740)
    draw_rounded_rect(draw, (68, 628, 750, 740), 12, fill=(11, 19, 34), outline=C_BORDER, width=1)
    draw.text((86, 646), "Draft follow-up clause for [ORG_01] addressed to [EMAIL_01]...", font=f_body, fill=C_TEXT_MUTED)
    draw.line([82, 690, 736, 690], fill=C_BORDER_SUBTLE, width=1)
    draw_pill(draw, 86, 702, "Paste & Drop Shield: ON", f_lbl, C_EMERALD_BRIGHT, C_EMERALD_BG, C_EMERALD, pad_x=10, pad_y=4, dot_color=C_EMERALD_BRIGHT)
    draw_pill(draw, 282, 702, "storage.session: 5 tokens", f_lbl, C_SKY, C_SKY_BG, C_BORDER, pad_x=10, pad_y=4)
    draw_button(draw, (662, 700, 736, 728), "Send", f_lbl, C_BG_DEEP, C_EMERALD, radius=6)

    # Right Docked Panel: Closed Shadow DOM Floating Unmask Side-Drawer (x=786..1228, y=158..758)
    draw_rounded_rect(draw, (786, 158, 1228, 758), 12, fill=(14, 24, 44), outline=C_EMERALD, width=2)
    draw.rectangle([788, 160, 1226, 206], fill=(11, 36, 39))
    draw.line([788, 206, 1226, 206], fill=C_EMERALD, width=1)
    mini_logo = render_brand_icon(26, full_bleed_bg=False)
    img.alpha_composite(mini_logo, (802, 170))
    draw = ImageDraw.Draw(img)
    draw.text((836, 175), "Local Unmask Drawer", font=f_sec, fill=C_TEXT)
    draw_pill_right(draw, 1210, 172, "CLOSED SHADOW DOM", f_lbl, C_EMERALD_BRIGHT, C_EMERALD_BG, C_EMERALD, pad_x=8, pad_y=3)

    # Isolation Banner
    draw_rounded_rect(draw, (804, 220, 1210, 268), 8, fill=C_EMERALD_BG, outline=(22, 108, 86), width=1)
    draw.text((818, 228), "Isolated UI Layer — Zero Re-Exposure", font=f_lbl, fill=C_EMERALD_BRIGHT)
    draw.text((818, 245), "Restored values render only here; host JS cannot read them.", font=fonts.get("sans", 11), fill=C_TEXT_SEC)

    # Restored Preview Card
    draw.text((804, 282), "RESTORED HUMAN-READABLE PREVIEW", font=f_lbl, fill=C_TEXT_MUTED)
    draw_rounded_rect(draw, (804, 302, 1210, 444), 10, fill=C_CODE_BG, outline=C_BORDER, width=1)
    restored_rows = [
        ("Summary for ", "Project Titan", ":"),
        ("1. Recipient ", "alice.chen@acmecorp.tw", " matches"),
        ("   Taiwan UBN ", "22099136", " (2023 MOF valid)."),
        ("2. Confirm signatory ", "A123456789", " prior"),
        ("   to countersigning Q4 addendum.", "", ""),
    ]
    ry = 316
    for pre, val, post in restored_rows:
        cx_pos = 818
        if pre:
            tw, _ = measure_text(draw, pre, f_body)
            draw.text((cx_pos, ry), pre, font=f_body, fill=C_TEXT_SEC)
            cx_pos += tw
        if val:
            tw, _ = measure_text(draw, val, f_body_b)
            draw_rounded_rect(draw, (cx_pos - 2, ry - 1, cx_pos + tw + 4, ry + 18), 4, fill=C_EMERALD_BG)
            draw.text((cx_pos + 1, ry), val, font=f_body_b, fill=C_EMERALD_BRIGHT)
            cx_pos += tw + 5
        if post:
            draw.text((cx_pos, ry), post, font=f_body, fill=C_TEXT_SEC)
        ry += 24

    # Active Session Vault Table
    draw.text((804, 460), "SESSION VAULT  (RAM-ONLY storage.session)", font=f_lbl, fill=C_TEXT_MUTED)
    draw_rounded_rect(draw, (804, 480, 1210, 652), 10, fill=C_CODE_BG, outline=C_BORDER_SUBTLE, width=1)
    vault_items = [
        ("[ORG_01]", "Project Titan", C_SKY),
        ("[EMAIL_01]", "alice.chen@acmecorp.tw", C_EMERALD_BRIGHT),
        ("[TW_ID_01]", "A123456789", C_VIOLET),
        ("[TW_UBN_01]", "22099136", C_VIOLET),
        ("[SECRET_01]", "AKIAIOSFODNN7EXAMPLE", C_AMBER_BRIGHT),
    ]
    vy = 492
    for idx, (tok, orig, col) in enumerate(vault_items):
        if idx % 2 == 1:
            draw.rectangle([806, vy - 3, 1208, vy + 24], fill=(14, 24, 42))
        draw.text((818, vy), tok, font=f_mono_b, fill=col)
        draw.text((924, vy), "->", font=f_mono, fill=C_TEXT_DIM)
        draw.text((954, vy), orig, font=f_mono, fill=C_TEXT)
        vy += 31

    # Drawer CTA Buttons
    draw_rounded_rect(draw, (804, 668, 1210, 706), 8, fill=C_EMERALD)
    cta_txt = "1-Click Copy Re-Hydrated Reply"
    cw, _ = measure_text(draw, cta_txt, f_body_b)
    draw.text((804 + (406 - cw) // 2, 678), cta_txt, font=f_body_b, fill=C_BG_DEEP)

    draw.text(
        (804, 720),
        "Survives MV3 30s service-worker sleep  ·  Auto-cleared on exit",
        font=fonts.get("sans", 12),
        fill=C_TEXT_MUTED,
    )

    return img


def build_screenshot_3_ooxml_audit(fonts: FontRegistry) -> "Image.Image":
    """Screenshot 3: Compliance Audit Receipt & APAC Checksum Engine + Polar Pro."""
    img, draw = create_screenshot_base(
        fonts=fonts,
        title="Compliance Audit Receipt & APAC Checksum Engine",
        subtitle="Taiwan ID / 2023 UBN Mod-5 Rules  ·  Native OOXML ZIP Parser  ·  Opt-In Polar.sh Pro",
        badge_text="PRO COMPLIANCE SUITE  ·  ZERO TELEMETRY",
        badge_fg=C_AMBER_BRIGHT,
        badge_bg=C_AMBER_BG,
        badge_border=C_AMBER,
        badge_dot=C_EMERALD_BRIGHT,
        url_text="https://airgappaste.pages.dev/#audit-receipt   [Local SHA-256 Proof]",
        right_chips=[
            ("Zero npm Deps", C_EMERALD_BRIGHT, C_EMERALD_BG),
            ("Open-Audit Core", C_SKY, C_SKY_BG),
            ("Polar.sh Pro", C_AMBER_BRIGHT, C_AMBER_BG),
        ],
    )

    f_lbl = fonts.get("sans_bold", 11)
    f_sec = fonts.get("sans_bold", 14)
    f_cjk = fonts.get("cjk_bold", 12)
    f_body = fonts.get("sans", 12)
    f_body_b = fonts.get("sans_bold", 12)
    f_mono = fonts.get("mono", 12)
    f_mono_b = fonts.get("mono_bold", 12)

    # LEFT TOP CARD: APAC & Global Checksum Matrix (x=52..666, y=158..474)
    draw_rounded_rect(draw, (52, 158, 666, 474), 12, fill=C_CARD, outline=C_BORDER, width=1)
    draw.text((68, 172), "APAC & GLOBAL CHECKSUM ENGINE", font=f_sec, fill=C_TEXT)
    draw_pill_right(draw, 652, 169, "HIGH-PRECISION VALIDATORS", f_lbl, C_VIOLET, C_VIOLET_BG, C_VIOLET, pad_x=10, pad_y=4)
    draw.line([52, 204, 666, 204], fill=C_BORDER_SUBTLE, width=1)

    # Matrix Table
    draw_rounded_rect(draw, (66, 216, 652, 458), 8, fill=C_CODE_BG, outline=C_BORDER_SUBTLE, width=1)
    mcols = [78, 256, 376, 524]
    mheaders = ["Detector", "Sample", "Checksum / Rule", "Output"]
    draw.rectangle([67, 217, 651, 246], fill=(17, 29, 50))
    for cx_pos, htxt in zip(mcols, mheaders):
        draw.text((cx_pos, 224), htxt, font=f_lbl, fill=C_TEXT_MUTED)

    matrix_rows = [
        ("Taiwan ID (身分證字號)", "A123456789", "Mod-10 Weighted", "[TW_ID_01]", C_VIOLET, C_VIOLET_BG),
        ("Taiwan UBN (統一編號)", "22099136", "2023 MOF Mod-5", "[TW_UBN_01]", C_VIOLET, C_VIOLET_BG),
        ("UBN 7th-Digit-7 (統編)", "10458574", "(Sum+1) Mod-5", "[TW_UBN_02]", C_VIOLET, C_VIOLET_BG),
        ("Unlabeled Date Guard", "20261220", "No UBN Context", "Preserved", C_SKY, C_SKY_BG),
        ("IBAN & Luhn Cards", "DE893704...", "Mod-97 / IIN+Luhn", "[IBAN_01]", C_EMERALD_BRIGHT, C_EMERALD_BG),
        ("Cloud / API Secrets", "AKIA... / ghp_", "Prefix + Pattern", "[SECRET_01]", C_AMBER_BRIGHT, C_AMBER_BG),
    ]
    my = 256
    for idx, (det, sample, rule, out_tok, fg, bg) in enumerate(matrix_rows):
        if idx % 2 == 1:
            draw.rectangle([68, my - 4, 650, my + 26], fill=(13, 22, 38))
        det_font = f_cjk if any(ord(c) > 127 for c in det) else f_body_b
        draw.text((mcols[0], my + 1), det, font=det_font, fill=C_TEXT)
        draw.text((mcols[1], my + 2), sample, font=f_mono, fill=C_TEXT_SEC)
        draw.text((mcols[2], my + 2), rule, font=f_body, fill=C_TEXT_MUTED)
        tw, _ = measure_text(draw, out_tok, f_mono_b)
        draw_rounded_rect(draw, (mcols[3] - 4, my - 2, mcols[3] + tw + 8, my + 20), 4, fill=bg, outline=fg)
        draw.text((mcols[3] + 2, my + 1), out_tok, font=f_mono_b, fill=fg)
        my += 33

    # LEFT BOTTOM CARD: Zero-Dependency OOXML ZIP Engine (x=52..666, y=490..758)
    draw_rounded_rect(draw, (52, 490, 666, 758), 12, fill=C_CARD, outline=C_BORDER, width=1)
    draw.text((68, 504), "NATIVE OOXML ZIP ENGINE  (ZERO LIBRARIES)", font=f_sec, fill=C_TEXT)
    draw_pill_right(draw, 652, 501, "VALID XML  ·  0 LEAKS", f_lbl, C_EMERALD_BRIGHT, C_EMERALD_BG, C_EMERALD, pad_x=10, pad_y=4)
    draw.line([52, 536, 666, 536], fill=C_BORDER_SUBTLE, width=1)

    # DOCX Box
    draw_rounded_rect(draw, (66, 550, 352, 704), 8, fill=C_CODE_BG, outline=C_BORDER_SUBTLE, width=1)
    draw.text((80, 560), "WORD  ·  memo.docx", font=f_body_b, fill=C_SKY)
    docx_pts = [
        "• Reconstructs split <w:r><w:t> runs",
        "• Scrubs docProps/core.xml author",
        "• Preserves XML entities (&, <, >)",
        "• Lossless local round-trip restore",
    ]
    dy = 586
    for pt in docx_pts:
        draw.text((80, dy), pt, font=f_body, fill=C_TEXT_SEC)
        dy += 27

    # XLSX Box
    draw_rounded_rect(draw, (366, 550, 652, 704), 8, fill=C_CODE_BG, outline=C_BORDER_SUBTLE, width=1)
    draw.text((380, 560), "EXCEL  ·  staff.xlsx", font=f_body_b, fill=C_EMERALD_BRIGHT)
    xlsx_pts = [
        "• Sanitizes sharedStrings & inlineStr",
        "• Converts numeric UBN cells -> str",
        "• Preserves salaries & safe dates",
        "• Validated via ZIP Central Directory",
    ]
    xy_pos = 586
    for pt in xlsx_pts:
        draw.text((380, xy_pos), pt, font=f_body, fill=C_TEXT_SEC)
        xy_pos += 27

    draw.text(
        (68, 720),
        "Verified against split runs, numeric cells, XML entities & metadata leaks.",
        font=f_body,
        fill=C_TEXT_MUTED,
    )

    # RIGHT TOP CARD: Signed Local Compliance Audit Receipt (x=684..1228, y=158..506)
    draw_rounded_rect(draw, (684, 158, 1228, 506), 12, fill=C_CARD, outline=C_EMERALD, width=1)
    draw.text((700, 172), "COMPLIANCE AUDIT RECEIPT", font=f_sec, fill=C_EMERALD_BRIGHT)
    draw_pill_right(draw, 1212, 169, "0 RAW SECRETS IN RECEIPT", f_lbl, C_EMERALD_BRIGHT, C_EMERALD_BG, C_EMERALD, pad_x=10, pad_y=4)
    draw.line([684, 204, 1228, 204], fill=C_BORDER_SUBTLE, width=1)

    draw_rounded_rect(draw, (700, 218, 1212, 464), 8, fill=C_CODE_BG, outline=C_BORDER_SUBTLE, width=1)
    json_lines = [
        ("{", C_TEXT_MUTED, "", C_TEXT),
        ('  "tool": ', C_SKY, '"AirgapPaste",', C_EMERALD_BRIGHT),
        ('  "version": ', C_SKY, '"1.0.0",', C_EMERALD_BRIGHT),
        ('  "timestamp": ', C_SKY, '"2026-12-21T03:20:00.000Z",', C_TEXT_SEC),
        ('  "rawSha256": ', C_SKY, '"8f4e2a9c11...b71d04e3",', C_AMBER_BRIGHT),
        ('  "sanitizedSha256": ', C_SKY, '"3c91d7f042...a20e881b",', C_EMERALD_BRIGHT),
        ('  "totalRedacted": ', C_SKY, "14,", C_VIOLET),
        ('  "countsByCategory": {', C_SKY, "", C_TEXT_MUTED),
        ('    "EMAIL": ', C_TEXT_SEC, '3,  "TW_ID": 2,  "TW_UBN": 3,', C_TEXT),
        ('    "SECRET": ', C_TEXT_SEC, '4,  "ORG": 2', C_TEXT),
        ("  }", C_TEXT_MUTED, "", C_TEXT),
        ("}", C_TEXT_MUTED, "", C_TEXT),
    ]
    jy = 228
    for k_txt, k_col, v_txt, v_col in json_lines:
        draw.text((714, jy), k_txt, font=f_mono, fill=k_col)
        kw_txt, _ = measure_text(draw, k_txt, f_mono)
        if v_txt:
            draw.text((714 + kw_txt, jy), v_txt, font=f_mono, fill=v_col)
        jy += 19

    draw.text(
        (700, 476),
        "SHA-256 input/output proof for client NDA deliverables (never stores PII).",
        font=f_body,
        fill=C_TEXT_MUTED,
    )

    # RIGHT BOTTOM CARD: Polar.sh Pro Licensing (x=684..1228, y=522..758)
    draw_rounded_rect(draw, (684, 522, 1228, 758), 12, fill=C_CARD, outline=C_BORDER, width=1)
    draw.text((700, 536), "POLAR.SH PRO LICENSE  (OPT-IN ONLY)", font=f_sec, fill=C_TEXT)
    draw_pill_right(draw, 1212, 533, "PRO ACTIVE", f_lbl, C_AMBER_BRIGHT, C_AMBER_BG, C_AMBER, pad_x=10, pad_y=4)
    draw.line([684, 568, 1228, 568], fill=C_BORDER_SUBTLE, width=1)

    lic_rows = [
        ("Pricing Tier", "$19 Early-Bird Lifetime  or  $9/mo Pro (VAT Invoice)", C_AMBER_BRIGHT),
        ("API Flow", "POST /activate -> activation_id -> POST /validate", C_SKY),
        ("Offline Grace", "14-Day local cache  ·  0 network calls during redaction", C_EMERALD_BRIGHT),
        ("Free Forever", "Core PII redaction + 25-row file preview · $0 · 0 calls", C_TEXT_SEC),
    ]
    ly = 582
    for label, val, col in lic_rows:
        draw.text((700, ly), label, font=f_body_b, fill=C_TEXT_MUTED)
        draw.text((818, ly), val, font=f_body, fill=col)
        ly += 31

    draw_button(draw, (700, 710, 916, 744), "Export Audit Receipt JSON", f_body_b, C_BG_DEEP, C_EMERALD)
    draw_button(draw, (930, 710, 1212, 744), "Manage Polar.sh License Key", f_body_b, C_AMBER_BRIGHT, C_CARD_ALT, outline=C_AMBER)

    return img


# --- Pure-Python PNG Fallback (only used if Pillow is not installed) ---

def _png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def _write_pure_python_png(path: Path, width: int, height: int, rgba_rows: List[bytes]) -> None:
    raw = bytearray()
    for row in rgba_rows:
        raw.append(0)
        raw.extend(row)
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw), level=6)
    png_bytes = (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", idat)
        + _png_chunk(b"IEND", b"")
    )
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(png_bytes)


def _fallback_generate_all() -> None:
    """Deterministic fallback generator when Pillow is absent."""
    def make_card(w: int, h: int, seed_shift: int) -> List[bytes]:
        rows: List[bytes] = []
        for y in range(h):
            row = bytearray(w * 4)
            t = y / max(1, h - 1)
            for x in range(w):
                idx = x * 4
                cx = abs(x - w // 2) / max(1, w // 2)
                cy = abs(y - h // 2) / max(1, h // 2)
                in_shield = (cx + cy * 0.75) < 0.55 and abs(x - w // 2) > max(1, w // 40)
                if in_shield:
                    r, g, b = (16, 185, 129) if x < w // 2 else (52, 211, 153)
                else:
                    r = int(10 + 18 * ((x + seed_shift) % 37 == 0))
                    g = int(18 + 20 * t + 14 * ((y + seed_shift) % 29 == 0))
                    b = int(34 + 28 * (1.0 - t))
                row[idx] = r
                row[idx + 1] = g
                row[idx + 2] = b
                row[idx + 3] = 255
            rows.append(bytes(row))
        return rows

    for sz in (16, 32, 48, 128):
        _write_pure_python_png(ICONS_DIR / f"icon{sz}.png", sz, sz, make_card(sz, sz, sz))
    _write_pure_python_png(STORE_DIR / "edge_logo_300x300.png", 300, 300, make_card(300, 300, 300))
    for i, name in enumerate(
        (
            "screenshot_1_workbench_1280x800.png",
            "screenshot_2_chat_shield_1280x800.png",
            "screenshot_3_ooxml_audit_1280x800.png",
        ),
        start=1,
    ):
        _write_pure_python_png(STORE_DIR / name, 1280, 800, make_card(1280, 800, i * 17))


def generate_all() -> List[Tuple[Path, Tuple[int, int], int]]:
    """Generate and verify all icons, store logo, and 1280x800 screenshots."""
    ICONS_DIR.mkdir(parents=True, exist_ok=True)
    STORE_DIR.mkdir(parents=True, exist_ok=True)

    expected: List[Tuple[Path, Tuple[int, int], int]] = [
        (ICONS_DIR / "icon16.png", (16, 16), 100),
        (ICONS_DIR / "icon32.png", (32, 32), 100),
        (ICONS_DIR / "icon48.png", (48, 48), 100),
        (ICONS_DIR / "icon128.png", (128, 128), 300),
        (STORE_DIR / "edge_logo_300x300.png", (300, 300), 1000),
        (STORE_DIR / "screenshot_1_workbench_1280x800.png", (1280, 800), 10001),
        (STORE_DIR / "screenshot_2_chat_shield_1280x800.png", (1280, 800), 10001),
        (STORE_DIR / "screenshot_3_ooxml_audit_1280x800.png", (1280, 800), 10001),
    ]

    if HAS_PIL:
        fonts = FontRegistry()
        for sz in (16, 32, 48, 128):
            icon_img = render_brand_icon(sz, full_bleed_bg=False)
            icon_img.save(str(ICONS_DIR / f"icon{sz}.png"), format="PNG", optimize=True)

        edge_logo = render_brand_icon(300, full_bleed_bg=True)
        edge_logo.save(str(STORE_DIR / "edge_logo_300x300.png"), format="PNG", optimize=True)

        s1 = build_screenshot_1_workbench(fonts)
        s1.convert("RGB").save(str(STORE_DIR / "screenshot_1_workbench_1280x800.png"), format="PNG", optimize=True)

        s2 = build_screenshot_2_chat_shield(fonts)
        s2.convert("RGB").save(str(STORE_DIR / "screenshot_2_chat_shield_1280x800.png"), format="PNG", optimize=True)

        s3 = build_screenshot_3_ooxml_audit(fonts)
        s3.convert("RGB").save(str(STORE_DIR / "screenshot_3_ooxml_audit_1280x800.png"), format="PNG", optimize=True)
    else:
        _fallback_generate_all()

    results: List[Tuple[Path, Tuple[int, int], int]] = []
    for path, req_dims, min_bytes in expected:
        dims = read_png_dimensions(path)
        size_bytes = path.stat().st_size if path.is_file() else 0
        if dims != req_dims:
            raise RuntimeError(
                f"Dimension mismatch for {path.name}: expected {req_dims}, got {dims}"
            )
        if size_bytes < min_bytes:
            raise RuntimeError(
                f"File too small for {path.name}: expected >= {min_bytes} bytes, got {size_bytes}"
            )
        results.append((path, dims, size_bytes))
    return results


def main() -> int:
    results = generate_all()
    renderer = "Pillow" if HAS_PIL else "pure-Python zlib fallback"
    print(f"AirgapPaste visual assets generated via {renderer}:")
    for path, (w, h), nbytes in results:
        rel = path.relative_to(ROOT_DIR)
        print(f"  OK  {rel}  ({w}x{h}, {nbytes:,} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
