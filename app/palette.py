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
    відтінок. Якщо кольорів у правилі менше п'яти, палітра доповнюється світлим
    відтінком основного кольору (для фону) і темним (для тексту) — так нею
    можна одразу користуватися в інтерфейсі.
    """
    st = STYLES.get(style, STYLES["vivid"])
    offsets = RULES.get(rule, RULES["complementary"])
    fixed = [c for c in locked if c]
    if fixed:
        base_rgb_hue, base_s, base_v = _hex_hsv(fixed[0])
        if base_s < 8:                               # сірий не має відтінку — беремо випадковий
            base_rgb_hue = random.uniform(0, 360)
        base = rgb_to_ryb_hue(base_rgb_hue)
    else:
        base = random.uniform(0, 360)

    def color(ryb_offset: float, s_mul: float = 1.0, v: float | None = None, jitter: float = 6) -> str:
        h = ryb_to_rgb_hue(base + ryb_offset + random.uniform(-jitter, jitter))
        if v is None:
            v = _styled_v(h, st, style)
        return _hsv_hex(h, _rand(st["s"]) * s_mul, v)

    if rule == "monochromatic":
        v_lo, v_hi = st["v"]
        candidates = [
            color(0, jitter=0),
            color(0, s_mul=0.35, v=min(100, v_hi + 4), jitter=0),     # світлий
            color(0, s_mul=0.65, v=(v_lo + v_hi) / 2 + 4, jitter=0),
            color(0, v=v_lo * 0.7, jitter=0),                          # темніший
            color(0, s_mul=0.8, v=v_lo * 0.38, jitter=0),              # найтемніший
        ]
    else:
        candidates = [color(off, jitter=0 if off == 0 else 6) for off in offsets]
        extras = [
            color(0, s_mul=0.22, v=99, jitter=0),                      # світлий фон
            _hsv_hex(ryb_to_rgb_hue(base + offsets[-1]), 70, 22),       # темний для тексту
            color(offsets[1], s_mul=0.55, v=100),                      # світліший другий колір
        ]
        if len(candidates) == 4:                      # для квадрата важливіший темний колір тексту
            extras = extras[1:2]
        candidates += extras[: 5 - len(candidates)]

    # якщо є закріплені, основний колір уже серед них — його копію не додаємо
    generated = candidates[1:] if fixed else candidates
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
