import { stdin as processStdin, stderr } from "node:process";

import { filterHookPayload } from "../adapter-boundary-filter.js";
import { readConfig, type Env } from "../config.js";
import { CLAUDE_CODE_PROMPT_SUBMIT_PERMITTED_FIELDS } from "../hook-event-allowlist.js";
import type { QueueHeartbeatAppend } from "../patch-heartbeat.js";
import {
  runHeartbeatPipeline,
  type HeartbeatPipelineDeps,
} from "../pipeline.js";
import type { Clock, FetchFn, Logger } from "../post-end.js";
import { formatIsoUtc, isIsoUtcTimestamp } from "../wire.js";

export interface ClaudePromptSubmitDeps {
  stdin?: AsyncIterable<Buffer | Uint8Array | string>;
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
    text += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
  }
  return text;
}

function parseRawObject(raw: string): Record<string, unknown> | undefined {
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

function selectSubmittedAt(
  fields: Readonly<Record<string, unknown>>,
  clock: Clock,
): string {
  const submittedAt = fields["submittedAt"];
  const submittedAtSnake = fields["submitted_at"];
  if (isIsoUtcTimestamp(submittedAt)) return submittedAt;
  if (isIsoUtcTimestamp(submittedAtSnake)) return submittedAtSnake;
  return formatIsoUtc(clock.now());
}

export async function runClaudePromptSubmit(
  deps: ClaudePromptSubmitDeps = {},
): Promise<number> {
  const config = readConfig(deps.env);
  const log = deps.log ?? stderrLogger;
  const clock = deps.clock ?? defaultClock;
  const raw = await readStdin(deps.stdin ?? processStdin);
  const rawObj = parseRawObject(raw);
  const filtered = rawObj
    ? filterHookPayload(rawObj, CLAUDE_CODE_PROMPT_SUBMIT_PERMITTED_FIELDS)
    : undefined;

  if (!filtered?.valid) {
    log.error(
      "Musclemon: Claude UserPromptSubmit hook event is missing a string session_id.",
    );
    return config.strict ? 1 : 0;
  }

  const sessionId = filtered.fields["session_id"] as string;

  // Privacy: Claude provides ``prompt`` content on UserPromptSubmit, but this
  // hook never reads it; only the resolved session id, the submit timestamp,
  // and the local turn counter leave the device.
  const pipelineDeps: HeartbeatPipelineDeps = {
    config,
    fetch: (deps.fetch ?? globalThis.fetch) as FetchFn,
    clock,
    log,
    mappingNotFoundMessage: (sourceSessionId) =>
      `Musclemon: no session mapping found for Claude session_id ${sourceSessionId}.`,
    queueAppend: deps.queueAppend,
  };
  return runHeartbeatPipeline(
    {
      sourceSessionId: sessionId,
      lastActivityAt: selectSubmittedAt(filtered.fields, clock),
      source: "claude_code",
    },
    pipelineDeps,
  );
}
