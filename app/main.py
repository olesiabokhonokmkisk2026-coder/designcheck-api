"""Точка входу застосунку FastAPI.

Етап 2: каркас сервісу. Поки що підключено лише службові ендпоінти
(/, /version, /health, /endpoints, /docs). Основні ендпоінти, ключі,
ліміти і журнал запитів додаються в наступних комітах.

Запуск локально:   uvicorn app.main:app --reload
"""

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI

from . import __version__
from .config import settings
from .db import init_db
from .routers import service
from .version import get_git_info

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("designcheck")


@asynccontextmanager
async def lifespan(app: FastAPI):
    # --- старт: створюємо таблиці і запам'ятовуємо git-версію ---
    init_db()
    git = get_git_info()
    log.info("Старт %s v%s (commit %s)", settings.APP_NAME, __version__, git["commit_short"])
    yield
    # --- зупинка ---
    log.info("Зупинка %s", settings.APP_NAME)


DESCRIPTION = """
**DesignCheck API** — сервіс для дизайнерів інтерфейсів: зберігає дизайн-токени (кольори, шрифти),
перевіряє контраст за WCAG 2.2, генерує відтінки й палітри, підбирає шрифтові пари
і проводить автоматичний аудит доступності вебсторінок.

### Службові ендпоінти
`/`, `/version`, `/health`, `/endpoints`, `/docs` — публічні, працюють без ключа.
"""

TAGS = [
    {"name": "Службові", "description": "Інформація про сам сервіс. Публічні, без ключа."},
]

app = FastAPI(
    title=settings.APP_NAME,
    version=__version__,
    description=DESCRIPTION,
    openapi_tags=TAGS,
    lifespan=lifespan,
)

app.include_router(service.router)
