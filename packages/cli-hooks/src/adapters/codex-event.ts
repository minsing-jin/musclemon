// Codex CLI ships two coexisting hook surfaces (see
// `README-codex-hook-surface.md`):
//
//  - **Modern hooks engine** (`[hooks]` in `config.toml` or `hooks.json`):
//    snake_case JSON object on **stdin**. Events: `PreToolUse`,
//    `PermissionRequest`, `PostToolUse`, `SessionStart`, `UserPromptSubmit`,
//    `Stop`. Identifies session via `session_id`.
//
//  - **Legacy `notify` program** (`notify = [...]` in `config.toml`):
//    kebab-case JSON object appended as the **final argv argument**;
//    stdin/stdout/stderr are nulled. Sole event: `agent-turn-complete`.
//    Identifies session via `thread-id`.
//
// Both can be wired to the same Musclemon adapter — what differs is parsing.
// This module hides that difference behind ``parseCodexEvent``.
//
// Privacy posture mirrors the Claude adapter: only privacy-safe fields are
// extracted. Prompt content is read only for local hashing and must never be
// forwarded raw. Last assistant messages, transcript paths, tool inputs, tool
// responses, and CWDs are **never** read.

import { filterHookPayload } from "../adapter-boundary-filter.js";
import {
  CODEX_LEGACY_PERMITTED_FIELDS,
  CODEX_MODERN_PERMITTED_FIELDS,
} from "../hook-event-allowlist.js";

export type CodexEventSource = "modern" | "legacy_notify";

export interface ParsedCodexEvent {
  /** Which Codex hook surface emitted the event. */
  source: CodexEventSource;
  /**
   * Codex hook event name verbatim. ``""`` if the payload omitted it.
   * Modern values: ``Stop``, ``UserPromptSubmit``, ``PreToolUse``, etc.
   * Legacy value: ``agent-turn-complete``.
   */
  eventName: string;
  /** Normalized Codex session id (``session_id`` or ``thread-id``). */
  sessionId?: string;
  /** Optional Codex turn id (``turn_id`` or ``turn-id``). */
  turnId?: string;
  /**
   * Raw prompt text extracted for client-side hashing ONLY.
   * Must never be forwarded to the server as-is; pass through hashPromptText()
   * before including in any network payload.
   */
  promptText?: string;
  /** The model slug from the payload (e.g. "gpt-5"). Privacy-safe. */
  model?: string;
  /**
   * The Codex SessionStart source discriminator: "startup" | "resume" | "clear".
   * Only present when eventName === "SessionStart".
   */
  codexSessionSource?: string;
}

export interface ReadCodexEventInput {
  /** Raw stdin contents. May be empty (legacy notify nulls stdin). */
  stdinText: string;
  /** ``process.argv``-shaped array. Last element holds legacy JSON if any. */
  argv: readonly string[];
}

function tryParseJsonObject(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return undefined;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function parseModern(raw: string): ParsedCodexEvent | undefined {
  const obj = tryParseJsonObject(raw);
  if (!obj) return undefined;
  const filtered = filterHookPayload(obj, CODEX_MODERN_PERMITTED_FIELDS);
  // Extract promptText for client-side hashing only; never forwarded raw.
  const rawPrompt = filtered.fields["prompt"];
  const promptText =
    typeof rawPrompt === "string" && rawPrompt.length > 0
      ? rawPrompt
      : undefined;
  return {
    source: "modern",
    eventName: (filtered.fields["hook_event_name"] as string | undefined) ?? "",
    sessionId: filtered.fields["session_id"] as string | undefined,
    turnId: filtered.fields["turn_id"] as string | undefined,
    promptText,
    model: filtered.fields["model"] as string | undefined,
    codexSessionSource: filtered.fields["source"] as string | undefined,
  };
}

function parseLegacy(raw: string): ParsedCodexEvent | undefined {
  const obj = tryParseJsonObject(raw);
  if (!obj) return undefined;
  const filtered = filterHookPayload(obj, CODEX_LEGACY_PERMITTED_FIELDS);
  return {
    source: "legacy_notify",
    eventName: (filtered.fields["type"] as string | undefined) ?? "",
    sessionId: filtered.fields["thread-id"] as string | undefined,
    turnId: filtered.fields["turn-id"] as string | undefined,
  };
}

/**
 * Parse a Codex CLI hook payload from stdin (modern) or argv (legacy notify).
 *
 * Detection rule (matches `README-codex-hook-surface.md` §8): if stdin
 * contains a non-empty JSON-looking string, parse as modern; otherwise look
 * at the last ``argv`` element and parse as legacy notify.
 *
 * Returns ``undefined`` if neither surface produced a parseable JSON object.
 */
export function parseCodexEvent(
  input: ReadCodexEventInput,
): ParsedCodexEvent | undefined {
  const stdin = input.stdinText.trim();
  if (stdin.length > 0) {
    return parseModern(stdin);
  }
  const last =
    input.argv.length > 0 ? input.argv[input.argv.length - 1] : undefined;
  if (typeof last === "string" && last.trim().length > 0) {
    return parseLegacy(last);
  }
  return undefined;
}
