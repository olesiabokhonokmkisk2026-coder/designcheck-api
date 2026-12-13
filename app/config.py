"""Налаштування застосунку.

Усі параметри читаються зі змінних оточення (файл .env на сервері).
Секрети (ключі зовнішніх API) не зберігаються в коді і не потрапляють у git.
"""

import os
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")


def _bool(name: str, default: bool) -> bool:
    value = os.getenv(name)
    if value is None:
        return default
    return value.strip().lower() in ("1", "true", "yes", "on")


def _int(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, default))
    except ValueError:
        return default


class Settings:
    APP_NAME: str = os.getenv("APP_NAME", "DesignCheck API")

    # База даних SQLite (один файл)
    DB_PATH: str = os.getenv("DB_PATH", str(BASE_DIR / "data" / "app.db"))

    # Rate limit: скільки запитів за хвилину дозволено одному ключу за замовчуванням
    RATE_LIMIT_PER_MINUTE: int = _int("RATE_LIMIT_PER_MINUTE", 60)

    # Зовнішні джерела
    EXTERNAL_ENABLED: bool = _bool("EXTERNAL_ENABLED", True)
    EXTERNAL_TIMEOUT: float = float(os.getenv("EXTERNAL_TIMEOUT", "5"))
    COLOR_API_URL: str = os.getenv("COLOR_API_URL", "https://www.thecolorapi.com/id")
    COLORMIND_URL: str = os.getenv("COLORMIND_URL", "http://colormind.io/api/")
    GOOGLE_FONTS_URL: str = os.getenv("GOOGLE_FONTS_URL", "https://www.googleapis.com/webfonts/v1/webfonts")
    GOOGLE_FONTS_API_KEY: str = os.getenv("GOOGLE_FONTS_API_KEY", "").strip()
    FONTS_CACHE_HOURS: int = _int("FONTS_CACHE_HOURS", 24)

    # Аудит доступності: обмеження на завантаження чужих сторінок
    AUDIT_TIMEOUT: float = float(os.getenv("AUDIT_TIMEOUT", "10"))
    AUDIT_MAX_BYTES: int = _int("AUDIT_MAX_BYTES", 2_000_000)
    AUDIT_MAX_REDIRECTS: int = _int("AUDIT_MAX_REDIRECTS", 3)
    # Лише для тестів: дозволити аудит адрес у локальній мережі
    AUDIT_ALLOW_PRIVATE: bool = _bool("AUDIT_ALLOW_PRIVATE", False)

    USER_AGENT: str = os.getenv(
        "USER_AGENT", "DesignCheckBot/1.0 (student coursework, Lviv Polytechnic)"
    )

    # CORS: з яких сайтів браузер може звертатися до API (через кому)
    CORS_ORIGINS: list[str] = [
        o.strip() for o in os.getenv("CORS_ORIGINS", "").split(",") if o.strip()
    ]


settings = Settings()
