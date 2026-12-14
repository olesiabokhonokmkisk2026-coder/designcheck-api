"""Схеми даних (Pydantic): що API приймає і що повертає.

FastAPI автоматично перевіряє вхідні дані за цими схемами
(невалідні дані -> 422) і будує з них документацію Swagger.
"""

from typing import Literal

from pydantic import BaseModel, Field, HttpUrl, field_validator

from . import color_math as cm

ColorRole = Literal[
    "brand", "text", "text-muted", "background", "surface", "border",
    "success", "warning", "error", "info", "accent",
]

TOKEN_PATTERN = r"^[a-z][a-z0-9-]{0,39}$"


class ProjectCreate(BaseModel):
    name: str = Field(..., min_length=2, max_length=80, examples=["Мобільний банк — дизайн-система"])
    description: str | None = Field(None, max_length=500)
    heading_font: str | None = Field(None, max_length=60, examples=["Unbounded"])
    body_font: str | None = Field(None, max_length=60, examples=["Inter"])


class ProjectUpdate(BaseModel):
    """PATCH — передаються лише поля, які змінюються."""
    name: str | None = Field(None, min_length=2, max_length=80)
    description: str | None = Field(None, max_length=500)
    heading_font: str | None = Field(None, max_length=60)
    body_font: str | None = Field(None, max_length=60)


class _HexMixin(BaseModel):
    @field_validator("hex", check_fields=False)
    @classmethod
    def _hex(cls, v):
        if v is None:
            return v
        try:
            return cm.normalize_hex(v)
        except cm.ColorError as exc:
            raise ValueError(str(exc))


class ColorCreate(_HexMixin):
    token: str = Field(..., pattern=TOKEN_PATTERN, examples=["primary"],
                       description="Назва токена латиницею: primary, text-muted, bg-surface")
    hex: str = Field(..., examples=["#2563EB"])
    role: ColorRole = Field(..., examples=["brand"])


class ColorUpdate(_HexMixin):
    token: str | None = Field(None, pattern=TOKEN_PATTERN)
    hex: str | None = None
    role: ColorRole | None = None


class PaletteRequest(BaseModel):
    seed: list[str] = Field(default_factory=list, max_length=5,
                            description="До 5 кольорів, які треба зберегти; решту доповнить генератор",
                            examples=[["#2563EB"]])
    model: Literal["ui", "default"] = "ui"
    rule: Literal["colormind", "complementary", "split-complementary", "analogous", "triadic", "tetradic",
                  "monochromatic"] = Field(
        "colormind", description="Як будувати палітру: colormind — нейромережа Colormind; інше — правило гармонії "
                                 "на колі Іттена: complementary (доповнювальні), split-complementary (розщеплені "
                                 "доповнювальні), analogous (аналогові), triadic (тріада), tetradic (квадрат), "
                                 "monochromatic (один відтінок)")
    style: Literal["vivid", "balanced", "pastel", "deep"] = Field(
        "balanced", description="Стиль: vivid — яскрава, balanced — природна (для Colormind — без змін), "
                                "pastel — пастельна, deep — глибока. Закріплені кольори не змінюються.")
    mode: Literal["complementary", "split-complementary", "analogous", "triadic", "tetradic", "monochromatic"] = Field(
        "complementary", description="Правило гармонії для запасного генератора (якщо Colormind недоступний)")

    locked: list[str | None] | None = Field(
        None, min_length=5, max_length=5,
        description="5 позицій палітри: HEX — закріпити колір на цьому місці, null — згенерувати. "
                    "Якщо задано, поле seed ігнорується.",
        examples=[["#2563EB", None, None, "#111827", None]])

    @field_validator("seed")
    @classmethod
    def _seed(cls, v):
        try:
            return [cm.normalize_hex(x) for x in v]
        except cm.ColorError as exc:
            raise ValueError(str(exc))

    @field_validator("locked")
    @classmethod
    def _locked(cls, v):
        if v is None:
            return v
        try:
            return [cm.normalize_hex(x) if x else None for x in v]
        except cm.ColorError as exc:
            raise ValueError(str(exc))


class ColorblindRequest(BaseModel):
    colors: list[str] = Field(..., min_length=1, max_length=12, examples=[["#2563EB", "#16A34A", "#DC2626"]],
                              description="До 12 кольорів HEX")

    @field_validator("colors")
    @classmethod
    def _colors(cls, v):
        try:
            return [cm.normalize_hex(x) for x in v]
        except cm.ColorError as exc:
            raise ValueError(str(exc))


class AuditCreate(BaseModel):
    url: HttpUrl = Field(..., examples=["https://lpnu.ua"])
    project_id: int | None = Field(None, description="Прив'язати аудит до проєкту (необов'язково)")


class KeyCreate(BaseModel):
    name: str = Field(..., min_length=2, max_length=60, examples=["Вебсайт"])
    role: Literal["user", "admin"] = "user"
    rate_limit: int | None = Field(None, ge=1, le=10000, description="Запитів за хвилину; порожньо = за замовчуванням")


class KeyUpdate(BaseModel):
    is_active: bool | None = None
    rate_limit: int | None = Field(None, ge=1, le=10000)
    name: str | None = Field(None, min_length=2, max_length=60)
