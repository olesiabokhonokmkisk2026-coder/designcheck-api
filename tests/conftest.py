import os
import sys
import tempfile
from pathlib import Path

import pytest

# Налаштування для тестів задаємо ДО імпорту застосунку:
# окрема тимчасова база і вимкнені зовнішні API (тести не залежать від мережі)
_tmp = tempfile.mkdtemp()
os.environ["DB_PATH"] = str(Path(_tmp) / "test.db")
os.environ["EXTERNAL_ENABLED"] = "false"
os.environ["GOOGLE_FONTS_API_KEY"] = ""
os.environ["RATE_LIMIT_PER_MINUTE"] = "1000"
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi.testclient import TestClient  # noqa: E402

from app.db import get_db, init_db, now_iso  # noqa: E402
from app.main import app  # noqa: E402
from app.security import generate_key, hash_key  # noqa: E402


def _make_key(role="user", rate_limit=None, name="test"):
    raw, prefix = generate_key()
    with get_db() as db:
        db.execute(
            "INSERT INTO api_keys (name, key_prefix, key_hash, role, rate_limit, created_at) VALUES (?,?,?,?,?,?)",
            (name, prefix, hash_key(raw), role, rate_limit, now_iso()),
        )
    return raw


@pytest.fixture(scope="session")
def client():
    init_db()
    with TestClient(app) as c:
        yield c


@pytest.fixture(scope="session")
def user_key(client):
    return _make_key("user", name="user")


@pytest.fixture(scope="session")
def other_key(client):
    return _make_key("user", name="other")


@pytest.fixture(scope="session")
def admin_key(client):
    return _make_key("admin", name="admin")


@pytest.fixture
def make_key(client):
    return _make_key
