/**
 * Session and turn record schemas shared between the CLI hook client
 * (Claude Code & Codex CLI adapters) and the FastAPI backend.
 *
 * Why this lives in `packages/shared`:
 *   The hook clients (TS) post these records to the backend (Python) and
 *   the desktop / web / mobile UIs read them back. To keep the wire format
 *   coherent across languages, this module is the canonical TS definition;
 *   `services/api/app/session_schemas.py` is the canonical Python mirror.
 *   They MUST stay byte-for-byte compatible — see
 *   `./README-session.md` for the parity contract and a field-by-field map.
 *
 * Style:
 *   * Pure, no I/O, no ambient time. Callers pass `now` if needed.
 *   * Hand-rolled validators (no zod dependency yet — keeps bundle small
 *     for the desktop tray and mobile RN clients).
 *   * Validation errors carry a `path` so a single 422 response can list
 *     every problem in the payload, not just the first.
 *
 * Domain mapping (from the Seed ontology):
 *   * `coding_session` → CodingSessionRecord
 *   * `exercise_trigger` settings → TriggerSettings (the Seed-mandated
 *     defaults are encoded in DEFAULT_TRIGGER_SETTINGS).
 *   * Turn record (a CLI user/assistant exchange) → TurnRecord.
 */

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

/** Which CLI produced the session. The adapter pattern requires equal
 *  treatment, so the wire enum is closed and lower-snake-case. */
export const SESSION_SOURCES = ["claude_code", "codex_cli"] as const;
export type SessionSource = (typeof SESSION_SOURCES)[number];

/** Host OS the hook client reports. We normalize to these three labels so
 *  Python (`platform.system()` returns "Darwin"/"Windows"/"Linux") and
 *  Node (`process.platform` returns "darwin"/"win32"/"linux") agree on
 *  the wire form. */
export const SESSION_PLATFORMS = ["macos", "windows", "linux"] as const;
export type SessionPlatform = (typeof SESSION_PLATFORMS)[number];

/** Lifecycle status of a coding_session, mirrored on the backend. */
export const SESSION_STATUSES = ["active", "idle", "ended"] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

// ---------------------------------------------------------------------------
// Trigger settings — Seed-mandated defaults
// ---------------------------------------------------------------------------

/**
 * Settings that control when a coding_session fires an exercise_trigger.
 * Defaults come from the Seed: 10 minutes no-action, 50 minutes cumulative
 * session time, turn-count disabled by default, manual slash command on.
 */
export interface TriggerSettings {
  /** Idle window before a no-action trigger fires. */
  noActionIdleMs: number;
  /** Cumulative active time before a session-time trigger fires. */
  cumulativeSessionMs: number;
  /** Turn count threshold. `null` (or omitted) means disabled — the
   *  Seed default. We use `null` rather than `undefined` so the JSON
   *  wire form is identical between TS and Python (Python prefers
   *  explicit `None`). */
  turnCountThreshold: number | null;
  /** Whether `/musclemon` (or equivalent) slash command is honored. */
  manualSlashCommandEnabled: boolean;
}

export const DEFAULT_TRIGGER_SETTINGS: TriggerSettings = Object.freeze({
  noActionIdleMs: 10 * 60 * 1000, // 10 minutes
  cumulativeSessionMs: 50 * 60 * 1000, // 50 minutes
  turnCountThreshold: null, // disabled by default per Seed
  manualSlashCommandEnabled: true,
});

// ---------------------------------------------------------------------------
// Records (canonical server-side shape)
// ---------------------------------------------------------------------------

/**
 * A coding_session as persisted by the backend and rendered in clients.
 * `userId` is server-assigned from the auth context — clients never set
 * it. Timestamps are ISO 8601 with explicit UTC (`Z`) suffix on the wire.
 */
export interface CodingSessionRecord {
  sessionId: string; // uuid v4 (lowercased)
  userId: string; // server-assigned
  source: SessionSource;
  clientVersion: string; // semver-ish, e.g. "0.1.0"
  platform: SessionPlatform;
  startedAt: string; // ISO 8601 UTC
  endedAt: string | null; // ISO 8601 UTC, null while open
  lastActivityAt: string; // ISO 8601 UTC
  status: SessionStatus;
  turnCount: number; // integer >= 0
  cumulativeActiveMs: number; // integer >= 0
  triggerSettings: TriggerSettings;
  /** Human-friendly label for the workspace (e.g. repo name). NEVER an
   *  absolute path — paths are PII and disallowed by the privacy policy. */
  workspaceLabel: string | null;
}

/**
 * A single user→assistant exchange inside a coding_session. Used to drive
 * the (optional) turn-count exercise_trigger and to render activity in
 * the desktop / web / mobile dashboards. Body content is *never* uploaded
 * — only the counts and timestamps. The hook adapters strip prompt /
 * response text before posting.
 */
export interface TurnRecord {
  turnId: string; // uuid v4
  sessionId: string; // FK to CodingSessionRecord.sessionId
  turnIndex: number; // integer >= 0, monotonic per session
  startedAt: string; // ISO 8601 UTC
  endedAt: string | null; // ISO 8601 UTC, null while streaming
  durationMs: number | null; // null when endedAt is null
  toolCallCount: number; // integer >= 0
  model: string | null; // e.g. "claude-sonnet-4-5", null if unknown
}

// ---------------------------------------------------------------------------
// Hook client → backend submission payloads
// ---------------------------------------------------------------------------

/** POST /v1/sessions: hook client opening a new coding_session. */
export interface SessionStartRequest {
  sessionId: string;
  source: SessionSource;
  clientVersion: string;
  platform: SessionPlatform;
  startedAt: string;
  triggerSettings?: Partial<TriggerSettings>;
  workspaceLabel?: string | null;
}

/** PATCH /v1/sessions/{sessionId}: heartbeat from the hook client. */
export interface SessionHeartbeatRequest {
  lastActivityAt: string;
  status: SessionStatus;
  turnCount?: number;
  cumulativeActiveMs?: number;
}

/** POST /v1/sessions/{sessionId}/end. */
export interface SessionEndRequest {
  endedAt: string;
}

/** POST /v1/sessions/{sessionId}/turns: a single turn record. */
export interface TurnRecordRequest {
  turnId: string;
  turnIndex: number;
  startedAt: string;
  endedAt?: string | null;
  toolCallCount?: number;
  model?: string | null;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export interface ValidationIssue {
  /** Dotted JSON path to the offending field, e.g. "triggerSettings.noActionIdleMs". */
  path: string;
  message: string;
}

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; issues: ValidationIssue[] };

const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** ISO 8601 with explicit UTC. We deliberately accept only the `Z` suffix
 *  (not `+00:00`) so the TS and Python sides produce identical strings —
 *  Python's `datetime.isoformat()` emits `+00:00`, so the API layer normalizes
 *  to `Z` before serializing. Length-bounded to defeat regex pathologies. */
const ISO_UTC_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;

export function isUuidV4(value: unknown): value is string {
  return typeof value === "string" && UUID_V4_RE.test(value);
}

export function isIsoUtcTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.length > 40) return false;
  if (!ISO_UTC_RE.test(value)) return false;
  // Reject genuinely invalid calendar dates (e.g. 2025-02-30T...).
  const ms = Date.parse(value);
  return Number.isFinite(ms);
}

/** Compare two ISO-UTC timestamps (string compare works because they're
 *  same-zone, fixed-width, lexicographically sortable). */
export function compareIsoUtc(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isNonNegInt(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    Number.isInteger(value) &&
    value >= 0
  );
}

function isPositiveInt(value: unknown): value is number {
  return isNonNegInt(value) && value > 0;
}

function pathJoin(prefix: string, key: string): string {
  return prefix === "" ? key : `${prefix}.${key}`;
}

function validateTriggerSettings(
  raw: unknown,
  pathPrefix: string,
  issues: ValidationIssue[],
): TriggerSettings | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    issues.push({ path: pathPrefix, message: "must be an object" });
    return null;
  }
  const r = raw as Record<string, unknown>;

  let ok = true;
  const noAction = r.noActionIdleMs;
  if (!isNonNegInt(noAction)) {
    issues.push({
      path: pathJoin(pathPrefix, "noActionIdleMs"),
      message: "must be a non-negative integer (ms)",
    });
    ok = false;
  }
  const cumulative = r.cumulativeSessionMs;
  if (!isNonNegInt(cumulative)) {
    issues.push({
      path: pathJoin(pathPrefix, "cumulativeSessionMs"),
      message: "must be a non-negative integer (ms)",
    });
    ok = false;
  }
  const turnThresh = r.turnCountThreshold;
  if (turnThresh !== null && !isPositiveInt(turnThresh)) {
    issues.push({
      path: pathJoin(pathPrefix, "turnCountThreshold"),
      message: "must be null (disabled) or a positive integer",
    });
    ok = false;
  }
  const manual = r.manualSlashCommandEnabled;
  if (typeof manual !== "boolean") {
    issues.push({
      path: pathJoin(pathPrefix, "manualSlashCommandEnabled"),
      message: "must be a boolean",
    });
    ok = false;
  }

  return ok
    ? {
        noActionIdleMs: noAction as number,
        cumulativeSessionMs: cumulative as number,
        turnCountThreshold: turnThresh as number | null,
        manualSlashCommandEnabled: manual as boolean,
      }
    : null;
}

function expectString(
  raw: Record<string, unknown>,
  key: string,
  pathPrefix: string,
  issues: ValidationIssue[],
  predicate: (s: string) => boolean = (s) => s.length > 0,
  message = "must be a non-empty string",
): string | null {
  const v = raw[key];
  if (typeof v !== "string" || !predicate(v)) {
    issues.push({ path: pathJoin(pathPrefix, key), message });
    return null;
  }
  return v;
}

function expectEnum<T extends string>(
  raw: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  pathPrefix: string,
  issues: ValidationIssue[],
): T | null {
  const v = raw[key];
  if (typeof v !== "string" || !(allowed as readonly string[]).includes(v)) {
    issues.push({
      path: pathJoin(pathPrefix, key),
      message: `must be one of: ${allowed.join(", ")}`,
    });
    return null;
  }
  return v as T;
}

/**
 * Validate a wire-form CodingSessionRecord (e.g. fetched from the API or
 * read out of local storage). Cross-field check: `endedAt`, when present,
 * must not precede `startedAt`.
 */
export function validateCodingSessionRecord(
  raw: unknown,
): ValidationResult<CodingSessionRecord> {
  const issues: ValidationIssue[] = [];
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, issues: [{ path: "", message: "must be an object" }] };
  }
  const r = raw as Record<string, unknown>;

  const sessionId = expectString(
    r,
    "sessionId",
    "",
    issues,
    isUuidV4,
    "must be a uuid v4 string",
  );
  const userId = expectString(r, "userId", "", issues);
  const source = expectEnum(r, "source", SESSION_SOURCES, "", issues);
  const clientVersion = expectString(r, "clientVersion", "", issues);
  const platform = expectEnum(r, "platform", SESSION_PLATFORMS, "", issues);
  const startedAt = expectString(
    r,
    "startedAt",
    "",
    issues,
    isIsoUtcTimestamp,
    "must be an ISO 8601 UTC timestamp ending in Z",
  );
  // endedAt is nullable.
  let endedAt: string | null | undefined = undefined;
  if (r.endedAt === null) {
    endedAt = null;
  } else if (typeof r.endedAt === "string") {
    if (!isIsoUtcTimestamp(r.endedAt)) {
      issues.push({
        path: "endedAt",
        message: "must be an ISO 8601 UTC timestamp ending in Z",
      });
    } else {
      endedAt = r.endedAt;
    }
  } else {
    issues.push({ path: "endedAt", message: "must be a string or null" });
  }
  const lastActivityAt = expectString(
    r,
    "lastActivityAt",
    "",
    issues,
    isIsoUtcTimestamp,
    "must be an ISO 8601 UTC timestamp ending in Z",
  );
  const status = expectEnum(r, "status", SESSION_STATUSES, "", issues);

  if (!isNonNegInt(r.turnCount)) {
    issues.push({ path: "turnCount", message: "must be a non-negative integer" });
  }
  if (!isNonNegInt(r.cumulativeActiveMs)) {
    issues.push({
      path: "cumulativeActiveMs",
      message: "must be a non-negative integer",
    });
  }

  const triggerSettings = validateTriggerSettings(
    r.triggerSettings,
    "triggerSettings",
    issues,
  );

  // workspaceLabel is nullable.
  let workspaceLabel: string | null | undefined = undefined;
  if (r.workspaceLabel === null) {
    workspaceLabel = null;
  } else if (typeof r.workspaceLabel === "string") {
    if (r.workspaceLabel.length === 0 || r.workspaceLabel.length > 128) {
      issues.push({
        path: "workspaceLabel",
        message: "must be 1-128 chars or null",
      });
    } else {
      workspaceLabel = r.workspaceLabel;
    }
  } else {
    issues.push({
      path: "workspaceLabel",
      message: "must be a string or null",
    });
  }

  // Cross-field: endedAt >= startedAt; status==="ended" requires endedAt.
  if (
    typeof startedAt === "string" &&
    typeof endedAt === "string" &&
    compareIsoUtc(endedAt, startedAt) < 0
  ) {
    issues.push({ path: "endedAt", message: "must be >= startedAt" });
  }
  if (status === "ended" && (endedAt === undefined || endedAt === null)) {
    issues.push({
      path: "endedAt",
      message: "must be set when status is 'ended'",
    });
  }
  if (status !== "ended" && typeof endedAt === "string") {
    issues.push({
      path: "status",
      message: "must be 'ended' when endedAt is set",
    });
  }

  if (issues.length > 0) return { ok: false, issues };

  return {
    ok: true,
    value: {
      sessionId: sessionId as string,
      userId: userId as string,
      source: source as SessionSource,
      clientVersion: clientVersion as string,
      platform: platform as SessionPlatform,
      startedAt: startedAt as string,
      endedAt: endedAt as string | null,
      lastActivityAt: lastActivityAt as string,
      status: status as SessionStatus,
      turnCount: r.turnCount as number,
      cumulativeActiveMs: r.cumulativeActiveMs as number,
      triggerSettings: triggerSettings as TriggerSettings,
      workspaceLabel: workspaceLabel as string | null,
    },
  };
}

/** Validate a wire-form TurnRecord. Cross-field: durationMs, when present,
 *  must equal endedAt - startedAt; endedAt cannot precede startedAt. */
export function validateTurnRecord(raw: unknown): ValidationResult<TurnRecord> {
  const issues: ValidationIssue[] = [];
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, issues: [{ path: "", message: "must be an object" }] };
  }
  const r = raw as Record<string, unknown>;

  const turnId = expectString(
    r,
    "turnId",
    "",
    issues,
    isUuidV4,
    "must be a uuid v4 string",
  );
  const sessionId = expectString(
    r,
    "sessionId",
    "",
    issues,
    isUuidV4,
    "must be a uuid v4 string",
  );
  if (!isNonNegInt(r.turnIndex)) {
    issues.push({ path: "turnIndex", message: "must be a non-negative integer" });
  }
  const startedAt = expectString(
    r,
    "startedAt",
    "",
    issues,
    isIsoUtcTimestamp,
    "must be an ISO 8601 UTC timestamp ending in Z",
  );

  let endedAt: string | null | undefined = undefined;
  if (r.endedAt === null) {
    endedAt = null;
  } else if (typeof r.endedAt === "string") {
    if (!isIsoUtcTimestamp(r.endedAt)) {
      issues.push({
        path: "endedAt",
        message: "must be an ISO 8601 UTC timestamp ending in Z",
      });
    } else {
      endedAt = r.endedAt;
    }
  } else {
    issues.push({ path: "endedAt", message: "must be a string or null" });
  }

  let durationMs: number | null | undefined = undefined;
  if (r.durationMs === null) {
    durationMs = null;
  } else if (isNonNegInt(r.durationMs)) {
    durationMs = r.durationMs as number;
  } else {
    issues.push({
      path: "durationMs",
      message: "must be a non-negative integer or null",
    });
  }

  if (!isNonNegInt(r.toolCallCount)) {
    issues.push({
      path: "toolCallCount",
      message: "must be a non-negative integer",
    });
  }

  let model: string | null | undefined = undefined;
  if (r.model === null) {
    model = null;
  } else if (typeof r.model === "string" && r.model.length > 0 && r.model.length <= 128) {
    model = r.model;
  } else {
    issues.push({ path: "model", message: "must be a 1-128 char string or null" });
  }

  // Cross-field rules.
  if (typeof startedAt === "string" && typeof endedAt === "string") {
    if (compareIsoUtc(endedAt, startedAt) < 0) {
      issues.push({ path: "endedAt", message: "must be >= startedAt" });
    }
    if (durationMs !== undefined && durationMs !== null) {
      const expected =
        Date.parse(endedAt as string) - Date.parse(startedAt as string);
      if (expected !== durationMs) {
        issues.push({
          path: "durationMs",
          message: `must equal endedAt - startedAt (expected ${expected})`,
        });
      }
    }
  }
  if (endedAt === null && typeof durationMs === "number") {
    issues.push({
      path: "durationMs",
      message: "must be null while endedAt is null",
    });
  }

  if (issues.length > 0) return { ok: false, issues };

  return {
    ok: true,
    value: {
      turnId: turnId as string,
      sessionId: sessionId as string,
      turnIndex: r.turnIndex as number,
      startedAt: startedAt as string,
      endedAt: endedAt as string | null,
      durationMs: durationMs as number | null,
      toolCallCount: r.toolCallCount as number,
      model: model as string | null,
    },
  };
}

// ---------------------------------------------------------------------------
// Construction helpers (used by hook adapters to build well-formed payloads)
// ---------------------------------------------------------------------------

/** Merge user-provided trigger overrides onto the Seed defaults. Unknown
 *  fields are ignored so a v2 client cannot accidentally widen the schema. */
export function withDefaultTriggerSettings(
  overrides?: Partial<TriggerSettings>,
): TriggerSettings {
  if (!overrides) return { ...DEFAULT_TRIGGER_SETTINGS };
  return {
    noActionIdleMs:
      overrides.noActionIdleMs ?? DEFAULT_TRIGGER_SETTINGS.noActionIdleMs,
    cumulativeSessionMs:
      overrides.cumulativeSessionMs ??
      DEFAULT_TRIGGER_SETTINGS.cumulativeSessionMs,
    turnCountThreshold:
      overrides.turnCountThreshold === undefined
        ? DEFAULT_TRIGGER_SETTINGS.turnCountThreshold
        : overrides.turnCountThreshold,
    manualSlashCommandEnabled:
      overrides.manualSlashCommandEnabled ??
      DEFAULT_TRIGGER_SETTINGS.manualSlashCommandEnabled,
  };
}

/** Format an epoch-ms moment as our canonical ISO 8601 UTC string. */
export function formatIsoUtc(epochMs: number): string {
  return new Date(epochMs).toISOString();
}
