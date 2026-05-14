# Exercise prompt notification (AC 2 · Sub-AC 3)

Turns a fired `exercise_trigger` into a coherent notification payload — a
short title, a body line, an action label, and a *concrete* workout
suggestion (one of pushup / plank / squat / burpee with target reps or a
plank duration). The same payload ships to the desktop tray, the (later)
APNs / FCM push pipeline, and the web dashboard so the user sees the
same suggestion regardless of which surface lights up first.

The module is **pure**: no I/O, no ambient time, no ambient id generator.
Same shape as `snooze.ts` / `idle-trigger.ts` / `session.ts` — a builder,
a couple of selectors, and a tiny dispatcher contract for the
side-effecting boundary.

## Files

| File | Role |
| --- | --- |
| `prompt-notification.ts` | `ExerciseNotification`, `buildExerciseNotification`, rotation + format helpers, `NotificationDispatcher` contract. |
| `prompt-notification.test.ts` | Vitest tests covering rotation determinism, override paths (manual `/musclemon`), Seed defaults, and copy variation per trigger reason. |
| `README-prompt-notification.md` | This file. |

## Payload shape

```ts
interface ExerciseNotification {
  id: string;            // caller-generated uuid v4 — used as OS notification tag
  trigger: TriggerReason;// "no_action_idle" | "cumulative_session" | "turn_count" | "manual"
  scheduledAt: string;   // ISO 8601 UTC (...Z)
  title: string;         // "Time to move", "Stretch break", ...
  body: string;          // "You've been idle for a bit. Try 10 pushups for +ATK."
  actionLabel: string;   // "Start workout"
  suggestion: ExerciseSuggestion;
}

interface ExerciseSuggestion {
  exerciseType: "pushup" | "plank" | "squat" | "burpee";
  targetReps: number;        // >0 for rep-based, 0 for plank
  targetDurationMs: number;  // >0 for plank, 0 otherwise
}
```

## Rotation

`buildExerciseNotification` picks an exercise via deterministic rotation
so back-to-back prompts inside the same minute reuse the same suggestion
(no whiplash) but a fresh prompt later rotates to a different exercise.
The default seed is `Math.floor(now / 60_000)`; callers that want full
control pass `rotationSeed` explicitly.

The rotation order matches `PROMPT_EXERCISE_TYPES`:
`pushup → plank → squat → burpee`. Seeds outside the expected range
(NaN, negative, non-integer) are clamped — the builder always emits a
renderable payload.

## Stat mapping

`EXERCISE_STAT_MAP` mirrors the Seed:

| Exercise | Stat |
| --- | --- |
| pushup | ATK |
| plank | DEF |
| squat | HP |
| burpee | SPD |

The body copy inlines the stat (`Try 10 pushups for +ATK.`) so the user
sees the trade-off without opening the app.

## Wiring it up

### Desktop tray (this AC)

The Tauri app installs a single `NotificationDispatcher` at startup
(`apps/desktop/src/prompt-notifier.ts`). The idle-trigger ticker calls
`buildExerciseNotification` with the trigger reason and a fresh uuid,
then awaits `dispatcher.send(notif)`.

```ts
import { buildExerciseNotification } from "@musclemon/shared/prompt-notification";

const notif = buildExerciseNotification({
  notificationId: crypto.randomUUID(),
  trigger: "no_action_idle",
  now: Date.now(),
});
await dispatcher.send(notif);
```

### CLI hook adapters (sibling sub-AC)

The Claude Code / Codex CLI hooks call `buildExerciseNotification` the
same way after `evaluateIdle` reports `shouldFire: true`. They route
through the dispatcher provided by their host (statusline message,
desktop fan-out, push) so the wire format is identical.

### Backend push pipeline (later sub-AC)

The FastAPI worker that emits APNs / FCM push payloads also calls
`buildExerciseNotification`. Because the builder is deterministic, a
single trigger event produces *one* payload that desktop and push
deliver — the user sees a coherent prompt regardless of which arrives
first. The Python mirror lives next to `app/session_schemas.py`; parity
tests on both sides catch drift.

## Determinism

For a given `(notificationId, trigger, now, rotationSeed?, force*)` the
builder produces a byte-for-byte identical payload. This matters for two
reasons:

1. The same trigger event fanning out to multiple surfaces (desktop +
   push) must render the same suggestion.
2. Test playback (and the seed-driven battle simulation in later ACs)
   wants every step to be reproducible.

## Out of scope (covered by sibling sub-ACs)

* Snooze gating — see `snooze.ts`. The dispatcher must consult
  `shouldAllowPrompt` *before* calling `dispatcher.send`.
* Idle / session-time evaluation — see `idle-trigger.ts`. This module
  only consumes the trigger reason; the timing logic lives there.
* The OS-level dispatcher itself — desktop wires it via Tauri, mobile
  via APNs / FCM, web via the Push API. Each implements the
  `NotificationDispatcher` contract.
* XP grant + workout verification — separate AC; the prompt only
  *suggests* the workout, the verifier records it.
