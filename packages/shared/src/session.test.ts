/**
 * Tests for the session/turn schema. Same conventions as snooze.test.ts:
 * vitest-flavored `describe` / `it` / `expect`, no time-of-day captured at
 * import.
 */

import { describe, it, expect } from "vitest";

import {
  DEFAULT_TRIGGER_SETTINGS,
  SESSION_PLATFORMS,
  SESSION_SOURCES,
  SESSION_STATUSES,
  compareIsoUtc,
  formatIsoUtc,
  isIsoUtcTimestamp,
  isUuidV4,
  validateCodingSessionRecord,
  validateTurnRecord,
  withDefaultTriggerSettings,
  type CodingSessionRecord,
  type TurnRecord,
} from "./session";

const SESS_ID = "11111111-2222-4333-8444-555555555555";
const SESS_ID_2 = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const TURN_ID = "12345678-90ab-4cde-8f01-234567890abc";

const validSession = (): CodingSessionRecord => ({
  sessionId: SESS_ID,
  userId: "user-1",
  source: "claude_code",
  clientVersion: "0.1.0",
  platform: "macos",
  startedAt: "2026-05-06T12:00:00Z",
  endedAt: null,
  lastActivityAt: "2026-05-06T12:00:30Z",
  status: "active",
  turnCount: 0,
  cumulativeActiveMs: 0,
  triggerSettings: { ...DEFAULT_TRIGGER_SETTINGS },
  workspaceLabel: "musclemon",
});

const validTurn = (): TurnRecord => ({
  turnId: TURN_ID,
  sessionId: SESS_ID,
  turnIndex: 0,
  startedAt: "2026-05-06T12:00:00Z",
  endedAt: "2026-05-06T12:00:05Z",
  durationMs: 5000,
  toolCallCount: 0,
  model: "claude-sonnet-4-5",
});

describe("constants and defaults", () => {
  it("encodes Seed-mandated trigger defaults exactly", () => {
    expect(DEFAULT_TRIGGER_SETTINGS).toEqual({
      noActionIdleMs: 10 * 60 * 1000,
      cumulativeSessionMs: 50 * 60 * 1000,
      turnCountThreshold: null,
      manualSlashCommandEnabled: true,
    });
  });

  it("freezes the defaults so callers can't mutate them globally", () => {
    expect(Object.isFrozen(DEFAULT_TRIGGER_SETTINGS)).toBe(true);
  });

  it("enumerates the supported sources, platforms, statuses", () => {
    expect([...SESSION_SOURCES]).toEqual(["claude_code", "codex_cli"]);
    expect([...SESSION_PLATFORMS]).toEqual(["macos", "windows", "linux"]);
    expect([...SESSION_STATUSES]).toEqual(["active", "idle", "ended"]);
  });
});

describe("isUuidV4", () => {
  it("accepts a canonical lowercase v4", () => {
    expect(isUuidV4(SESS_ID)).toBe(true);
  });

  it("rejects uppercase, v1, missing variant, non-strings", () => {
    expect(isUuidV4(SESS_ID.toUpperCase())).toBe(false);
    expect(isUuidV4("11111111-2222-1333-8444-555555555555")).toBe(false); // v1
    expect(isUuidV4("11111111-2222-4333-c444-555555555555")).toBe(false); // bad variant
    expect(isUuidV4("not-a-uuid")).toBe(false);
    expect(isUuidV4(undefined)).toBe(false);
    expect(isUuidV4(null)).toBe(false);
  });
});

describe("isIsoUtcTimestamp", () => {
  it("accepts the Z-suffixed canonical form", () => {
    expect(isIsoUtcTimestamp("2026-05-06T12:00:00Z")).toBe(true);
    expect(isIsoUtcTimestamp("2026-05-06T12:00:00.123Z")).toBe(true);
  });

  it("rejects +00:00 form (we normalize to Z on the wire)", () => {
    expect(isIsoUtcTimestamp("2026-05-06T12:00:00+00:00")).toBe(false);
  });

  it("rejects naive timestamps and invalid calendar dates", () => {
    expect(isIsoUtcTimestamp("2026-05-06T12:00:00")).toBe(false);
    expect(isIsoUtcTimestamp("2025-02-30T12:00:00Z")).toBe(false);
  });
});

describe("compareIsoUtc", () => {
  it("orders ISO UTC strings by lexicographic string compare", () => {
    expect(compareIsoUtc("2026-05-06T12:00:00Z", "2026-05-06T12:00:01Z")).toBe(-1);
    expect(compareIsoUtc("2026-05-06T12:00:01Z", "2026-05-06T12:00:00Z")).toBe(1);
    expect(compareIsoUtc("2026-05-06T12:00:00Z", "2026-05-06T12:00:00Z")).toBe(0);
  });
});

describe("formatIsoUtc", () => {
  it("emits the Z-suffixed form Date.toISOString produces", () => {
    const s = formatIsoUtc(1_700_000_000_000);
    expect(s.endsWith("Z")).toBe(true);
    expect(isIsoUtcTimestamp(s)).toBe(true);
  });
});

describe("withDefaultTriggerSettings", () => {
  it("returns the defaults when no overrides are given", () => {
    expect(withDefaultTriggerSettings()).toEqual(DEFAULT_TRIGGER_SETTINGS);
  });

  it("layers overrides over the defaults", () => {
    const merged = withDefaultTriggerSettings({ turnCountThreshold: 25 });
    expect(merged.turnCountThreshold).toBe(25);
    expect(merged.noActionIdleMs).toBe(DEFAULT_TRIGGER_SETTINGS.noActionIdleMs);
  });

  it("treats explicit null as 'disable turn-count'", () => {
    const merged = withDefaultTriggerSettings({ turnCountThreshold: null });
    expect(merged.turnCountThreshold).toBeNull();
  });

  it("does not mutate the frozen defaults", () => {
    const merged = withDefaultTriggerSettings({ noActionIdleMs: 1 });
    expect(merged.noActionIdleMs).toBe(1);
    expect(DEFAULT_TRIGGER_SETTINGS.noActionIdleMs).toBe(10 * 60 * 1000);
  });
});

describe("validateCodingSessionRecord — happy path", () => {
  it("accepts a fully populated active session", () => {
    const r = validateCodingSessionRecord(validSession());
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.sessionId).toBe(SESS_ID);
      expect(r.value.triggerSettings.noActionIdleMs).toBe(10 * 60 * 1000);
    }
  });

  it("accepts an ended session with a populated endedAt", () => {
    const s = { ...validSession(), status: "ended" as const, endedAt: "2026-05-06T13:00:00Z" };
    const r = validateCodingSessionRecord(s);
    expect(r.ok).toBe(true);
  });

  it("accepts a workspaceLabel of null", () => {
    const r = validateCodingSessionRecord({ ...validSession(), workspaceLabel: null });
    expect(r.ok).toBe(true);
  });
});

describe("validateCodingSessionRecord — failures", () => {
  it("rejects a non-uuid sessionId", () => {
    const r = validateCodingSessionRecord({ ...validSession(), sessionId: "abc" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.find((i) => i.path === "sessionId")).toBeDefined();
  });

  it("rejects an unknown source", () => {
    const r = validateCodingSessionRecord({ ...validSession(), source: "bash" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.find((i) => i.path === "source")).toBeDefined();
  });

  it("rejects status='ended' without endedAt", () => {
    const r = validateCodingSessionRecord({ ...validSession(), status: "ended" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.find((i) => i.path === "endedAt")).toBeDefined();
  });

  it("rejects endedAt set when status is not 'ended'", () => {
    const r = validateCodingSessionRecord({
      ...validSession(),
      status: "active",
      endedAt: "2026-05-06T13:00:00Z",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.find((i) => i.path === "status")).toBeDefined();
  });

  it("rejects endedAt before startedAt", () => {
    const r = validateCodingSessionRecord({
      ...validSession(),
      status: "ended",
      startedAt: "2026-05-06T13:00:00Z",
      endedAt: "2026-05-06T12:00:00Z",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.find((i) => i.path === "endedAt")).toBeDefined();
  });

  it("rejects a negative turnCount", () => {
    const r = validateCodingSessionRecord({ ...validSession(), turnCount: -1 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.find((i) => i.path === "turnCount")).toBeDefined();
  });

  it("rejects non-integer cumulativeActiveMs", () => {
    const r = validateCodingSessionRecord({ ...validSession(), cumulativeActiveMs: 1.5 });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.issues.find((i) => i.path === "cumulativeActiveMs")).toBeDefined();
    }
  });

  it("reports trigger sub-field failures with a dotted path", () => {
    const bad = {
      ...validSession(),
      triggerSettings: {
        ...DEFAULT_TRIGGER_SETTINGS,
        noActionIdleMs: -1,
      },
    };
    const r = validateCodingSessionRecord(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(
        r.issues.find((i) => i.path === "triggerSettings.noActionIdleMs"),
      ).toBeDefined();
    }
  });

  it("rejects turnCountThreshold of zero (use null to disable)", () => {
    const bad = {
      ...validSession(),
      triggerSettings: {
        ...DEFAULT_TRIGGER_SETTINGS,
        turnCountThreshold: 0,
      },
    };
    const r = validateCodingSessionRecord(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(
        r.issues.find((i) => i.path === "triggerSettings.turnCountThreshold"),
      ).toBeDefined();
    }
  });

  it("collects multiple issues in a single response", () => {
    const r = validateCodingSessionRecord({
      sessionId: "bad",
      userId: "",
      source: "shell",
      clientVersion: "",
      platform: "bsd",
      startedAt: "yesterday",
      endedAt: 0,
      lastActivityAt: "",
      status: "running",
      turnCount: -1,
      cumulativeActiveMs: -1,
      triggerSettings: null,
      workspaceLabel: 5,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.length).toBeGreaterThanOrEqual(8);
  });
});

describe("validateTurnRecord", () => {
  it("accepts a fully populated finished turn", () => {
    const r = validateTurnRecord(validTurn());
    expect(r.ok).toBe(true);
  });

  it("accepts an open turn (endedAt and durationMs both null)", () => {
    const r = validateTurnRecord({
      ...validTurn(),
      endedAt: null,
      durationMs: null,
    });
    expect(r.ok).toBe(true);
  });

  it("rejects a durationMs that disagrees with the timestamps", () => {
    const r = validateTurnRecord({ ...validTurn(), durationMs: 9999 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.find((i) => i.path === "durationMs")).toBeDefined();
  });

  it("rejects durationMs being set while endedAt is null", () => {
    const r = validateTurnRecord({
      ...validTurn(),
      endedAt: null,
      durationMs: 1000,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.find((i) => i.path === "durationMs")).toBeDefined();
  });

  it("requires sessionId to be a uuid v4 (not e.g. an int id)", () => {
    const r = validateTurnRecord({ ...validTurn(), sessionId: "1" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.find((i) => i.path === "sessionId")).toBeDefined();
  });

  it("accepts SESS_ID_2 as a valid sibling-session reference", () => {
    const r = validateTurnRecord({ ...validTurn(), sessionId: SESS_ID_2 });
    expect(r.ok).toBe(true);
  });
});
