"""Інформація про власний ключ, його журнал запитів і статистика."""

from fastapi import APIRouter, Depends, Query

from ..db import get_db
from ..security import require_api_key

router = APIRouter(tags=["Акаунт і статистика"])


@router.get("/me", summary="Інформація про поточний ключ і залишок ліміту")
def me(key: dict = Depends(require_api_key)):
    with get_db() as db:
        row = db.execute(
            "SELECT id, name, key_prefix, role, created_at, last_used_at FROM api_keys WHERE id = ?",
            (key["id"],),
        ).fetchone()
        total = db.execute("SELECT COUNT(*) FROM request_logs WHERE key_id = ?", (key["id"],)).fetchone()[0]
    return {
        **dict(row),
        "rate_limit_per_minute": key["effective_rate_limit"],
        "remaining_this_minute": key["remaining"],
        "total_requests": total,
    }


@router.get("/me/logs", summary="Останні запити, зроблені цим ключем")
def my_logs(limit: int = Query(20, ge=1, le=200), key: dict = Depends(require_api_key)):
    with get_db() as db:
        rows = db.execute(
            "SELECT ts, method, path, query, status_code, duration_ms, client_ip "
            "FROM request_logs WHERE key_id = ? ORDER BY id DESC LIMIT ?",
            (key["id"], limit),
        ).fetchall()
    return [dict(r) for r in rows]


@router.get("/stats", summary="Моя статистика: проєкти, кольори, аудити, середня оцінка доступності")
def stats(key: dict = Depends(require_api_key)):
    own = "" if key["role"] == "admin" else " WHERE created_by = ?"
    params = [] if key["role"] == "admin" else [key["id"]]
    with get_db() as db:
        projects = db.execute(f"SELECT COUNT(*) FROM projects{own}", params).fetchone()[0]
        colors = db.execute(
            f"SELECT COUNT(*) FROM colors WHERE project_id IN (SELECT id FROM projects{own})", params
        ).fetchone()[0]
        audits = db.execute(f"SELECT COUNT(*), ROUND(AVG(score), 1), MIN(score), MAX(score) FROM audits{own}",
                            params).fetchone()
        roles = db.execute(
            f"SELECT role, COUNT(*) AS count FROM colors WHERE project_id IN (SELECT id FROM projects{own}) "
            "GROUP BY role ORDER BY count DESC", params
        ).fetchall()
    return {
        "projects": projects,
        "colors": colors,
        "colors_by_role": [dict(r) for r in roles],
        "audits": audits[0],
        "audit_score_avg": audits[1],
        "audit_score_min": audits[2],
        "audit_score_max": audits[3],
    }
