/**
 * Tests for the TriggerPolicy schema, Zod validator, and helpers.
 *
 * Conventions: vitest, pure — no I/O, no ambient time.
 */

import { describe, it, expect } from "vitest";
import { ZodError } from "zod";

import {
  TRIGGER_POLICY_SCHEMA_VERSION,
  TriggerPolicySchema,
  DEFAULT_TRIGGER_POLICY,
  isTriggerEnabled,
  mergeTriggerPolicy,
  type TriggerPolicy,
} from "./trigger-policy";

// ---------------------------------------------------------------------------
// Schema version
// ---------------------------------------------------------------------------

describe("TRIGGER_POLICY_SCHEMA_VERSION", () => {
  it("is the string literal '1'", () => {
    expect(TRIGGER_POLICY_SCHEMA_VERSION).toBe("1");
  });
});

// ---------------------------------------------------------------------------
// DEFAULT_TRIGGER_POLICY — Seed compliance
// ---------------------------------------------------------------------------

describe("DEFAULT_TRIGGER_POLICY", () => {
  it("has schema version matching the constant", () => {
    expect(DEFAULT_TRIGGER_POLICY.schemaVersion).toBe(TRIGGER_POLICY_SCHEMA_VERSION);
  });

  it("enables no_action trigger at 10 minutes", () => {
    expect(DEFAULT_TRIGGER_POLICY.enabledTriggers).toContain("no_action");
    expect(DEFAULT_TRIGGER_POLICY.noActionIdleMs).toBe(10 * 60 * 1000);
  });

  it("enables cumulative_time trigger at 50 minutes", () => {
    expect(DEFAULT_TRIGGER_POLICY.enabledTriggers).toContain("cumulative_time");
    expect(DEFAULT_TRIGGER_POLICY.cumulativeSessionMs).toBe(50 * 60 * 1000);
  });

  it("enables manual slash command trigger", () => {
    expect(DEFAULT_TRIGGER_POLICY.enabledTriggers).toContain("manual");
  });

  it("disables turn_count by default (not in enabledTriggers)", () => {
    expect(DEFAULT_TRIGGER_POLICY.enabledTriggers).not.toContain("turn_count");
  });

  it("sets turnCountThreshold to null (disabled per Seed)", () => {
    expect(DEFAULT_TRIGGER_POLICY.turnCountThreshold).toBeNull();
  });

  it("sets snoozeDurationMs to a positive value", () => {
    expect(DEFAULT_TRIGGER_POLICY.snoozeDurationMs).toBeGreaterThan(0);
  });

  it("does not disable prompts for session by default", () => {
    expect(DEFAULT_TRIGGER_POLICY.promptsDisabledForSession).toBe(false);
  });

  it("passes Zod validation", () => {
    expect(() => TriggerPolicySchema.parse(DEFAULT_TRIGGER_POLICY)).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// TriggerPolicySchema — valid cases
// ---------------------------------------------------------------------------

describe("TriggerPolicySchema — valid inputs", () => {
  const valid: TriggerPolicy = {
    schemaVersion: "1",
    enabledTriggers: ["no_action", "manual"],
    noActionIdleMs: 5 * 60 * 1000,
    cumulativeSessionMs: 30 * 60 * 1000,
    turnCountThreshold: null,
    snoozeDurationMs: 5 * 60 * 1000,
    promptsDisabledForSession: false,
  };

  it("parses a fully specified valid policy", () => {
    const result = TriggerPolicySchema.safeParse(valid);
    expect(result.success).toBe(true);
  });

  it("accepts turnCountThreshold as a positive integer when turn_count is enabled", () => {
    const withTurnCount: TriggerPolicy = {
      ...valid,
      enabledTriggers: ["no_action", "turn_count", "manual"],
      turnCountThreshold: 20,
    };
    const result = TriggerPolicySchema.safeParse(withTurnCount);
    expect(result.success).toBe(true);
  });

  it("accepts promptsDisabledForSession: true", () => {
    const disabled: TriggerPolicy = { ...valid, promptsDisabledForSession: true };
    const result = TriggerPolicySchema.safeParse(disabled);
    expect(result.success).toBe(true);
  });

  it("accepts an empty enabledTriggers array (all triggers off)", () => {
    const allOff: TriggerPolicy = { ...valid, enabledTriggers: [] };
    const result = TriggerPolicySchema.safeParse(allOff);
    expect(result.success).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// TriggerPolicySchema — invalid cases
// ---------------------------------------------------------------------------

describe("TriggerPolicySchema — invalid inputs", () => {
  it("rejects unknown schemaVersion", () => {
    const bad = { ...DEFAULT_TRIGGER_POLICY, schemaVersion: "99" };
    const result = TriggerPolicySchema.safeParse(bad);
    expect(result.success).toBe(false);
  });

  it("rejects non-positive noActionIdleMs", () => {
    const bad = { ...DEFAULT_TRIGGER_POLICY, noActionIdleMs: 0 };
    expect(TriggerPolicySchema.safeParse(bad).success).toBe(false);

    const neg = { ...DEFAULT_TRIGGER_POLICY, noActionIdleMs: -1 };
    expect(TriggerPolicySchema.safeParse(neg).success).toBe(false);
  });

  it("rejects non-positive cumulativeSessionMs", () => {
    const bad = { ...DEFAULT_TRIGGER_POLICY, cumulativeSessionMs: 0 };
    expect(TriggerPolicySchema.safeParse(bad).success).toBe(false);
  });

  it("rejects turnCountThreshold of 0 (must be >= 1 or null)", () => {
    const bad = { ...DEFAULT_TRIGGER_POLICY, turnCountThreshold: 0 };
    expect(TriggerPolicySchema.safeParse(bad).success).toBe(false);
  });

  it("rejects non-positive snoozeDurationMs", () => {
    const bad = { ...DEFAULT_TRIGGER_POLICY, snoozeDurationMs: 0 };
    expect(TriggerPolicySchema.safeParse(bad).success).toBe(false);
  });

  it("rejects an unknown trigger type in enabledTriggers", () => {
    const bad = {
      ...DEFAULT_TRIGGER_POLICY,
      enabledTriggers: ["no_action", "unknown_trigger"],
    };
    expect(TriggerPolicySchema.safeParse(bad).success).toBe(false);
  });

  it("rejects missing required fields", () => {
    const { enabledTriggers: _omit, ...incomplete } = DEFAULT_TRIGGER_POLICY;
    expect(TriggerPolicySchema.safeParse(incomplete).success).toBe(false);
  });

  it("throws ZodError on .parse() with invalid input", () => {
    expect(() => TriggerPolicySchema.parse({ schemaVersion: "bad" })).toThrow(
      ZodError,
    );
  });
});

// ---------------------------------------------------------------------------
// isTriggerEnabled
// ---------------------------------------------------------------------------

describe("isTriggerEnabled", () => {
  it("returns true for triggers in enabledTriggers", () => {
    expect(isTriggerEnabled(DEFAULT_TRIGGER_POLICY, "no_action")).toBe(true);
    expect(isTriggerEnabled(DEFAULT_TRIGGER_POLICY, "cumulative_time")).toBe(true);
    expect(isTriggerEnabled(DEFAULT_TRIGGER_POLICY, "manual")).toBe(true);
  });

  it("returns false for turn_count which is disabled by default", () => {
    expect(isTriggerEnabled(DEFAULT_TRIGGER_POLICY, "turn_count")).toBe(false);
  });

  it("returns false when enabledTriggers is empty", () => {
    const allOff: TriggerPolicy = { ...DEFAULT_TRIGGER_POLICY, enabledTriggers: [] };
    expect(isTriggerEnabled(allOff, "no_action")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// mergeTriggerPolicy
// ---------------------------------------------------------------------------

describe("mergeTriggerPolicy", () => {
  it("returns defaults when called with empty overrides", () => {
    const result = mergeTriggerPolicy({});
    expect(result).toEqual(DEFAULT_TRIGGER_POLICY);
  });

  it("applies partial override while keeping other defaults", () => {
    const result = mergeTriggerPolicy({ noActionIdleMs: 5 * 60 * 1000 });
    expect(result.noActionIdleMs).toBe(5 * 60 * 1000);
    expect(result.cumulativeSessionMs).toBe(DEFAULT_TRIGGER_POLICY.cumulativeSessionMs);
    expect(result.schemaVersion).toBe(TRIGGER_POLICY_SCHEMA_VERSION);
  });

  it("can enable turn_count via override", () => {
    const result = mergeTriggerPolicy({
      enabledTriggers: ["no_action", "cumulative_time", "turn_count", "manual"],
      turnCountThreshold: 15,
    });
    expect(isTriggerEnabled(result, "turn_count")).toBe(true);
    expect(result.turnCountThreshold).toBe(15);
  });

  it("throws ZodError on invalid override values", () => {
    expect(() =>
      mergeTriggerPolicy({ noActionIdleMs: -100 }),
    ).toThrow(ZodError);
  });

  it("always pins schemaVersion to the current constant", () => {
    const result = mergeTriggerPolicy({ promptsDisabledForSession: true });
    expect(result.schemaVersion).toBe(TRIGGER_POLICY_SCHEMA_VERSION);
  });
});
