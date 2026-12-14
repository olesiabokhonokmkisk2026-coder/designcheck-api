"""Інструменти дизайнера: контраст, відтінки, опис кольору, палітри, шрифти."""

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Path, Query

from .. import color_math as cm
from ..external import fonts as fonts_source
from ..external.colors import color_name, generate_palette
from ..schemas import ColorblindRequest, PaletteRequest
from ..security import require_api_key

router = APIRouter(tags=["Інструменти"])

HexPath = Path(..., description="Колір без # (напр. 2563EB), бо # в адресі означає якір", examples=["2563EB"])


def _hex(value: str) -> str:
    try:
        return cm.normalize_hex(value)
    except cm.ColorError as exc:
        raise HTTPException(status_code=422, detail=str(exc))


@router.get("/tools/contrast", summary="Контраст двох кольорів за WCAG 2.2 (AA / AAA)")
def contrast(
    fg: str = Query(..., description="Колір тексту, напр. 1F2937", examples=["1F2937"]),
    bg: str = Query(..., description="Колір фону, напр. FFFFFF", examples=["FFFFFF"]),
    _key: dict = Depends(require_api_key),
):
    f, b = _hex(fg), _hex(bg)
    report = cm.wcag_report(cm.contrast_ratio(cm.hex_to_rgb(f), cm.hex_to_rgb(b)))
    suggestion = None
    if not report["normal_text"]["AA"]:
        # підказка: найближчий відтінок тексту з тієї самої шкали, що проходить AA
        for s in sorted(cm.shades(f), key=lambda s: abs(s["step"] - 500)):
            if cm.contrast_ratio(cm.hex_to_rgb(s["hex"]), cm.hex_to_rgb(b)) >= 4.5:
                suggestion = {"hex": s["hex"], "step": s["step"],
                              "ratio": round(cm.contrast_ratio(cm.hex_to_rgb(s["hex"]), cm.hex_to_rgb(b)), 2)}
                break
    return {"foreground": f, "background": b, **report, "suggested_foreground": suggestion}


@router.get("/tools/colors/{hex}", summary="Опис кольору: RGB, HSL, яскравість, контраст + назва з The Color API")
async def color_info(hex: str = HexPath, _key: dict = Depends(require_api_key)):
    h = _hex(hex)
    named, source = await color_name(h)
    return {**cm.describe(h), "name": named["name"] if named else None,
            "closest_named_hex": named["closest_named_hex"] if named else None,
            "name_source": source}


@router.get("/tools/colors/{hex}/shades", summary="Шкала відтінків (типово 50–950) з контрастом на білому і чорному")
def color_shades(
    hex: str = HexPath,
    count: int | None = Query(None, ge=5, le=15, description="Кількість відтінків; без параметра — 11 кроків 50–950"),
    _key: dict = Depends(require_api_key),
):
    h = _hex(hex)
    return {"base": h, "count": count or len(cm.SHADE_STEPS), "shades": cm.shades(h, count)}


@router.post("/tools/palette", summary="Палітра з 5 кольорів: Colormind або правило гармонії (доповнювальні, тріада…)")
async def palette(body: PaletteRequest, _key: dict = Depends(require_api_key)):
    colors, source = await generate_palette(body.seed, model=body.model, mode=body.mode,
                                            locked=body.locked, style=body.style, rule=body.rule)
    return {
        "source": source,
        "rule": body.rule,
        "style": body.style,
        "seed": body.seed,
        "locked": body.locked,
        "colors": [{"hex": c, "text_color": cm.best_text_color(cm.hex_to_rgb(c)),
                    "contrast_on_white": round(cm.contrast_ratio(cm.hex_to_rgb(c), cm.WHITE), 2)} for c in colors],
    }


CVD_NAMES = {
    "protanopia": "Протанопія: не розрізняє червоний (≈1 % чоловіків)",
    "deuteranopia": "Дейтеранопія: не розрізняє зелений (≈1 % чоловіків, найпоширеніша)",
    "tritanopia": "Тританопія: не розрізняє синій і жовтий (рідко)",
    "achromatopsia": "Ахроматопсія: бачить лише відтінки сірого (дуже рідко)",
}


@router.post("/tools/colorblind", summary="Як бачать кольори люди з порушенням кольоросприйняття")
def colorblind(body: ColorblindRequest, _key: dict = Depends(require_api_key)):
    """Симуляція за моделлю Machado et al. (2009) для повного ступеня порушення."""
    return {
        "original": body.colors,
        "simulations": [
            {"type": t, "description": CVD_NAMES[t], "colors": [cm.simulate_cvd(c, t) for c in body.colors]}
            for t in cm.CVD_TYPES
        ],
    }


@router.get("/fonts", summary="Каталог шрифтів (Google Fonts) з фільтрами")
async def list_fonts(
    category: Literal["serif", "sans-serif", "display", "handwriting", "monospace"] | None = None,
    cyrillic: bool = Query(True, description="Лише шрифти з підтримкою кирилиці"),
    q: str | None = Query(None, min_length=2, description="Пошук за назвою"),
    limit: int = Query(30, ge=1, le=200),
    _key: dict = Depends(require_api_key),
):
    items, source = await fonts_source.get_fonts()
    if category:
        items = [f for f in items if f["category"] == category]
    if cyrillic:
        items = [f for f in items if f["cyrillic"]]
    if q:
        items = [f for f in items if q.lower() in f["family"].lower()]
    return {"source": source, "total": len(items), "items": items[:limit]}


@router.get("/fonts/pairs", summary="Підібрати шрифт для основного тексту до шрифту заголовків")
async def font_pairs(
    heading: str = Query(..., description="Шрифт заголовків", examples=["Playfair Display"]),
    limit: int = Query(5, ge=1, le=20),
    _key: dict = Depends(require_api_key),
):
    items, source = await fonts_source.get_fonts()
    head = next((f for f in items if f["family"].lower() == heading.lower()), None)
    if head is None:
        raise HTTPException(status_code=404, detail=f"Шрифт «{heading}» не знайдено в каталозі ({source}).")
    suggestions = []
    for target in fonts_source.PAIR_RULES[head["category"]]:
        for f in items:
            if f["family"] == head["family"] or f["category"] != target:
                continue
            if head["cyrillic"] and not f["cyrillic"]:
                continue   # пара має працювати для тієї самої мови
            suggestions.append({
                "body": f["family"],
                "category": f["category"],
                "reason": fonts_source.PAIR_REASONS.get((head["category"], target), ""),
                "google_fonts_url": "https://fonts.google.com/specimen/" + f["family"].replace(" ", "+"),
            })
            if len([s for s in suggestions if s["category"] == target]) >= limit:
                break
    return {"heading": head, "source": source, "pairs": suggestions[:limit]}
