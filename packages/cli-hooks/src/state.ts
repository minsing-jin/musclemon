import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

import { isUuidV4 } from "./wire.js";

export interface SessionMapping {
  claudeSessionId: string;
  musclemonSessionId: string;
  openedAt: string;
}

export interface SessionStateFile {
  mappings: SessionMapping[];
}

export interface QueuedSessionEnd {
  musclemonSessionId: string;
  endedAt: string;
  queuedAt: string;
}

function asMappings(raw: unknown): SessionMapping[] {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return [];
  const mappings = (raw as { mappings?: unknown }).mappings;
  if (!Array.isArray(mappings)) return [];
  return mappings.filter((m): m is SessionMapping => {
    if (m === null || typeof m !== "object" || Array.isArray(m)) return false;
    const candidate = m as Record<string, unknown>;
    return (
      typeof candidate.claudeSessionId === "string" &&
      typeof candidate.musclemonSessionId === "string" &&
      typeof candidate.openedAt === "string"
    );
  });
}

export async function readSessionMappings(stateDir: string): Promise<SessionMapping[]> {
  try {
    const text = await readFile(join(stateDir, "sessions.json"), "utf8");
    return asMappings(JSON.parse(text));
  } catch {
    return [];
  }
}

export async function resolveMusclemonSessionId(
  stateDir: string,
  claudeSessionId: string,
): Promise<string | undefined> {
  const mappings = await readSessionMappings(stateDir);
  for (let i = mappings.length - 1; i >= 0; i -= 1) {
    const mapping = mappings[i];
    if (
      mapping.claudeSessionId === claudeSessionId &&
      isUuidV4(mapping.musclemonSessionId)
    ) {
      return mapping.musclemonSessionId;
    }
  }
  return isUuidV4(claudeSessionId) ? claudeSessionId : undefined;
}

export async function appendQueuedSessionEnd(
  stateDir: string,
  event: QueuedSessionEnd,
): Promise<void> {
  const queueDir = join(stateDir, "queue");
  await mkdir(queueDir, { recursive: true });
  await appendFile(join(queueDir, "end-events.ndjson"), `${JSON.stringify(event)}\n`, "utf8");
}

// ---------------------------------------------------------------------------
// Local turn counters
// ---------------------------------------------------------------------------
//
// The Stop hook only knows the Claude session id, not the backend turn count.
// The UserPromptSubmit hook bumps a per-session counter here so each
// heartbeat can advertise the new turn_count without having to GET the
// session first. The file is keyed by the resolved Musclemon session id so
// the counter survives a Claude session id rotation as long as the mapping
// continues to point at the same backend session.

const TURN_COUNTS_FILENAME = "turn-counts.json";

interface TurnCountsFile {
  counts: Record<string, number>;
}

function asTurnCounts(raw: unknown): Record<string, number> {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return {};
  const counts = (raw as { counts?: unknown }).counts;
  if (counts === null || typeof counts !== "object" || Array.isArray(counts)) {
    return {};
  }
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(counts as Record<string, unknown>)) {
    if (
      typeof value === "number" &&
      Number.isInteger(value) &&
      value >= 0 &&
      Number.isFinite(value)
    ) {
      out[key] = value;
    }
  }
  return out;
}

async function readTurnCounts(stateDir: string): Promise<Record<string, number>> {
  try {
    const text = await readFile(join(stateDir, TURN_COUNTS_FILENAME), "utf8");
    return asTurnCounts(JSON.parse(text));
  } catch {
    return {};
  }
}

async function writeTurnCounts(
  stateDir: string,
  counts: Record<string, number>,
): Promise<void> {
  await mkdir(stateDir, { recursive: true });
  const file: TurnCountsFile = { counts };
  await writeFile(
    join(stateDir, TURN_COUNTS_FILENAME),
    JSON.stringify(file),
    "utf8",
  );
}

/**
 * Increment and persist the local turn counter for ``musclemonSessionId``.
 *
 * Returns the new count (1 on the first call). The hook process is short-lived
 * and Claude Code fires hooks serially per session, so we don't bother with
 * cross-process locking — read, increment, write is racy only when two hook
 * processes overlap, which would itself be a Claude Code bug.
 */
export async function incrementTurnCount(
  stateDir: string,
  musclemonSessionId: string,
): Promise<number> {
  const counts = await readTurnCounts(stateDir);
  const next = (counts[musclemonSessionId] ?? 0) + 1;
  counts[musclemonSessionId] = next;
  await writeTurnCounts(stateDir, counts);
  return next;
}

export interface QueuedSessionHeartbeat {
  musclemonSessionId: string;
  lastActivityAt: string;
  status: "active" | "idle";
  turnCount?: number;
  promptHash?: string | null;
  queuedAt: string;
}

export async function appendQueuedSessionHeartbeat(
  stateDir: string,
  event: QueuedSessionHeartbeat,
): Promise<void> {
  const queueDir = join(stateDir, "queue");
  await mkdir(queueDir, { recursive: true });
  await appendFile(
    join(queueDir, "heartbeat-events.ndjson"),
    `${JSON.stringify(event)}\n`,
    "utf8",
  );
}

// ---------------------------------------------------------------------------
// Per-session exercise-prompt suppression
// ---------------------------------------------------------------------------
//
// When the user runs `/musclemon disable` (or chooses "not now, skip session"
// in any UI), the current Musclemon session id is added to the disabled set.
// All trigger evaluation paths gate on ``isSessionDisabled`` and skip any
// exercise prompts for the remainder of that session.  ``resetSession``
// removes the flag (called when the session ends or when the user explicitly
// re-enables prompts).
//
// The state is persisted to disk because every hook invocation is a fresh
// short-lived process and there is no shared in-memory store.

const SESSION_DISABLED_FILENAME = "session-disabled.json";

interface SessionDisabledFile {
  disabled: string[];
}

function asDisabledSet(raw: unknown): Set<string> {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return new Set();
  }
  const disabled = (raw as { disabled?: unknown }).disabled;
  if (!Array.isArray(disabled)) return new Set();
  return new Set(disabled.filter((v): v is string => typeof v === "string"));
}

async function readDisabledSet(stateDir: string): Promise<Set<string>> {
  try {
    const text = await readFile(join(stateDir, SESSION_DISABLED_FILENAME), "utf8");
    return asDisabledSet(JSON.parse(text));
  } catch {
    return new Set();
  }
}

async function writeDisabledSet(stateDir: string, disabled: Set<string>): Promise<void> {
  await mkdir(stateDir, { recursive: true });
  const file: SessionDisabledFile = { disabled: Array.from(disabled) };
  await writeFile(join(stateDir, SESSION_DISABLED_FILENAME), JSON.stringify(file), "utf8");
}

/**
 * Return true when the given session has had exercise prompts suppressed via
 * ``disableForSession``.  Returns false when the session-disabled file is
 * missing, malformed, or does not contain the session id.
 */
export async function isSessionDisabled(
  stateDir: string,
  musclemonSessionId: string,
): Promise<boolean> {
  const disabled = await readDisabledSet(stateDir);
  return disabled.has(musclemonSessionId);
}

/**
 * Suppress all exercise prompts for ``musclemonSessionId`` for the remainder
 * of the session.  Idempotent — calling it a second time for the same session
 * is a no-op.
 */
export async function disableForSession(
  stateDir: string,
  musclemonSessionId: string,
): Promise<void> {
  const disabled = await readDisabledSet(stateDir);
  if (disabled.has(musclemonSessionId)) return;
  disabled.add(musclemonSessionId);
  await writeDisabledSet(stateDir, disabled);
}

/**
 * Remove the suppression flag for ``musclemonSessionId``, re-enabling
 * exercise prompts.  Typically called when the session ends (so stale entries
 * do not accumulate) or when the user explicitly re-enables prompts.
 * Idempotent — safe to call even when the session was never disabled.
 */
export async function resetSession(
  stateDir: string,
  musclemonSessionId: string,
): Promise<void> {
  const disabled = await readDisabledSet(stateDir);
  if (!disabled.has(musclemonSessionId)) return;
  disabled.delete(musclemonSessionId);
  await writeDisabledSet(stateDir, disabled);
}

// ---------------------------------------------------------------------------
// Auto session-mapping creation
// ---------------------------------------------------------------------------
//
// When Claude Code fires UserPromptSubmit for the very first time in a new
// session and no desktop/backend session has been opened yet, we generate a
// fresh Musclemon UUID locally so the hook can write structured state without
// requiring the backend to be running first.

/**
 * Create a new Musclemon session mapping for a Claude session id and append
 * it to sessions.json.  Idempotent in the sense that a second call with the
 * same claudeSessionId simply adds another entry — ``resolveMusclemonSessionId``
 * always prefers the latest entry, so the effective mapping is still correct.
 *
 * Returns the newly generated Musclemon session UUID.
 */
export async function createSessionMapping(
  stateDir: string,
  claudeSessionId: string,
  openedAt: string,
): Promise<string> {
  const musclemonSessionId = randomUUID();
  const existing = await readSessionMappings(stateDir);
  existing.push({ claudeSessionId, musclemonSessionId, openedAt });
  await mkdir(stateDir, { recursive: true });
  const file: SessionStateFile = { mappings: existing };
  await writeFile(join(stateDir, "sessions.json"), JSON.stringify(file), "utf8");
  return musclemonSessionId;
}

// ---------------------------------------------------------------------------
// Current session state file
// ---------------------------------------------------------------------------
//
// ``current-session.json`` is the shared local file that lets the desktop tray
// and idle-trigger daemon know which Musclemon session is active without
// polling the backend. The hook updates it on every UserPromptSubmit; the
// desktop reads it with a filesystem watcher or polling timer.
//
// The file contains the structured payload required by Sub-AC 1:
//   { sessionId, source, timestamp, turnCount, sessionStartedAt }

export type HookSource = "claude_code" | "codex_cli";

export interface CurrentSessionState {
  /** Musclemon UUID for the active session. */
  sessionId: string;
  /** Which CLI produced this session. */
  source: HookSource;
  /** ISO 8601 UTC timestamp of the most recent UserPromptSubmit event. */
  timestamp: string;
  /** Monotonically increasing turn counter for this session. */
  turnCount: number;
  /** ISO 8601 UTC timestamp of the first event for this session (session-start). */
  sessionStartedAt: string;
  /**
   * Lifecycle status. "active" while the session is open; "ended" once the
   * Stop hook has flushed the final record. Omitted on legacy state files
   * written before this field was added — callers should treat undefined as
   * "active".
   */
  status?: "active" | "ended";
  /**
   * ISO 8601 UTC timestamp set by the Stop hook when the session ends.
   * Null / undefined while the session is still open.
   */
  endedAt?: string | null;
  /**
   * Wall-clock duration from sessionStartedAt to endedAt in milliseconds.
   * Set by the Stop hook alongside endedAt. Undefined while session is open.
   */
  cumulativeActiveMs?: number;
}

const CURRENT_SESSION_FILENAME = "current-session.json";

function asCurrentSessionState(raw: unknown): CurrentSessionState | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.sessionId !== "string" ||
    typeof r.source !== "string" ||
    typeof r.timestamp !== "string" ||
    typeof r.turnCount !== "number" ||
    typeof r.sessionStartedAt !== "string"
  ) {
    return null;
  }
  return r as unknown as CurrentSessionState;
}

/**
 * Read the current session state from disk.  Returns ``null`` if the file is
 * absent, malformed, or references a different session id.
 */
export async function readCurrentSessionState(
  stateDir: string,
): Promise<CurrentSessionState | null> {
  try {
    const text = await readFile(join(stateDir, CURRENT_SESSION_FILENAME), "utf8");
    return asCurrentSessionState(JSON.parse(text));
  } catch {
    return null;
  }
}

/**
 * Write (or overwrite) the current session state file.  Called by the
 * heartbeat pipeline on every UserPromptSubmit so the desktop tray always
 * has an up-to-date { sessionId, source, timestamp, turnCount, sessionStartedAt }.
 *
 * ``sessionStartedAt`` is preserved from the previous on-disk value when the
 * session id matches — meaning the very first call (or a session id change)
 * uses the supplied ``timestamp`` as the start time, while subsequent turns
 * keep the original start.
 */
export async function writeCurrentSessionState(
  stateDir: string,
  state: CurrentSessionState,
): Promise<void> {
  await mkdir(stateDir, { recursive: true });
  await writeFile(
    join(stateDir, CURRENT_SESSION_FILENAME),
    JSON.stringify(state),
    "utf8",
  );
}

/**
 * Finalize the current session state file when the session ends (Stop hook).
 *
 * Reads the existing ``current-session.json``, verifies the session id matches,
 * computes ``cumulativeActiveMs`` as the wall-clock span from ``sessionStartedAt``
 * to ``endedAt``, then writes back the record with ``status: "ended"``,
 * ``endedAt``, and ``cumulativeActiveMs`` set.
 *
 * If no state file exists, or the on-disk session id does not match the
 * resolved Musclemon session id, this is a no-op — the session may have been
 * opened by the backend directly (not via a UserPromptSubmit hook), and
 * there is no accumulated local state to flush.
 */
export async function finalizeCurrentSessionState(
  stateDir: string,
  musclemonSessionId: string,
  endedAt: string,
): Promise<void> {
  const current = await readCurrentSessionState(stateDir);
  if (!current || current.sessionId !== musclemonSessionId) return;

  const startMs = Date.parse(current.sessionStartedAt);
  const endMs = Date.parse(endedAt);
  const cumulativeActiveMs =
    Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs
      ? endMs - startMs
      : 0;

  const finalized: CurrentSessionState = {
    ...current,
    status: "ended",
    endedAt,
    cumulativeActiveMs,
  };

  await writeCurrentSessionState(stateDir, finalized);
}
