// Shared normalization/transport pipeline for CLI hooks.
//
// Both the Claude Code adapters and the Codex CLI adapters parse a
// vendor-specific stdin/argv payload, normalize it into one of two events
// (session-end or heartbeat), and then take exactly the same downstream
// actions: resolve the local Musclemon session id, gate on auth, hand off to
// the shared transport (``postSessionEnd``/``patchSessionHeartbeat``), and
// translate the result into a hook exit code.
//
// This module owns that downstream half. Each adapter reduces to:
//
//   1. read raw stdin / argv,
//   2. parse vendor shape and emit a ``Normalized*Event``,
//   3. call ``runSessionEndPipeline`` or ``runHeartbeatPipeline``.
//
// That way Codex-originated events flow through the *same* auth check, retry
// classification, and offline-buffer queue paths as Claude-originated events.

import type { HookConfig } from "./config.js";
import {
  patchSessionHeartbeat,
  type QueueHeartbeatAppend,
} from "./patch-heartbeat.js";
import {
  postSessionEnd,
  type Clock,
  type FetchFn,
  type Logger,
  type QueueAppend,
} from "./post-end.js";
import { postSessionStart, type PostSessionStartResult } from "./post-session-start.js";
import {
  appendQueuedSessionEnd,
  appendQueuedSessionHeartbeat,
  createSessionMapping,
  finalizeCurrentSessionState,
  incrementTurnCount,
  readCurrentSessionState,
  resolveMusclemonSessionId,
  writeCurrentSessionState,
  type HookSource,
} from "./state.js";
import { detectPlatform } from "./wire.js";

/** Authoritative log strings reused by every adapter. */
const MISSING_AUTH_END_MESSAGE =
  "Musclemon: missing MUSCLEMON_AUTH_TOKEN; skipping session end POST.";
const MISSING_AUTH_HEARTBEAT_MESSAGE =
  "Musclemon: missing MUSCLEMON_AUTH_TOKEN; skipping session heartbeat PATCH.";

export interface PipelineCommonDeps {
  /** Already-loaded hook config (api base, auth token, state dir, strict). */
  config: HookConfig;
  fetch: FetchFn;
  clock: Clock;
  log: Logger;
  /**
   * Builds the "no session mapping found" log line for the given source
   * session id. Each adapter customizes it so the operator can see which
   * CLI surface emitted the unmapped id (Claude vs. Codex).
   */
  mappingNotFoundMessage(sourceSessionId: string): string;
}

// ---------------------------------------------------------------------------
// Session-end pipeline (Stop / agent-turn-complete)
// ---------------------------------------------------------------------------

export interface NormalizedSessionEndEvent {
  /** Raw CLI session id (Claude session_id, Codex session_id, or thread-id). */
  sourceSessionId: string;
  /** Already-validated ISO UTC timestamp for the end event. */
  endedAt: string;
}

export interface SessionEndPipelineDeps extends PipelineCommonDeps {
  /** Override the offline-buffer queue (used by tests). */
  queueAppend?: QueueAppend;
}

/**
 * Drive a session-end event from a vendor-agnostic shape through the same
 * auth, transport, and offline-buffer pipeline used by every CLI hook.
 *
 * Returns the hook exit code (0 = "Claude/Codex should keep going",
 * 1 in strict mode = "the session-end POST could not be delivered or
 * queued"). Strict mode never blocks the user CLI on a 4xx — those are
 * dropped with a warn, matching the existing per-adapter behaviour.
 */
export async function runSessionEndPipeline(
  event: NormalizedSessionEndEvent,
  deps: SessionEndPipelineDeps,
): Promise<number> {
  const { config, log } = deps;
  const musclemonSessionId = await resolveMusclemonSessionId(
    config.stateDir,
    event.sourceSessionId,
  );
  if (!musclemonSessionId) {
    log.error(deps.mappingNotFoundMessage(event.sourceSessionId));
    return config.strict ? 1 : 0;
  }

  // Finalize the local state file: set status="ended", endedAt, and
  // cumulativeActiveMs so the desktop tray and idle-trigger daemon have a
  // complete session record without polling the backend.
  await finalizeCurrentSessionState(
    config.stateDir,
    musclemonSessionId,
    event.endedAt,
  );

  if (!config.authToken) {
    log.warn(MISSING_AUTH_END_MESSAGE);
    return config.strict ? 1 : 0;
  }
  const result = await postSessionEnd(
    {
      musclemonSessionId,
      endedAt: event.endedAt,
    },
    {
      apiBase: config.apiBase,
      authToken: config.authToken,
      fetch: deps.fetch,
      clock: deps.clock,
      queueAppend:
        deps.queueAppend ??
        ((queued) => appendQueuedSessionEnd(config.stateDir, queued)),
      log,
    },
  );
  if (result.status === "queued" || result.status === "queue_failed") {
    return config.strict ? 1 : 0;
  }
  return 0;
}

// ---------------------------------------------------------------------------
// Heartbeat pipeline (UserPromptSubmit)
// ---------------------------------------------------------------------------

export interface NormalizedHeartbeatEvent {
  sourceSessionId: string;
  /** Already-validated ISO UTC timestamp for the activity event. */
  lastActivityAt: string;
  /**
   * Privacy-safe SHA-256 hash of the prompt text. Computed client-side.
   * Raw prompt text must never appear here.
   */
  promptHash?: string | null;
  /** Which CLI surface emitted this event. Used to tag the state file. */
  source?: HookSource;
}

export interface HeartbeatPipelineDeps extends PipelineCommonDeps {
  /** Override the offline-buffer queue (used by tests). */
  queueAppend?: QueueHeartbeatAppend;
}

/**
 * Drive a UserPromptSubmit-style activity event from a vendor-agnostic shape
 * through the same auth, transport, and offline-buffer pipeline used by every
 * CLI hook. The local turn counter is incremented before the PATCH so that
 * a queued retry replays with the right ``turn_count``.
 *
 * Session-start detection: if no mapping exists for ``sourceSessionId`` and
 * it is not itself a UUID v4, we auto-create a new Musclemon session locally.
 * This lets the hook write structured state (current-session.json) and queue
 * events even when the backend is not yet running — the session will be
 * registered with the backend on the next successful heartbeat PATCH.
 */
export async function runHeartbeatPipeline(
  event: NormalizedHeartbeatEvent,
  deps: HeartbeatPipelineDeps,
): Promise<number> {
  const { config, log } = deps;
  const source: HookSource = event.source ?? "claude_code";

  let musclemonSessionId = await resolveMusclemonSessionId(
    config.stateDir,
    event.sourceSessionId,
  );

  // Auto-create a local session mapping on session-start (first-ever prompt
  // for this Claude session id).  This lets the state file be written even
  // when the Musclemon backend is not reachable.
  const isNewSession = !musclemonSessionId;
  if (isNewSession) {
    musclemonSessionId = await createSessionMapping(
      config.stateDir,
      event.sourceSessionId,
      event.lastActivityAt,
    );
    log.warn(
      `Musclemon: auto-created local session ${musclemonSessionId} for ${source} session ${event.sourceSessionId}.`,
    );
  }

  // TypeScript cannot narrow `let musclemonSessionId` through the if-block
  // above, so we rebind to a const here where the type is definitely string.
  const resolvedSessionId: string = musclemonSessionId as string;

  // Bump the local turn counter *before* sending so a queued heartbeat still
  // reflects the right turn_count for replay. The counter only ever moves
  // forward; if the PATCH fails, the next prompt will simply send a higher
  // value and the backend's monotonic-only check is satisfied.
  const turnCount = await incrementTurnCount(
    config.stateDir,
    resolvedSessionId,
  );

  // Write structured JSON payload to current-session.json so the desktop tray
  // and idle-trigger daemon can read { sessionId, source, timestamp,
  // turnCount, sessionStartedAt } without polling the backend.
  const prev = isNewSession
    ? null
    : await readCurrentSessionState(config.stateDir);
  const sessionStartedAt =
    prev && prev.sessionId === resolvedSessionId
      ? prev.sessionStartedAt
      : event.lastActivityAt;
  await writeCurrentSessionState(config.stateDir, {
    sessionId: resolvedSessionId,
    source,
    timestamp: event.lastActivityAt,
    turnCount,
    sessionStartedAt,
  });

  if (!config.authToken) {
    log.warn(MISSING_AUTH_HEARTBEAT_MESSAGE);
    return config.strict ? 1 : 0;
  }

  const result = await patchSessionHeartbeat(
    {
      musclemonSessionId: resolvedSessionId,
      lastActivityAt: event.lastActivityAt,
      status: "active",
      turnCount,
      promptHash: event.promptHash,
    },
    {
      apiBase: config.apiBase,
      authToken: config.authToken,
      fetch: deps.fetch,
      clock: deps.clock,
      queueAppend:
        deps.queueAppend ??
        ((queued) => appendQueuedSessionHeartbeat(config.stateDir, queued)),
      log,
    },
  );
  if (result.status === "queued" || result.status === "queue_failed") {
    return config.strict ? 1 : 0;
  }
  return 0;
}

// ---------------------------------------------------------------------------
// Session-start pipeline (SessionStart)
// ---------------------------------------------------------------------------

export interface NormalizedSessionStartEvent {
  /** Raw Codex session id (session_id from modern hooks). */
  sourceSessionId: string;
  /** ISO UTC timestamp for the session start. */
  startedAt: string;
  /** Which CLI surface produced the event. */
  source: HookSource;
  /** Optional model slug from the Codex event payload. Privacy-safe. */
  model?: string;
  /**
   * Codex SessionStart source discriminator: "startup" | "resume" | "clear".
   * Undefined when the field was absent from the payload.
   */
  codexSessionSource?: string;
}

export interface SessionStartPipelineDeps extends PipelineCommonDeps {
  /** Semver-ish client version reported to the backend. Defaults to "0.1.0". */
  clientVersion?: string;
  /** Override the detected OS platform (used by tests). */
  platform?: "macos" | "windows" | "linux";
}

/**
 * Drive a Codex SessionStart event through the local state and backend
 * registration pipeline.
 *
 * Behaviour:
 * 1. Creates (or reuses) a local Musclemon session UUID for the Codex
 *    session id.
 * 2. Writes ``current-session.json`` with ``status: "active"`` and
 *    ``turnCount: 0`` so the desktop tray sees the session immediately.
 * 3. POSTs ``POST /v1/sessions`` to register the session with the backend
 *    (skipped when MUSCLEMON_AUTH_TOKEN is absent).
 * 4. 409 Conflict (session already exists on the backend) is treated as a
 *    soft success so that ``resume`` / ``clear`` events don't fail.
 *
 * Returns the hook exit code (0 = proceed, 1 in strict mode = failure).
 */
export async function runSessionStartPipeline(
  event: NormalizedSessionStartEvent,
  deps: SessionStartPipelineDeps,
): Promise<number> {
  const { config, log } = deps;
  const source: HookSource = event.source ?? "codex_cli";

  // Resolve or create the local Musclemon session mapping.
  let musclemonSessionId = await resolveMusclemonSessionId(
    config.stateDir,
    event.sourceSessionId,
  );

  const isNewSession = !musclemonSessionId;
  if (isNewSession) {
    musclemonSessionId = await createSessionMapping(
      config.stateDir,
      event.sourceSessionId,
      event.startedAt,
    );
    log.warn(
      `Musclemon: new ${source} session ${musclemonSessionId} created for Codex session ${event.sourceSessionId}.`,
    );
  } else {
    log.warn(
      `Musclemon: reusing existing session ${musclemonSessionId} for Codex session ${event.sourceSessionId} (${event.codexSessionSource ?? "unknown"}).`,
    );
  }

  // TypeScript cannot narrow `let` through the if-block above.
  const resolvedSessionId: string = musclemonSessionId as string;

  // Write the structured local state so the desktop tray / idle-trigger
  // daemon can pick it up immediately without polling the backend.
  await writeCurrentSessionState(config.stateDir, {
    sessionId: resolvedSessionId,
    source,
    timestamp: event.startedAt,
    turnCount: 0,
    sessionStartedAt: event.startedAt,
    status: "active",
  });

  // POST to the backend event bus.
  if (!config.authToken) {
    log.warn(
      "Musclemon: missing MUSCLEMON_AUTH_TOKEN; skipping session start POST.",
    );
    return config.strict ? 1 : 0;
  }

  const platform = deps.platform ?? detectPlatform();
  const result: PostSessionStartResult = await postSessionStart(
    {
      musclemonSessionId: resolvedSessionId,
      source: "codex_cli",
      clientVersion: deps.clientVersion ?? "0.1.0",
      platform,
      startedAt: event.startedAt,
      workspaceLabel: null, // CWD is PII — never forwarded
    },
    {
      apiBase: config.apiBase,
      authToken: config.authToken,
      fetch: deps.fetch,
      clock: deps.clock,
      log,
    },
  );

  // "conflict" (409) is fine — the session already exists (resume / clear).
  if (result.status === "sent" || result.status === "conflict") {
    return 0;
  }
  // 4xx drops are non-fatal (auth misconfiguration etc.).
  if (result.status === "dropped") {
    return 0;
  }
  // 5xx / network errors fail in strict mode only.
  return config.strict ? 1 : 0;
}
