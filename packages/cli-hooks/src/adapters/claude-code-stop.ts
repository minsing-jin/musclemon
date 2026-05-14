import { stdin as processStdin, stderr } from "node:process";

import { filterHookPayload } from "../adapter-boundary-filter.js";
import { readConfig, type Env } from "../config.js";
import {
  CLAUDE_CODE_STOP_PERMITTED_FIELDS,
  type NormalizedHookEvent,
} from "../hook-event-allowlist.js";
import {
  runSessionEndPipeline,
  type SessionEndPipelineDeps,
} from "../pipeline.js";
import type { Clock, FetchFn, Logger, QueueAppend } from "../post-end.js";
import { formatIsoUtc } from "../wire.js";

export interface ClaudeStopDeps {
  stdin?: AsyncIterable<Buffer | Uint8Array | string>;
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

async function readStdin(input: AsyncIterable<Buffer | Uint8Array | string>): Promise<string> {
  let text = "";
  for await (const chunk of input) {
    text += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
  }
  return text;
}

/**
 * Parse a raw Claude Code Stop hook JSON payload and map it to a
 * {@link NormalizedHookEvent}.
 *
 * This is the canonical parser for the Claude Code `Stop` event type. It
 * enforces the `CLAUDE_CODE_STOP_PERMITTED_FIELDS` allowlist via
 * `filterHookPayload`, strips prohibited fields, validates the required
 * `session_id`, resolves the best available end timestamp, and returns the
 * canonical `NormalizedHookEvent` shape consumed by the shared pipeline.
 *
 * Returns `undefined` when `rawJson` cannot be parsed as JSON, is not an
 * object, or is missing a non-empty `session_id`.
 *
 * @param rawJson  Raw stdin JSON string from the Claude Code Stop hook.
 * @param clock    Clock used as timestamp fallback when the payload omits
 *                 both `endedAt` and `ended_at`.
 */
export function parseClaudeCodeStopPayload(
  rawJson: string,
  clock: Clock,
): NormalizedHookEvent | undefined {
  // 1. Parse JSON — bail on malformed input.
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return undefined;
  }

  // 2. Filter through the boundary filter — prohibited and non-allowlisted
  //    fields are dropped; all values are type-validated against their specs.
  const filtered = filterHookPayload(
    parsed as Record<string, unknown>,
    CLAUDE_CODE_STOP_PERMITTED_FIELDS,
  );

  // 3. Validate required fields. valid=false means session_id is absent/invalid.
  if (!filtered.valid) {
    return undefined;
  }

  const sessionId = filtered.fields["session_id"] as string;

  // 4. Resolve the best available end timestamp; fall back to clock.
  //    camelCase variant is tried first (matches existing adapter precedence).
  //    Fields in filtered.fields are already validated as string_iso_utc so no
  //    further type check is needed here.
  const timestamp =
    (filtered.fields["endedAt"] as string | undefined) ??
    (filtered.fields["ended_at"] as string | undefined) ??
    formatIsoUtc(clock.now());

  // 5. Build the canonical NormalizedHookEvent.
  return {
    source: "claude_code",
    sourceEventName: "Stop",
    normalizedEventType: "session_end",
    sourceSessionId: sessionId,
    timestamp,
    promptHash: null,  // Claude Code Stop carries no prompt text
    model: null,       // Claude Code Stop does not include a model field
    codexSessionSource: null, // Not applicable to Claude Code events
  };
}

export async function runClaudeStop(deps: ClaudeStopDeps = {}): Promise<number> {
  const config = readConfig(deps.env);
  const log = deps.log ?? stderrLogger;
  const clock = deps.clock ?? defaultClock;
  const raw = await readStdin(deps.stdin ?? processStdin);
  const event = parseClaudeCodeStopPayload(raw, clock);

  if (!event) {
    log.error("Musclemon: Claude Stop hook event is missing a string session_id.");
    return config.strict ? 1 : 0;
  }

  // Privacy: Claude provides transcript_path, but this hook never opens it;
  // only the resolved session id and end timestamp can leave the device.
  const pipelineDeps: SessionEndPipelineDeps = {
    config,
    fetch: (deps.fetch ?? globalThis.fetch) as FetchFn,
    clock,
    log,
    mappingNotFoundMessage: (sourceSessionId) =>
      `Musclemon: no session mapping found for Claude session_id ${sourceSessionId}.`,
    queueAppend: deps.queueAppend,
  };
  return runSessionEndPipeline(
    {
      sourceSessionId: event.sourceSessionId,
      endedAt: event.timestamp,
    },
    pipelineDeps,
  );
}
