from __future__ import annotations

import json
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT / "src"))

from musclemon_shared import CodingSession, Turn  # noqa: E402


def write_schema(name: str, schema: dict) -> None:
    schema_path = PROJECT_ROOT / "schemas" / name
    schema_path.write_text(json.dumps(schema, indent=2, sort_keys=True) + "\n")


def main() -> None:
    write_schema("coding_session.schema.json", CodingSession.model_json_schema())
    write_schema("turn.schema.json", Turn.model_json_schema())


if __name__ == "__main__":
    main()
