"""Self-check for the live minimum length. Run from backend/: python test_min_duration.py"""
import os
import tempfile

os.environ["DATA_DIR"] = tempfile.mkdtemp()  # never touch the real DB

from fastapi import HTTPException

from app import config
from app.api.settings import SettingsUpdate, update_settings
from app.db.database import init_db
from app.llm import choice

assert str(config.DATA_DIR) == os.environ["DATA_DIR"]
init_db()


def save(seconds: int) -> int:
    update_settings(SettingsUpdate(min_duration_seconds=seconds))
    return choice.settings()["min_duration_seconds"]


assert choice.settings()["min_duration_seconds"] == config.MIN_DURATION_SECONDS
assert save(180) == 180
assert save(0) == 0  # 0 turns the check off, so it must not be dropped as falsy
for bad in (-1, config.MAX_DURATION_SECONDS + 1):
    try:
        save(bad)
        raise SystemExit(f"accepted {bad}")
    except HTTPException:
        pass
assert choice.settings()["min_duration_seconds"] == 0
print("ok")
