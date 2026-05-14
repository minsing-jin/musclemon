# musclemon-shared

Pure Python data contracts shared by Musclemon clients and services.
The canonical source of truth is Pydantic v2 models in `src/musclemon_shared/`.
This package intentionally contains no web framework, ORM, async runtime, or logging config.

Install for development with `pip install -e .[dev]` from this directory.
Run tests with `pytest -q`.
Regenerate JSON Schema files with:

```sh
python scripts/export_schemas.py
```
