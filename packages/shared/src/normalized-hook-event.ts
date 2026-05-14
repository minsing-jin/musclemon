/**
 * Canonical normalized_hook_event schema shared between Claude Code and
 * Codex CLI hook adapters.
 *
 * Why this lives in `packages/shared`:
 *   Both CLI adapters emit events into the same backend event stream.
 *   Keeping the canonical shape here ensures adapters stay wire-compatible
 *   and clients can decode events without knowing the originating CLI.
 *
 * Design notes (from the Seed ontology):
 *   * `source` and `source_event_name` preserve the originating CLI's
 *     native event vocabulary so nothing is silently discarded.
 *   * `normalized_event_type` is the cross-source canonical label used
 *     by backend consumers and trigger evaluators.
 *   * `privacy_safe_metadata` is an explicit boundary: adapters must
 *     strip any prompt text, file paths, or reconstructable content
 *     before populating this field. The backend rejects uploads that
 *     include prohibited media artifacts.
 *   * `turn_id` is optional because not every hook event (e.g. session
 *     start/end, idle heartbeat) corresponds to a turn.
 *
 * Style — same as session.ts:
 *   * Pure: no I/O, no ambient time. Callers pass timestamps.
 *   * Hand-rolled validators; no zod to keep bundle small.
 *   * Validation errors carry a `path` field (same shape as session.ts).
 */

import { type ValidationResult, type ValidationIssue, isUuidV4, isIsoUtcTimestamp } from "./session";

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

/** The CLI source that emitted the event. Closed enum on the wire. */
export const HOOK_EVENT_SOURCES = ["claude_code", "codex_cli"] as const;
export type HookEventSource = (typeof HOOK_EVENT_SOURCES)[number];

/**
 * Normalized event type — the cross-source canonical vocabulary used by
 * backend trigger evaluators. Each source may map multiple source_event_names
 * onto the same normalized type.
 *
 * Additions must be backward-compatible (additive); do not remove values
 * unless all consumers are updated.
 */
export const NORMALIZED_EVENT_TYPES = [
  "session_start",
  "session_end",
  "turn_start",
  "turn_end",
  "idle_heartbeat",
  "manual_trigger",
  "tool_use",
  "unknown",
] as const;
export type NormalizedEventType = (typeof NORMALIZED_EVENT_TYPES)[number];

// ---------------------------------------------------------------------------
// Privacy-safe metadata
// ---------------------------------------------------------------------------

/**
 * Flat key-value bag of privacy-safe event metadata. Values must be
 * primitives (string, number, boolean, null). Adapters are responsible for
 * omitting prompt text, file paths, raw output, and any reconstructable
 * content.
 *
 * Allowed examples:
 *   { tool_name: "bash", duration_ms: 123, model: "claude-sonnet-4-5" }
 *
 * Prohibited examples:
 *   { prompt: "...", file_path: "/Users/...", response_body: "..." }
 */
export type PrivacySafeMetadata = Record<
  string,
  string | number | boolean | null
>;

// ---------------------------------------------------------------------------
// Canonical event shape
// ---------------------------------------------------------------------------

/**
 * The normalized_hook_event emitted by both the Claude Code adapter and the
 * Codex CLI adapter. Adapters translate their native hook payloads into this
 * shape before posting to the backend or writing to the session log.
 */
export interface NormalizedHookEvent {
  /** Which CLI produced this event. */
  source: HookEventSource;
  /** The native event name from the originating CLI, preserved verbatim so
   *  nothing is silently discarded. E.g. "PreToolUse", "stop", "message". */
  source_event_name: string;
  /** Cross-source canonical event label used by backend consumers. */
  normalized_event_type: NormalizedEventType;
  /** UUID v4 of the coding_session this event belongs to. */
  session_id: string;
  /** UUID v4 of the turn this event belongs to. Optional — not all events
   *  correspond to a turn (e.g. session_start, idle_heartbeat). */
  turn_id?: string;
  /** ISO 8601 UTC timestamp (Z suffix) of when the event was emitted. */
  timestamp: string;
  /** Privacy-safe metadata: primitive key-value pairs. Adapters must strip
   *  all prompt/response text, file paths, and reconstructable content. */
  privacy_safe_metadata: PrivacySafeMetadata;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function pathJoin(prefix: string, key: string): string {
  return prefix === "" ? key : `${prefix}.${key}`;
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

/**
 * Validate a wire-form NormalizedHookEvent (e.g. received from a CLI adapter
 * or read from the event log). Returns an explicit ValidationResult so callers
 * can surface all issues rather than failing on the first.
 */
export function validateNormalizedHookEvent(
  raw: unknown,
): ValidationResult<NormalizedHookEvent> {
  const issues: ValidationIssue[] = [];

  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, issues: [{ path: "", message: "must be an object" }] };
  }
  const r = raw as Record<string, unknown>;

  const source = expectEnum(r, "source", HOOK_EVENT_SOURCES, "", issues);
  const source_event_name = expectString(r, "source_event_name", "", issues);
  const normalized_event_type = expectEnum(
    r,
    "normalized_event_type",
    NORMALIZED_EVENT_TYPES,
    "",
    issues,
  );
  const session_id = expectString(
    r,
    "session_id",
    "",
    issues,
    isUuidV4,
    "must be a uuid v4 string",
  );

  // turn_id is optional — validate only if present.
  let turn_id: string | undefined = undefined;
  if (r.turn_id !== undefined) {
    if (typeof r.turn_id !== "string" || !isUuidV4(r.turn_id)) {
      issues.push({
        path: "turn_id",
        message: "must be a uuid v4 string when present",
      });
    } else {
      turn_id = r.turn_id;
    }
  }

  const timestamp = expectString(
    r,
    "timestamp",
    "",
    issues,
    isIsoUtcTimestamp,
    "must be an ISO 8601 UTC timestamp ending in Z",
  );

  // Validate privacy_safe_metadata: must be a flat object of primitives.
  let privacy_safe_metadata: PrivacySafeMetadata | null = null;
  if (
    r.privacy_safe_metadata === null ||
    typeof r.privacy_safe_metadata !== "object" ||
    Array.isArray(r.privacy_safe_metadata)
  ) {
    issues.push({
      path: "privacy_safe_metadata",
      message: "must be an object",
    });
  } else {
    const meta = r.privacy_safe_metadata as Record<string, unknown>;
    const metaIssues: ValidationIssue[] = [];
    for (const [k, v] of Object.entries(meta)) {
      if (
        v !== null &&
        typeof v !== "string" &&
        typeof v !== "number" &&
        typeof v !== "boolean"
      ) {
        metaIssues.push({
          path: `privacy_safe_metadata.${k}`,
          message: "must be a string, number, boolean, or null",
        });
      }
    }
    if (metaIssues.length > 0) {
      issues.push(...metaIssues);
    } else {
      privacy_safe_metadata = meta as PrivacySafeMetadata;
    }
  }

  if (issues.length > 0) return { ok: false, issues };

  return {
    ok: true,
    value: {
      source: source as HookEventSource,
      source_event_name: source_event_name as string,
      normalized_event_type: normalized_event_type as NormalizedEventType,
      session_id: session_id as string,
      turn_id,
      timestamp: timestamp as string,
      privacy_safe_metadata: privacy_safe_metadata as PrivacySafeMetadata,
    },
  };
}

// ---------------------------------------------------------------------------
// Construction helpers
// ---------------------------------------------------------------------------

/**
 * Build a minimal valid NormalizedHookEvent. Callers supply required fields;
 * optional `turn_id` defaults to undefined and `privacy_safe_metadata`
 * defaults to an empty object.
 */
export function makeHookEvent(
  params: Omit<NormalizedHookEvent, "privacy_safe_metadata"> &
    Partial<Pick<NormalizedHookEvent, "privacy_safe_metadata">>,
): NormalizedHookEvent {
  return {
    privacy_safe_metadata: {},
    ...params,
  };
}

// ---------------------------------------------------------------------------
// Hook-specific source payload shapes
//
// These model the raw JSON payloads that Claude Code delivers to hook scripts
// via stdin. They are the *input* side of the adapter boundary; nothing in
// these interfaces is forwarded to the backend except what is explicitly
// copied into `privacy_safe_metadata`.
//
// Privacy invariants:
//   * `transcript_path` and `cwd` are present in real payloads but must
//     NOT be forwarded — they are filesystem paths that can identify the user.
//   * `prompt` (UserPromptSubmit) is present in real payloads but MUST be
//     ignored entirely — it is the raw prompt text the user typed.
//   * Raw Claude session UUIDs are only used to look up the Musclemon
//     session_id via the local mapping file; they are not forwarded.
// ---------------------------------------------------------------------------

/**
 * Raw stdin payload delivered by Claude Code for the `Stop` hook event.
 *
 * Adapters read `session_id` and `endedAt`/`ended_at` from this shape and
 * MUST NOT forward `transcript_path`, `cwd`, or any other path/file fields.
 */
export interface ClaudeCodeStopPayload {
  /** Claude Code's internal session identifier (may not be a UUID v4). */
  session_id: string;
  /** Always `"Stop"` for this hook type. */
  hook_event_name: "Stop";
  /**
   * ISO 8601 UTC timestamp when the session ended, preferred spelling.
   * Falls back to `ended_at`, then to `clock.now()` if both absent/invalid.
   */
  endedAt?: string;
  /** Alternative spelling accepted defensively. */
  ended_at?: string;
  /**
   * Whether the Stop hook is currently active (controls Claude's blocking
   * behaviour). Read-only from the hook's perspective; not forwarded.
   */
  stop_hook_active?: boolean;
  // transcript_path and cwd are intentionally omitted — they are filesystem
  // paths and must never leave the device.
}

/**
 * Raw stdin payload delivered by Claude Code for the `UserPromptSubmit` hook.
 *
 * Adapters read `session_id` and the optional timestamp from this shape.
 * The `prompt` field is EXPLICITLY PROHIBITED from being read or forwarded.
 */
export interface ClaudeCodeUserPromptSubmitPayload {
  /** Claude Code's internal session identifier (may not be a UUID v4). */
  session_id: string;
  /** Always `"UserPromptSubmit"` for this hook type. */
  hook_event_name: "UserPromptSubmit";
  /**
   * ISO 8601 UTC timestamp when the prompt was submitted, preferred spelling.
   * Falls back to `submitted_at`, then to `clock.now()` if both absent/invalid.
   */
  submittedAt?: string;
  /** Alternative spelling accepted defensively. */
  submitted_at?: string;
  // `prompt` is intentionally omitted — it is raw user text and a
  // prohibited_media_artifact under the Seed privacy policy. Adapters
  // must never read or log it.
  // `transcript_path` and `cwd` are similarly omitted for the same reason.
}

// ---------------------------------------------------------------------------
// Hook-specific normalized event types
//
// These narrow `NormalizedHookEvent` to the concrete (source_event_name,
// normalized_event_type, privacy_safe_metadata) shapes emitted by each
// Claude Code hook. Backend consumers can discriminate on
// `normalized_event_type` without inspecting `source_event_name`.
// ---------------------------------------------------------------------------

/**
 * Privacy-safe metadata carried by a Stop-normalized event.
 *
 * Allowed fields are the minimum needed to reconstruct trigger state on the
 * backend. File paths, prompt text, and session-level counters that could
 * fingerprint a user are explicitly excluded.
 */
export interface StopHookMetadata extends PrivacySafeMetadata {
  /**
   * Whether the Claude `stop_hook_active` flag was set at emission time.
   * Useful for correlating with stop-hook blocking decisions on the backend.
   */
  stop_hook_active?: boolean;
}

/**
 * Privacy-safe metadata carried by a UserPromptSubmit-normalized event.
 *
 * `turn_count` is the locally accumulated monotonic counter for this
 * Musclemon session (not the raw Claude turn index).
 */
export interface UserPromptSubmitHookMetadata extends PrivacySafeMetadata {
  /**
   * Locally accumulated turn count for the Musclemon session at the time
   * this event was emitted. Backend uses this to evaluate the turn-count
   * trigger (disabled by default per Seed policy).
   */
  turn_count: number;
  /**
   * ISO 8601 UTC timestamp of the first UserPromptSubmit event for this
   * session — i.e. when the session effectively started from the backend's
   * perspective. Present only when the adapter has a reliable record.
   */
  session_started_at?: string;
}

/**
 * A `NormalizedHookEvent` narrowed to the Claude Code `Stop` hook.
 *
 * `source_event_name` is always `"Stop"` and `normalized_event_type` is
 * always `"session_end"`, enabling exhaustive discrimination at consumers.
 *
 * Note: `source` is `HookEventSource` (not hardcoded to `"claude_code"`)
 * because future source adapters could emit the same normalized shape.
 * Callers that need the exact Claude Code wire form should assert
 * `event.source === "claude_code"` explicitly.
 */
export interface StopHookNormalizedEvent
  extends Omit<NormalizedHookEvent, "source_event_name" | "normalized_event_type" | "privacy_safe_metadata"> {
  source_event_name: "Stop";
  normalized_event_type: "session_end";
  privacy_safe_metadata: StopHookMetadata;
}

/**
 * A `NormalizedHookEvent` narrowed to the Claude Code `UserPromptSubmit` hook.
 *
 * `source_event_name` is always `"UserPromptSubmit"` and
 * `normalized_event_type` is always `"turn_start"`. The `turn_id` field
 * is present here because every prompt submission begins a new turn.
 */
export interface UserPromptSubmitHookNormalizedEvent
  extends Omit<NormalizedHookEvent, "source_event_name" | "normalized_event_type" | "privacy_safe_metadata"> {
  source_event_name: "UserPromptSubmit";
  normalized_event_type: "turn_start";
  privacy_safe_metadata: UserPromptSubmitHookMetadata;
}

// ---------------------------------------------------------------------------
// Typed construction helpers for specific hook events
// ---------------------------------------------------------------------------

/**
 * Build a typed `StopHookNormalizedEvent`. Defaults `privacy_safe_metadata`
 * to an empty `StopHookMetadata`-compatible object if not supplied.
 */
export function makeStopHookEvent(
  params: Omit<StopHookNormalizedEvent, "source_event_name" | "normalized_event_type" | "privacy_safe_metadata"> &
    Partial<Pick<StopHookNormalizedEvent, "privacy_safe_metadata">>,
): StopHookNormalizedEvent {
  return {
    privacy_safe_metadata: {} as StopHookMetadata,
    ...params,
    source_event_name: "Stop",
    normalized_event_type: "session_end",
  };
}

/**
 * Build a typed `UserPromptSubmitHookNormalizedEvent`. The caller must supply
 * `turn_count` inside `privacy_safe_metadata` as it is required by the schema.
 */
export function makeUserPromptSubmitHookEvent(
  params: Omit<UserPromptSubmitHookNormalizedEvent, "source_event_name" | "normalized_event_type">,
): UserPromptSubmitHookNormalizedEvent {
  return {
    ...params,
    source_event_name: "UserPromptSubmit",
    normalized_event_type: "turn_start",
  };
}
