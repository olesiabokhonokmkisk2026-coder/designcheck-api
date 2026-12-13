"""Службові ендпоінти: розповідають про сам сервіс.

Вони ПУБЛІЧНІ (працюють без ключа) і не зараховуються до основних:
  GET /           — коротка довідка і посилання
  GET /version    — статична версія + git-хеш (визначається автоматично)
  GET /health     — чи живий сервіс і його залежності
  GET /endpoints  — динамічна карта всіх ендпоінтів
  GET /docs, /redoc, /openapi.json — документація Swagger / OpenAPI (вбудована у FastAPI)

Етап 2: /health поки перевіряє лише базу даних. Стан зовнішніх джерел
(The Color API, Google Fonts) додається разом із ними.
"""

from fastapi import APIRouter, Request
from starlette.responses import JSONResponse

from ..config import settings
from ..db import get_db
from ..version import get_version_info, uptime_seconds

router = APIRouter(tags=["Службові"])

SERVICE_TAG = "Службові"


@router.get("/", summary="Довідка про сервіс")
def root():
    return {
        "service": settings.APP_NAME,
        "description": "Дизайн-токени, контраст WCAG, палітри, шрифти і аудит доступності. Курсова робота.",
        "auth": "Усі основні ендпоінти потребують заголовка X-API-Key.",
        "docs": "/docs",
        "endpoints": "/endpoints",
        "version": "/version",
        "health": "/health",
    }


@router.get("/version", summary="Версія застосунку і git-коміт")
def version():
    return get_version_info()


@router.get("/health", summary="Стан сервісу")
def health():
    """Перевіряє, чи відповідає база даних."""
    checks = {}
    healthy = True
    try:
        with get_db() as db:
            db.execute("SELECT 1").fetchone()
        checks["database"] = "ok"
    except Exception as exc:  # база недоступна — сервіс нездоровий
        checks["database"] = f"error: {exc}"
        healthy = False

    body = {"status": "ok" if healthy else "error", "uptime_seconds": uptime_seconds(), "checks": checks}
    return JSONResponse(body, status_code=200 if healthy else 503)


@router.get("/endpoints", summary="Карта ендпоінтів (генерується автоматично)")
def endpoints(request: Request):
    # Карту будуємо з тієї ж специфікації OpenAPI, що й Swagger, тому вона
    # завжди відповідає реальному коду: новий ендпоінт з'являється тут сам.
    spec = request.app.openapi()
    items = []
    for path, methods in spec["paths"].items():
        for method, op in methods.items():
            tags = op.get("tags") or ["—"]
            public = SERVICE_TAG in tags
            admin = "Адміністрування" in tags
            items.append({
                "method": method.upper(),
                "path": path,
                "summary": op.get("summary"),
                "group": tags[0],
                "auth": "public" if public else ("api_key (admin)" if admin else "api_key"),
            })
    items.append({"method": "GET", "path": "/docs", "summary": "Swagger UI",
                  "group": SERVICE_TAG, "auth": "public"})
    items.append({"method": "GET", "path": "/openapi.json", "summary": "Специфікація OpenAPI",
                  "group": SERVICE_TAG, "auth": "public"})
    main = [i for i in items if i["auth"] != "public"]
    return {"total": len(items), "main_endpoints": len(main),
            "service_endpoints": len(items) - len(main), "items": items}
