"""Зовнішнє джерело: каталог шрифтів Google Fonts (Developer API).

Потрібен безкоштовний ключ (GOOGLE_FONTS_API_KEY у .env). Каталог великий
і змінюється рідко, тому він завантажується раз на FONTS_CACHE_HOURS годин
і тримається в пам'яті.

Якщо ключа немає або Google недоступний — використовується вбудований
список популярних шрифтів із підтримкою кирилиці (source = "builtin").
"""

import logging
import time

import httpx

from ..config import settings

log = logging.getLogger("designcheck.fonts")

# Вбудований запасний список: популярні шрифти Google Fonts з кирилицею
BUILTIN_FONTS = [
    ("Inter", "sans-serif"), ("Roboto", "sans-serif"), ("Open Sans", "sans-serif"),
    ("Montserrat", "sans-serif"), ("Manrope", "sans-serif"), ("Rubik", "sans-serif"),
    ("Nunito", "sans-serif"), ("Raleway", "sans-serif"), ("Fira Sans", "sans-serif"),
    ("IBM Plex Sans", "sans-serif"), ("PT Sans", "sans-serif"), ("Noto Sans", "sans-serif"),
    ("Ubuntu", "sans-serif"), ("Jost", "sans-serif"), ("Exo 2", "sans-serif"),
    ("Golos Text", "sans-serif"), ("Onest", "sans-serif"), ("Oswald", "sans-serif"),
    ("Lora", "serif"), ("Merriweather", "serif"), ("Playfair Display", "serif"),
    ("PT Serif", "serif"), ("Noto Serif", "serif"), ("IBM Plex Serif", "serif"),
    ("Roboto Slab", "serif"), ("EB Garamond", "serif"), ("Cormorant Garamond", "serif"),
    ("Alegreya", "serif"),
    ("Unbounded", "display"), ("Comfortaa", "display"), ("Lobster", "display"),
    ("Caveat", "handwriting"),
    ("JetBrains Mono", "monospace"), ("Roboto Mono", "monospace"), ("Fira Code", "monospace"),
]

_cache: dict = {"items": None, "loaded_at": 0.0, "source": None}


def _builtin() -> list[dict]:
    return [
        {"family": f, "category": c, "cyrillic": True, "variants": None, "popularity_rank": i + 1}
        for i, (f, c) in enumerate(BUILTIN_FONTS)
    ]


async def _load_google() -> list[dict]:
    async with httpx.AsyncClient(timeout=settings.EXTERNAL_TIMEOUT, headers={"User-Agent": settings.USER_AGENT}) as client:
        resp = await client.get(
            settings.GOOGLE_FONTS_URL,
            params={"key": settings.GOOGLE_FONTS_API_KEY, "sort": "popularity"},
        )
        resp.raise_for_status()
        items = resp.json()["items"]
    return [
        {
            "family": it["family"],
            "category": it.get("category", "sans-serif"),
            "cyrillic": "cyrillic" in it.get("subsets", []),
            "variants": it.get("variants"),
            "popularity_rank": i + 1,
        }
        for i, it in enumerate(items)
    ]


async def get_fonts() -> tuple[list[dict], str]:
    """Повертає (список шрифтів, джерело)."""
    fresh = time.time() - _cache["loaded_at"] < settings.FONTS_CACHE_HOURS * 3600
    if _cache["items"] is not None and fresh:
        return _cache["items"], _cache["source"]
    if settings.GOOGLE_FONTS_API_KEY and settings.EXTERNAL_ENABLED:
        try:
            items = await _load_google()
            _cache.update(items=items, loaded_at=time.time(), source="google-fonts")
            return items, "google-fonts"
        except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
            log.warning("Google Fonts недоступний: %s", exc)
            if _cache["items"] is not None:      # краще застарілий каталог, ніж жодного
                return _cache["items"], _cache["source"] + " (stale)"
    return _builtin(), "builtin"


# Правила підбору пар «заголовок + основний текст»: контраст категорій
# робить ієрархію помітною, а основний текст має бути спокійним і читабельним.
PAIR_RULES = {
    "serif": ["sans-serif"],
    "sans-serif": ["serif", "sans-serif"],
    "display": ["sans-serif", "serif"],
    "handwriting": ["sans-serif"],
    "monospace": ["sans-serif"],
}

PAIR_REASONS = {
    ("serif", "sans-serif"): "класичний контраст: виразні засічки в заголовках, нейтральний гротеск для читання",
    ("sans-serif", "serif"): "сучасні заголовки і шрифт із засічками для довгого тексту, як у редакційному дизайні",
    ("sans-serif", "sans-serif"): "два гротески різного характеру: спокійна, цілісна система для інтерфейсів",
    ("display", "sans-serif"): "акцентний заголовок урівноважує нейтральний основний шрифт",
    ("display", "serif"): "акцентний заголовок і класичний текстовий шрифт",
    ("handwriting", "sans-serif"): "рукописний акцент лише в заголовках, текст — максимально простий",
    ("monospace", "sans-serif"): "технічний характер заголовків, звичайний текст лишається читабельним",
}
