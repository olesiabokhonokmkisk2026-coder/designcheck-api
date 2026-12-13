"""Автентифікація за ключем API.

* Клієнт передає ключ у заголовку X-API-Key.
* У базі зберігається не сам ключ, а його SHA-256 хеш. Навіть якщо
  файл бази викрадуть, ключі з нього відновити неможливо.
* Немає ключа або він неправильний / відкликаний -> 401 Unauthorized.
* Ключ правильний, але ліміт вичерпано -> 429 Too Many Requests.
* Для адмін-ендпоінтів потрібна роль admin, інакше -> 403 Forbidden.
"""

import hashlib
import secrets

from fastapi import Depends, HTTPException, Request, Response, Security, status
from fastapi.security import APIKeyHeader

from .config import settings
from .db import get_db, now_iso
from .ratelimit import limiter

API_KEY_HEADER_NAME = "X-API-Key"

api_key_header = APIKeyHeader(
    name=API_KEY_HEADER_NAME,
    auto_error=False,  # помилку формуємо самі, щоб повертати саме 401 з поясненням
    description="Ключ API. Отримати його можна в адміністратора сервісу.",
)


def hash_key(raw_key: str) -> str:
    return hashlib.sha256(raw_key.encode("utf-8")).hexdigest()


def generate_key() -> tuple[str, str]:
    """Створює новий випадковий ключ. Повертає (ключ, префікс)."""
    raw = "sk_" + secrets.token_urlsafe(32)  # ~256 біт випадковості
    return raw, raw[:10]


def _unauthorized(detail: str) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=detail,
        headers={"WWW-Authenticate": "ApiKey"},
    )


def require_api_key(
    request: Request,
    response: Response,
    api_key: str | None = Security(api_key_header),
) -> dict:
    """Залежність FastAPI: перевіряє ключ і ліміт. Повертає запис ключа з бази."""
    if not api_key:
        raise _unauthorized(f"Відсутній ключ API. Передайте його в заголовку {API_KEY_HEADER_NAME}.")

    with get_db() as db:
        row = db.execute(
            "SELECT id, name, key_prefix, role, rate_limit, is_active FROM api_keys WHERE key_hash = ?",
            (hash_key(api_key),),
        ).fetchone()

    if row is None or not row["is_active"]:
        # у лог запишемо лише початок переданого ключа, щоб бачити спроби підбору
        request.scope["api_key"] = {"id": None, "prefix": api_key[:10] + "…(invalid)"}
        raise _unauthorized("Неправильний або відкликаний ключ API.")

    key = dict(row)
    request.scope["api_key"] = {"id": key["id"], "prefix": key["key_prefix"]}

    limit = key["rate_limit"] or settings.RATE_LIMIT_PER_MINUTE
    allowed, remaining, retry_after = limiter.hit(key["id"], limit)
    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Перевищено ліміт: {limit} запитів за хвилину. Спробуйте через {retry_after} с.",
            headers={
                "Retry-After": str(retry_after),
                "X-RateLimit-Limit": str(limit),
                "X-RateLimit-Remaining": "0",
            },
        )

    response.headers["X-RateLimit-Limit"] = str(limit)
    response.headers["X-RateLimit-Remaining"] = str(remaining)

    with get_db() as db:
        db.execute("UPDATE api_keys SET last_used_at = ? WHERE id = ?", (now_iso(), key["id"]))

    key["effective_rate_limit"] = limit
    key["remaining"] = remaining
    return key


def require_admin(key: dict = Depends(require_api_key)) -> dict:
    if key["role"] != "admin":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Потрібен ключ з роллю admin.")
    return key


def can_modify(key: dict, owner_id: int | None) -> bool:
    """Змінювати/видаляти запис може його автор або адміністратор."""
    return key["role"] == "admin" or (owner_id is not None and owner_id == key["id"])
