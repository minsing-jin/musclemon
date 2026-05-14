# Idle / no-action trigger (AC 2 · Sub-AC 2)

Tracks user activity inside a `coding_session` and fires the no-action
`exercise_trigger` once the configured idle threshold elapses. The Seed
mandates a **10-minute** default; this module enforces it via
`DEFAULT_TRIGGER_SETTINGS.noActionIdleMs` from `./session.ts` and lets
each session override it.

The module is **pure**: no I/O, no ambient time. Same shape as
`snooze.ts` / `session.ts` — a reducer, an evaluator, and a couple of
boundary helpers. Lives in `packages/shared` because every surface
(Claude Code & Codex CLI hooks, desktop tray, web dashboard, mobile app)
needs a coherent answer to "is this session idle right now?" without an
extra round-trip per tick.

## Files

| File | Role |
| --- | --- |
| `idle-trigger.ts` | `IdleTriggerState`, `reduceIdle`, `evaluateIdle`, helpers. |
| `idle-trigger.test.ts` | Vitest tests covering threshold, activity reset, fire bookkeeping, configurability, and parity with the Seed default. |

## State

```ts
interface IdleTriggerState {
  sessionId: string;        // matches CodingSessionRecord.sessionId
  thresholdMs: number;      // configurable; default 600_000 (10 min)
  lastActivityAt: number;   // epoch ms — most recent activity
  lastFiredAt?: number;     // epoch ms — fire mark, cleared on activity
  ended: boolean;           // true after `end` action; never fires again
}
```

## Actions

| Action | Effect |
| --- | --- |
| `init` | Seed a tracker for a new session. Re-init on the same `sessionId` is a no-op. |
| `activity` | Reset the idle clock and clear the fire mark. Out-of-order `now` is ignored. |
| `configure` | Change `thresholdMs` without touching the clock. Non-positive is clamped to 1 ms. |
| `fire` | Caller dispatched the prompt — record `lastFiredAt` so the next eval reports `already_fired`. |
| `end` | Session ended; future evaluations always return `shouldFire: false`. |

## Decision rules — `evaluateIdle(state, now)`

| State | Result |
| --- | --- |
| undefined | `shouldFire: false`, `reason: "ended"`, `msUntilFire: Infinity` |
| `ended === true` | `shouldFire: false`, `reason: "ended"`, `msUntilFire: Infinity` |
| `now - lastActivityAt < thresholdMs` | `shouldFire: false`, `reason: "below_threshold"`, `msUntilFire = thresholdMs - idleMs` |
| Threshold crossed AND `lastFiredAt !== undefined` | `shouldFire: false`, `reason: "already_fired"`, `msUntilFire: 0` |
| Threshold crossed AND fire mark clear | `shouldFire: true`, `msUntilFire: 0` |

`idleMs` is clamped to `>= 0` so a backwards `now` never produces a
negative value.

## Wiring it up

### CLI hook adapters (Claude Code / Codex CLI)

```ts
import {
  reduceIdle,
  evaluateIdle,
  type IdleTriggerState,
} from "@musclemon/shared/idle-trigger";

let state: IdleTriggerState | undefined;

// On session start (received from the hook):
state = reduceIdle(state, { type: "init", sessionId, now: Date.now() });

// On every observed activity (turn, tool call, user input):
state = reduceIdle(state, { type: "activity", now: Date.now() });

// Periodic timer (e.g. every 5s):
const decision = evaluateIdle(state, Date.now());
if (decision.shouldFire) {
  await dispatchExercisePrompt();              // sibling sub-AC
  state = reduceIdle(state, { type: "fire", now: Date.now() });
}

// On session end:
state = reduceIdle(state, { type: "end" });
```

The dispatcher must still gate on the snooze module — see
`snooze.ts` / `README-snooze.md`. The order is: check snooze → if
allowed, evaluate idle → if `shouldFire`, dispatch.

### Desktop / web / mobile UI

The desktop tray and web dashboard hydrate from
`GET /v1/sessions/{sessionId}` and pipe the response through
`idleTriggerStateFromSessionRecord(...)` to build a tracker without
having to know the wire format. The dashboard then ticks `evaluateIdle`
once per second to render the countdown ("9m 12s until prompt") via
`formatTimeUntilFire`.

```ts
import {
  evaluateIdle,
  formatTimeUntilFire,
  idleTriggerStateFromSessionRecord,
} from "@musclemon/shared/idle-trigger";

const state = idleTriggerStateFromSessionRecord(await fetchSession(id));
setInterval(() => {
  const e = evaluateIdle(state, Date.now());
  setLabel(formatTimeUntilFire(e) ?? "ready");
}, 1000);
```

### Backend prompt-trigger worker (sibling AC)

The Python worker loads `lastActivityAt` and `triggerSettings.no_action_idle_ms`
from the `coding_sessions` table (see `services/api/app/sessions.py`)
and applies the same rules. The defaults are mirrored across
`packages/shared/src/session.ts` and
`services/api/app/session_schemas.py` — parity tests on both sides
fail loudly if they drift.

## Why a fire mark instead of a "fired" boolean

A boolean would require a paired "reset" action distinct from `activity`;
storing the timestamp at which we fired keeps the reducer minimal — any
new `activity` clears the mark, and the evaluator only consults whether
`lastFiredAt` is set. The timestamp is also useful for log lines and
for the desktop tooltip ("last prompted 12 minutes ago").

## Out of scope (covered by sibling sub-ACs)

* Cumulative session-time trigger — uses `cumulativeActiveMs`, lives in a
  sibling module so the two triggers compose cleanly.
* Turn-count trigger — driven by `TurnRecord` ingestion, off by default.
* Manual `/musclemon` slash command — handled directly in the hook adapter.
* Snooze / per-session disable — see `snooze.ts`.
* Dispatch & notification fan-out — sibling AC.
