# Session & Turn schema (Sub-AC 1)

This is the wire-format contract between the Claude Code / Codex CLI hook
clients (TypeScript) and the FastAPI backend (Python). It implements the
Seed concepts `coding_session`, `exercise_trigger`, and the per-turn
record that powers the (optional, off-by-default) turn-count trigger.

The canonical source of truth is `packages/shared/src/session.ts`. The
Python mirror lives at `services/api/app/session_schemas.py`. Both sides
have tests that fail loudly if anyone edits one without the other.

## Files

| File | Role |
| --- | --- |
| `session.ts` | TS types, hand-rolled validators, default trigger settings, wire-form helpers. No I/O, no ambient time. |
| `session.test.ts` | Vitest tests covering enums, defaults, UUID/ISO validation, cross-field rules. |
| `services/api/app/session_schemas.py` | Pydantic v2 models with the same enums, fields, and cross-field rules. |
| `services/api/tests/test_session_schemas.py` | Pytest tests + parity assertions against the Seed-mandated defaults. |

## The records

### `CodingSessionRecord`

Lifecycle of one CLI session.

| Field | Type | Notes |
| --- | --- | --- |
| `sessionId` / `session_id` | uuid v4 string (lowercase) | Client-generated, server-validated. |
| `userId` / `user_id` | non-empty string | **Server-assigned** from auth. Hook clients never set it; `SessionStartRequest` forbids the field. |
| `source` | `"claude_code" \| "codex_cli"` | Adapter pattern requires equal treatment of both. |
| `clientVersion` / `client_version` | 1-64 chars | Hook adapter version. |
| `platform` | `"macos" \| "windows" \| "linux"` | Normalized — Node and Python report different raw labels. |
| `startedAt` / `started_at` | ISO 8601 UTC, `Z`-suffixed | Required, timezone-aware. |
| `endedAt` / `ended_at` | ISO 8601 UTC or `null` | Required iff `status === "ended"`. Must be `>= startedAt`. |
| `lastActivityAt` / `last_activity_at` | ISO 8601 UTC | Updated by heartbeats. |
| `status` | `"active" \| "idle" \| "ended"` | `idle` lets the prompt-trigger worker count idle time without ending the session. |
| `turnCount` / `turn_count` | int ≥ 0 | Number of recorded turns. |
| `cumulativeActiveMs` / `cumulative_active_ms` | int ≥ 0 | Sum of foreground intervals — feeds the 50-min cumulative trigger. |
| `triggerSettings` / `trigger_settings` | `TriggerSettings` | Per-session overrides on top of `DEFAULT_TRIGGER_SETTINGS`. |
| `workspaceLabel` / `workspace_label` | 1-128 char string or `null` | Repo name or hashed label. **Never an absolute path** — paths are PII. |

### `TriggerSettings` — Seed-mandated defaults

| Field | Default | Meaning |
| --- | --- | --- |
| `noActionIdleMs` / `no_action_idle_ms` | `600_000` (10 min) | Idle window before the no-action trigger fires. |
| `cumulativeSessionMs` / `cumulative_session_ms` | `3_000_000` (50 min) | Cumulative active time before the session-time trigger fires. |
| `turnCountThreshold` / `turn_count_threshold` | `null` | `null` = disabled (Seed default). A positive int enables the per-N-turns trigger. |
| `manualSlashCommandEnabled` / `manual_slash_command_enabled` | `true` | Whether `/musclemon`-style slash commands are honored. |

If you change these defaults in one file, the parity tests on the other
side will fail. That's intentional.

### `TurnRecord`

A single user → assistant exchange. **Body content is never persisted** —
hook adapters strip prompts and responses before posting, and there are
no fields to carry text.

| Field | Type | Notes |
| --- | --- | --- |
| `turnId` / `turn_id` | uuid v4 | |
| `sessionId` / `session_id` | uuid v4 | FK to `CodingSessionRecord.sessionId`. |
| `turnIndex` / `turn_index` | int ≥ 0 | Zero-based, monotonic per session. |
| `startedAt` / `started_at` | ISO 8601 UTC | |
| `endedAt` / `ended_at` | ISO 8601 UTC or `null` | `null` while a streaming response is still in flight. |
| `durationMs` / `duration_ms` | int ≥ 0 or `null` | Must equal `endedAt - startedAt` (ms) when both present; `null` when `endedAt` is `null`. |
| `toolCallCount` / `tool_call_count` | int ≥ 0 | Defaults to 0. |
| `model` | 1-128 char string or `null` | E.g. `"claude-sonnet-4-5"`. |

## Wire-form rules

* **Timestamps are `Z`-suffixed.** TS calls `Date.prototype.toISOString()`;
  Python normalizes `+00:00` → `Z` via `format_iso_utc`. The validator
  on the TS side accepts only `Z`. The Python validator accepts both
  forms on input but always emits `Z`.
* **UUIDs are lowercase canonical v4.** The same regex is used on both
  sides.
* **Unknown fields are rejected.** Pydantic uses `extra="forbid"` and the
  TS validator builds the result object explicitly. Bumping the schema
  is a deliberate version bump on both sides, not an accident.
* **Cross-field rules are enforced server-side too.** The Pydantic
  models reject `status="ended"` without `ended_at`, `ended_at <
  started_at`, and `duration_ms` that disagrees with the timestamps —
  matching the TS validator one-for-one.

## Submission payloads

The hook client speaks a small POST/PATCH vocabulary. These types are
defined in both modules:

* `SessionStartRequest` → `POST /v1/sessions`
* `SessionHeartbeatRequest` → `PATCH /v1/sessions/{session_id}`
* `SessionEndRequest` → `POST /v1/sessions/{session_id}/end`
* `TurnRecordRequest` → `POST /v1/sessions/{session_id}/turns`

`status="ended"` is rejected on the heartbeat route — ending a session
must go through `/end` so timing is unambiguous when a heartbeat lands
after `/end`.

## Why this scope?

Sub-AC 1 only asks for the schema. The route handlers, the SQLAlchemy
ORM mapping, and the prompt-trigger worker are sibling sub-ACs — they
will import these types rather than redefining them. Keeping the schema
as a standalone module mirrors the pattern set by `snooze.ts` /
`snooze.py`.
