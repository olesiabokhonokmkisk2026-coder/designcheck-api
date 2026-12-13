"""Інструменти дизайнера: контраст, відтінки, опис кольору, палітри.

Шрифти (Google Fonts) додаються в наступному коміті.
"""

from fastapi import APIRouter, Depends, HTTPException, Path, Query

from .. import color_math as cm
from ..external.colors import color_name, generate_palette
from ..schemas import PaletteRequest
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


@router.get("/tools/colors/{hex}/shades", summary="Шкала відтінків 50–950 з контрастом на білому і чорному")
def color_shades(hex: str = HexPath, _key: dict = Depends(require_api_key)):
    h = _hex(hex)
    return {"base": h, "shades": cm.shades(h)}


@router.post("/tools/palette", summary="Згенерувати палітру з 5 кольорів (Colormind; локальний запасний генератор)")
async def palette(body: PaletteRequest, _key: dict = Depends(require_api_key)):
    colors, source = await generate_palette(body.seed, model=body.model, mode=body.mode)
    return {
        "source": source,
        "seed": body.seed,
        "colors": [{"hex": c, "text_color": cm.best_text_color(cm.hex_to_rgb(c)),
                    "contrast_on_white": round(cm.contrast_ratio(cm.hex_to_rgb(c), cm.WHITE), 2)} for c in colors],
    }
