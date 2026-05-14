/**
 * Tests for the snooze state machine. Runs under any test runner that
 * understands `describe`/`it` (vitest, jest, bun:test). No runner-specific
 * imports so the file stays compatible with whichever the desktop/web/mobile
 * apps settle on.
 */

import { describe, it, expect } from "vitest";

import {
  DEFAULT_SNOOZE_MS,
  formatRemainingSnooze,
  pruneExpired,
  reduceSnooze,
  shouldAllowPrompt,
  snoozePrompt,
  type SnoozeState,
} from "./snooze";

const T0 = 1_700_000_000_000; // arbitrary fixed epoch ms

describe("reduceSnooze", () => {
  it("snoozes for the default 5 minutes when no duration is given", () => {
    const next = reduceSnooze({}, { type: "snooze", now: T0 });
    expect(next.snoozedUntil).toBe(T0 + DEFAULT_SNOOZE_MS);
    expect(DEFAULT_SNOOZE_MS).toBe(5 * 60 * 1000);
  });

  it("snoozes for a custom duration when provided", () => {
    const next = reduceSnooze({}, { type: "snooze", now: T0, durationMs: 30_000 });
    expect(next.snoozedUntil).toBe(T0 + 30_000);
  });

  it("clears snooze when given a non-positive duration", () => {
    const prev: SnoozeState = { snoozedUntil: T0 + 1000 };
    expect(reduceSnooze(prev, { type: "snooze", now: T0, durationMs: 0 }).snoozedUntil).toBeUndefined();
  });

  it("disables for a specific session id", () => {
    const next = reduceSnooze({}, { type: "disableForSession", sessionId: "sess-abc" });
    expect(next.disabledForSessionId).toBe("sess-abc");
  });

  it("preserves the other field when only one action runs", () => {
    const s1 = reduceSnooze({}, { type: "snooze", now: T0 });
    const s2 = reduceSnooze(s1, { type: "disableForSession", sessionId: "sess-1" });
    expect(s2.snoozedUntil).toBe(T0 + DEFAULT_SNOOZE_MS);
    expect(s2.disabledForSessionId).toBe("sess-1");
  });

  it("clears all state on clear", () => {
    const prev: SnoozeState = { snoozedUntil: T0 + 1000, disabledForSessionId: "sess-1" };
    expect(reduceSnooze(prev, { type: "clear" })).toEqual({});
  });
});

describe("shouldAllowPrompt", () => {
  it("allows prompts when state is empty", () => {
    expect(shouldAllowPrompt({ state: {}, now: T0 })).toEqual({ allowed: true });
  });

  it("blocks while snooze is active", () => {
    const state: SnoozeState = { snoozedUntil: T0 + 60_000 };
    expect(shouldAllowPrompt({ state, now: T0 })).toEqual({
      allowed: false,
      reason: "snoozed",
      snoozedUntil: T0 + 60_000,
    });
  });

  it("allows prompts again after the snooze window elapses", () => {
    const state: SnoozeState = { snoozedUntil: T0 };
    expect(shouldAllowPrompt({ state, now: T0 + 1 })).toEqual({ allowed: true });
  });

  it("blocks when prompts are disabled for the active session", () => {
    const state: SnoozeState = { disabledForSessionId: "sess-1" };
    expect(shouldAllowPrompt({ state, activeSessionId: "sess-1", now: T0 })).toEqual({
      allowed: false,
      reason: "session_disabled",
      sessionId: "sess-1",
    });
  });

  it("ignores session-disable from a previous, no-longer-active session", () => {
    const state: SnoozeState = { disabledForSessionId: "sess-old" };
    expect(shouldAllowPrompt({ state, activeSessionId: "sess-new", now: T0 })).toEqual({ allowed: true });
  });

  it("ignores session-disable when no session is active (e.g. CLI not running)", () => {
    const state: SnoozeState = { disabledForSessionId: "sess-1" };
    expect(shouldAllowPrompt({ state, now: T0 })).toEqual({ allowed: true });
  });

  it("reports snoozed reason when both snooze and session-disable are set", () => {
    const state: SnoozeState = { snoozedUntil: T0 + 1000, disabledForSessionId: "sess-1" };
    const result = shouldAllowPrompt({ state, activeSessionId: "sess-1", now: T0 });
    expect(result.allowed).toBe(false);
    if (!result.allowed) expect(result.reason).toBe("snoozed");
  });
});

describe("pruneExpired", () => {
  it("removes an expired snooze", () => {
    const state: SnoozeState = { snoozedUntil: T0 - 1 };
    expect(pruneExpired(state, T0)).toEqual({});
  });

  it("keeps an active snooze", () => {
    const state: SnoozeState = { snoozedUntil: T0 + 1 };
    expect(pruneExpired(state, T0)).toEqual({ snoozedUntil: T0 + 1 });
  });

  it("removes a session-disable entry whose session is no longer active", () => {
    const state: SnoozeState = { disabledForSessionId: "sess-old" };
    expect(pruneExpired(state, T0, "sess-new")).toEqual({});
  });

  it("keeps the session-disable entry when no active session is given (unknown — preserve it)", () => {
    const state: SnoozeState = { disabledForSessionId: "sess-1" };
    expect(pruneExpired(state, T0, undefined)).toEqual({ disabledForSessionId: "sess-1" });
  });
});

describe("snoozePrompt", () => {
  it("sets snoozedUntil to now + DEFAULT_SNOOZE_MS when no duration is given", () => {
    const next = snoozePrompt({}, DEFAULT_SNOOZE_MS, T0);
    expect(next.snoozedUntil).toBe(T0 + DEFAULT_SNOOZE_MS);
  });

  it("sets snoozedUntil to now + custom durationMs", () => {
    const next = snoozePrompt({}, 30_000, T0);
    expect(next.snoozedUntil).toBe(T0 + 30_000);
  });

  it("clears an existing snooze when durationMs is 0", () => {
    const prev: SnoozeState = { snoozedUntil: T0 + 60_000 };
    const next = snoozePrompt(prev, 0, T0);
    expect(next.snoozedUntil).toBeUndefined();
  });

  it("preserves disabledForSessionId while snoozing", () => {
    const prev: SnoozeState = { disabledForSessionId: "sess-1" };
    const next = snoozePrompt(prev, DEFAULT_SNOOZE_MS, T0);
    expect(next.snoozedUntil).toBe(T0 + DEFAULT_SNOOZE_MS);
    expect(next.disabledForSessionId).toBe("sess-1");
  });

  it("causes shouldAllowPrompt to block until the snooze elapses", () => {
    const state = snoozePrompt({}, 60_000, T0);
    // Inside the snooze window: blocked.
    expect(shouldAllowPrompt({ state, now: T0 + 30_000 }).allowed).toBe(false);
    // Exactly at expiry: allowed (boundary is exclusive).
    expect(shouldAllowPrompt({ state, now: T0 + 60_000 }).allowed).toBe(true);
  });

  it("returns the snoozedUntil timestamp in the blocked decision", () => {
    const state = snoozePrompt({}, 120_000, T0);
    const decision = shouldAllowPrompt({ state, now: T0 });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.reason).toBe("snoozed");
      expect(decision.snoozedUntil).toBe(T0 + 120_000);
    }
  });

  it("uses Date.now() implicitly so production callers need no clock argument", () => {
    const before = Date.now();
    const next = snoozePrompt({});
    const after = Date.now();
    // snoozedUntil should be within [before + DEFAULT, after + DEFAULT].
    expect(next.snoozedUntil).toBeGreaterThanOrEqual(before + DEFAULT_SNOOZE_MS);
    expect(next.snoozedUntil).toBeLessThanOrEqual(after + DEFAULT_SNOOZE_MS);
  });
});

describe("formatRemainingSnooze", () => {
  it("returns undefined when there is no snooze", () => {
    expect(formatRemainingSnooze({}, T0)).toBeUndefined();
  });

  it("formats minutes and seconds", () => {
    const state: SnoozeState = { snoozedUntil: T0 + (4 * 60 + 12) * 1000 };
    expect(formatRemainingSnooze(state, T0)).toBe("4m 12s");
  });

  it("formats seconds only when under a minute", () => {
    const state: SnoozeState = { snoozedUntil: T0 + 12_000 };
    expect(formatRemainingSnooze(state, T0)).toBe("12s");
  });
});
