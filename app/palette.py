"""Палітри за правилами колірної гармонії і стилі палітр.

Колірне коло тут художнє (коло Іттена, модель RYB: червоний — жовтий — синій),
як у підручниках з кольорознавства. На ньому доповнювальні пари такі, як їх
бачить дизайнер: червоний ↔ зелений, синій ↔ помаранчевий, жовтий ↔ фіолетовий.
Екран показує кольори в моделі RGB, де кути кола інші (там до червоного
доповнювальний блакитний), тому кут на колі RYB перераховуємо в кут RGB
за опорними точками.

Насиченість і яскравість задає стиль палітри (модель HSV):
  vivid    — яскрава: чисті насичені кольори;
  balanced — природна: помірні кольори;
  pastel   — пастельна: м'які світлі кольори;
  deep     — глибока: насичені темні кольори.
"""

import colorsys
import random

from . import color_math as cm

# (кут на колі RYB, кут на колі RGB)
_RYB_RGB = [(0, 0), (60, 30), (120, 58), (180, 125), (240, 212), (300, 282), (360, 360)]


def _interp(x: float, table: list[tuple[float, float]]) -> float:
    x %= 360
    for (a1, b1), (a2, b2) in zip(table, table[1:]):
        if a1 <= x <= a2:
            return b1 + (b2 - b1) * (x - a1) / (a2 - a1)
    return x


def ryb_to_rgb_hue(h: float) -> float:
    return _interp(h, _RYB_RGB) % 360


def rgb_to_ryb_hue(h: float) -> float:
    return _interp(h, [(b, a) for a, b in _RYB_RGB]) % 360


def hue_gap(a: float, b: float) -> float:
    d = abs(a - b) % 360
    return min(d, 360 - d)


# Правила гармонії: зсуви по колу RYB від основного кольору, градусів
RULES = {
    "complementary": [0, 180],                # доповнювальні: навпроти на колі
    "split-complementary": [0, 150, 210],     # розщеплені доповнювальні: два сусіди протилежного
    "analogous": [0, 30, -30],                # аналогові: сусіди на колі
    "triadic": [0, 120, 240],                 # тріада: рівносторонній трикутник
    "tetradic": [0, 90, 180, 270],            # тетрада: квадрат
    "monochromatic": [0],                     # монохромна: один відтінок різної світлоти
}

# Стиль: діапазони насиченості S і яскравості V (HSV), у відсотках
STYLES = {
    "vivid":    {"s": (90, 100), "v": (90, 100)},
    "balanced": {"s": (55, 72), "v": (68, 84)},
    "pastel":   {"s": (22, 38), "v": (94, 100)},
    "deep":     {"s": (78, 95), "v": (38, 55)},
}


# Око сприймає кольори різної яскравості по-різному: чистий зелений чи блакитний
# при повній яскравості виглядають «кислотними», а жовтий — нормально. Тому для
# кольорів (не пастельних) яскравість V множиться на поправку залежно від відтінку,
# як на колі Іттена: жовтий найсвітліший, фіолетовий і зелений темніші.
_V_BY_HUE = [(0, 1.0), (30, 1.0), (58, 1.0), (90, 0.84), (125, 0.68), (175, 0.68), (205, 0.82),
             (230, 0.80), (270, 0.66), (300, 0.76), (330, 0.88), (360, 1.0)]


def _hsv_hex(rgb_hue: float, s: float, v: float) -> str:
    r, g, b = colorsys.hsv_to_rgb((rgb_hue % 360) / 360, max(0, min(100, s)) / 100, max(0, min(100, v)) / 100)
    return cm.rgb_to_hex((r * 255, g * 255, b * 255))


def _hex_hsv(hex_value: str) -> tuple[float, float, float]:
    r, g, b = (c / 255 for c in cm.hex_to_rgb(hex_value))
    h, s, v = colorsys.rgb_to_hsv(r, g, b)
    return h * 360, s * 100, v * 100


def _rand(rng: tuple[int, int]) -> float:
    return random.uniform(*rng)


def _styled_v(rgb_hue: float, st: dict, style: str) -> float:
    v = _rand(st["v"])
    return v if style == "pastel" else v * _interp(rgb_hue, _V_BY_HUE)


def harmony_palette(locked: list[str | None], rule: str = "complementary", style: str = "vivid") -> list[str]:
    """5 кольорів за правилом гармонії. Закріплені кольори лишаються на своїх місцях.

    Основний колір — перший закріплений; якщо закріплених немає, береться випадковий
    відтінок. Обов'язково входять усі кольори правила (наприклад, для доповнювальних —
    основний і протилежний). Решту місць палітра добирає випадково з «тонів» цих
    кольорів: світлішого (для фону), темнішого (для тексту) і проміжного. Тому кожна
    нова палітра за тим самим правилом інша, але правило зберігається.
    """
    st = STYLES.get(style, STYLES["vivid"])
    offsets = RULES.get(rule, RULES["complementary"])
    fixed = [c for c in locked if c]
    if fixed:
        base_rgb_hue, base_s, _ = _hex_hsv(fixed[0])
        if base_s < 8:                               # сірий не має відтінку — беремо випадковий
            base_rgb_hue = random.uniform(0, 360)
        base = rgb_to_ryb_hue(base_rgb_hue)
    else:
        base = random.uniform(0, 360)

    # кожен колір правила отримує власний невеликий зсув, щоб палітри відрізнялися
    hues = [base] + [base + off + random.uniform(-12, 12) for off in offsets[1:]]
    rgb_hues = [ryb_to_rgb_hue(h) for h in hues]

    def main(h: float) -> str:                       # основний тон у стилі
        return _hsv_hex(h, _rand(st["s"]), _styled_v(h, st, style))

    def tint(h: float) -> str:                       # світлий, для фону
        return _hsv_hex(h, random.uniform(6, 22), random.uniform(96, 100))

    def soft(h: float) -> str:                       # м'який проміжний
        return _hsv_hex(h, _rand(st["s"]) * random.uniform(0.4, 0.65), min(100, _styled_v(h, st, style) + 12))

    def shade(h: float) -> str:                      # темний, для тексту
        return _hsv_hex(h, random.uniform(55, 85), random.uniform(14, 26))

    def deep(h: float) -> str:                       # насичений темніший
        return _hsv_hex(h, min(100, _rand(st["s"]) + 10), _styled_v(h, st, style) * random.uniform(0.55, 0.7))

    if rule == "monochromatic":
        must = []
        pool = [f(rgb_hues[0]) for f in (tint, soft, shade, deep, main)] + [soft(rgb_hues[0]), deep(rgb_hues[0])]
    else:
        must = [main(h) for h in rgb_hues[1:]]
        pool = [f(h) for h in rgb_hues for f in (tint, soft, shade, deep)]
    base_color = fixed[0] if fixed else main(rgb_hues[0])

    free = sum(1 for c in locked if not c)
    need = free - (0 if fixed else 1) - len(must)
    extras: list[str] = []
    if need > 0:
        # бажано мати і світлий колір для фону, і темний для тексту
        light = [c for c in pool if _hex_hsv(c)[2] >= 95 and _hex_hsv(c)[1] <= 25]
        dark = [c for c in pool if _hex_hsv(c)[2] <= 28]
        if light:
            extras.append(random.choice(light))
        if dark and len(extras) < need:
            extras.append(random.choice(dark))
        rest = [c for c in pool if c not in extras]
        random.shuffle(rest)
        extras += rest[: need - len(extras)]
    generated = ([] if fixed else [base_color]) + must + extras
    generated = generated[:free] if fixed else generated
    it = iter(generated)
    return [c or next(it) for c in locked]


# ---------------------------------------------------------------- стиль для палітри Colormind
LIGHT_L, DARK_L = 85, 22     # HSL-світлота: світліше — фон, темніше — текст
MIN_HUE_GAP = 28             # мінімальна різниця відтінків між кольоровими, градусів


def apply_style(colors: list[str], locked: list[str | None], style: str) -> list[str]:
    """Підправляє незакріплені кольори палітри Colormind під стиль.

    balanced («природна») — без змін, як дала нейромережа. Для інших стилів дуже
    світлий колір (фон) і дуже темний (текст) лишаються, а кольорові отримують
    насиченість і яскравість стилю; схожі відтінки розводяться по колу RYB,
    щоб палітра не складалася з трьох майже однакових кольорів."""
    if style not in STYLES or style == "balanced":
        return colors
    st = STYLES[style]
    used = [rgb_to_ryb_hue(_hex_hsv(c)[0]) for c in locked if c]
    out = []
    for c, lock in zip(colors, locked):
        if lock:
            out.append(c)
            continue
        h, s, l = cm.rgb_to_hsl(cm.hex_to_rgb(c))
        if l >= LIGHT_L:
            out.append(cm.rgb_to_hex(cm.hsl_to_rgb(h, min(s, 40), max(l, 94))))
            continue
        if l <= DARK_L:
            out.append(cm.rgb_to_hex(cm.hsl_to_rgb(h, min(s, 45), min(l, 14))))
            continue
        ryb = rgb_to_ryb_hue(_hex_hsv(c)[0])
        for _ in range(12):
            if all(hue_gap(ryb, u) >= MIN_HUE_GAP for u in used):
                break
            ryb = (ryb + 37) % 360
        used.append(ryb)
        rgb_h = ryb_to_rgb_hue(ryb)
        out.append(_hsv_hex(rgb_h, _rand(st["s"]), _styled_v(rgb_h, st, style)))
    return out
