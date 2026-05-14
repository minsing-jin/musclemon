/**
 * Tests for the idle/no-action detector. Same conventions as
 * `snooze.test.ts` and `session.test.ts`: vitest-flavored
 * `describe`/`it`/`expect`, no ambient time.
 */

import { describe, it, expect } from "vitest";

import {
  DEFAULT_TRIGGER_SETTINGS,
} from "./session";
import {
  evaluateIdle,
  formatTimeUntilFire,
  idleTriggerStateFromSessionRecord,
  reduceIdle,
  type IdleTriggerState,
} from "./idle-trigger";

const T0 = 1_700_000_000_000; // arbitrary fixed epoch ms
const SESS = "11111111-2222-4333-8444-555555555555";
const SESS2 = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

const init = (
  overrides: Partial<IdleTriggerState> = {},
): IdleTriggerState => ({
  sessionId: SESS,
  thresholdMs: DEFAULT_TRIGGER_SETTINGS.noActionIdleMs,
  lastActivityAt: T0,
  lastFiredAt: undefined,
  ended: false,
  ...overrides,
});

describe("reduceIdle — init", () => {
  it("seeds a tracker with the Seed default 10-minute threshold", () => {
    const next = reduceIdle(undefined, {
      type: "init",
      sessionId: SESS,
      now: T0,
    });
    expect(next).toEqual({
      sessionId: SESS,
      thresholdMs: 10 * 60 * 1000,
      lastActivityAt: T0,
      lastFiredAt: undefined,
      ended: false,
    });
  });

  it("honors a custom threshold passed at init", () => {
    const next = reduceIdle(undefined, {
      type: "init",
      sessionId: SESS,
      now: T0,
      thresholdMs: 30_000,
    });
    expect(next?.thresholdMs).toBe(30_000);
  });

  it("clamps a non-positive threshold to 1ms (continuous-fire guard)", () => {
    const next = reduceIdle(undefined, {
      type: "init",
      sessionId: SESS,
      now: T0,
      thresholdMs: 0,
    });
    expect(next?.thresholdMs).toBe(1);
  });

  it("re-init with the same session id is a no-op", () => {
    const a = init({ lastActivityAt: T0 });
    const b = reduceIdle(a, { type: "init", sessionId: SESS, now: T0 + 9999 });
    expect(b).toBe(a);
  });

  it("init with a different session id starts fresh", () => {
    const a = init();
    const b = reduceIdle(a, { type: "init", sessionId: SESS2, now: T0 + 100 });
    expect(b?.sessionId).toBe(SESS2);
    expect(b?.lastActivityAt).toBe(T0 + 100);
  });
});

describe("reduceIdle — activity", () => {
  it("advances lastActivityAt and clears the fire mark", () => {
    const a = init({ lastFiredAt: T0 + 1000 });
    const b = reduceIdle(a, { type: "activity", now: T0 + 5000 });
    expect(b?.lastActivityAt).toBe(T0 + 5000);
    expect(b?.lastFiredAt).toBeUndefined();
  });

  it("ignores backwards / equal timestamps (clock skew)", () => {
    const a = init({ lastActivityAt: T0 + 5000 });
    expect(reduceIdle(a, { type: "activity", now: T0 + 5000 })).toBe(a);
    expect(reduceIdle(a, { type: "activity", now: T0 + 1 })).toBe(a);
  });

  it("does nothing on undefined state", () => {
    expect(reduceIdle(undefined, { type: "activity", now: T0 })).toBeUndefined();
  });

  it("does nothing on an ended session", () => {
    const a = init({ ended: true });
    expect(reduceIdle(a, { type: "activity", now: T0 + 60_000 })).toBe(a);
  });
});

describe("reduceIdle — configure", () => {
  it("updates the threshold without resetting the clock", () => {
    const a = init({ lastActivityAt: T0 + 100 });
    const b = reduceIdle(a, { type: "configure", thresholdMs: 60_000 });
    expect(b?.thresholdMs).toBe(60_000);
    expect(b?.lastActivityAt).toBe(T0 + 100);
  });

  it("clamps a non-positive threshold to 1ms", () => {
    const a = init();
    const b = reduceIdle(a, { type: "configure", thresholdMs: -5 });
    expect(b?.thresholdMs).toBe(1);
  });

  it("returns the same object when threshold is unchanged", () => {
    const a = init({ thresholdMs: 1000 });
    const b = reduceIdle(a, { type: "configure", thresholdMs: 1000 });
    expect(b).toBe(a);
  });
});

describe("reduceIdle — fire / end", () => {
  it("marks lastFiredAt", () => {
    const a = init();
    const b = reduceIdle(a, { type: "fire", now: T0 + 60_000 });
    expect(b?.lastFiredAt).toBe(T0 + 60_000);
  });

  it("does not fire on ended sessions", () => {
    const a = init({ ended: true });
    expect(reduceIdle(a, { type: "fire", now: T0 + 60_000 })).toBe(a);
  });

  it("marks the session ended", () => {
    const a = init();
    const b = reduceIdle(a, { type: "end" });
    expect(b?.ended).toBe(true);
  });

  it("end on an already-ended session is idempotent", () => {
    const a = init({ ended: true });
    expect(reduceIdle(a, { type: "end" })).toBe(a);
  });
});

describe("evaluateIdle", () => {
  it("returns shouldFire=false on undefined state with reason=ended", () => {
    const e = evaluateIdle(undefined, T0);
    expect(e.shouldFire).toBe(false);
    expect(e.reason).toBe("ended");
    expect(e.msUntilFire).toBe(Infinity);
  });

  it("reports below_threshold while inside the active window", () => {
    const e = evaluateIdle(init({ thresholdMs: 60_000 }), T0 + 30_000);
    expect(e).toEqual({
      idleMs: 30_000,
      shouldFire: false,
      msUntilFire: 30_000,
      reason: "below_threshold",
    });
  });

  it("fires exactly when idle reaches the threshold", () => {
    const e = evaluateIdle(init({ thresholdMs: 60_000 }), T0 + 60_000);
    expect(e.shouldFire).toBe(true);
    expect(e.idleMs).toBe(60_000);
    expect(e.msUntilFire).toBe(0);
  });

  it("does not refire while still idle after a fire", () => {
    const after = init({
      thresholdMs: 60_000,
      lastFiredAt: T0 + 60_000,
    });
    const e = evaluateIdle(after, T0 + 120_000);
    expect(e.shouldFire).toBe(false);
    expect(e.reason).toBe("already_fired");
  });

  it("becomes eligible again after a fresh activity event", () => {
    let s: IdleTriggerState | undefined = init({
      thresholdMs: 60_000,
      lastFiredAt: T0 + 60_000,
    });
    s = reduceIdle(s, { type: "activity", now: T0 + 90_000 });
    // 60s after activity → at threshold → fires again.
    expect(evaluateIdle(s, T0 + 90_000 + 60_000).shouldFire).toBe(true);
  });

  it("never fires on ended sessions", () => {
    const e = evaluateIdle(init({ ended: true }), T0 + 24 * 60 * 60 * 1000);
    expect(e.shouldFire).toBe(false);
    expect(e.reason).toBe("ended");
    expect(e.msUntilFire).toBe(Infinity);
  });

  it("clamps idleMs to >=0 even if `now` runs slightly behind", () => {
    const e = evaluateIdle(init({ lastActivityAt: T0 + 1000 }), T0);
    expect(e.idleMs).toBe(0);
    expect(e.shouldFire).toBe(false);
  });

  it("respects the Seed-mandated 10-minute default end-to-end", () => {
    let s: IdleTriggerState | undefined = reduceIdle(undefined, {
      type: "init",
      sessionId: SESS,
      now: T0,
    });
    expect(evaluateIdle(s, T0 + 9 * 60 * 1000).shouldFire).toBe(false);
    expect(evaluateIdle(s, T0 + 10 * 60 * 1000).shouldFire).toBe(true);
  });
});

describe("idleTriggerStateFromSessionRecord", () => {
  it("builds from the canonical TS-shape record", () => {
    const record = {
      sessionId: SESS,
      lastActivityAt: "2026-05-06T12:00:00Z",
      triggerSettings: { noActionIdleMs: 45_000 },
      status: "active",
    };
    const s = idleTriggerStateFromSessionRecord(record);
    expect(s).not.toBeNull();
    expect(s?.sessionId).toBe(SESS);
    expect(s?.thresholdMs).toBe(45_000);
    expect(s?.ended).toBe(false);
    expect(s?.lastActivityAt).toBe(Date.parse("2026-05-06T12:00:00Z"));
  });

  it("accepts the snake_case Python mirror form", () => {
    const record = {
      session_id: SESS,
      last_activity_at: "2026-05-06T12:00:00Z",
      trigger_settings: { no_action_idle_ms: 1000 },
      status: "idle",
    };
    const s = idleTriggerStateFromSessionRecord(record);
    expect(s?.sessionId).toBe(SESS);
    expect(s?.thresholdMs).toBe(1000);
    expect(s?.ended).toBe(false);
  });

  it("marks ended sessions so evaluator never fires", () => {
    const s = idleTriggerStateFromSessionRecord({
      sessionId: SESS,
      lastActivityAt: "2026-05-06T12:00:00Z",
      status: "ended",
    });
    expect(s?.ended).toBe(true);
    expect(evaluateIdle(s!, Date.parse("2026-05-07T00:00:00Z")).shouldFire).toBe(false);
  });

  it("falls back to the Seed default when threshold is missing", () => {
    const s = idleTriggerStateFromSessionRecord({
      sessionId: SESS,
      lastActivityAt: "2026-05-06T12:00:00Z",
    });
    expect(s?.thresholdMs).toBe(DEFAULT_TRIGGER_SETTINGS.noActionIdleMs);
  });

  it("returns null on malformed input", () => {
    expect(idleTriggerStateFromSessionRecord({} as Record<string, unknown>)).toBeNull();
    expect(
      idleTriggerStateFromSessionRecord({ sessionId: SESS } as Record<string, unknown>),
    ).toBeNull();
    expect(
      idleTriggerStateFromSessionRecord({
        sessionId: SESS,
        lastActivityAt: "not-a-timestamp",
      }),
    ).toBeNull();
  });
});

describe("formatTimeUntilFire", () => {
  it("formats minutes and seconds", () => {
    expect(
      formatTimeUntilFire({
        idleMs: 0,
        shouldFire: false,
        msUntilFire: (4 * 60 + 12) * 1000,
        reason: "below_threshold",
      }),
    ).toBe("4m 12s");
  });

  it("formats seconds only when under a minute", () => {
    expect(
      formatTimeUntilFire({
        idleMs: 0,
        shouldFire: false,
        msUntilFire: 12_000,
        reason: "below_threshold",
      }),
    ).toBe("12s");
  });

  it("returns undefined when already eligible to fire", () => {
    expect(
      formatTimeUntilFire({ idleMs: 99_999, shouldFire: true, msUntilFire: 0 }),
    ).toBeUndefined();
  });

  it("returns undefined for an ended session", () => {
    expect(
      formatTimeUntilFire({
        idleMs: 0,
        shouldFire: false,
        msUntilFire: Infinity,
        reason: "ended",
      }),
    ).toBeUndefined();
  });
});
