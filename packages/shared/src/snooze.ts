/**
 * Snooze state machine for exercise prompts.
 *
 * Two ways a prompt can be suppressed:
 *   1. Snooze: silence prompts for a fixed duration (default 5 minutes).
 *   2. Disable for current session: silence prompts until the active CLI
 *      coding_session ends (sessionId rotates on next CLI launch).
 *
 * Both states are persisted on the backend so all clients (desktop, mobile,
 * web, CLI hooks) see a coherent view — see ../README-snooze.md.
 *
 * This module is intentionally pure: no I/O, no clocks captured at import
 * time. Callers pass `now` explicitly so it is trivially testable and safe
 * to share between Node, Bun, and the browser.
 */

/** Default snooze window in milliseconds (5 minutes per Seed AC 3). */
export const DEFAULT_SNOOZE_MS = 5 * 60 * 1000;

export interface SnoozeState {
  /** Epoch ms when the current snooze expires; undefined if no snooze. */
  snoozedUntil?: number;
  /** Session id for which prompts are disabled; undefined if not disabled. */
  disabledForSessionId?: string;
}

export type SnoozeAction =
  | { type: "snooze"; now: number; durationMs?: number }
  | { type: "disableForSession"; sessionId: string }
  | { type: "clear" };

/** Apply an action to the previous state, returning a new state object. */
export function reduceSnooze(prev: SnoozeState, action: SnoozeAction): SnoozeState {
  switch (action.type) {
    case "snooze": {
      const duration = action.durationMs ?? DEFAULT_SNOOZE_MS;
      if (duration <= 0) return { ...prev, snoozedUntil: undefined };
      return { ...prev, snoozedUntil: action.now + duration };
    }
    case "disableForSession":
      return { ...prev, disabledForSessionId: action.sessionId };
    case "clear":
      return {};
  }
}

export interface PromptDecisionInput {
  state: SnoozeState;
  /** Active CLI coding_session id, or undefined if none. */
  activeSessionId?: string;
  /** Current epoch ms. */
  now: number;
}

export type PromptDecision =
  | { allowed: true }
  | { allowed: false; reason: "snoozed"; snoozedUntil: number }
  | { allowed: false; reason: "session_disabled"; sessionId: string };

/**
 * Decide whether a new exercise prompt may fire right now.
 *
 * Snooze takes precedence over session-disable in the reason returned, but
 * either alone is sufficient to suppress. An expired snoozedUntil is
 * treated as no snooze (callers should also clean it up via
 * `pruneExpired` to keep state tidy, but decisions stay correct without it).
 */
export function shouldAllowPrompt(input: PromptDecisionInput): PromptDecision {
  const { state, activeSessionId, now } = input;

  if (state.snoozedUntil !== undefined && state.snoozedUntil > now) {
    return { allowed: false, reason: "snoozed", snoozedUntil: state.snoozedUntil };
  }

  if (
    state.disabledForSessionId !== undefined &&
    activeSessionId !== undefined &&
    state.disabledForSessionId === activeSessionId
  ) {
    return { allowed: false, reason: "session_disabled", sessionId: activeSessionId };
  }

  return { allowed: true };
}

/**
 * Drop fields that are no longer relevant (expired snooze, session-disable
 * for a session that is no longer active). Idempotent.
 */
export function pruneExpired(state: SnoozeState, now: number, activeSessionId?: string): SnoozeState {
  const next: SnoozeState = { ...state };
  if (next.snoozedUntil !== undefined && next.snoozedUntil <= now) {
    delete next.snoozedUntil;
  }
  if (
    next.disabledForSessionId !== undefined &&
    activeSessionId !== undefined &&
    next.disabledForSessionId !== activeSessionId
  ) {
    delete next.disabledForSessionId;
  }
  return next;
}

// ---------------------------------------------------------------------------
// Sub-AC 3a entry-point: snoozePrompt
// ---------------------------------------------------------------------------

/**
 * Snooze exercise prompts for `durationMs` milliseconds, returning the
 * updated state with `snoozedUntil` set to `now + durationMs`.
 *
 * Any subsequent call to `shouldAllowPrompt` will return
 * `{ allowed: false, reason: "snoozed", snoozedUntil }` until the clock
 * passes that timestamp. After expiry the next `shouldAllowPrompt` call
 * silently allows again — callers may also call `pruneExpired` to keep
 * state tidy, but correctness does not require it.
 *
 * @param state     Current snooze state (pass `{}` for a fresh state).
 * @param durationMs Snooze window in ms. Defaults to `DEFAULT_SNOOZE_MS`
 *   (5 minutes). A non-positive value clears any existing snooze.
 * @param now       Current epoch ms. Defaults to `Date.now()` in
 *   production; pass an explicit value in tests for determinism.
 *
 * @example
 *   // User clicks "Snooze 5 min" in the desktop tray:
 *   state = snoozePrompt(state);
 *
 *   // Later, before dispatching a prompt:
 *   const decision = shouldAllowPrompt({ state, activeSessionId, now: Date.now() });
 *   if (!decision.allowed) return; // still snoozed
 */
export function snoozePrompt(
  state: SnoozeState,
  durationMs: number = DEFAULT_SNOOZE_MS,
  now: number = Date.now(),
): SnoozeState {
  return reduceSnooze(state, { type: "snooze", now, durationMs });
}

/** Human-readable remaining snooze time, e.g. "4m 12s" or "snoozed". */
export function formatRemainingSnooze(state: SnoozeState, now: number): string | undefined {
  if (state.snoozedUntil === undefined || state.snoozedUntil <= now) return undefined;
  const remainingMs = state.snoozedUntil - now;
  const totalSec = Math.ceil(remainingMs / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}
