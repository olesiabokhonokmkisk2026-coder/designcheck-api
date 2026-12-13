"""Схеми даних (Pydantic): що API приймає і що повертає.

FastAPI автоматично перевіряє вхідні дані за цими схемами
(невалідні дані -> 422) і будує з них документацію Swagger.

Етап 3: лише схеми для керування ключами. Схеми проєктів, кольорів
і аудиту додаються в наступних комітах.
"""

from typing import Literal

from pydantic import BaseModel, Field


class KeyCreate(BaseModel):
    name: str = Field(..., min_length=2, max_length=60, examples=["Вебсайт"])
    role: Literal["user", "admin"] = "user"
    rate_limit: int | None = Field(None, ge=1, le=10000, description="Запитів за хвилину; порожньо = за замовчуванням")


class KeyUpdate(BaseModel):
    is_active: bool | None = None
    rate_limit: int | None = Field(None, ge=1, le=10000)
    name: str | None = Field(None, min_length=2, max_length=60)
