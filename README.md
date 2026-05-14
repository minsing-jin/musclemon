# Musclemon

Monorepo for the Musclemon companion apps: CLI-session exercise prompts,
verified workouts, XP/evolution, friends, deterministic async battles, and
multi-surface notifications.

- `apps/desktop` — Tauri menu-bar desktop app.
- `apps/web` — PWA dashboard, friends/matching, timer verification, camera-pose verification, latest-battle display, and Tier-1 evolution metadata.
- `apps/mobile` — Expo app with camera verification, HealthKit workout sync bridge, and push-token registration bridge.
- `services/api` — FastAPI backend for pets, sessions, snooze, gameplay, auth, friends, workouts, HealthKit sync, push devices, matches, battles, and storage manifest.
- `packages/shared` — shared trigger, snooze, pet, verification, session, and schema utilities.
- `packages/cli-hooks` — Claude Code/OpenAI Codex hook adapters and the Musclemon CLI statusline renderer.

Recovered Ouroboros context is tracked in
`.ouroboros/seed_recovered_musclemon.yaml` and `.ouroboros/handoff.md`.

Full runbook: [`docs/run-musclemon.md`](docs/run-musclemon.md).

## Backend API

```
cd services/api
python3 -m venv .venv
.venv/bin/python -m pip install fastapi sqlalchemy pydantic pytest httpx uvicorn
cd ../..
npm run api:dev
```

The dev API exposes `app.main:app` at `http://127.0.0.1:8000`, creates local
SQLite tables automatically, and accepts `Authorization: Bearer demo.<user_id>`
for local clients.

## Web (PWA)

```
npm install
npm run web:icons   # regenerate placeholder PWA icons
npm run web:dev     # vite dev server on http://localhost:1421
npm run web:build   # Next.js production build
```

## Claude Code hooks

The repo ships a project-shared Stop hook in
[`.claude/settings.json`](.claude/settings.json) that points at the compiled
shim under `packages/cli-hooks/dist/bin/claude-stop.mjs` via
`$CLAUDE_PROJECT_DIR`. Build the hook before launching Claude Code:

```
npm install
npm --workspace @musclemon/cli-hooks run build
```

See [`packages/cli-hooks/README.md`](packages/cli-hooks/README.md) for
environment variables, per-machine overrides, and dry-run instructions.

## CLI Statusline

After `npm --workspace @musclemon/cli-hooks run build`, point Claude Code or
Codex statusline integration at:

```
node packages/cli-hooks/dist/bin/statusline.mjs
```

With `MUSCLEMON_AUTH_TOKEN` set, it fetches `/v1/cli/statusline` and prints the
current evolved pet plus latest battle result. Without auth or while offline,
it falls back to the local `current-session.json` session summary.

## Verification

```
npm --workspace packages/cli-hooks run test
npm --workspace packages/cli-hooks run build
npm --workspace apps/desktop run test
npm --workspace apps/web exec vitest run
npm run web:build
npm --workspace apps/mobile run typecheck
npm --workspace apps/mobile run test
services/api/.venv/bin/python -m pytest services/api/tests
```

The CLI hook backend E2E tests bind a local `127.0.0.1` server, so restricted
sandboxes may need permission to allow local listen.
