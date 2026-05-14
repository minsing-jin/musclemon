/**
 * CodingSessionState schema — the authoritative runtime state of a
 * coding session as tracked by the backend and cached by clients.
 *
 * Why this lives in `packages/shared`:
 *   The CLI hook adapters, desktop tray, web dashboard, and mobile app
 *   all need a coherent view of the session's current status, snooze
 *   state, and last trigger evaluation. Keeping one canonical TS schema
 *   here ensures every surface interprets the same wire shape.
 *
 * Relationship to CodingSessionRecord (session.ts):
 *   `CodingSessionRecord` is the persisted backend record; it carries
 *   stable identity fields and the full trigger settings. `CodingSessionState`
 *   is the live operational snapshot: what is the session doing right now,
 *   has the user snoozed prompts, and what did the last trigger evaluation
 *   decide? The backend updates `CodingSessionState` on every heartbeat
 *   and trigger evaluation; clients cache it locally and re-render without
 *   round-trips.
 *
 * Domain mapping (Seed ontology):
 *   * `coding_session_state` → CodingSessionState
 *   * `trigger_policy`       → CodingSessionState.snoozedUntil,
 *                              CodingSessionState.promptsDisabledForSession
 *   * `exercise_trigger`     → TriggerEvaluationResult.triggeredBy
 *
 * Validation:
 *   - `CodingSessionStateSchema` is the Zod 3.x validator.
 *   - `validateCodingSessionState` wraps Zod in the project-standard
 *     `ValidationResult<T>` shape so callers do not need to import Zod.
 *   - `CODING_SESSION_STATE_SCHEMA_VERSION` is bumped on every breaking
 *     field change; consumers may reject states with an unsupported version.
 *
 * Style — same as hook-event.ts:
 *   * Pure: no I/O, no ambient clocks.
 *   * Zod schema is the single source of truth for validation rules.
 *   * The TypeScript interface is kept alongside for JSDoc richness and
 *     to allow imports without pulling in the Zod schema.
 */

import { z } from "zod";
import type { ValidationResult } from "./session";

// ---------------------------------------------------------------------------
// Schema version
// ---------------------------------------------------------------------------

/**
 * Semver-style schema version for the CodingSessionState wire format.
 * Bump the minor component for additive changes; bump the major component
 * for breaking field changes (rename, removal, type narrowing).
 */
export const CODING_SESSION_STATE_SCHEMA_VERSION = "1.0" as const;
export type CodingSessionStateSchemaVersion =
  typeof CODING_SESSION_STATE_SCHEMA_VERSION;

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

/**
 * Operational status of a coding session at evaluation time.
 *
 * - `active`    — the user has been active within the no-action idle window
 * - `idle`      — no activity for some time, below the no-action threshold
 * - `no_action` — the no-action idle threshold has been crossed and the
 *                 exercise trigger has fired (or is eligible to fire)
 * - `ended`     — the session has been explicitly closed by the CLI or backend
 *
 * Note: this is a superset of the wire `SessionStatus` in session.ts, which
 * uses `"active" | "idle" | "ended"`. The `no_action` value is specific to
 * the runtime state snapshot and is not persisted as the session lifecycle
 * status in `CodingSessionRecord.status`.
 */
export const CODING_SESSION_STATE_STATUSES = [
  "active",
  "idle",
  "no_action",
  "ended",
] as const;
export type CodingSessionStateStatus =
  (typeof CODING_SESSION_STATE_STATUSES)[number];

/**
 * The exercise trigger type that caused a prompt to fire (or to be
 * suppressed). Matches the Seed ontology's `exercise_trigger` types:
 *
 * - `no_action`       — idle threshold crossed (default: 10 minutes)
 * - `cumulative_time` — cumulative active session time crossed (default: 50 min)
 * - `manual_command`  — user invoked /musclemon or equivalent slash command
 * - `turn_count`      — turn-count threshold crossed (disabled by default)
 */
export const TRIGGER_TYPES = [
  "no_action",
  "cumulative_time",
  "manual_command",
  "turn_count",
] as const;
export type TriggerType = (typeof TRIGGER_TYPES)[number];

// ---------------------------------------------------------------------------
// Sub-types
// ---------------------------------------------------------------------------

/**
 * The result of the most recent trigger evaluation for a session.
 *
 * The backend records one of these whenever it evaluates whether to
 * prompt the user to exercise. Clients display this in the statusline
 * and dashboard to show what the system is "waiting for" next.
 */
export interface TriggerEvaluationResult {
  /**
   * ISO 8601 UTC timestamp when this evaluation ran.
   * Ends in "Z"; produced by the backend's evaluation worker.
   */
  evaluatedAt: string;

  /**
   * Which trigger type caused a prompt to be generated, or `null` if no
   * trigger fired in this evaluation (e.g. user is still within thresholds).
   */
  triggeredBy: TriggerType | null;

  /**
   * True if the user had an active snooze at the time of this evaluation
   * and the trigger was suppressed as a result. A trigger can fire
   * (`triggeredBy !== null`) and also be snoozed — the backend records
   * both so clients can show "would have prompted but snoozed".
   */
  snoozed: boolean;

  /**
   * True if the user disabled prompts for the remainder of the session
   * (`/musclemon disable` or equivalent). When true, even a fired trigger
   * is suppressed until the next session.
   */
  disabledForSession: boolean;
}

// ---------------------------------------------------------------------------
// Top-level state type
// ---------------------------------------------------------------------------

/**
 * Authoritative operational snapshot of a coding session.
 *
 * The backend is the single source of truth; every mutation is persisted
 * before this snapshot is returned. Clients cache this locally to render
 * the statusline, dashboard card, and trigger countdown without polling.
 *
 * All timestamps are ISO 8601 UTC strings ending in "Z".
 */
export interface CodingSessionState {
  /**
   * Schema version, always equals `CODING_SESSION_STATE_SCHEMA_VERSION`.
   * Clients must reject or gracefully degrade on unknown versions.
   */
  schemaVersion: CodingSessionStateSchemaVersion;

  /** UUID v4 (lower-cased) matching `CodingSessionRecord.sessionId`. */
  sessionId: string;

  /**
   * Current operational status of the session.
   * See `CodingSessionStateStatus` for semantics.
   */
  status: CodingSessionStateStatus;

  /**
   * Cumulative milliseconds the user was actively coding (not idle).
   * Non-negative integer. Drives the `cumulative_time` trigger.
   */
  cumulativeActiveMs: number;

  /**
   * Total number of user→assistant turns in this session.
   * Non-negative integer. Drives the `turn_count` trigger (disabled by default).
   */
  turnCount: number;

  /**
   * ISO 8601 UTC timestamp until which exercise prompts are snoozed, or
   * `null` if no snooze is active. The backend clears this automatically
   * when the timestamp passes.
   */
  snoozedUntil: string | null;

  /**
   * When true the user has disabled exercise prompts for the rest of
   * this session. Cleared automatically when a new session starts.
   */
  promptsDisabledForSession: boolean;

  /**
   * ISO 8601 UTC timestamp of the most recent detected user activity
   * (keystroke, prompt submit, tool call, etc.). Drives the `no_action`
   * idle trigger countdown.
   */
  lastActivityAt: string;

  /**
   * The result of the most recent trigger evaluation, or `null` if no
   * evaluation has run yet for this session (e.g. the session just started).
   */
  triggerEvaluationResult: TriggerEvaluationResult | null;
}

// ---------------------------------------------------------------------------
// Zod schema (Zod 3.x)
// ---------------------------------------------------------------------------

/** ISO 8601 UTC regex: YYYY-MM-DDTHH:MM:SS[.fraction]Z */
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;

const isoUtcString = z
  .string()
  .regex(ISO_UTC_RE, "must be an ISO 8601 UTC timestamp ending in Z")
  .refine((s) => Number.isFinite(Date.parse(s)), {
    message: "must be a valid calendar date",
  });

const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const TriggerEvaluationResultSchema = z.object({
  evaluatedAt: isoUtcString,
  triggeredBy: z.enum(TRIGGER_TYPES).nullable(),
  snoozed: z.boolean(),
  disabledForSession: z.boolean(),
});

/**
 * Zod schema for `CodingSessionState`.
 *
 * Rules encoded here:
 *   1. `schemaVersion` must equal `CODING_SESSION_STATE_SCHEMA_VERSION`.
 *   2. `sessionId` must be a uuid v4 (lower-cased).
 *   3. `status` must be one of the four known operational statuses.
 *   4. `cumulativeActiveMs` and `turnCount` must be non-negative integers.
 *   5. `snoozedUntil` must be a valid ISO 8601 UTC timestamp or null.
 *   6. `lastActivityAt` must be a valid ISO 8601 UTC timestamp.
 *   7. `triggerEvaluationResult`, when present, is validated by its own schema.
 */
export const CodingSessionStateSchema = z.object({
  schemaVersion: z.literal(CODING_SESSION_STATE_SCHEMA_VERSION),
  sessionId: z
    .string()
    .regex(UUID_V4_RE, "must be a uuid v4 string"),
  status: z.enum(CODING_SESSION_STATE_STATUSES),
  cumulativeActiveMs: z.number().int().nonnegative(),
  turnCount: z.number().int().nonnegative(),
  snoozedUntil: isoUtcString.nullable(),
  promptsDisabledForSession: z.boolean(),
  lastActivityAt: isoUtcString,
  triggerEvaluationResult: TriggerEvaluationResultSchema.nullable(),
});

/** TypeScript type inferred from the Zod schema (structural equivalent of the
 *  `CodingSessionState` interface above). Use either; they are kept in sync. */
export type CodingSessionStateParsed = z.infer<typeof CodingSessionStateSchema>;

// ---------------------------------------------------------------------------
// Validation helper (project-standard ValidationResult shape)
// ---------------------------------------------------------------------------

/**
 * Validate an unknown value as a `CodingSessionState`.
 *
 * Returns the project-standard `ValidationResult<CodingSessionState>` rather
 * than a raw Zod result so callers don't need to import Zod directly.
 * On failure, each Zod issue is mapped to a `{path, message}` pair where
 * `path` is the dot-separated JSON path (e.g. "triggerEvaluationResult.snoozed").
 */
export function validateCodingSessionState(
  raw: unknown,
): ValidationResult<CodingSessionState> {
  const result = CodingSessionStateSchema.safeParse(raw);
  if (result.success) {
    return { ok: true, value: result.data as CodingSessionState };
  }
  return {
    ok: false,
    issues: result.error.issues.map((issue) => ({
      path: issue.path.join("."),
      message: issue.message,
    })),
  };
}

// ---------------------------------------------------------------------------
// Construction helper
// ---------------------------------------------------------------------------

/**
 * Build a minimal valid `CodingSessionState` for a freshly started session.
 *
 * The `schemaVersion` is always set to `CODING_SESSION_STATE_SCHEMA_VERSION`.
 * Throws if the resulting object fails validation.
 */
export function buildInitialCodingSessionState(fields: {
  sessionId: string;
  startedAt: string;
}): CodingSessionState {
  const candidate: CodingSessionState = {
    schemaVersion: CODING_SESSION_STATE_SCHEMA_VERSION,
    sessionId: fields.sessionId,
    status: "active",
    cumulativeActiveMs: 0,
    turnCount: 0,
    snoozedUntil: null,
    promptsDisabledForSession: false,
    lastActivityAt: fields.startedAt,
    triggerEvaluationResult: null,
  };
  const result = validateCodingSessionState(candidate);
  if (!result.ok) {
    const summary = result.issues
      .map((i) => `${i.path || "<root>"}: ${i.message}`)
      .join("; ");
    throw new Error(`buildInitialCodingSessionState: invalid state — ${summary}`);
  }
  return result.value;
}
