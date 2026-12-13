"""Логування кожного запиту: хто (ключ), коли, до якого ендпоінта, результат.

Запис потрапляє у два місця:
  1. таблиця request_logs у базі (її показують /me/logs і /admin/logs);
  2. системний журнал (stdout -> journald), читати: journalctl -u designcheck-api -f
"""

import logging
import time

from fastapi import Request
from starlette.concurrency import run_in_threadpool

from .db import get_db, now_iso

log = logging.getLogger("designcheck.access")

SKIP_PREFIXES = ("/docs", "/redoc", "/openapi.json", "/favicon.ico")


def _client_ip(request: Request) -> str | None:
    # Nginx передає реальну IP-адресу клієнта в X-Real-IP
    return request.headers.get("x-real-ip") or (request.client.host if request.client else None)


def _write(entry: dict) -> None:
    try:
        with get_db() as db:
            db.execute(
                "INSERT INTO request_logs (ts, key_id, key_prefix, method, path, query, status_code, "
                "duration_ms, client_ip, user_agent) VALUES (:ts, :key_id, :key_prefix, :method, :path, "
                ":query, :status_code, :duration_ms, :client_ip, :user_agent)",
                entry,
            )
    except Exception:  # збій логування не має ламати відповідь клієнту
        log.exception("Не вдалося записати лог запиту")


async def log_requests(request: Request, call_next):
    start = time.perf_counter()
    status_code = 500
    try:
        response = await call_next(request)
        status_code = response.status_code
        return response
    finally:
        path = request.url.path
        if not path.startswith(SKIP_PREFIXES):
            duration = round((time.perf_counter() - start) * 1000, 2)
            key = request.scope.get("api_key") or {}
            entry = {
                "ts": now_iso(),
                "key_id": key.get("id"),
                "key_prefix": key.get("prefix"),
                "method": request.method,
                "path": path,
                "query": request.url.query or None,
                "status_code": status_code,
                "duration_ms": duration,
                "client_ip": _client_ip(request),
                "user_agent": (request.headers.get("user-agent") or "")[:200],
            }
            log.info("%s %s %s -> %s (%.1f ms) key=%s", entry["client_ip"], request.method, path,
                     status_code, duration, entry["key_prefix"] or "-")
            await run_in_threadpool(_write, entry)
