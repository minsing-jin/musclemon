# Run Musclemon

## Install

```bash
npm install
cd services/api
python3 -m venv .venv
.venv/bin/python -m pip install fastapi sqlalchemy pydantic pytest httpx uvicorn
cd ../..
```

## Backend API

```bash
npm run api:dev
```

The dev API listens on `http://127.0.0.1:8000`. Use `Authorization: Bearer
demo.<user_id>` to select a local user. Without a bearer token it uses
`MUSCLEMON_DEV_USER_ID` or `dev-user`.

Useful env:

- `MUSCLEMON_DATABASE_URL`: SQLAlchemy URL, default `sqlite:///./musclemon.dev.sqlite3`.
- `MUSCLEMON_DEV_USER_ID`: fallback local user id.

## Web PWA

```bash
VITE_API_BASE_URL=http://127.0.0.1:8000 npm run web:dev
npm run web:build
```

## Mobile

```bash
EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:8000 npm run mobile:start
```

Native HealthKit production builds must set `globalThis.__MUSCLEMON_HEALTHKIT__`
to an object implementing `isAvailable`, `requestPermissions`, and
`readWorkoutsSince`. Expo Go will report unavailable.

## Desktop

```bash
npm run desktop:dev
```

## CLI Hooks And Statusline

```bash
npm run cli:build
MUSCLEMON_API_BASE=http://127.0.0.1:8000 \
MUSCLEMON_AUTH_TOKEN=demo.alice \
node packages/cli-hooks/dist/bin/statusline.mjs
```

If the API is offline or no auth token is available, the statusline falls back
to the local session summary.

## Verification

```bash
npm run api:test
npm run mobile:typecheck
npm run mobile:test
npm run web:test
npm run web:build
npm run cli:build
```

`npm run cli:test` includes a local `127.0.0.1` listener in one backend E2E
case; restricted sandboxes may need local-listen permission.
