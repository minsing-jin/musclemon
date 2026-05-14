/**
 * UserPromptSubmit Hook Event Parser
 *
 * Pure functions that accept raw hook JSON payloads from Claude Code or the
 * Codex CLI and map them to canonical `NormalizedHookEvent` records with
 * `normalizedEventType: "heartbeat"`.
 *
 * Design contract (Seed ontology — normalized_hook_event):
 *  - `source`              : which CLI adapter emitted the event
 *  - `sourceEventName`     : vendor event name preserved verbatim
 *  - `normalizedEventType` : always "heartbeat" for UserPromptSubmit
 *  - `sourceSessionId`     : raw vendor session id (not a Musclemon UUID)
 *  - `timestamp`           : ISO 8601 UTC; falls back to clock.now()
 *  - `promptHash`          : SHA-256 of prompt text (Codex only); never raw
 *  - `model`               : model slug where available; null otherwise
 *  - `codexSessionSource`  : null for UserPromptSubmit (only set on SessionStart)
 *
 * Privacy invariants:
 *  - Claude Code: `prompt` is deliberately absent from
 *    `CLAUDE_CODE_PROMPT_SUBMIT_PERMITTED_FIELDS`, so promptHash is always
 *    null and raw prompt content never enters this module.
 *  - Codex CLI: the `prompt` field is privacy-sensitive per the allowlist
 *    spec. It is read exactly once to compute a SHA-256 hash via
 *    `hashPromptText` (wire.ts), then discarded. The raw value never appears
 *    in the returned `NormalizedHookEvent`.
 *
 * Related files:
 *  - `../hook-event-allowlist.ts` — allowlist constants and NormalizedHookEvent
 *  - `../adapter-boundary-filter.ts` — filterHookPayload (allowlist enforcer)
 *  - `../wire.ts` — formatIsoUtc, hashPromptText, isIsoUtcTimestamp
 *  - `../pipeline.ts` — downstream consumer of NormalizedHeartbeatEvent
 */

import { filterHookPayload } from "../adapter-boundary-filter.js";
import {
  CLAUDE_CODE_PROMPT_SUBMIT_PERMITTED_FIELDS,
  CODEX_MODERN_PERMITTED_FIELDS,
  type NormalizedHookEvent,
} from "../hook-event-allowlist.js";
import type { Clock } from "../post-end.js";
import {
  formatIsoUtc,
  hashPromptText,
  isIsoUtcTimestamp,
} from "../wire.js";

// ---------------------------------------------------------------------------
// Claude Code — UserPromptSubmit parser
// ---------------------------------------------------------------------------

/**
 * Parse a raw Claude Code `UserPromptSubmit` hook stdin payload into a
 * canonical `NormalizedHookEvent`.
 *
 * Permitted fields (from `CLAUDE_CODE_PROMPT_SUBMIT_PERMITTED_FIELDS`):
 *  - `session_id`   (required) — vendor session id
 *  - `submitted_at` (optional) — ISO UTC timestamp; falls back to clock.now()
 *  - `submittedAt`  (optional) — camelCase variant of submitted_at
 *
 * Returns `undefined` if `session_id` is missing or invalid.
 *
 * @param raw   Parsed JSON object from the hook stdin. Must be a plain object.
 * @param clock Monotonic clock used for timestamp fallback.
 */
export function parseClaudeCodeUserPromptSubmit(
  raw: Record<string, unknown>,
  clock: Clock,
): NormalizedHookEvent | undefined {
  const { fields, valid } = filterHookPayload(
    raw,
    CLAUDE_CODE_PROMPT_SUBMIT_PERMITTED_FIELDS,
  );

  // `session_id` is required by the allowlist; `valid` is false when absent.
  if (!valid) return undefined;

  const sessionId = fields["session_id"] as string;

  // Prefer snake_case, then camelCase, then fall back to clock.
  let timestamp: string;
  if (isIsoUtcTimestamp(fields["submitted_at"])) {
    timestamp = fields["submitted_at"] as string;
  } else if (isIsoUtcTimestamp(fields["submittedAt"])) {
    timestamp = fields["submittedAt"] as string;
  } else {
    timestamp = formatIsoUtc(clock.now());
  }

  return {
    source: "claude_code",
    // Preserve the vendor event name exactly as specified in the payload; use
    // the canonical string when the raw payload omitted the field (which is
    // allowed — Claude Code doesn't always include hook_event_name here).
    sourceEventName: pickSourceEventName(raw) ?? "UserPromptSubmit",
    normalizedEventType: "heartbeat",
    sourceSessionId: sessionId,
    timestamp,
    // Claude Code deliberately does not expose `prompt` on UserPromptSubmit
    // (it is not in CLAUDE_CODE_PROMPT_SUBMIT_PERMITTED_FIELDS), so there is
    // no prompt text to hash.
    promptHash: null,
    model: null,
    codexSessionSource: null,
  };
}

// ---------------------------------------------------------------------------
// Codex CLI — UserPromptSubmit parser
// ---------------------------------------------------------------------------

/**
 * Parse a raw Codex CLI **modern hooks engine** `UserPromptSubmit` payload
 * into a canonical `NormalizedHookEvent`.
 *
 * Permitted fields (from `CODEX_MODERN_PERMITTED_FIELDS`):
 *  - `session_id`      (optional in allowlist, required here) — vendor id
 *  - `hook_event_name` (optional) — preserved as sourceEventName
 *  - `prompt`          (privacy-sensitive) — hashed client-side; never forwarded
 *  - `model`           (optional) — model slug, stored locally only
 *
 * Codex modern hooks do not include a submission timestamp, so `timestamp`
 * is always `formatIsoUtc(clock.now())`.
 *
 * Returns `undefined` if `session_id` is absent or empty in the filtered
 * payload (it is optional in the Codex allowlist but required for heartbeats).
 *
 * @param raw   Parsed JSON object from the hook stdin. Must be a plain object.
 * @param clock Monotonic clock used to stamp the event timestamp.
 */
export function parseCodexCliUserPromptSubmit(
  raw: Record<string, unknown>,
  clock: Clock,
): NormalizedHookEvent | undefined {
  const { fields } = filterHookPayload(raw, CODEX_MODERN_PERMITTED_FIELDS);

  // session_id is optional in the Codex modern allowlist but is required to
  // produce a valid heartbeat — without it we cannot route to a session.
  const sessionId = fields["session_id"];
  if (typeof sessionId !== "string" || sessionId.length === 0) {
    return undefined;
  }

  // Codex modern hooks do not emit a submission timestamp; stamp with now().
  const timestamp = formatIsoUtc(clock.now());

  // Privacy: hash the prompt text client-side; the raw string must never
  // leave the device. `hashPromptText` returns null for empty/absent prompts.
  const rawPrompt = fields["prompt"];
  const promptHash =
    typeof rawPrompt === "string" ? hashPromptText(rawPrompt) : null;

  const model =
    typeof fields["model"] === "string" && (fields["model"] as string).length > 0
      ? (fields["model"] as string)
      : null;

  // Preserve the vendor event name where present; default to the canonical
  // name so downstream consumers always have a meaningful sourceEventName.
  const sourceEventName =
    typeof fields["hook_event_name"] === "string" &&
    (fields["hook_event_name"] as string).length > 0
      ? (fields["hook_event_name"] as string)
      : "UserPromptSubmit";

  return {
    source: "codex_cli",
    sourceEventName,
    normalizedEventType: "heartbeat",
    sourceSessionId: sessionId,
    timestamp,
    promptHash,
    model,
    // codexSessionSource is only meaningful on SessionStart events.
    codexSessionSource: null,
  };
}

// ---------------------------------------------------------------------------
// Shared helper
// ---------------------------------------------------------------------------

/**
 * Extract `hook_event_name` from the raw payload if it is a non-empty string.
 * This is read directly from raw (not via the allowlist) because the Claude
 * Code allowlist deliberately omits it — the field is advisory metadata, not
 * a required input.
 */
function pickSourceEventName(raw: Record<string, unknown>): string | undefined {
  const v = raw["hook_event_name"];
  return typeof v === "string" && v.length > 0 ? v : undefined;
}
