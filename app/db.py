"""Робота з базою даних SQLite.

Для кожної операції відкривається нове з'єднання (get_db), бо FastAPI
виконує синхронні обробники в різних потоках. Після успішного блоку
зміни фіксуються (commit), у разі помилки — відкочуються (rollback).
"""

import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from .config import settings

SCHEMA = """
CREATE TABLE IF NOT EXISTS api_keys (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    name         TEXT    NOT NULL,
    key_prefix   TEXT    NOT NULL,              -- перші символи ключа, щоб його впізнати в логах
    key_hash     TEXT    NOT NULL UNIQUE,       -- SHA-256 від ключа; сам ключ НЕ зберігається
    role         TEXT    NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
    rate_limit   INTEGER,                       -- NULL = ліміт за замовчуванням із .env
    is_active    INTEGER NOT NULL DEFAULT 1,
    created_at   TEXT    NOT NULL,
    last_used_at TEXT
);

-- Проєкт = дизайн-система одного продукту
CREATE TABLE IF NOT EXISTS projects (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    name         TEXT    NOT NULL,
    description  TEXT,
    heading_font TEXT,
    body_font    TEXT,
    created_by   INTEGER REFERENCES api_keys(id) ON DELETE CASCADE,
    created_at   TEXT    NOT NULL,
    updated_at   TEXT    NOT NULL
);

-- Колірні токени проєкту
CREATE TABLE IF NOT EXISTS colors (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    token       TEXT    NOT NULL,               -- назва токена: primary, text-muted ...
    hex         TEXT    NOT NULL,               -- #RRGGBB у верхньому регістрі
    role        TEXT    NOT NULL,               -- для чого колір: text, background, brand ...
    color_name  TEXT,                           -- людська назва з The Color API
    created_at  TEXT    NOT NULL,
    updated_at  TEXT    NOT NULL,
    UNIQUE (project_id, token)
);

-- Результати аудитів доступності
CREATE TABLE IF NOT EXISTS audits (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id   INTEGER REFERENCES projects(id) ON DELETE SET NULL,
    url          TEXT    NOT NULL,
    final_url    TEXT,
    http_status  INTEGER,
    page_title   TEXT,
    score        INTEGER NOT NULL,
    issues       TEXT    NOT NULL,               -- JSON зі списком знайдених проблем
    stats        TEXT    NOT NULL,               -- JSON зі статистикою сторінки
    created_by   INTEGER REFERENCES api_keys(id) ON DELETE CASCADE,
    created_at   TEXT    NOT NULL
);

-- Кеш назв кольорів із The Color API (назва кольору з часом не змінюється)
CREATE TABLE IF NOT EXISTS color_name_cache (
    hex         TEXT PRIMARY KEY,
    payload     TEXT NOT NULL,
    fetched_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS request_logs (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    ts           TEXT    NOT NULL,
    key_id       INTEGER,
    key_prefix   TEXT,
    method       TEXT    NOT NULL,
    path         TEXT    NOT NULL,
    query        TEXT,
    status_code  INTEGER NOT NULL,
    duration_ms  REAL    NOT NULL,
    client_ip    TEXT,
    user_agent   TEXT
);

CREATE INDEX IF NOT EXISTS idx_logs_key_ts      ON request_logs(key_id, ts);
CREATE INDEX IF NOT EXISTS idx_projects_owner   ON projects(created_by);
CREATE INDEX IF NOT EXISTS idx_colors_project   ON colors(project_id);
CREATE INDEX IF NOT EXISTS idx_audits_owner     ON audits(created_by, created_at);
"""


def now_iso() -> str:
    """Поточний час у UTC у форматі ISO 8601."""
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def connect() -> sqlite3.Connection:
    conn = sqlite3.connect(settings.DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row          # рядки можна читати як словники: row["name"]
    conn.execute("PRAGMA foreign_keys = ON")
    # Вбудована LOWER() у SQLite працює лише з латиницею, тому реєструємо
    # власну функцію ulower() для пошуку без урахування регістру кирилицею.
    conn.create_function("ulower", 1, lambda s: s.lower() if isinstance(s, str) else s, deterministic=True)
    return conn


@contextmanager
def get_db():
    conn = connect()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db() -> None:
    Path(settings.DB_PATH).parent.mkdir(parents=True, exist_ok=True)
    with get_db() as db:
        db.execute("PRAGMA journal_mode = WAL")  # читання не блокує запис
        db.executescript(SCHEMA)
