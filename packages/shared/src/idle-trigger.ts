/**
 * Idle / no-action detector for the exercise prompt trigger.
 *
 * Implements Sub-AC 2 of AC 2: tracks user activity inside a
 * `coding_session` and fires the no-action `exercise_trigger` once the
 * configured idle threshold elapses. The Seed default is 10 minutes
 * (see `DEFAULT_TRIGGER_SETTINGS.noActionIdleMs` in ./session.ts) but the
 * threshold is per-session configurable so power users can shorten or
 * lengthen it.
 *
 * Why this lives in `packages/shared`:
 *   The CLI hook adapters (Claude Code & Codex CLI), the desktop tray,
 *   the web dashboard, and the mobile app all need to know "is this
 *   session idle right now?". Keeping the rule pure and TS-shared lets
 *   each surface render a coherent answer without round-tripping through
 *   the backend on every tick. The Python prompt-trigger worker does the
 *   server-side dispatch — it imports the equivalent rule from
 *   `services/api/app/...` (sibling sub-AC) but the wire-format defaults
 *   come from this module's `DEFAULT_TRIGGER_SETTINGS`.
 *
 * Style — same as snooze.ts / session.ts:
 *   * Pure: no I/O, no clocks captured at import time. Callers pass `now`
 *     (epoch ms) on every call.
 *   * Reducer + selector. Reducer returns a new object on every action;
 *     selectors are read-only.
 *   * No exception-throwing for ordinary inputs. `evaluateIdle` on a
 *     missing or ended session is well-defined.
 *
 * Domain mapping (Seed ontology):
 *   * `coding_session` activity timestamps      → IdleTriggerState
 *   * `exercise_trigger` no-action firing       → IdleEvaluation.shouldFire
 *   * Configurable trigger settings             → thresholdMs override
 */

import {
  DEFAULT_TRIGGER_SETTINGS,
  type SessionStatus,
} from "./session";

// ---------------------------------------------------------------------------
// State + actions
// ---------------------------------------------------------------------------

/**
 * Per-session idle tracker. Lives in memory next to the hook adapter or
 * the desktop tray; the wire form for the backend is the
 * `CodingSessionRecord.lastActivityAt` field — this struct is the
 * client-side convenience that adds firing bookkeeping.
 */
export interface IdleTriggerState {
  /** The `coding_session.sessionId` this tracker belongs to. */
  sessionId: string;
  /** Idle window before the no-action trigger fires, in ms. Configurable
   *  per-session; defaults to the Seed-mandated 10 minutes. Must be a
   *  positive integer. A zero or negative threshold would fire the
   *  trigger continuously, so we coerce it to 1 ms at the boundary. */
  thresholdMs: number;
  /** Epoch ms of the most recent activity. Updated by `activity` actions
   *  and by `init`. */
  lastActivityAt: number;
  /** Epoch ms the trigger most recently fired, or `undefined` if it has
   *  not fired since the last activity. We track this so the trigger does
   *  not re-fire on every tick while the user remains idle. */
  lastFiredAt?: number;
  /** Lifecycle flag: ended sessions never fire, regardless of timing. We
   *  store this rather than removing the tracker so a heartbeat that
   *  arrives after `/end` (network reorder) is rejected, not silently
   *  treated as activity on a fresh session. */
  ended: boolean;
}

export type IdleAction =
  /** Start tracking a new session. `now` becomes the initial
   *  `lastActivityAt`. Subsequent `init` calls for the same session id
   *  are a no-op so a CLI restart that re-emits a session-start does not
   *  reset a tracker that is already present. */
  | {
      type: "init";
      sessionId: string;
      now: number;
      thresholdMs?: number;
    }
  /** User did something — typing, a turn, a tool call, etc. Resets the
   *  idle clock and clears the "already fired" mark so the next idle
   *  window can fire again. Activity timestamps that go backward are
   *  ignored (clock skew between hook and backend is a real thing). */
  | { type: "activity"; now: number }
  /** Update the idle threshold without resetting the clock. Used when
   *  the user changes the per-session override in the desktop UI. */
  | { type: "configure"; thresholdMs: number }
  /** Mark the no-action trigger as having fired at `now`. Callers invoke
   *  this after dispatching the prompt so the next evaluation reports
   *  `shouldFire: false` until the user is active again. */
  | { type: "fire"; now: number }
  /** Session ended (CLI quit, `/end` posted). Future evaluations always
   *  return `shouldFire: false`. */
  | { type: "end" };

// ---------------------------------------------------------------------------
// Reducer
// ---------------------------------------------------------------------------

const MIN_THRESHOLD_MS = 1;

function clampThreshold(thresholdMs: number | undefined): number {
  if (thresholdMs === undefined) return DEFAULT_TRIGGER_SETTINGS.noActionIdleMs;
  if (!Number.isFinite(thresholdMs) || thresholdMs < MIN_THRESHOLD_MS) {
    return MIN_THRESHOLD_MS;
  }
  return Math.floor(thresholdMs);
}

/**
 * Apply an action to the previous state, returning a new state object.
 *
 * `init` is the only action that may run with `prev === undefined`. Other
 * actions on undefined state are a no-op rather than a throw — callers in
 * the hook layer often see activity events arrive slightly before the
 * session-start event in unit tests / replay.
 */
export function reduceIdle(
  prev: IdleTriggerState | undefined,
  action: IdleAction,
): IdleTriggerState | undefined {
  switch (action.type) {
    case "init": {
      // Re-init for the same session id is a no-op; for a different id we
      // start fresh.
      if (prev && prev.sessionId === action.sessionId) return prev;
      return {
        sessionId: action.sessionId,
        thresholdMs: clampThreshold(action.thresholdMs),
        lastActivityAt: action.now,
        lastFiredAt: undefined,
        ended: false,
      };
    }
    case "activity": {
      if (!prev || prev.ended) return prev;
      // Ignore out-of-order activity timestamps. The wall clock can move
      // backward (NTP correction) and the hook may post activity that
      // pre-dates a heartbeat we already saw.
      if (action.now <= prev.lastActivityAt) return prev;
      return {
        ...prev,
        lastActivityAt: action.now,
        // Activity ends an idle streak — we are eligible to fire again on
        // the next idle window.
        lastFiredAt: undefined,
      };
    }
    case "configure": {
      if (!prev) return prev;
      const next = clampThreshold(action.thresholdMs);
      if (next === prev.thresholdMs) return prev;
      return { ...prev, thresholdMs: next };
    }
    case "fire": {
      if (!prev || prev.ended) return prev;
      return { ...prev, lastFiredAt: action.now };
    }
    case "end": {
      if (!prev) return prev;
      if (prev.ended) return prev;
      return { ...prev, ended: true };
    }
  }
}

// ---------------------------------------------------------------------------
// Evaluator
// ---------------------------------------------------------------------------

export interface IdleEvaluation {
  /** Milliseconds since the most recent activity. Always >= 0. */
  idleMs: number;
  /** True iff the threshold has been crossed AND the trigger has not
   *  already fired since the last activity. False on ended sessions. */
  shouldFire: boolean;
  /** Milliseconds remaining until the next eligible fire. Zero when
   *  `shouldFire` is true (the user has already been idle long enough);
   *  the configured `thresholdMs` when activity was just observed. On an
   *  ended session this is `Infinity` to signal "never". */
  msUntilFire: number;
  /** Reason the trigger is *not* firing, when `shouldFire` is false.
   *  Useful for the desktop tooltip ("idle, but already prompted") and
   *  for log lines. */
  reason?: "ended" | "below_threshold" | "already_fired";
}

/**
 * Decide whether the no-action trigger should fire right now.
 *
 * Spec:
 *   * If the session has ended, never fire.
 *   * If `now - lastActivityAt < thresholdMs`, do not fire (still inside
 *     the active window).
 *   * If we already fired since the last activity, do not fire again
 *     (callers must observe a fresh activity event before another fire).
 *   * Otherwise, fire.
 *
 * The function is total — `now` going slightly backward of
 * `lastActivityAt` is clamped to `idleMs = 0` rather than producing a
 * negative number.
 */
export function evaluateIdle(
  state: IdleTriggerState | undefined,
  now: number,
): IdleEvaluation {
  if (!state) {
    return {
      idleMs: 0,
      shouldFire: false,
      msUntilFire: Infinity,
      reason: "ended",
    };
  }
  if (state.ended) {
    return {
      idleMs: Math.max(0, now - state.lastActivityAt),
      shouldFire: false,
      msUntilFire: Infinity,
      reason: "ended",
    };
  }

  const idleMs = Math.max(0, now - state.lastActivityAt);
  if (idleMs < state.thresholdMs) {
    return {
      idleMs,
      shouldFire: false,
      msUntilFire: state.thresholdMs - idleMs,
      reason: "below_threshold",
    };
  }
  // Threshold crossed. Did we already fire in this idle streak? A fire
  // mark older than the last activity has been cleared by the reducer, so
  // any non-undefined `lastFiredAt` here is the current streak.
  if (state.lastFiredAt !== undefined) {
    return {
      idleMs,
      shouldFire: false,
      msUntilFire: 0,
      reason: "already_fired",
    };
  }
  return { idleMs, shouldFire: true, msUntilFire: 0 };
}

// ---------------------------------------------------------------------------
// Helpers — mapping between this tracker and the wire `CodingSessionRecord`
// ---------------------------------------------------------------------------

/**
 * Build an initial `IdleTriggerState` from a `CodingSessionRecord`-shaped
 * object pulled from the API. `lastActivityAt` on the wire is an ISO 8601
 * UTC string; we parse to epoch ms here so the in-memory tracker can do
 * cheap arithmetic.
 *
 * Accepts both the canonical TS field names (`sessionId`, `lastActivityAt`,
 * `triggerSettings.noActionIdleMs`, `status`) and the snake_case Python
 * mirror (`session_id`, `last_activity_at`, ...) so the same builder
 * works whether the caller hand-rolls JSON or hits the API. Unknown
 * fields are ignored — the source of truth is `session.ts`.
 */
export function idleTriggerStateFromSessionRecord(
  record: Record<string, unknown>,
): IdleTriggerState | null {
  const sessionId =
    typeof record.sessionId === "string"
      ? record.sessionId
      : typeof record.session_id === "string"
        ? record.session_id
        : null;
  if (!sessionId) return null;

  const lastActivityRaw =
    typeof record.lastActivityAt === "string"
      ? record.lastActivityAt
      : typeof record.last_activity_at === "string"
        ? record.last_activity_at
        : null;
  if (!lastActivityRaw) return null;
  const lastActivityMs = Date.parse(lastActivityRaw);
  if (!Number.isFinite(lastActivityMs)) return null;

  const triggers =
    (record.triggerSettings as Record<string, unknown> | undefined) ??
    (record.trigger_settings as Record<string, unknown> | undefined) ??
    {};
  const thresholdRaw =
    typeof triggers.noActionIdleMs === "number"
      ? triggers.noActionIdleMs
      : typeof triggers.no_action_idle_ms === "number"
        ? triggers.no_action_idle_ms
        : undefined;

  const status = (record.status as SessionStatus | undefined) ?? "active";

  return {
    sessionId,
    thresholdMs: clampThreshold(thresholdRaw),
    lastActivityAt: lastActivityMs,
    lastFiredAt: undefined,
    ended: status === "ended",
  };
}

/**
 * Format an evaluation's remaining time for human display, e.g.
 * "9m 12s" or "47s". Returns `undefined` when the trigger is already
 * eligible (`shouldFire: true`) or the session is ended.
 */
export function formatTimeUntilFire(
  evaluation: IdleEvaluation,
): string | undefined {
  if (!Number.isFinite(evaluation.msUntilFire)) return undefined;
  if (evaluation.msUntilFire <= 0) return undefined;
  const totalSec = Math.ceil(evaluation.msUntilFire / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}
