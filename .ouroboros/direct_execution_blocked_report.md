# Direct Execution Gap Report

Generated: 2026-05-07
Updated: 2026-05-11 15:25 KST

## Current State

The earlier direct-execution blocker has been bypassed by continuing from the
repo root. The remaining work is no longer a filesystem-access problem; the
only active blocker is the Ouroboros MCP evaluate/evolve path still invoking
Claude Agent SDK instead of the configured Codex backend.

## Gap Fill Completed

- Backend `matches` persistence was added and `/v1/matches/auto` now records a match row before creating the deterministic battle.
- Battle notification delivery now fans out to both participants across `desktop`, `mobile`, `web`, and `cli_statusline`.
- `GET /v1/battles/latest` now works for either battle participant.
- Backend `POST /v1/healthkit/workouts/sync` batches HealthKit workouts into wearable verified workouts.
- Backend `POST /v1/push/devices` registers APNs/FCM/web push tokens with platform/provider validation.
- Storage manifest now includes `matches`, `push_devices`, and the push-device Redis key contract.
- Mobile `src/health/healthkit.ts` maps HealthKit summaries into wearable XP sync inputs.
- Mobile `src/notifications/push.ts` registers native push tokens through the API client.
- Mobile `app.json` now declares HealthKit and notification permission strings.
- Web `src/pet-sprites.ts` provides Tier-1 stage metadata with a visible 1-to-2 evolution for each demo species.
- Web `src/camera-pose-verification.ts` and `components/camera-pose-card.ts` provide an explicit privacy-preserving PWA camera-pose surface.
- Web `components/battle-result-card.ts` and `fetchLatestBattle` display the latest battle result on the dashboard.
- Backend `app.main` now wires all routers into a runnable FastAPI app with local SQLite table creation and demo bearer-token auth for development.
- Backend `app.oauth` now defines provider code-exchange and magic-link verification contracts with injectable transports.
- Backend `app.redis_contracts` now defines stable Redis key builders and strict queue/cache payload schemas.
- Backend `app.push_worker` now defines injectable APNs/FCM/web-push fan-out for mobile battle notifications.
- `services/api/migrations/0001_initial.sql` provides a Postgres DDL baseline matching the current SQLAlchemy models.
- Mobile `src/health/native-healthkit.ts` provides a native HealthKit module adapter boundary.
- Root scripts plus `services/api/README.md` and `docs/run-musclemon.md` document local operation across API, web, mobile, desktop, and CLI statusline.

## Verification

```text
npm run api:test
115 passed, 2 warnings

npm --workspace apps/mobile run typecheck
passed

npm --workspace apps/mobile run test
2 files passed, 42 tests passed

npm --workspace apps/web exec vitest run
11 files passed, 150 tests passed

npm run web:build
passed

npm --workspace packages/cli-hooks run build
passed

npm --workspace packages/cli-hooks run test
24 files passed, 384 tests passed after non-sandbox rerun

npm --workspace apps/desktop run test
6 files passed, 55 tests passed
```

The CLI hooks backend E2E tests require permission to bind a local
`127.0.0.1` server; the sandbox run failed with `listen EPERM`, and the
non-sandbox rerun passed.

## Remaining Production Hardening

- Bind real provider credentials/JWKS checks to the tested OAuth exchange contract.
- Implement the native iOS HealthKit module behind the tested JS adapter.
- Deploy APNs/FCM credentials and Redis-backed worker processes behind the tested push-device and queue contracts.
- Add migration runner tooling around the baseline Postgres SQL.
- Replace glyph-based Tier-1 sprite metadata with final CC0/custom image assets if polished art is required.
