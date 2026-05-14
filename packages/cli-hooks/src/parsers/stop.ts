/**
 * Stop Hook Event Parser
 *
 * Pure functions that accept already-parsed hook JSON payloads from Claude Code
 * or the Codex CLI and map them to canonical `NormalizedHookEvent` records with
 * `normalizedEventType: "session_end"`.
 *
 * Design contract (Seed ontology — normalized_hook_event):
 *  - `source`              : which CLI adapter emitted the event
 *  - `sourceEventName`     : vendor event name preserved verbatim
 *  - `normalizedEventType` : always "session_end" for Stop events
 *  - `sourceSessionId`     : raw vendor session id (not a Musclemon UUID)
 *  - `timestamp`           : ISO 8601 UTC; falls back to clock.now()
 *  - `promptHash`          : always null (Stop events carry no prompt text)
 *  - `model`               : always null (Stop events carry no model field)
 *  - `codexSessionSource`  : always null (only set on SessionStart events)
 *
 * Privacy invariants:
 *  - Claude Code: only `session_id`, `endedAt`, and `ended_at` are read.
 *    Prohibited fields (`cwd`, `transcript_path`, etc.) are stripped by the
 *    allowlist before these parsers are invoked.
 *  - Codex CLI (modern): only `session_id` is read; `last_assistant_message`
 *    and other sensitive fields are never accessed.
 *  - Codex CLI (legacy): only `thread-id` is read; `input-messages` and
 *    `last-assistant-message` are explicitly ignored.
 *
 * Related files:
 *  - `../hook-event-allowlist.ts` — allowlist constants and NormalizedHookEvent
 *  - `../adapter-boundary-filter.ts` — filterHookPayload (allowlist enforcer)
 *  - `../wire.ts` — formatIsoUtc, isIsoUtcTimestamp
 *  - `../adapters/claude-code-stop.ts` — full adapter (reads stdin, calls pipeline)
 *  - `../adapters/codex-cli-stop.ts`  — full adapter (reads stdin/argv, calls pipeline)
 */

import { filterHookPayload } from "../adapter-boundary-filter.js";
import {
  CLAUDE_CODE_STOP_PERMITTED_FIELDS,
  CODEX_MODERN_PERMITTED_FIELDS,
  type NormalizedHookEvent,
} from "../hook-event-allowlist.js";
import type { Clock } from "../post-end.js";
import { formatIsoUtc, isIsoUtcTimestamp } from "../wire.js";

// ---------------------------------------------------------------------------
// Claude Code — Stop parser
// ---------------------------------------------------------------------------

/**
 * Parse an already-decoded Claude Code `Stop` hook payload object into a
 * canonical `NormalizedHookEvent`.
 *
 * Permitted fields (from `CLAUDE_CODE_STOP_PERMITTED_FIELDS`):
 *  - `session_id`  (required) — vendor session id
 *  - `endedAt`     (optional) — ISO UTC timestamp (camelCase); tried first
 *  - `ended_at`    (optional) — ISO UTC timestamp (snake_case); tried second
 *
 * Returns `undefined` if `session_id` is missing, empty, or exceeds the
 * 256-character maximum.
 *
 * @param raw   Parsed JSON object from the Claude Code Stop hook stdin.
 *              Must be a plain, non-null, non-array object.
 * @param clock Monotonic clock used as timestamp fallback when both
 *              timestamp fields are absent or invalid.
 */
export function parseClaudeCodeStop(
  raw: Record<string, unknown>,
  clock: Clock,
): NormalizedHookEvent | undefined {
  const { fields, valid } = filterHookPayload(
    raw,
    CLAUDE_CODE_STOP_PERMITTED_FIELDS,
  );

  // `session_id` is required by the allowlist; `valid` is false when absent
  // or when it fails type/length validation.
  if (!valid) return undefined;

  const sessionId = fields["session_id"] as string;

  // Resolve the best available end timestamp.
  // camelCase `endedAt` is tried first (matches adapter precedence in the
  // existing claude-code-stop adapter).
  let timestamp: string;
  if (isIsoUtcTimestamp(fields["endedAt"])) {
    timestamp = fields["endedAt"] as string;
  } else if (isIsoUtcTimestamp(fields["ended_at"])) {
    timestamp = fields["ended_at"] as string;
  } else {
    timestamp = formatIsoUtc(clock.now());
  }

  return {
    source: "claude_code",
    sourceEventName: "Stop",
    normalizedEventType: "session_end",
    sourceSessionId: sessionId,
    timestamp,
    promptHash: null, // Stop events carry no prompt text
    model: null,      // Stop events carry no model field
    codexSessionSource: null, // Not applicable to Claude Code events
  };
}

// ---------------------------------------------------------------------------
// Codex CLI (modern hooks engine) — Stop parser
// ---------------------------------------------------------------------------

/**
 * Parse an already-decoded Codex CLI **modern hooks engine** `Stop` payload
 * into a canonical `NormalizedHookEvent`.
 *
 * Permitted fields (from `CODEX_MODERN_PERMITTED_FIELDS`):
 *  - `session_id`      (optional in allowlist, required here) — vendor id
 *  - `hook_event_name` (optional) — preserved as sourceEventName
 *
 * Codex modern Stop events do not include an end timestamp, so `timestamp`
 * is always `formatIsoUtc(clock.now())`.
 *
 * Returns `undefined` if `session_id` is absent or empty.
 *
 * @param raw   Parsed JSON object from the Codex Stop hook stdin.
 *              Must be a plain, non-null, non-array object.
 * @param clock Monotonic clock used to stamp the event timestamp.
 */
export function parseCodexCliModernStop(
  raw: Record<string, unknown>,
  clock: Clock,
): NormalizedHookEvent | undefined {
  const { fields } = filterHookPayload(raw, CODEX_MODERN_PERMITTED_FIELDS);

  // session_id is optional in the Codex modern allowlist but is required to
  // produce a valid session_end event — without it we cannot route to a session.
  const sessionId = fields["session_id"];
  if (typeof sessionId !== "string" || sessionId.length === 0) {
    return undefined;
  }

  // Codex modern Stop does not emit a timestamp; always stamp with now().
  const timestamp = formatIsoUtc(clock.now());

  // Preserve the vendor event name where present; default to "Stop".
  const sourceEventName =
    typeof fields["hook_event_name"] === "string" &&
    (fields["hook_event_name"] as string).length > 0
      ? (fields["hook_event_name"] as string)
      : "Stop";

  return {
    source: "codex_cli",
    sourceEventName,
    normalizedEventType: "session_end",
    sourceSessionId: sessionId,
    timestamp,
    promptHash: null, // Stop events carry no prompt text
    model: null,      // Stop events do not include a model field
    codexSessionSource: null, // Only meaningful on SessionStart events
  };
}

// ---------------------------------------------------------------------------
// Codex CLI (legacy notify program) — Stop parser
// ---------------------------------------------------------------------------

/** Minimal subset of the legacy notify payload that the Stop parser reads. */
interface LegacyStopPayload {
  type?: unknown;
  "thread-id"?: unknown;
}

/**
 * Parse an already-decoded Codex CLI **legacy notify** `agent-turn-complete`
 * payload into a canonical `NormalizedHookEvent`.
 *
 * The legacy surface passes JSON as the final argv element; stdin is nulled.
 * Only `type` and `thread-id` are read; all other fields (including
 * `input-messages` and `last-assistant-message`) are explicitly ignored.
 *
 * Returns `undefined` if `thread-id` is absent or empty, or if `type` is
 * not the expected `"agent-turn-complete"` string.
 *
 * @param raw   Parsed JSON object from the last argv element.
 *              Must be a plain, non-null, non-array object.
 * @param clock Monotonic clock used to stamp the event timestamp.
 */
export function parseCodexCliLegacyStop(
  raw: Record<string, unknown>,
  clock: Clock,
): NormalizedHookEvent | undefined {
  const payload = raw as LegacyStopPayload;

  // Validate the event type discriminator.
  if (payload.type !== "agent-turn-complete") return undefined;

  const threadId = payload["thread-id"];
  if (typeof threadId !== "string" || threadId.length === 0) return undefined;

  return {
    source: "codex_cli",
    sourceEventName: "agent-turn-complete",
    normalizedEventType: "session_end",
    sourceSessionId: threadId,
    timestamp: formatIsoUtc(clock.now()),
    promptHash: null, // Legacy notify carries no prompt to hash
    model: null,      // Legacy notify does not include a model field
    codexSessionSource: null, // Only meaningful on SessionStart events
  };
}
