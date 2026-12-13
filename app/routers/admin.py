"""Адміністрування: керування ключами та перегляд журналу запитів.

Доступно лише ключам з роллю admin (інакше 403).
"""

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status

from ..db import get_db, now_iso
from ..ratelimit import limiter
from ..schemas import KeyCreate, KeyUpdate
from ..security import generate_key, hash_key, require_admin

router = APIRouter(prefix="/admin", tags=["Адміністрування"])

KEY_COLUMNS = "id, name, key_prefix, role, rate_limit, is_active, created_at, last_used_at"


def _key_to_api(row) -> dict:
    d = dict(row)
    d["is_active"] = bool(d["is_active"])
    return d


@router.post("/keys", status_code=status.HTTP_201_CREATED,
             summary="Створити новий ключ API (показується лише один раз!)")
def create_key(body: KeyCreate, _admin: dict = Depends(require_admin)):
    raw, prefix = generate_key()
    with get_db() as db:
        cur = db.execute(
            "INSERT INTO api_keys (name, key_prefix, key_hash, role, rate_limit, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (body.name, prefix, hash_key(raw), body.role, body.rate_limit, now_iso()),
        )
        row = db.execute(f"SELECT {KEY_COLUMNS} FROM api_keys WHERE id = ?", (cur.lastrowid,)).fetchone()
    return {**_key_to_api(row), "api_key": raw,
            "warning": "Збережіть ключ зараз: у базі зберігається лише його хеш, повторно показати ключ неможливо."}


@router.get("/keys", summary="Список ключів (без самих ключів)")
def list_keys(_admin: dict = Depends(require_admin)):
    with get_db() as db:
        rows = db.execute(f"SELECT {KEY_COLUMNS} FROM api_keys ORDER BY id").fetchall()
    return [_key_to_api(r) for r in rows]


@router.patch("/keys/{key_id}", summary="Змінити ключ: заблокувати/розблокувати, ліміт, назва")
def update_key(key_id: int, body: KeyUpdate, admin: dict = Depends(require_admin)):
    changes = body.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(status_code=400, detail="Немає полів для оновлення.")
    if key_id == admin["id"] and changes.get("is_active") is False:
        raise HTTPException(status_code=400, detail="Не можна заблокувати ключ, яким виконується запит.")
    if "is_active" in changes:
        changes["is_active"] = int(changes["is_active"])
    with get_db() as db:
        if db.execute("SELECT 1 FROM api_keys WHERE id = ?", (key_id,)).fetchone() is None:
            raise HTTPException(status_code=404, detail="Ключ не знайдено.")
        db.execute(
            f"UPDATE api_keys SET {', '.join(c + ' = ?' for c in changes)} WHERE id = ?",
            list(changes.values()) + [key_id],
        )
        row = db.execute(f"SELECT {KEY_COLUMNS} FROM api_keys WHERE id = ?", (key_id,)).fetchone()
    return _key_to_api(row)


@router.delete("/keys/{key_id}", status_code=status.HTTP_204_NO_CONTENT, summary="Видалити ключ")
def delete_key(key_id: int, admin: dict = Depends(require_admin)):
    if key_id == admin["id"]:
        raise HTTPException(status_code=400, detail="Не можна видалити ключ, яким виконується запит.")
    with get_db() as db:
        cur = db.execute("DELETE FROM api_keys WHERE id = ?", (key_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Ключ не знайдено.")
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/logs", summary="Журнал запитів: хто, коли, до якого ендпоінта")
def all_logs(
    key_id: int | None = Query(None),
    status_code: int | None = Query(None, ge=100, le=599),
    path: str | None = Query(None, description="Початок шляху, напр. /projects"),
    limit: int = Query(50, ge=1, le=500),
    _admin: dict = Depends(require_admin),
):
    where, params = [], []
    if key_id is not None:
        where.append("l.key_id = ?")
        params.append(key_id)
    if status_code is not None:
        where.append("l.status_code = ?")
        params.append(status_code)
    if path:
        where.append("l.path LIKE ?")
        params.append(path + "%")
    where_sql = (" WHERE " + " AND ".join(where)) if where else ""
    with get_db() as db:
        rows = db.execute(
            "SELECT l.ts, l.key_id, l.key_prefix, k.name AS key_name, l.method, l.path, l.query, "
            "l.status_code, l.duration_ms, l.client_ip, l.user_agent "
            f"FROM request_logs l LEFT JOIN api_keys k ON k.id = l.key_id{where_sql} "
            "ORDER BY l.id DESC LIMIT ?",
            params + [limit],
        ).fetchall()
    return [dict(r) for r in rows]


@router.post("/ratelimit/reset", summary="Скинути лічильники rate limit (для демонстрації)")
def reset_ratelimit(_admin: dict = Depends(require_admin)):
    limiter.reset()
    return {"ok": True}
