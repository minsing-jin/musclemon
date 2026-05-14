# Musclemon API

FastAPI backend for pets, coding sessions, prompt snooze, verified workouts,
friends, matches, battles, auth callback storage, push-device registration, and
CLI statusline snapshots.

## Local Run

```bash
cd services/api
python3 -m venv .venv
.venv/bin/python -m pip install fastapi sqlalchemy pydantic pytest httpx uvicorn
.venv/bin/uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

From repo root, after the venv exists:

```bash
npm run api:dev
```

Defaults:

- `MUSCLEMON_DATABASE_URL=sqlite:///./musclemon.dev.sqlite3`
- `MUSCLEMON_DEV_USER_ID=dev-user` when no `Authorization` header is present
- `Authorization: Bearer demo.<user_id>` maps directly to `<user_id>` for local clients

## Smoke Flow

```bash
curl -sS -X POST http://127.0.0.1:8000/v1/pets/me \
  -H 'content-type: application/json' \
  -H 'authorization: Bearer demo.alice' \
  -d '{"name":"Bolt","species":"spark"}'

curl -sS -X POST http://127.0.0.1:8000/v1/workouts/verified \
  -H 'content-type: application/json' \
  -H 'authorization: Bearer demo.alice' \
  -d '{"exercise":"pushup","reps":10,"verification":"timer"}'

curl -sS http://127.0.0.1:8000/v1/cli/statusline \
  -H 'authorization: Bearer demo.alice'
```

## Production Seams

- `app.oauth` defines provider code exchange and magic-link verification with injectable HTTP/verifier contracts.
- `app.push_worker` defines battle-result fan-out to APNs/FCM/Web Push via injectable transport.
- `app.redis_contracts` defines queue/cache keys and strict payload schemas.
- `migrations/0001_initial.sql` is the first Postgres DDL baseline.
