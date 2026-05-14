import { argv as processArgv, stdin as processStdin, stderr } from "node:process";

import { readConfig, type Env } from "../config.js";
import {
  runSessionStartPipeline,
  type SessionStartPipelineDeps,
} from "../pipeline.js";
import type { Clock, FetchFn, Logger } from "../post-end.js";
import { formatIsoUtc } from "../wire.js";

import { parseCodexEvent } from "./codex-event.js";

// Codex's modern hooks engine fires ``SessionStart`` when a new session
// begins, when a session is resumed, or when the user clears the
// conversation. The legacy ``notify`` program has no SessionStart event;
// this adapter is modern-surface-only.
//
// Privacy posture mirrors the other adapters: only the session id and start
// timestamp are extracted. ``cwd``, ``transcript_path``, ``permission_mode``,
// and ``model`` slug (retained only locally for user context) are the only
// other fields in the real payload; none of them are forwarded to the server.
const ACCEPTED_EVENT_NAMES = new Set(["SessionStart"]);

export interface CodexSessionStartDeps {
  stdin?: AsyncIterable<Buffer | Uint8Array | string>;
  argv?: readonly string[];
  env?: Env;
  fetch?: FetchFn;
  clock?: Clock;
  log?: Logger;
}

const defaultClock: Clock = {
  now: () => Date.now(),
};

const stderrLogger: Logger = {
  error: (message) => {
    stderr.write(`${message}\n`);
  },
  warn: (message) => {
    stderr.write(`${message}\n`);
  },
};

async function readStdin(
  input: AsyncIterable<Buffer | Uint8Array | string>,
): Promise<string> {
  let text = "";
  for await (const chunk of input) {
    text +=
      typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
  }
  return text;
}

/**
 * Handle a Codex ``SessionStart`` hook event.
 *
 * Structured payload emitted (session ID, timestamp, user context):
 *  - Local: ``current-session.json`` written with status "active" and
 *    turnCount 0 so the desktop tray sees the new session immediately.
 *  - Event bus: ``POST /v1/sessions`` registers the session with the
 *    backend (skipped if MUSCLEMON_AUTH_TOKEN is absent).
 *
 * ``codexSessionSource`` ("startup" | "resume" | "clear") is logged so
 * operators can distinguish first-run from resume events in the hook log.
 *
 * Always exits 0 so the user's Codex session is never blocked by
 * Musclemon. In strict mode, transport failures return exit code 1.
 */
export async function runCodexSessionStart(
  deps: CodexSessionStartDeps = {},
): Promise<number> {
  const config = readConfig(deps.env);
  const log = deps.log ?? stderrLogger;
  const clock = deps.clock ?? defaultClock;
  const stdinText = await readStdin(deps.stdin ?? processStdin);
  const event = parseCodexEvent({
    stdinText,
    argv: deps.argv ?? processArgv,
  });

  if (!event || !event.sessionId) {
    log.error(
      "Musclemon: Codex SessionStart hook event is missing a session_id.",
    );
    return config.strict ? 1 : 0;
  }

  if (event.source === "legacy_notify") {
    // Legacy notify only emits ``agent-turn-complete``; there is no
    // SessionStart equivalent. Silently succeed so the user's config
    // (if accidentally wired) doesn't block their CLI.
    log.warn(
      "Musclemon: Codex legacy notify program does not emit SessionStart; ignoring.",
    );
    return 0;
  }

  if (event.eventName && !ACCEPTED_EVENT_NAMES.has(event.eventName)) {
    log.warn(
      `Musclemon: Codex SessionStart hook received unexpected event name '${event.eventName}'; processing as SessionStart.`,
    );
  }

  // Log the Codex session source for operator visibility.
  if (event.codexSessionSource) {
    log.warn(
      `Musclemon: Codex session ${event.sessionId} started (source: ${event.codexSessionSource}).`,
    );
  }

  // Privacy: ``cwd``, ``transcript_path``, and ``permission_mode`` are in
  // the real payload but are deliberately never read. ``model`` is
  // available but not forwarded to the server (kept in the structured event
  // type for future local-only use).
  const pipelineDeps: SessionStartPipelineDeps = {
    config,
    fetch: (deps.fetch ?? globalThis.fetch) as FetchFn,
    clock,
    log,
    mappingNotFoundMessage: (sourceSessionId) =>
      `Musclemon: no session mapping found for Codex session id ${sourceSessionId}.`,
  };

  return runSessionStartPipeline(
    {
      sourceSessionId: event.sessionId,
      startedAt: formatIsoUtc(clock.now()),
      source: "codex_cli",
      model: event.model,
      codexSessionSource: event.codexSessionSource,
    },
    pipelineDeps,
  );
}
