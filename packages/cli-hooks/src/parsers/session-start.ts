/**
 * SessionStart Hook Event Parser
 *
 * Pure functions that accept raw hook JSON payloads from the Codex CLI and
 * map them to canonical `NormalizedHookEvent` records with
 * `normalizedEventType: "session_start"`.
 *
 * Design contract (Seed ontology — normalized_hook_event):
 *  - `source`              : always "codex_cli" (only Codex emits SessionStart)
 *  - `sourceEventName`     : vendor event name preserved verbatim; defaults to
 *                            "SessionStart" when `hook_event_name` is absent
 *  - `normalizedEventType` : always "session_start"
 *  - `sourceSessionId`     : raw Codex session_id (not a Musclemon UUID)
 *  - `timestamp`           : ISO 8601 UTC stamped from clock.now() (Codex
 *                            SessionStart payloads do not include a timestamp)
 *  - `promptHash`          : always null (SessionStart events carry no prompt)
 *  - `model`               : model slug when present; null otherwise
 *  - `codexSessionSource`  : Codex session discriminator ("startup" | "resume"
 *                            | "clear") when present; null otherwise
 *
 * Privacy invariants:
 *  - `cwd`, `transcript_path`, and `permission_mode` are present in the real
 *    Codex SessionStart payload but are explicitly NOT read here. They must
 *    never appear in any outbound network payload or in the NormalizedHookEvent.
 *  - Only `session_id`, `hook_event_name`, `source`, and `model` are extracted,
 *    all of which are privacy-safe per the `CODEX_MODERN_PERMITTED_FIELDS`
 *    allowlist definition.
 *
 * Note on Claude Code:
 *  Claude Code does not emit a SessionStart hook event; this module is
 *  Codex-only. The coding_session lifecycle for Claude Code is inferred from
 *  UserPromptSubmit and Stop hooks.
 *
 * Related files:
 *  - `../hook-event-allowlist.ts` — allowlist constants and NormalizedHookEvent
 *  - `../adapter-boundary-filter.ts` — filterHookPayload (allowlist enforcer)
 *  - `../wire.ts` — formatIsoUtc
 *  - `../adapters/codex-cli-session-start.ts` — full adapter (reads stdin)
 */

import { filterHookPayload } from "../adapter-boundary-filter.js";
import {
  CODEX_MODERN_PERMITTED_FIELDS,
  CODEX_SESSION_SOURCES,
  type NormalizedHookEvent,
} from "../hook-event-allowlist.js";
import type { Clock } from "../post-end.js";
import { formatIsoUtc } from "../wire.js";

// ---------------------------------------------------------------------------
// Codex CLI (modern hooks engine) — SessionStart parser
// ---------------------------------------------------------------------------

/**
 * Parse a raw Codex CLI **modern hooks engine** `SessionStart` payload into a
 * canonical `NormalizedHookEvent`.
 *
 * Permitted fields (from `CODEX_MODERN_PERMITTED_FIELDS`):
 *  - `session_id`      (optional in allowlist, required here) — vendor id
 *  - `hook_event_name` (optional) — preserved as sourceEventName
 *  - `source`          (optional) — Codex session discriminator; preserved
 *                                    as codexSessionSource when valid
 *  - `model`           (optional) — model slug; stored locally only
 *
 * Codex SessionStart payloads do not include a start timestamp; `timestamp`
 * is always `formatIsoUtc(clock.now())`.
 *
 * Returns `undefined` if `session_id` is absent, empty, or exceeds the
 * 256-character maximum defined in `CODEX_MODERN_PERMITTED_FIELDS`.
 *
 * @param raw   Parsed JSON object from the Codex SessionStart hook stdin.
 *              Must be a plain, non-null, non-array object.
 * @param clock Monotonic clock used to stamp the event timestamp.
 */
export function parseCodexCliSessionStart(
  raw: Record<string, unknown>,
  clock: Clock,
): NormalizedHookEvent | undefined {
  const { fields } = filterHookPayload(raw, CODEX_MODERN_PERMITTED_FIELDS);

  // session_id is optional in the Codex modern allowlist but is required to
  // produce a valid session_start event — without it we cannot route to a
  // session.
  const sessionId = fields["session_id"];
  if (typeof sessionId !== "string" || sessionId.length === 0) {
    return undefined;
  }

  // Codex SessionStart payloads do not include a start timestamp; always
  // stamp with now() so downstream consumers have a consistent timestamp.
  const timestamp = formatIsoUtc(clock.now());

  // Preserve the vendor event name where present; default to the canonical
  // name so downstream consumers always have a meaningful sourceEventName.
  const sourceEventName =
    typeof fields["hook_event_name"] === "string" &&
    (fields["hook_event_name"] as string).length > 0
      ? (fields["hook_event_name"] as string)
      : "SessionStart";

  // Extract model slug — privacy-safe, stored locally for user context only;
  // not forwarded to the Musclemon backend API.
  const model =
    typeof fields["model"] === "string" &&
    (fields["model"] as string).length > 0
      ? (fields["model"] as string)
      : null;

  // Extract the Codex session source discriminator ("startup" | "resume" |
  // "clear"). The allowlist validates that it is one of the enum values;
  // any invalid or absent value is already dropped by filterHookPayload.
  const rawSource = fields["source"];
  const codexSessionSource =
    typeof rawSource === "string" &&
    (CODEX_SESSION_SOURCES as readonly string[]).includes(rawSource)
      ? rawSource
      : null;

  return {
    source: "codex_cli",
    sourceEventName,
    normalizedEventType: "session_start",
    sourceSessionId: sessionId,
    timestamp,
    // SessionStart events carry no prompt text; promptHash is always null.
    promptHash: null,
    model,
    codexSessionSource,
  };
}
