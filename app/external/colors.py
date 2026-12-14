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
  * палітра генерується локально за правилом гармонії (source = "local").

Окрім Colormind, палітру можна побудувати за правилом гармонії на колі Іттена
(доповнювальні, тріада тощо) — це робить модуль app/palette.py (source = "harmony").
Сервіс при цьому продовжує працювати.
"""

import json
import logging

import httpx

from .. import color_math as cm
from .. import palette as pal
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


# ---------------------------------------------------------------- Colormind і правила гармонії

async def generate_palette(seed: list[str], model: str = "ui", mode: str = "complementary",
                           locked: list[str | None] | None = None,
                           style: str = "balanced", rule: str = "colormind") -> tuple[list[str], str]:
    """Палітра з 5 кольорів. Повертає (кольори, джерело).

    seed   — кольори, які треба зберегти (стають на перші місця);
    locked — точні позиції: HEX на своєму місці або None (згенерувати);
    rule   — colormind (нейромережа) або правило гармонії на колі Іттена
             (complementary, split-complementary, analogous, triadic, tetradic, monochromatic);
    style  — vivid / balanced / pastel / deep (див. app/palette.py);
    mode   — правило для запасного генератора, якщо Colormind недоступний.

    Джерело: "harmony" (правило гармонії), "colormind" або "local" (запасний варіант)."""
    if locked is None:
        seed = [cm.normalize_hex(s) for s in seed][:5]
        locked = seed + [None] * (5 - len(seed))
    locked = [cm.normalize_hex(c) if c else None for c in locked]

    if rule != "colormind":
        return pal.harmony_palette(locked, rule=rule, style=style), "harmony"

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
                return pal.apply_style([lc or c for lc, c in zip(locked, colors)], locked, style), "colormind"
        except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
            log.warning("Colormind недоступний: %s", exc)
    # Colormind недоступний — будуємо палітру самі за правилом гармонії
    fallback_style = style if style != "balanced" else "balanced"
    return pal.harmony_palette(locked, rule=mode, style=fallback_style), "local"
