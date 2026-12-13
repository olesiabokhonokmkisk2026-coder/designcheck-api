"""Точка входу застосунку FastAPI.

Запуск локально:   uvicorn app.main:app --reload
На сервері:        systemd запускає uvicorn на 127.0.0.1:8000, а Nginx
                   приймає HTTPS-запити на api.<домен> і проксує їх сюди.
"""

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from . import __version__
from .config import settings
from .db import init_db
from .logging_mw import log_requests
from .routers import account, admin, audits, projects, service, tools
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

### Автентифікація
Усі основні ендпоінти потребують заголовка **`X-API-Key`**. Без ключа або з неправильним ключем — `401`.
Натисніть **Authorize** угорі праворуч і вставте свій ключ, щоб тестувати запити просто тут.

### Обмеження частоти
Кожен ключ має ліміт запитів за хвилину. Понад ліміт — `429` і заголовок `Retry-After`.
Поточний ліміт і залишок повертаються в заголовках `X-RateLimit-Limit` / `X-RateLimit-Remaining`.

### Кольори в адресі
Колір в адресі пишеться без `#` (символ `#` у URL означає якір): `/tools/colors/2563EB`.

### Службові ендпоінти
`/`, `/version`, `/health`, `/endpoints`, `/docs` — публічні, працюють без ключа.
"""

TAGS = [
    {"name": "Службові", "description": "Інформація про сам сервіс. Публічні, без ключа."},
    {"name": "Проєкти і токени", "description": "Дизайн-системи, колірні токени, матриця контрастів, експорт."},
    {"name": "Інструменти", "description": "Контраст WCAG, відтінки, опис кольору, палітри (Colormind), шрифти (Google Fonts)."},
    {"name": "Аудит доступності", "description": "Перевірка вебсторінки власним парсером за правилами WCAG."},
    {"name": "Акаунт і статистика", "description": "Інформація про власний ключ і статистика."},
    {"name": "Адміністрування", "description": "Лише для ключів з роллю admin."},
]

app = FastAPI(
    title=settings.APP_NAME,
    version=__version__,
    description=DESCRIPTION,
    openapi_tags=TAGS,
    lifespan=lifespan,
)

# CORS: дозволяємо браузеру звертатися до API з нашого сайту
if settings.CORS_ORIGINS:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.CORS_ORIGINS,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        allow_headers=["X-API-Key", "Content-Type"],
        expose_headers=["X-RateLimit-Limit", "X-RateLimit-Remaining", "Retry-After", "X-Color-Name-Source"],
    )

app.middleware("http")(log_requests)

app.include_router(service.router)
app.include_router(projects.router)
app.include_router(tools.router)
app.include_router(audits.router)
app.include_router(account.router)
app.include_router(admin.router)
