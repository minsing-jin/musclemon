import { argv as processArgv, stdin as processStdin, stderr } from "node:process";

import { readConfig, type Env } from "../config.js";
import type { QueueHeartbeatAppend } from "../patch-heartbeat.js";
import {
  runHeartbeatPipeline,
  type HeartbeatPipelineDeps,
} from "../pipeline.js";
import type { Clock, FetchFn, Logger } from "../post-end.js";
import { formatIsoUtc, hashPromptText } from "../wire.js";

import { parseCodexEvent } from "./codex-event.js";

// Codex's modern hooks engine fires ``UserPromptSubmit`` when a new turn
// begins. The legacy ``notify`` program has no equivalent — its sole event is
// ``agent-turn-complete``, which is end-of-turn — so this adapter accepts only
// the modern surface.
const ACCEPTED_EVENT_NAMES = new Set(["UserPromptSubmit"]);

export interface CodexPromptSubmitDeps {
  stdin?: AsyncIterable<Buffer | Uint8Array | string>;
  argv?: readonly string[];
  env?: Env;
  fetch?: FetchFn;
  clock?: Clock;
  queueAppend?: QueueHeartbeatAppend;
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

export async function runCodexPromptSubmit(
  deps: CodexPromptSubmitDeps = {},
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
      "Musclemon: Codex UserPromptSubmit hook event is missing a Codex session_id.",
    );
    return config.strict ? 1 : 0;
  }

  if (event.source === "legacy_notify") {
    // Legacy notify only emits ``agent-turn-complete`` (end of turn). Wiring
    // it to the prompt-submit shim is a misconfiguration on the user's side;
    // log and skip rather than firing a spurious heartbeat.
    log.warn(
      "Musclemon: Codex legacy notify program does not emit UserPromptSubmit; ignoring payload.",
    );
    return config.strict ? 1 : 0;
  }

  if (event.eventName && !ACCEPTED_EVENT_NAMES.has(event.eventName)) {
    log.warn(
      `Musclemon: Codex UserPromptSubmit hook received unexpected event name '${event.eventName}'; processing as UserPromptSubmit.`,
    );
  }

  // Hash the prompt text client-side for per-turn event capture.
  // Raw prompt text is never forwarded; only the one-way hash is sent.
  const promptHash = hashPromptText(event.promptText);

  // Privacy: Codex's modern ``UserPromptSubmit`` payload includes the full
  // ``prompt`` text and a ``transcript_path``; raw prompt text is used only for
  // client-side hashing and is never forwarded. Only the resolved session id,
  // the submit timestamp, the local turn counter, and the prompt hash leave the
  // device.
  //
  // Codex's modern ``UserPromptSubmit`` schema does not carry a submission
  // timestamp, so always stamp ``now()`` ourselves. Codex's authoritative
  // ``turn_id`` is intentionally ignored — the backend ``turn_count`` stays a
  // monotonic local counter, identical in shape to what the Claude adapter
  // sends. The pipeline bumps the counter before PATCH so a queued retry
  // replays with the right value.
  const pipelineDeps: HeartbeatPipelineDeps = {
    config,
    fetch: (deps.fetch ?? globalThis.fetch) as FetchFn,
    clock,
    log,
    mappingNotFoundMessage: (sourceSessionId) =>
      `Musclemon: no session mapping found for Codex session id ${sourceSessionId}.`,
    queueAppend: deps.queueAppend,
  };
  return runHeartbeatPipeline(
    {
      sourceSessionId: event.sessionId,
      lastActivityAt: formatIsoUtc(clock.now()),
      promptHash,
      source: "codex_cli",
    },
    pipelineDeps,
  );
}
