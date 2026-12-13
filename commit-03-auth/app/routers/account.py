"""Інформація про власний ключ.

Етап 3: лише /me. Журнал власних запитів (/me/logs) і статистика (/stats)
додаються в наступних комітах.
"""

from fastapi import APIRouter, Depends

from ..db import get_db
from ..security import require_api_key

router = APIRouter(tags=["Акаунт і статистика"])


@router.get("/me", summary="Інформація про поточний ключ")
def me(key: dict = Depends(require_api_key)):
    with get_db() as db:
        row = db.execute(
            "SELECT id, name, key_prefix, role, created_at, last_used_at FROM api_keys WHERE id = ?",
            (key["id"],),
        ).fetchone()
    return dict(row)
