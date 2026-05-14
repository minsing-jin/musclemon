import { argv as processArgv, stdin as processStdin, stderr } from "node:process";

import { readConfig, type Env } from "../config.js";
import {
  runSessionEndPipeline,
  type SessionEndPipelineDeps,
} from "../pipeline.js";
import type { Clock, FetchFn, Logger, QueueAppend } from "../post-end.js";
import { formatIsoUtc } from "../wire.js";

import { parseCodexEvent } from "./codex-event.js";

// Codex's modern hooks engine fires ``Stop`` per turn (no session-level end
// event); the legacy ``notify`` program fires ``agent-turn-complete``. Both
// route through this adapter and translate to the same backend call as the
// Claude ``Stop`` hook: ``POST /v1/sessions/{id}/end``.
const ACCEPTED_EVENT_NAMES = new Set(["Stop", "agent-turn-complete"]);

export interface CodexStopDeps {
  stdin?: AsyncIterable<Buffer | Uint8Array | string>;
  argv?: readonly string[];
  env?: Env;
  fetch?: FetchFn;
  clock?: Clock;
  queueAppend?: QueueAppend;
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

export async function runCodexStop(deps: CodexStopDeps = {}): Promise<number> {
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
      "Musclemon: Codex Stop hook event is missing a Codex session id (session_id or thread-id).",
    );
    return config.strict ? 1 : 0;
  }

  if (event.eventName && !ACCEPTED_EVENT_NAMES.has(event.eventName)) {
    log.warn(
      `Musclemon: Codex Stop hook received unexpected event name '${event.eventName}'; processing as Stop.`,
    );
  }

  // Privacy: Codex modern Stop carries ``last_assistant_message`` and the
  // legacy notify payload carries ``last-assistant-message``/``input-messages``;
  // this hook never reads them. Only the resolved session id and an end
  // timestamp leave the device.
  //
  // Neither Codex hook surface includes an end timestamp on the payload —
  // both the modern ``Stop`` schema and the legacy ``agent-turn-complete``
  // shape omit one, so we always stamp ``now()`` ourselves.
  const pipelineDeps: SessionEndPipelineDeps = {
    config,
    fetch: (deps.fetch ?? globalThis.fetch) as FetchFn,
    clock,
    log,
    mappingNotFoundMessage: (sourceSessionId) =>
      `Musclemon: no session mapping found for Codex session id ${sourceSessionId}.`,
    queueAppend: deps.queueAppend,
  };
  return runSessionEndPipeline(
    {
      sourceSessionId: event.sessionId,
      endedAt: formatIsoUtc(clock.now()),
    },
    pipelineDeps,
  );
}
