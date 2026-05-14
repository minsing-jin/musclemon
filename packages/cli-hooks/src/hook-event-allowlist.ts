/**
 * CLI Hook Adapter Event Allowlist
 *
 * This module is the single source of truth for which fields the Musclemon
 * CLI hook adapters (Claude Code and Codex CLI) are permitted to read from
 * raw vendor event payloads.
 *
 * Design goals:
 *  1. **Explicit enumeration**: every permitted field is named here with its
 *     expected type, constraints, and privacy classification.
 *  2. **Typed constants**: the allowlists are `as const` objects so callers
 *     get autocomplete and can iterate over the key set at runtime.
 *  3. **No magic reading**: adapter code must extract only fields whose keys
 *     appear in the relevant allowlist constant. Unknown keys are ignored.
 *  4. **Privacy enforcement**: fields marked `privacySensitive: true` may only
 *     be processed client-side (e.g. hashed); they must never appear in any
 *     outbound network payload in their raw form.
 *
 * Domain mapping (Seed ontology):
 *  - `normalized_hook_event` → `NormalizedHookEvent` (the output shape)
 *  - `prohibited_media_artifact` → `PROHIBITED_RAW_FIELDS` (the deny list)
 *  - `coding_session` session identifiers → `session_id` / `thread-id` fields
 *
 * Related files:
 *  - `packages/cli-hooks/src/pipeline.ts` — consumes `NormalizedHookEvent`
 *  - `packages/cli-hooks/src/adapters/codex-event.ts` — Codex parser (must
 *    only read fields listed in `CODEX_MODERN_PERMITTED_FIELDS` /
 *    `CODEX_LEGACY_PERMITTED_FIELDS`)
 *  - `packages/shared/src/session.ts` — canonical session record schema
 */

// ---------------------------------------------------------------------------
// Field specification types
// ---------------------------------------------------------------------------

/**
 * Primitive type tags used to describe each allowlisted field.
 *
 * - `string_nonempty`  — non-empty string (length >= 1)
 * - `string_iso_utc`   — ISO 8601 UTC timestamp ending in `Z`
 *                         (validated by `isIsoUtcTimestamp` in wire.ts)
 * - `string`           — any string, including empty
 * - `string_enum`      — string whose value must be one of a fixed set
 *                         (the valid values are listed in `enumValues`)
 */
export type HookFieldType =
  | "string_nonempty"
  | "string_iso_utc"
  | "string"
  | "string_enum";

/**
 * Specification for a single permitted field in a CLI hook event payload.
 */
export interface HookFieldSpec {
  /** Expected primitive type and format of the field value. */
  readonly type: HookFieldType;
  /** Whether the field MUST be present for the event to be processable. */
  readonly required: boolean;
  /**
   * Maximum allowed string length (inclusive). Adapters must reject or
   * truncate values that exceed this limit before any downstream use.
   * Omit only when `type` is `string` and no bound is appropriate.
   */
  readonly maxLength?: number;
  /**
   * If `type` is `string_enum`, the exhaustive list of accepted values.
   * Any other string value must be treated as unknown and ignored.
   */
  readonly enumValues?: readonly string[];
  /**
   * When `true` the field carries user-generated content that is
   * privacy-sensitive and **may only be processed client-side** (e.g.
   * hashed with SHA-256). The raw value must never appear in any outbound
   * network payload. Adapters must pass the value through `hashPromptText`
   * (wire.ts) before including a derived form in any API call.
   */
  readonly privacySensitive?: true;
  /** Human-readable description for auditing and documentation. */
  readonly description: string;
}

// ---------------------------------------------------------------------------
// Claude Code — permitted raw payload fields
// ---------------------------------------------------------------------------

/**
 * Fields that the Claude Code `Stop` hook adapter is permitted to read
 * from the raw stdin JSON payload.
 *
 * Claude Code `Stop` payload reference (as of claude-code ≥ 0.2):
 *   { session_id, ended_at?, endedAt?, transcript_path?, … }
 *
 * Fields not listed here (e.g. `transcript_path`, `cost_usd`,
 * `num_turns`) MUST be ignored by the adapter.
 */
export const CLAUDE_CODE_STOP_PERMITTED_FIELDS = {
  session_id: {
    type: "string_nonempty",
    required: true,
    maxLength: 256,
    description:
      "Claude Code session identifier. Opaque string assigned by Claude Code; " +
      "mapped to a Musclemon session UUID by the local state file.",
  },
  ended_at: {
    type: "string_iso_utc",
    required: false,
    description:
      "ISO 8601 UTC timestamp at which the session ended (snake_case variant). " +
      "Falls back to clock.now() when absent.",
  },
  endedAt: {
    type: "string_iso_utc",
    required: false,
    description:
      "ISO 8601 UTC timestamp at which the session ended (camelCase variant). " +
      "Falls back to clock.now() when absent.",
  },
} as const satisfies Record<string, HookFieldSpec>;

/** Union of field keys that the Claude Code Stop adapter may access. */
export type ClaudeCodeStopPermittedKey =
  keyof typeof CLAUDE_CODE_STOP_PERMITTED_FIELDS;

/**
 * Fields that the Claude Code `UserPromptSubmit` hook adapter is permitted
 * to read from the raw stdin JSON payload.
 *
 * Claude Code `UserPromptSubmit` payload reference:
 *   { session_id, submitted_at?, submittedAt?, … }
 *
 * Note: Claude Code does include `prompt` in this payload, but the adapter
 * deliberately does NOT extract it (no entry here). Raw prompt content
 * must never leave the device.
 */
export const CLAUDE_CODE_PROMPT_SUBMIT_PERMITTED_FIELDS = {
  session_id: {
    type: "string_nonempty",
    required: true,
    maxLength: 256,
    description:
      "Claude Code session identifier. Opaque string assigned by Claude Code.",
  },
  submitted_at: {
    type: "string_iso_utc",
    required: false,
    description:
      "ISO 8601 UTC timestamp of the prompt submission (snake_case). " +
      "Falls back to clock.now() when absent.",
  },
  submittedAt: {
    type: "string_iso_utc",
    required: false,
    description:
      "ISO 8601 UTC timestamp of the prompt submission (camelCase). " +
      "Falls back to clock.now() when absent.",
  },
} as const satisfies Record<string, HookFieldSpec>;

/** Union of field keys that the Claude Code UserPromptSubmit adapter may access. */
export type ClaudeCodePromptSubmitPermittedKey =
  keyof typeof CLAUDE_CODE_PROMPT_SUBMIT_PERMITTED_FIELDS;

// ---------------------------------------------------------------------------
// Codex CLI (modern hooks engine) — permitted raw payload fields
// ---------------------------------------------------------------------------

/**
 * Permitted event names for the Codex modern hooks engine.
 * Any value not in this set should be logged and ignored (or processed
 * with a best-effort fallback, documented per adapter).
 */
export const CODEX_MODERN_EVENT_NAMES = [
  "SessionStart",
  "UserPromptSubmit",
  "Stop",
  "PreToolUse",
  "PostToolUse",
  "PermissionRequest",
] as const;

export type CodexModernEventName = (typeof CODEX_MODERN_EVENT_NAMES)[number];

/**
 * Permitted event source discriminators for the Codex `SessionStart` event.
 */
export const CODEX_SESSION_SOURCES = ["startup", "resume", "clear"] as const;

export type CodexSessionSource = (typeof CODEX_SESSION_SOURCES)[number];

/**
 * Fields that any Codex CLI **modern hooks engine** adapter is permitted to
 * read from the raw stdin JSON payload.
 *
 * Codex modern hook payload reference (as of codex ≥ 0.3):
 *   { hook_event_name, session_id, turn_id?, model?, source?, prompt?, … }
 *
 * Fields not listed here (e.g. `cwd`, `transcript_path`, `permission_mode`,
 * `tool_input`, `tool_response`) MUST be ignored.
 */
export const CODEX_MODERN_PERMITTED_FIELDS = {
  hook_event_name: {
    type: "string_enum",
    required: false,
    maxLength: 64,
    enumValues: CODEX_MODERN_EVENT_NAMES,
    description:
      "Codex hook event name. Adapters should gate on the specific event " +
      "names they handle; unknown values are logged and ignored.",
  },
  session_id: {
    type: "string_nonempty",
    required: false,
    maxLength: 256,
    description:
      "Codex session identifier (modern surface). Opaque string; mapped to a " +
      "Musclemon session UUID by the local state file.",
  },
  turn_id: {
    type: "string_nonempty",
    required: false,
    maxLength: 256,
    description:
      "Codex turn identifier. Used for deduplication and turn-count tracking; " +
      "never forwarded to the backend in raw form.",
  },
  model: {
    type: "string_nonempty",
    required: false,
    maxLength: 128,
    description:
      "Model slug (e.g. 'gpt-5'). Privacy-safe; may be stored locally for " +
      "user context display but is not forwarded to the Musclemon backend.",
  },
  source: {
    type: "string_enum",
    required: false,
    maxLength: 32,
    enumValues: CODEX_SESSION_SOURCES,
    description:
      "SessionStart source discriminator ('startup' | 'resume' | 'clear'). " +
      "Only meaningful when hook_event_name === 'SessionStart'.",
  },
  prompt: {
    type: "string",
    required: false,
    privacySensitive: true,
    description:
      "Raw prompt text from the user. PRIVACY-SENSITIVE: must only be read " +
      "client-side to compute a SHA-256 hash via hashPromptText() (wire.ts). " +
      "The raw value must never appear in any network payload or log output.",
  },
} as const satisfies Record<string, HookFieldSpec>;

/** Union of field keys that Codex modern adapters may access. */
export type CodexModernPermittedKey =
  keyof typeof CODEX_MODERN_PERMITTED_FIELDS;

// ---------------------------------------------------------------------------
// Codex CLI (legacy notify program) — permitted raw payload fields
// ---------------------------------------------------------------------------

/**
 * Fields that any Codex CLI **legacy notify program** adapter is permitted to
 * read from the final argv JSON argument.
 *
 * Codex legacy notify payload reference:
 *   { "type": "agent-turn-complete", "thread-id": "…", "turn-id"?: "…" }
 *
 * The legacy surface nulls stdin/stdout/stderr, so all data arrives via argv.
 * Fields not listed here MUST be ignored.
 */
export const CODEX_LEGACY_PERMITTED_FIELDS = {
  type: {
    type: "string_enum",
    required: true,
    maxLength: 64,
    enumValues: ["agent-turn-complete"] as const,
    description:
      "Legacy event type. Currently only 'agent-turn-complete' is emitted " +
      "by the Codex notify program.",
  },
  "thread-id": {
    type: "string_nonempty",
    required: true,
    maxLength: 256,
    description:
      "Legacy Codex session identifier (kebab-case). Equivalent to " +
      "`session_id` in the modern surface.",
  },
  "turn-id": {
    type: "string_nonempty",
    required: false,
    maxLength: 256,
    description:
      "Legacy Codex turn identifier (kebab-case). Equivalent to `turn_id` " +
      "in the modern surface.",
  },
} as const satisfies Record<string, HookFieldSpec>;

/** Union of field keys that Codex legacy adapters may access. */
export type CodexLegacyPermittedKey =
  keyof typeof CODEX_LEGACY_PERMITTED_FIELDS;

// ---------------------------------------------------------------------------
// Normalized hook event — canonical output shape
// ---------------------------------------------------------------------------

/**
 * Normalized event types produced by all CLI hook adapters.
 *
 * Adapters map vendor-specific event names (`hook_event_name`, `type`) to
 * one of these canonical types before handing off to the pipeline.
 */
export const NORMALIZED_EVENT_TYPES = [
  "session_start",
  "session_end",
  "heartbeat",
] as const;

export type NormalizedEventType = (typeof NORMALIZED_EVENT_TYPES)[number];

/**
 * Hook adapter sources. Mirrors `SessionSource` in `packages/shared/src/session.ts`
 * but scoped to the adapters that can emit hook events.
 */
export const HOOK_ADAPTER_SOURCES = ["claude_code", "codex_cli"] as const;

export type HookAdapterSource = (typeof HOOK_ADAPTER_SOURCES)[number];

/**
 * Canonical normalized hook event — the output contract that every CLI hook
 * adapter MUST produce before calling the shared pipeline.
 *
 * Constraints:
 *  - `sessionId` is the Musclemon session UUID (not the vendor session id).
 *    The adapter resolves or creates the mapping before building this struct.
 *  - `sourceSessionId` is the raw vendor session id, retained for logging.
 *  - `timestamp` must be a valid ISO 8601 UTC string (validated before this
 *    struct is constructed; use `isIsoUtcTimestamp` from wire.ts).
 *  - `promptHash`, when present, MUST be the output of `hashPromptText`.
 *    A raw prompt string is NEVER permitted in this field.
 */
export interface NormalizedHookEvent {
  /** Which CLI adapter produced this event. */
  readonly source: HookAdapterSource;
  /**
   * Vendor-specific event name exactly as it appeared in the payload.
   * Preserved for observability (logs, backend event metadata).
   * Examples: "UserPromptSubmit", "Stop", "agent-turn-complete".
   */
  readonly sourceEventName: string;
  /** Canonical event type after adapter normalization. */
  readonly normalizedEventType: NormalizedEventType;
  /**
   * Raw vendor session identifier, retained for logging and state-file
   * lookups. Never sent to the backend API directly — use `sessionId`.
   */
  readonly sourceSessionId: string;
  /**
   * ISO 8601 UTC timestamp for the event (session start, activity, or end).
   * Always present; adapters fall back to `clock.now()` when the payload
   * omits a timestamp.
   */
  readonly timestamp: string;
  /**
   * SHA-256 hash of the user's prompt text, formatted as `sha256:<hex>`.
   * `null` when the payload had no prompt or the prompt was empty.
   * Raw prompt text must NEVER appear here.
   */
  readonly promptHash: string | null;
  /**
   * Model slug from the vendor payload (e.g. "gpt-5", "claude-sonnet-4-5").
   * `null` when absent. Stored locally for user context; not forwarded to the
   * Musclemon backend API.
   */
  readonly model: string | null;
  /**
   * Codex SessionStart source discriminator ("startup" | "resume" | "clear").
   * `null` for non-SessionStart events and all Claude Code events.
   */
  readonly codexSessionSource: string | null;
}

// ---------------------------------------------------------------------------
// Prohibited raw fields — explicit deny list
// ---------------------------------------------------------------------------

/**
 * Raw payload field names that CLI hook adapters MUST NEVER read or forward.
 *
 * Any vendor payload key that matches an entry in this list must be silently
 * ignored. Adding a field to this list is a hard contract: no adapter code
 * may access it, regardless of what the vendor API emits.
 *
 * Rationale for each group:
 *  - Workspace/path fields: absolute paths are PII under the privacy policy.
 *  - Transcript/content fields: contain raw user and assistant text.
 *  - Tool interaction fields: may contain sensitive code, secrets, or commands.
 *  - Media/biometric fields: camera data; prohibited by the camera privacy
 *    constraint (all raw media must remain client-side only).
 */
export const PROHIBITED_RAW_FIELDS = [
  // Workspace and filesystem paths (PII)
  "cwd",
  "working_directory",
  "workspace_path",
  "project_dir",
  "repo_path",
  // Transcript and raw content
  "transcript_path",
  "transcript",
  "last_assistant_message",
  "assistant_message",
  "response_text",
  // Tool interaction fields
  "tool_input",
  "tool_response",
  "tool_result",
  "tool_call",
  "tool_args",
  // Media and biometric fields (camera privacy constraint)
  "video",
  "image",
  "frame",
  "camera_frame",
  "landmark",
  "pose_data",
  "biometric",
  "raw_media",
] as const;

export type ProhibitedRawField = (typeof PROHIBITED_RAW_FIELDS)[number];

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

/**
 * Returns `true` if `key` is an explicitly permitted field for the given
 * allowlist, `false` otherwise.
 *
 * Use this in adapters to guard field access:
 * ```ts
 * if (isPermittedField(CODEX_MODERN_PERMITTED_FIELDS, "hook_event_name")) {
 *   const name = obj["hook_event_name"];
 * }
 * ```
 */
export function isPermittedField(
  allowlist: Record<string, HookFieldSpec>,
  key: string,
): key is string {
  return Object.prototype.hasOwnProperty.call(allowlist, key);
}

/**
 * Returns `true` if `key` appears in the prohibited fields list.
 * Adapters should use this as a guard before accessing any raw payload field
 * that was not explicitly expected.
 */
export function isProhibitedField(key: string): key is ProhibitedRawField {
  return (PROHIBITED_RAW_FIELDS as readonly string[]).includes(key);
}

/**
 * Extract only the permitted fields from a raw event object.
 * Keys not present in `allowlist` are silently dropped.
 * Keys present in `PROHIBITED_RAW_FIELDS` are also dropped (even if they
 * somehow appeared in the allowlist — defence-in-depth).
 *
 * Returns a plain object containing only allowed key/value pairs with their
 * raw (unvalidated) values. Callers must validate types using the field specs.
 */
export function extractPermittedFields(
  raw: Record<string, unknown>,
  allowlist: Record<string, HookFieldSpec>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(allowlist)) {
    if (isProhibitedField(key)) continue; // defence-in-depth
    if (Object.prototype.hasOwnProperty.call(raw, key)) {
      result[key] = raw[key];
    }
  }
  return result;
}
