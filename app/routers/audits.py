"""Аудит доступності вебсторінок.

POST /audits завантажує сторінку власним парсером (app/audit/fetcher.py),
перевіряє її правилами WCAG (app/audit/rules.py) і зберігає результат.
"""

import json

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status

from ..audit.fetcher import FetchError, fetch_html
from ..audit.rules import describe_issue, run_audit
from ..db import get_db, now_iso
from ..schemas import AuditCreate
from ..security import require_api_key

router = APIRouter(prefix="/audits", tags=["Аудит доступності"])


def _row_out(row, full: bool) -> dict:
    d = dict(row)
    issues = json.loads(d.pop("issues"))
    d["stats"] = json.loads(d["stats"])
    d["issues_count"] = len(issues)
    if full:
        # пояснення правил додаються під час читання, тому вони є і в старих аудитах
        d["issues"] = [describe_issue(i) for i in issues]
    return d


def _owned(db, audit_id: int, key: dict):
    row = db.execute("SELECT * FROM audits WHERE id = ?", (audit_id,)).fetchone()
    if row is None or (key["role"] != "admin" and row["created_by"] != key["id"]):
        raise HTTPException(status_code=404, detail=f"Аудит з id={audit_id} не знайдено.")
    return row


@router.post("", status_code=status.HTTP_201_CREATED, summary="Перевірити доступність сторінки за адресою")
async def create_audit(body: AuditCreate, response: Response, key: dict = Depends(require_api_key)):
    url = str(body.url)
    if body.project_id is not None:
        with get_db() as db:
            p = db.execute("SELECT created_by FROM projects WHERE id = ?", (body.project_id,)).fetchone()
        if p is None or (key["role"] != "admin" and p["created_by"] != key["id"]):
            raise HTTPException(status_code=404, detail=f"Проєкт з id={body.project_id} не знайдено.")
    try:
        page = await fetch_html(url)
    except FetchError as exc:
        raise HTTPException(status_code=exc.status, detail=str(exc))
    if page["status"] >= 400:
        # Сайт віддав сторінку помилки або перевірку «чи ви не робот» (напр. Cloudflare,
        # «Just a moment...»). Оцінка такої сторінки ввела б в оману, тому аудит не зберігаємо.
        raise HTTPException(
            status_code=502,
            detail=(f"Сайт відповів кодом {page['status']}: замість сторінки отримано помилку або "
                    "перевірку «чи ви не робот». Аудит такої відповіді був би неточним, тому його не виконано."),
        )
    result = run_audit(page["html"])
    result["stats"]["page_bytes"] = page["bytes"]
    with get_db() as db:
        cur = db.execute(
            "INSERT INTO audits (project_id, url, final_url, http_status, page_title, score, issues, stats, "
            "created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (body.project_id, url, page["final_url"], page["status"], result["page_title"], result["score"],
             json.dumps(result["issues"], ensure_ascii=False), json.dumps(result["stats"]), key["id"], now_iso()),
        )
        row = db.execute("SELECT * FROM audits WHERE id = ?", (cur.lastrowid,)).fetchone()
    response.headers["Location"] = f"/audits/{cur.lastrowid}"
    return _row_out(row, full=True)


@router.get("", summary="Історія моїх аудитів")
def list_audits(
    project_id: int | None = Query(None),
    url: str | None = Query(None, description="Частина адреси"),
    limit: int = Query(20, ge=1, le=100),
    key: dict = Depends(require_api_key),
):
    where, params = [], []
    if key["role"] != "admin":
        where.append("created_by = ?")
        params.append(key["id"])
    if project_id is not None:
        where.append("project_id = ?")
        params.append(project_id)
    if url:
        where.append("url LIKE ?")
        params.append(f"%{url}%")
    where_sql = (" WHERE " + " AND ".join(where)) if where else ""
    with get_db() as db:
        rows = db.execute(f"SELECT * FROM audits{where_sql} ORDER BY id DESC LIMIT ?", params + [limit]).fetchall()
    return [_row_out(r, full=False) for r in rows]


@router.get("/{audit_id}", summary="Повний звіт аудиту з переліком проблем")
def get_audit(audit_id: int, key: dict = Depends(require_api_key)):
    with get_db() as db:
        return _row_out(_owned(db, audit_id, key), full=True)


@router.delete("/{audit_id}", status_code=status.HTTP_204_NO_CONTENT, summary="Видалити аудит")
def delete_audit(audit_id: int, key: dict = Depends(require_api_key)):
    with get_db() as db:
        _owned(db, audit_id, key)
        db.execute("DELETE FROM audits WHERE id = ?", (audit_id,))
    return Response(status_code=status.HTTP_204_NO_CONTENT)
