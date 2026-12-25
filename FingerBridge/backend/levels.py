"""Level data loading and light validation."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
LEVEL_FILE = ROOT / "data" / "levels.json"


def load_levels() -> list[dict[str, Any]]:
    data = json.loads(LEVEL_FILE.read_text(encoding="utf-8"))
    if not isinstance(data, list) or not data:
        raise ValueError("levels.json must be a non-empty list")

    seen: set[int] = set()
    for index, level in enumerate(data):
        if not isinstance(level, dict):
            raise ValueError(f"level #{index} is not an object")
        for key in ("id", "name", "captures", "hands", "start", "goal", "platforms"):
            if key not in level:
                raise ValueError(f"level #{index} missing '{key}'")
        if level["id"] in seen:
            raise ValueError(f"duplicate level id {level['id']}")
        seen.add(level["id"])
        if level["captures"] not in (1, 2):
            raise ValueError(f"level {level['id']}: captures must be 1 or 2")
        if not set(level["hands"]).issubset({"left", "right"}):
            raise ValueError(f"level {level['id']}: hands must be left/right")
    return data


def get_level(level_id: int) -> dict[str, Any] | None:
    for level in load_levels():
        if level["id"] == level_id:
            return level
    return None
