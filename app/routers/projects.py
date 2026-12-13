"""Проєкти (дизайн-системи) і їхні колірні токени: CRUD,
матриця контрастів і експорт токенів у CSS / JSON / Tailwind.

Кожен ключ бачить лише свої проєкти (адміністратор — усі). Чужий проєкт
повертає 404, а не 403, щоб не підказувати, що такий id існує.
"""

import json
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from fastapi.responses import PlainTextResponse

from .. import color_math as cm
from ..db import get_db, now_iso
from ..external.colors import color_name
from ..schemas import ColorCreate, ColorUpdate, ProjectCreate, ProjectUpdate
from ..security import require_api_key

router = APIRouter(tags=["Проєкти і токени"])

# Ролі, які зазвичай є «текстом/переднім планом» і «фоном»
FG_ROLES = {"text", "text-muted", "brand", "accent", "success", "warning", "error", "info", "border"}
BG_ROLES = {"background", "surface"}
# Мінімальний контраст за роллю: текст — 4.5:1 (SC 1.4.3),
# рамки полів і елементи інтерфейсу — 3:1 (SC 1.4.11)
REQUIRED_RATIO = {"border": 3.0}
# сортування списку проєктів (значення беруться лише з цього словника, не з запиту)
ORDER_BY = {"updated": "updated_at DESC", "created": "created_at DESC", "name": "ulower(name) ASC"}


# ---------------------------------------------------------------- допоміжні

def _owned_project(db, project_id: int, key: dict) -> dict:
    row = db.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
    if row is None or (key["role"] != "admin" and row["created_by"] != key["id"]):
        raise HTTPException(status_code=404, detail=f"Проєкт з id={project_id} не знайдено.")
    return dict(row)


def _colors(db, project_id: int) -> list[dict]:
    rows = db.execute("SELECT * FROM colors WHERE project_id = ? ORDER BY id", (project_id,)).fetchall()
    return [dict(r) for r in rows]


def _owned_color(db, color_id: int, key: dict) -> dict:
    row = db.execute("SELECT * FROM colors WHERE id = ?", (color_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail=f"Колір з id={color_id} не знайдено.")
    _owned_project(db, row["project_id"], key)
    return dict(row)


def _project_out(db, project: dict) -> dict:
    count = db.execute("SELECT COUNT(*) FROM colors WHERE project_id = ?", (project["id"],)).fetchone()[0]
    audits = db.execute("SELECT COUNT(*) FROM audits WHERE project_id = ?", (project["id"],)).fetchone()[0]
    # перші 8 кольорів — для мініатюри палітри в списку проєктів
    palette = [r[0] for r in db.execute(
        "SELECT hex FROM colors WHERE project_id = ? ORDER BY id LIMIT 8", (project["id"],)).fetchall()]
    return {**project, "colors_count": count, "audits_count": audits, "palette": palette}


# ---------------------------------------------------------------- проєкти

@router.get("/projects", summary="Мої проєкти (дизайн-системи)")
def list_projects(
    q: str | None = Query(None, min_length=1, description="Пошук у назві"),
    sort: Literal["updated", "created", "name"] = Query("updated", description="Сортування: зміна, створення, назва"),
    limit: int = Query(20, ge=1, le=100),
    offset: int = Query(0, ge=0),
    key: dict = Depends(require_api_key),
):
    where, params = [], []
    if key["role"] != "admin":
        where.append("created_by = ?")
        params.append(key["id"])
    if q:
        where.append("ulower(name) LIKE ?")
        params.append(f"%{q.lower()}%")
    where_sql = (" WHERE " + " AND ".join(where)) if where else ""
    with get_db() as db:
        total = db.execute(f"SELECT COUNT(*) FROM projects{where_sql}", params).fetchone()[0]
        rows = db.execute(
            f"SELECT * FROM projects{where_sql} ORDER BY {ORDER_BY[sort]} LIMIT ? OFFSET ?",
            params + [limit, offset],
        ).fetchall()
        items = [_project_out(db, dict(r)) for r in rows]
    return {"total": total, "limit": limit, "offset": offset, "items": items}


@router.post("/projects", status_code=status.HTTP_201_CREATED, summary="Створити проєкт")
def create_project(body: ProjectCreate, response: Response, key: dict = Depends(require_api_key)):
    ts = now_iso()
    with get_db() as db:
        cur = db.execute(
            "INSERT INTO projects (name, description, heading_font, body_font, created_by, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (body.name, body.description, body.heading_font, body.body_font, key["id"], ts, ts),
        )
        project = _project_out(db, _owned_project(db, cur.lastrowid, key))
    response.headers["Location"] = f"/projects/{project['id']}"
    return project


@router.get("/projects/{project_id}", summary="Проєкт разом з усіма кольорами")
def get_project(project_id: int, key: dict = Depends(require_api_key)):
    with get_db() as db:
        project = _project_out(db, _owned_project(db, project_id, key))
        project["colors"] = _colors(db, project_id)
    return project


@router.post("/projects/{project_id}/duplicate", status_code=status.HTTP_201_CREATED,
             summary="Дублювати проєкт разом з кольорами")
def duplicate_project(project_id: int, response: Response, key: dict = Depends(require_api_key)):
    ts = now_iso()
    with get_db() as db:
        src = _owned_project(db, project_id, key)
        name = (src["name"] + " (копія)")[:80]
        cur = db.execute(
            "INSERT INTO projects (name, description, heading_font, body_font, created_by, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (name, src["description"], src["heading_font"], src["body_font"], key["id"], ts, ts),
        )
        new_id = cur.lastrowid
        db.execute(
            "INSERT INTO colors (project_id, token, hex, role, color_name, created_at, updated_at) "
            "SELECT ?, token, hex, role, color_name, ?, ? FROM colors WHERE project_id = ? ORDER BY id",
            (new_id, ts, ts, project_id),
        )
        project = _project_out(db, _owned_project(db, new_id, key))
    response.headers["Location"] = f"/projects/{new_id}"
    return project


@router.patch("/projects/{project_id}", summary="Змінити проєкт (назва, опис, шрифти)")
def update_project(project_id: int, body: ProjectUpdate, key: dict = Depends(require_api_key)):
    changes = body.model_dump(exclude_unset=True)  # лише ті поля, які клієнт передав
    if not changes:
        raise HTTPException(status_code=400, detail="Немає полів для оновлення.")
    with get_db() as db:
        _owned_project(db, project_id, key)
        db.execute(
            f"UPDATE projects SET {', '.join(c + ' = ?' for c in changes)}, updated_at = ? WHERE id = ?",
            list(changes.values()) + [now_iso(), project_id],
        )
        return _project_out(db, _owned_project(db, project_id, key))


@router.delete("/projects/{project_id}", status_code=status.HTTP_204_NO_CONTENT,
               summary="Видалити проєкт разом з кольорами")
def delete_project(project_id: int, key: dict = Depends(require_api_key)):
    with get_db() as db:
        _owned_project(db, project_id, key)
        db.execute("DELETE FROM projects WHERE id = ?", (project_id,))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------- кольори

@router.get("/projects/{project_id}/colors", summary="Колірні токени проєкту")
def list_colors(project_id: int, key: dict = Depends(require_api_key)):
    with get_db() as db:
        _owned_project(db, project_id, key)
        return _colors(db, project_id)


@router.post("/projects/{project_id}/colors", status_code=status.HTTP_201_CREATED,
             summary="Додати колір (назва кольору підтягується з The Color API)")
async def add_color(project_id: int, body: ColorCreate, response: Response, key: dict = Depends(require_api_key)):
    with get_db() as db:
        _owned_project(db, project_id, key)
        if db.execute("SELECT 1 FROM colors WHERE project_id = ? AND token = ?",
                      (project_id, body.token)).fetchone():
            raise HTTPException(status_code=409, detail=f"Токен «{body.token}» у цьому проєкті вже є.")
    named, source = await color_name(body.hex)
    ts = now_iso()
    with get_db() as db:
        cur = db.execute(
            "INSERT INTO colors (project_id, token, hex, role, color_name, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (project_id, body.token, body.hex, body.role, named["name"] if named else None, ts, ts),
        )
        db.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (ts, project_id))
        color = dict(db.execute("SELECT * FROM colors WHERE id = ?", (cur.lastrowid,)).fetchone())
    response.headers["X-Color-Name-Source"] = source
    return color


@router.patch("/colors/{color_id}", summary="Змінити колір")
async def update_color(color_id: int, body: ColorUpdate, key: dict = Depends(require_api_key)):
    changes = body.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(status_code=400, detail="Немає полів для оновлення.")
    with get_db() as db:
        color = _owned_color(db, color_id, key)
        if "token" in changes and db.execute(
            "SELECT 1 FROM colors WHERE project_id = ? AND token = ? AND id != ?",
            (color["project_id"], changes["token"], color_id),
        ).fetchone():
            raise HTTPException(status_code=409, detail=f"Токен «{changes['token']}» у цьому проєкті вже є.")
    if "hex" in changes:
        named, _ = await color_name(changes["hex"])
        changes["color_name"] = named["name"] if named else None
    ts = now_iso()
    with get_db() as db:
        db.execute(
            f"UPDATE colors SET {', '.join(c + ' = ?' for c in changes)}, updated_at = ? WHERE id = ?",
            list(changes.values()) + [ts, color_id],
        )
        db.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (ts, color["project_id"]))
        return dict(db.execute("SELECT * FROM colors WHERE id = ?", (color_id,)).fetchone())


@router.delete("/colors/{color_id}", status_code=status.HTTP_204_NO_CONTENT, summary="Видалити колір")
def delete_color(color_id: int, key: dict = Depends(require_api_key)):
    with get_db() as db:
        _owned_color(db, color_id, key)
        db.execute("DELETE FROM colors WHERE id = ?", (color_id,))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------- аналіз і експорт

@router.get("/projects/{project_id}/contrast", summary="Матриця контрастів: які пари «текст на фоні» проходять WCAG")
def contrast_matrix(
    project_id: int,
    all_pairs: bool = Query(False, description="Перевірити кожну пару кольорів, а не лише текст/фон"),
    key: dict = Depends(require_api_key),
):
    with get_db() as db:
        _owned_project(db, project_id, key)
        colors = _colors(db, project_id)
    if all_pairs:
        fgs = bgs = colors
    else:
        fgs = [c for c in colors if c["role"] in FG_ROLES]
        bgs = [c for c in colors if c["role"] in BG_ROLES]
    pairs = []
    for fg in fgs:
        for bg in bgs:
            if fg["id"] == bg["id"]:
                continue
            ratio = cm.contrast_ratio(cm.hex_to_rgb(fg["hex"]), cm.hex_to_rgb(bg["hex"]))
            required = REQUIRED_RATIO.get(fg["role"], 4.5)
            pairs.append({"foreground": fg["token"], "fg_hex": fg["hex"],
                          "background": bg["token"], "bg_hex": bg["hex"],
                          "required_ratio": required, "passes": ratio >= required,
                          **cm.wcag_report(ratio)})
    pairs.sort(key=lambda p: p["ratio"])
    failing = [p for p in pairs if not p["passes"]]
    return {
        "project_id": project_id,
        "pairs_checked": len(pairs),
        "pass_aa": len(pairs) - len(failing),
        "fail_aa": len(failing),
        "note": None if bgs else "У проєкті немає кольорів з роллю background або surface.",
        "pairs": pairs,
    }


@router.get("/projects/{project_id}/export", summary="Експорт токенів: CSS-змінні, SCSS, JSON (W3C) або Tailwind")
def export_tokens(
    project_id: int,
    format: Literal["css", "scss", "json", "tailwind"] = "css",
    shades_for: Literal["none", "brand", "all"] = Query("none", description="Додати шкалу відтінків 50–950"),
    key: dict = Depends(require_api_key),
):
    with get_db() as db:
        project = _owned_project(db, project_id, key)
        colors = _colors(db, project_id)

    tokens: dict[str, str] = {}
    for c in colors:
        tokens[c["token"]] = c["hex"]
        if shades_for == "all" or (shades_for == "brand" and c["role"] == "brand"):
            for s in cm.shades(c["hex"]):
                tokens[f"{c['token']}-{s['step']}"] = s["hex"]

    if format == "css":
        lines = [f"/* {project['name']} — DesignCheck API */", ":root {"]
        lines += [f"  --color-{name}: {value};" for name, value in tokens.items()]
        if project["heading_font"]:
            lines.append(f"  --font-heading: \"{project['heading_font']}\", sans-serif;")
        if project["body_font"]:
            lines.append(f"  --font-body: \"{project['body_font']}\", sans-serif;")
        lines.append("}")
        return PlainTextResponse("\n".join(lines) + "\n", media_type="text/css")

    if format == "scss":
        lines = [f"// {project['name']} — DesignCheck API"]
        lines += [f"$color-{name}: {value};" for name, value in tokens.items()]
        if project["heading_font"]:
            lines.append(f"$font-heading: \"{project['heading_font']}\", sans-serif;")
        if project["body_font"]:
            lines.append(f"$font-body: \"{project['body_font']}\", sans-serif;")
        return PlainTextResponse("\n".join(lines) + "\n", media_type="text/x-scss")

    if format == "json":
        # Формат W3C Design Tokens: його читають Figma-плагіни (Tokens Studio) і Style Dictionary
        doc = {"color": {name: {"$type": "color", "$value": value} for name, value in tokens.items()}}
        fonts = {k: v for k, v in (("heading", project["heading_font"]), ("body", project["body_font"])) if v}
        if fonts:
            doc["font"] = {k: {"$type": "fontFamily", "$value": v} for k, v in fonts.items()}
        return Response(json.dumps(doc, ensure_ascii=False, indent=2), media_type="application/json")

    body = json.dumps({name: value for name, value in tokens.items()}, indent=8)
    text = (
        f"// {project['name']} — DesignCheck API\n"
        "/** @type {import('tailwindcss').Config} */\n"
        "module.exports = {\n  theme: {\n    extend: {\n      colors: " + body.replace("\n}", "\n      }") + ",\n"
        "    },\n  },\n};\n"
    )
    return PlainTextResponse(text, media_type="text/javascript")
