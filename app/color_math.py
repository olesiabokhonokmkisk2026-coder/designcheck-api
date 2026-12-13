"""Колірна математика: перетворення форматів, контраст WCAG, відтінки, гармонії.

Усе тут — чисті функції без бази даних і мережі, тому їх легко тестувати
і пояснювати.

Контраст за WCAG 2.x:
  1. Кожен канал sRGB (0..255) переводиться в лінійне значення:
       c = канал / 255
       c_lin = c / 12.92                    якщо c <= 0.04045
       c_lin = ((c + 0.055) / 1.055) ** 2.4 інакше
  2. Відносна яскравість: L = 0.2126 R + 0.7152 G + 0.0722 B
     (око найчутливіше до зеленого, найменш — до синього)
  3. Контраст = (L_світліший + 0.05) / (L_темніший + 0.05), від 1:1 до 21:1
Пороги: звичайний текст AA ≥ 4.5, AAA ≥ 7; великий текст (від 24 px або
19 px жирним) AA ≥ 3, AAA ≥ 4.5; елементи інтерфейсу та іконки ≥ 3 (SC 1.4.11).
"""

import colorsys
import re

HEX_RE = re.compile(r"^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$")

WHITE = (255, 255, 255)
BLACK = (0, 0, 0)


class ColorError(ValueError):
    """Рядок не є кольором у форматі HEX."""


def normalize_hex(value: str) -> str:
    """'abc', '#AbC', 'aabbcc' -> '#AABBCC'."""
    m = HEX_RE.match(value.strip())
    if not m:
        raise ColorError(f"«{value}» не є кольором HEX (очікується #RGB або #RRGGBB)")
    h = m.group(1)
    if len(h) == 3:
        h = "".join(ch * 2 for ch in h)
    return "#" + h.upper()


def hex_to_rgb(value: str) -> tuple[int, int, int]:
    h = normalize_hex(value)[1:]
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


def rgb_to_hex(rgb: tuple[float, float, float]) -> str:
    r, g, b = (max(0, min(255, round(c))) for c in rgb)
    return f"#{r:02X}{g:02X}{b:02X}"


def rgb_to_hsl(rgb: tuple[int, int, int]) -> tuple[int, int, int]:
    r, g, b = (c / 255 for c in rgb)
    h, l, s = colorsys.rgb_to_hls(r, g, b)
    return round(h * 360) % 360, round(s * 100), round(l * 100)


def hsl_to_rgb(h: float, s: float, l: float) -> tuple[int, int, int]:
    r, g, b = colorsys.hls_to_rgb((h % 360) / 360, l / 100, s / 100)
    return round(r * 255), round(g * 255), round(b * 255)


def _linear(channel: int) -> float:
    c = channel / 255
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def relative_luminance(rgb: tuple[int, int, int]) -> float:
    r, g, b = (_linear(c) for c in rgb)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast_ratio(fg: tuple[int, int, int], bg: tuple[int, int, int]) -> float:
    l1, l2 = relative_luminance(fg), relative_luminance(bg)
    lighter, darker = max(l1, l2), min(l1, l2)
    return (lighter + 0.05) / (darker + 0.05)


def wcag_report(ratio: float) -> dict:
    """Які рівні WCAG проходить пара кольорів з таким контрастом."""
    r = round(ratio, 2)
    return {
        "ratio": r,
        "ratio_text": f"{r}:1",
        "normal_text": {"AA": ratio >= 4.5, "AAA": ratio >= 7},
        "large_text": {"AA": ratio >= 3, "AAA": ratio >= 4.5},
        "ui_components": {"AA": ratio >= 3},
        "level": "AAA" if ratio >= 7 else "AA" if ratio >= 4.5 else "AA (лише великий текст)" if ratio >= 3 else "не проходить",
    }


def best_text_color(bg: tuple[int, int, int]) -> str:
    """Білий чи чорний текст читається на цьому фоні краще."""
    return "#FFFFFF" if contrast_ratio(WHITE, bg) >= contrast_ratio(BLACK, bg) else "#000000"


def mix(a: tuple[int, int, int], b: tuple[int, int, int], weight: float) -> tuple[float, float, float]:
    """Змішує колір a з кольором b; weight — частка b (0..1)."""
    return tuple(x * (1 - weight) + y * weight for x, y in zip(a, b))


# Шкала відтінків як у Tailwind / Material: 500 — базовий колір,
# світліші — змішування з білим, темніші — з чорним.
SHADE_STEPS = {
    50: ("white", 0.92), 100: ("white", 0.82), 200: ("white", 0.64), 300: ("white", 0.45),
    400: ("white", 0.22), 500: (None, 0.0), 600: ("black", 0.15), 700: ("black", 0.32),
    800: ("black", 0.48), 900: ("black", 0.62), 950: ("black", 0.75),
}


def _shade_plan(count: int | None) -> list[tuple[int, str | None, float]]:
    """Кроки шкали: (номер, з чим змішувати, частка). За замовчуванням 11 кроків 50–950.
    Для іншої кількості — рівномірні кроки від найсвітлішого (92 % білого)
    до найтемнішого (75 % чорного) з базовим кольором посередині; номери 1…count."""
    if count is None or count == len(SHADE_STEPS):
        return [(step, target, weight) for step, (target, weight) in SHADE_STEPS.items()]
    lights = (count - 1) // 2
    darks = count - 1 - lights
    plan = [("white", 0.92 * (lights - i) / lights) for i in range(lights)]
    plan.append((None, 0.0))
    plan += [("black", 0.75 * (i + 1) / darks) for i in range(darks)]
    return [(i + 1, target, weight) for i, (target, weight) in enumerate(plan)]


def shades(base_hex: str, count: int | None = None) -> list[dict]:
    base = hex_to_rgb(base_hex)
    result = []
    for step, target, weight in _shade_plan(count):
        if target is None:
            rgb = base
        else:
            rgb = mix(base, WHITE if target == "white" else BLACK, weight)
        h = rgb_to_hex(rgb)
        rgb_i = hex_to_rgb(h)
        result.append({
            "step": step,
            "hex": h,
            "on_white": round(contrast_ratio(rgb_i, WHITE), 2),
            "on_black": round(contrast_ratio(rgb_i, BLACK), 2),
            "text_color": best_text_color(rgb_i),
        })
    return result


def describe(hex_value: str) -> dict:
    """Повний опис кольору, обчислений локально."""
    h = normalize_hex(hex_value)
    rgb = hex_to_rgb(h)
    hh, s, l = rgb_to_hsl(rgb)
    return {
        "hex": h,
        "rgb": {"r": rgb[0], "g": rgb[1], "b": rgb[2]},
        "hsl": {"h": hh, "s": s, "l": l},
        "luminance": round(relative_luminance(rgb), 4),
        "contrast_on_white": round(contrast_ratio(rgb, WHITE), 2),
        "contrast_on_black": round(contrast_ratio(rgb, BLACK), 2),
        "best_text_color": best_text_color(rgb),
    }


HARMONIES = {
    "complementary": [0, 180],
    "analogous": [-30, 0, 30],
    "triadic": [0, 120, 240],
    "split-complementary": [0, 150, 210],
    "tetradic": [0, 90, 180, 270],
}


def harmony_palette(base_hex: str, mode: str = "analogous", count: int = 5) -> list[str]:
    """Локальний генератор палітри (запасний варіант, коли Colormind недоступний).

    Будує палітру, придатну для інтерфейсу: базовий колір, кольори гармонії
    на колірному колі (зсув відтінку hue), а також дуже темний колір для тексту
    і дуже світлий для фону того самого відтінку.
    """
    base = normalize_hex(base_hex)
    h, s, l = rgb_to_hsl(hex_to_rgb(base))
    offsets = HARMONIES.get(mode, HARMONIES["analogous"])
    candidates = [base]
    candidates += [rgb_to_hex(hsl_to_rgb(h + off, s, l)) for off in offsets if off != 0]
    candidates.append(rgb_to_hex(hsl_to_rgb(h, min(s, 60), 15)))          # темний для тексту
    candidates.append(rgb_to_hex(hsl_to_rgb(h, max(s * 0.5, 15), 95)))    # світлий для фону
    candidates += [rgb_to_hex(hsl_to_rgb(h + 15 * k, s, max(10, l - 20 * k))) for k in range(1, 6)]
    result = []
    for c in candidates:
        if c not in result:
            result.append(c)
    return result[:count]


# ---------------------------------------------------------------- порушення кольоросприйняття
# Симуляція за моделлю Machado, Oliveira, Fernandes (2009), найсильніший ступінь
# порушення. Матриці застосовуються до лінійних (не гамма-кодованих) значень RGB.
CVD_MATRICES = {
    "protanopia": ((0.152286, 1.052583, -0.204868), (0.114503, 0.786281, 0.099216), (-0.003882, -0.048116, 1.051998)),
    "deuteranopia": ((0.367322, 0.860646, -0.227968), (0.280085, 0.672501, 0.047413), (-0.011820, 0.042940, 0.968881)),
    "tritanopia": ((1.255528, -0.076749, -0.178779), (-0.078411, 0.930809, 0.147602), (0.004733, 0.691367, 0.303900)),
}
CVD_TYPES = ("protanopia", "deuteranopia", "tritanopia", "achromatopsia")


def _gamma(c: float) -> int:
    c = min(1.0, max(0.0, c))
    v = c * 12.92 if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055
    return round(v * 255)


def simulate_cvd(hex_value: str, kind: str) -> str:
    """Як колір бачить людина з певним типом порушення кольоросприйняття."""
    r, g, b = (_linear(c) for c in hex_to_rgb(hex_value))
    if kind == "achromatopsia":   # повна колірна сліпота: лишається тільки яскравість
        y = 0.2126 * r + 0.7152 * g + 0.0722 * b
        return rgb_to_hex((_gamma(y),) * 3)
    m = CVD_MATRICES[kind]
    out = tuple(_gamma(row[0] * r + row[1] * g + row[2] * b) for row in m)
    return rgb_to_hex(out)
