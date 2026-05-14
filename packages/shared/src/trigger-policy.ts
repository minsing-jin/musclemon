/**
 * TriggerPolicy — per-user or per-session configuration for exercise prompt
 * triggers inside a coding_session.
 *
 * Why this lives in `packages/shared`:
 *   Every surface (CLI hook adapters, desktop tray, web dashboard, mobile app)
 *   needs to read trigger configuration to render snooze states, remaining-time
 *   countdowns, and session-disabled banners without a round-trip. The backend
 *   is the authoritative store; this module is the canonical TS definition and
 *   Zod runtime validator.
 *
 * Zod is used here (unlike session.ts which uses hand-rolled validators)
 * because trigger_policy is the AC-3 deliverable and Zod's `.parse()` /
 * `.safeParse()` gives callers zero-boilerplate validation plus auto-derived
 * static types — worth the bundle cost for this schema.
 *
 * Domain mapping (Seed ontology):
 *   * `trigger_policy` → TriggerPolicy + TriggerPolicySchema
 *   * `exercise_trigger` trigger types → TriggerType enum
 *   * Seed-mandated defaults → DEFAULT_TRIGGER_POLICY
 *
 * Seed-mandated default trigger policy:
 *   - no_action:       enabled, fires after 10 minutes idle
 *   - cumulative_time: enabled, fires after 50 minutes cumulative active time
 *   - manual:          enabled (slash command always honored)
 *   - turn_count:      DISABLED by default
 */

import { z } from "zod";

// ---------------------------------------------------------------------------
// Schema version — bump on any breaking wire-format change.
// ---------------------------------------------------------------------------

/** Opaque version tag stored alongside persisted TriggerPolicy records so the
 *  backend and clients can detect stale configs after a schema migration. */
export const TRIGGER_POLICY_SCHEMA_VERSION = "1" as const;

// ---------------------------------------------------------------------------
// Trigger type enum
// ---------------------------------------------------------------------------

/** The four trigger types available in a trigger_policy. Maps 1:1 to the
 *  Python `TriggerKind` enum in `services/api/app/session_schemas.py`. */
export const TRIGGER_TYPES = [
  "no_action",
  "cumulative_time",
  "turn_count",
  "manual",
] as const;

export type TriggerType = (typeof TRIGGER_TYPES)[number];

export const TriggerTypeSchema = z.enum(TRIGGER_TYPES);

// ---------------------------------------------------------------------------
// Per-trigger threshold config
// ---------------------------------------------------------------------------

/** Configuration for each individual trigger type. Optional overrides only —
 *  omitted fields fall back to the defaults in DEFAULT_TRIGGER_POLICY. */
export const TriggerThresholdsSchema = z.object({
  /** Idle window before the no-action trigger fires (ms). Must be positive. */
  noActionIdleMs: z.number().int().positive(),
  /** Cumulative active coding time before the cumulative-time trigger fires
   *  (ms). Must be positive. */
  cumulativeSessionMs: z.number().int().positive(),
  /** Turn count before the turn-count trigger fires. `null` means the
   *  trigger is threshold-disabled (separate from the enabled flag). The
   *  Seed mandates `null` as the default. Must be a positive integer or null. */
  turnCountThreshold: z.number().int().min(1).nullable(),
});

export type TriggerThresholds = z.infer<typeof TriggerThresholdsSchema>;

// ---------------------------------------------------------------------------
// Full TriggerPolicy schema
// ---------------------------------------------------------------------------

export const TriggerPolicySchema = z.object({
  /** Schema version — always set to TRIGGER_POLICY_SCHEMA_VERSION on write. */
  schemaVersion: z.literal(TRIGGER_POLICY_SCHEMA_VERSION),

  /** Which trigger types are currently enabled. Triggers absent from this
   *  array are silently suppressed even if their thresholds are crossed.
   *  The Seed default omits "turn_count" — it is disabled by default. */
  enabledTriggers: z.array(TriggerTypeSchema),

  // Thresholds ---------------------------------------------------------------
  /** Idle window before the no-action trigger fires (ms). */
  noActionIdleMs: z.number().int().positive(),
  /** Cumulative active coding time before the session-time trigger fires (ms). */
  cumulativeSessionMs: z.number().int().positive(),
  /** Turn count threshold, or null when the turn-count trigger is
   *  threshold-disabled. The enabled flag in `enabledTriggers` is a separate
   *  gate — both must pass for the trigger to fire. */
  turnCountThreshold: z.number().int().min(1).nullable(),

  // Snooze -------------------------------------------------------------------
  /** Duration (ms) for a single snooze. After `snoozeDurationMs` elapses the
   *  trigger is eligible to fire again. Must be positive. */
  snoozeDurationMs: z.number().int().positive(),

  // Session-level disablement ------------------------------------------------
  /** When `true`, all exercise prompts are suppressed for the remainder of the
   *  current session regardless of trigger state. Cleared automatically when a
   *  new session starts. */
  promptsDisabledForSession: z.boolean(),
});

/** Static TypeScript type inferred from the Zod schema. */
export type TriggerPolicy = z.infer<typeof TriggerPolicySchema>;

// ---------------------------------------------------------------------------
// Seed-mandated defaults
// ---------------------------------------------------------------------------

/**
 * Default trigger policy as specified by the Seed:
 *   - no_action enabled at 10 minutes (600 000 ms)
 *   - cumulative_time enabled at 50 minutes (3 000 000 ms)
 *   - manual always enabled
 *   - turn_count DISABLED by default
 *   - snooze 10 minutes
 *   - session prompts not disabled
 */
export const DEFAULT_TRIGGER_POLICY: TriggerPolicy = Object.freeze({
  schemaVersion: TRIGGER_POLICY_SCHEMA_VERSION,
  enabledTriggers: ["no_action", "cumulative_time", "manual"] as TriggerType[],
  noActionIdleMs: 10 * 60 * 1000, // 10 minutes
  cumulativeSessionMs: 50 * 60 * 1000, // 50 minutes
  turnCountThreshold: null, // disabled by default per Seed
  snoozeDurationMs: 10 * 60 * 1000, // 10 minutes
  promptsDisabledForSession: false,
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Return `true` when `triggerType` is present in `policy.enabledTriggers`. */
export function isTriggerEnabled(
  policy: TriggerPolicy,
  triggerType: TriggerType,
): boolean {
  return policy.enabledTriggers.includes(triggerType);
}

/**
 * Merge a partial override onto the default policy, re-validate, and return
 * the merged result. Throws a `ZodError` if the merged object is invalid.
 *
 * Intended for backend deserialization: a stored row may only contain the
 * fields the user has explicitly overridden; the rest fall back to defaults.
 */
export function mergeTriggerPolicy(
  overrides: Partial<Omit<TriggerPolicy, "schemaVersion">>,
): TriggerPolicy {
  const merged = {
    ...DEFAULT_TRIGGER_POLICY,
    ...overrides,
    schemaVersion: TRIGGER_POLICY_SCHEMA_VERSION,
  };
  return TriggerPolicySchema.parse(merged);
}
