"""Визначення git-версії застосунку.

Хеш коміту НЕ вписується вручну. Під час старту процес виконує
`git rev-parse HEAD` у каталозі проєкту. Після `git pull` і перезапуску
сервісу /version автоматично показує новий коміт.

Резервні варіанти (якщо git недоступний, напр. у Docker-образі):
змінна оточення GIT_COMMIT або файл GIT_COMMIT у корені проєкту,
які створює скрипт деплою.
"""

import os
import subprocess
import time
from datetime import datetime, timezone
from functools import lru_cache

from . import __version__
from .config import BASE_DIR

STARTED_AT = datetime.now(timezone.utc).replace(microsecond=0)
_STARTED_MONO = time.monotonic()


def _git(*args: str) -> str | None:
    try:
        result = subprocess.run(
            ["git", *args],
            cwd=BASE_DIR,
            capture_output=True,
            text=True,
            timeout=3,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if result.returncode != 0:
        return None
    return result.stdout.strip()


@lru_cache(maxsize=1)
def get_git_info() -> dict:
    commit = _git("rev-parse", "HEAD")
    if commit:
        status = _git("status", "--porcelain", "--untracked-files=no")
        return {
            "commit": commit,
            "commit_short": commit[:7],
            "branch": _git("rev-parse", "--abbrev-ref", "HEAD"),
            "commit_date": _git("log", "-1", "--format=%cI"),
            "commit_message": _git("log", "-1", "--format=%s"),
            "dirty": bool(status),  # є незакомічені зміни у відстежуваних файлах
            "source": "git",
        }

    commit = os.getenv("GIT_COMMIT", "").strip()
    source = "env"
    if not commit:
        commit_file = BASE_DIR / "GIT_COMMIT"
        if commit_file.exists():
            commit = commit_file.read_text(encoding="utf-8").strip()
            source = "file"
    if commit:
        return {"commit": commit, "commit_short": commit[:7], "branch": None,
                "commit_date": None, "commit_message": None, "dirty": None, "source": source}
    return {"commit": None, "commit_short": None, "branch": None,
            "commit_date": None, "commit_message": None, "dirty": None, "source": "unknown"}


def get_version_info() -> dict:
    return {
        "version": __version__,
        "git": get_git_info(),
        "started_at": STARTED_AT.isoformat(),
    }


def uptime_seconds() -> int:
    return int(time.monotonic() - _STARTED_MONO)
