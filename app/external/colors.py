"""Зовнішні джерела для кольорів.

1. The Color API (https://www.thecolorapi.com) — людська назва кольору
   («Cobalt», «Persian Green») і найближчий іменований колір. Без ключа.
   Назва кольору не змінюється, тому відповідь кешується в таблиці
   color_name_cache назавжди: до зовнішнього API звертаємось один раз на колір.

2. Colormind (http://colormind.io/api/) — генерація гармонійної палітри
   нейромережею; можна «закріпити» свої кольори, решту він доповнить.
   Працює лише по HTTP, але дані не секретні (лише кольори).

Якщо джерело недоступне (тайм-аут, помилка, неочікувана відповідь):
  * назва кольору просто не заповнюється (поле null, external = "unavailable");
  * палітра генерується локально за колірним колом (source = "local").
Сервіс при цьому продовжує працювати.
"""

import json
import logging
import random

import httpx

from .. import color_math as cm
from ..config import settings
from ..db import get_db, now_iso

log = logging.getLogger("designcheck.external")


def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=settings.EXTERNAL_TIMEOUT, headers={"User-Agent": settings.USER_AGENT})


# ---------------------------------------------------------------- The Color API

def _cached_name(hex_value: str) -> dict | None:
    with get_db() as db:
        row = db.execute("SELECT payload FROM color_name_cache WHERE hex = ?", (hex_value,)).fetchone()
    return json.loads(row["payload"]) if row else None


def _store_name(hex_value: str, payload: dict) -> None:
    with get_db() as db:
        db.execute(
            "INSERT OR REPLACE INTO color_name_cache (hex, payload, fetched_at) VALUES (?, ?, ?)",
            (hex_value, json.dumps(payload, ensure_ascii=False), now_iso()),
        )


async def color_name(hex_value: str) -> tuple[dict | None, str]:
    """Повертає ({name, closest_named_hex, exact_match}, джерело).

    Джерело: "cache", "thecolorapi" або "unavailable".
    """
    h = cm.normalize_hex(hex_value)
    cached = _cached_name(h)
    if cached:
        return cached, "cache"
    if not settings.EXTERNAL_ENABLED:
        return None, "unavailable"
    try:
        async with _client() as client:
            resp = await client.get(settings.COLOR_API_URL, params={"hex": h[1:], "format": "json"})
            resp.raise_for_status()
            data = resp.json()
        name = data["name"]
        payload = {
            "name": name["value"],
            "closest_named_hex": name.get("closest_named_hex"),
            "exact_match": bool(name.get("exact_match_name")),
        }
    except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
        log.warning("The Color API недоступний: %s", exc)
        return None, "unavailable"
    _store_name(h, payload)
    return payload, "thecolorapi"


# ---------------------------------------------------------------- Colormind

async def generate_palette(seed: list[str], model: str = "ui", mode: str = "analogous",
                           locked: list[str | None] | None = None,
                           style: str = "balanced") -> tuple[list[str], str]:
    """Палітра з 5 кольорів. Повертає (кольори, джерело).

    seed — кольори, які треба зберегти (стають на перші місця);
    locked — точні позиції: HEX на своєму місці або None (згенерувати);
    style — настрій палітри: balanced (як є), vivid, pastel, deep (див. apply_style)."""
    if locked is None:
        seed = [cm.normalize_hex(s) for s in seed][:5]
        locked = seed + [None] * (5 - len(seed))
    locked = [cm.normalize_hex(c) if c else None for c in locked]
    if settings.EXTERNAL_ENABLED:
        # Colormind приймає 5 «слотів»: [r,g,b] — закріплений колір, "N" — вільний
        slots: list = [list(cm.hex_to_rgb(c)) if c else "N" for c in locked]
        try:
            async with _client() as client:
                resp = await client.post(settings.COLORMIND_URL, json={"model": model, "input": slots})
                resp.raise_for_status()
                result = resp.json()["result"]
            colors = [cm.rgb_to_hex(tuple(c)) for c in result]
            if len(colors) == 5:
                # закріплені кольори повертаємо точно такими, як їх передали
                return apply_style([lc or c for lc, c in zip(locked, colors)], locked, style), "colormind"
        except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
            log.warning("Colormind недоступний: %s", exc)
    fixed = [c for c in locked if c]
    base = fixed[0] if fixed else cm.rgb_to_hex(cm.hsl_to_rgb(random.randint(0, 359), 70, 50))
    generated = [_jitter(c) for c in cm.harmony_palette(base, mode=mode, count=10) if c not in fixed]
    it = iter(generated)
    return apply_style([c or next(it) for c in locked], locked, style), "local"


def _jitter(hex_value: str) -> str:
    """Невелике випадкове зміщення відтінку і світлоти: повторна генерація дає
    інші кольори, але структура палітри (темний для тексту, світлий для фону) зберігається."""
    h, s, l = cm.rgb_to_hsl(cm.hex_to_rgb(hex_value))
    return cm.rgb_to_hex(cm.hsl_to_rgb(h + random.randint(-14, 14), s, min(97, max(6, l + random.randint(-6, 6)))))


# ---------------------------------------------------------------- стиль палітри
# Colormind (модель "ui") часто дає приглушені, сіруваті кольори. Стиль підправляє
# НЕЗАКРІПЛЕНІ кольори в моделі HSL (відтінок, насиченість, світлота):
#   * дуже світлий колір (фон) і дуже темний (текст) залишаються такими,
#     щоб у палітрі й далі був фон і колір тексту;
#   * «середні» кольори отримують потрібну насиченість і світлоту;
#   * якщо два середні кольори майже однакового відтінку, другий зсуваємо по колу,
#     щоб палітра не складалася з трьох майже однакових фіолетових.

STYLES = {
    #          мін. насиченість, макс. насиченість, світлота від, до
    "vivid":  (72, 100, 42, 58),   # соковита: яскраві чисті кольори
    "pastel": (35, 70, 74, 86),    # пастельна: м'які світлі кольори
    "deep":   (55, 90, 24, 38),    # глибока: насичені темні кольори
}
LIGHT_L, DARK_L = 85, 22   # світліше — це фон, темніше — це текст
MIN_HUE_GAP = 28           # мінімальна різниця відтінків між середніми кольорами, градусів


def _hue_gap(a: int, b: int) -> int:
    d = abs(a - b) % 360
    return min(d, 360 - d)


def apply_style(colors: list[str], locked: list[str | None], style: str) -> list[str]:
    """Застосовує стиль до незакріплених кольорів. Закріплені не змінюються."""
    if style not in STYLES:
        return colors
    s_min, s_max, l_min, l_max = STYLES[style]
    used_hues = [cm.rgb_to_hsl(cm.hex_to_rgb(c))[0] for c in locked if c]
    out = []
    for c, lock in zip(colors, locked):
        if lock:
            out.append(c)
            continue
        h, s, l = cm.rgb_to_hsl(cm.hex_to_rgb(c))
        if l >= LIGHT_L:                       # фон: світлий і ледь тонований
            out.append(cm.rgb_to_hex(cm.hsl_to_rgb(h, min(s, 40), max(l, 94))))
            continue
        if l <= DARK_L:                        # текст: майже чорний з відтінком
            out.append(cm.rgb_to_hex(cm.hsl_to_rgb(h, min(s, 45), min(l, 14))))
            continue
        for _ in range(12):                    # розводимо схожі відтінки
            if all(_hue_gap(h, u) >= MIN_HUE_GAP for u in used_hues):
                break
            h = (h + 37) % 360
        used_hues.append(h)
        s = min(s_max, max(s_min, s))
        l = min(l_max, max(l_min, l))
        out.append(cm.rgb_to_hex(cm.hsl_to_rgb(h, s, l)))
    return out
