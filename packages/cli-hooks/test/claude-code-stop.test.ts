import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  parseClaudeCodeStopPayload,
  runClaudeStop,
} from "../src/adapters/claude-code-stop";
import { readCurrentSessionState, writeCurrentSessionState } from "../src/state";

const CLAUDE_ID = "claude-internal-uuid";
const SESSION_ID = "11111111-2222-4333-8444-555555555555";
const ENDED_AT = "2026-05-06T12:00:00Z";

let tempDirs: string[] = [];

async function tempStateDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "musclemon-cli-hooks-"));
  tempDirs.push(dir);
  return dir;
}

function stdinFrom(value: unknown): Readable {
  return Readable.from([JSON.stringify(value)]);
}

function log() {
  return {
    error: vi.fn(),
    warn: vi.fn(),
  };
}

afterEach(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
  tempDirs = [];
});

describe("runClaudeStop", () => {
  it("resolves the mapping and posts the end event", async () => {
    const stateDir = await tempStateDir();
    await writeFile(
      join(stateDir, "sessions.json"),
      JSON.stringify({
        mappings: [
          {
            claudeSessionId: CLAUDE_ID,
            musclemonSessionId: SESSION_ID,
            openedAt: "2026-05-06T11:59:00Z",
          },
        ],
      }),
      "utf8",
    );
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const logs = log();

    const code = await runClaudeStop({
      stdin: stdinFrom({
        session_id: CLAUDE_ID,
        hook_event_name: "Stop",
        transcript_path: "/tmp/transcript.jsonl",
        cwd: "/tmp",
        stop_hook_active: false,
        endedAt: "not-a-timestamp",
        ended_at: ENDED_AT,
      }),
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_API_BASE: "http://api.test",
        MUSCLEMON_AUTH_TOKEN: "token-1",
      },
      fetch,
      clock: { now: () => Date.parse("2026-05-06T12:30:00.000Z") },
      log: logs,
    });

    expect(code).toBe(0);
    expect(fetch).toHaveBeenCalledWith(
      `http://api.test/v1/sessions/${SESSION_ID}/end`,
      expect.objectContaining({
        method: "POST",
        headers: {
          Authorization: "Bearer token-1",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ended_at: ENDED_AT }),
      }),
    );
    expect(logs.error).not.toHaveBeenCalled();
  });

  it("does not fetch when MUSCLEMON_AUTH_TOKEN is missing", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const logs = log();

    const code = await runClaudeStop({
      stdin: stdinFrom({
        session_id: SESSION_ID,
        hook_event_name: "Stop",
        transcript_path: "/tmp/transcript.jsonl",
        cwd: "/tmp",
        stop_hook_active: false,
      }),
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
      },
      fetch,
      clock: { now: () => Date.parse("2026-05-06T12:30:00.000Z") },
      log: logs,
    });

    expect(code).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(logs.warn).toHaveBeenCalledWith(
      "Musclemon: missing MUSCLEMON_AUTH_TOKEN; skipping session end POST.",
    );
  });

  it("handles malformed mapping JSON and a non-UUID Claude session id gracefully", async () => {
    const stateDir = await tempStateDir();
    await writeFile(join(stateDir, "sessions.json"), "{ nope", "utf8");
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const logs = log();

    const code = await runClaudeStop({
      stdin: stdinFrom({
        session_id: "not-a-uuid",
        hook_event_name: "Stop",
        transcript_path: "/tmp/transcript.jsonl",
        cwd: "/tmp",
        stop_hook_active: false,
      }),
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_AUTH_TOKEN: "token-1",
      },
      fetch,
      log: logs,
    });

    expect(code).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(logs.error).toHaveBeenCalledWith(
      "Musclemon: no session mapping found for Claude session_id not-a-uuid.",
    );
  });

  it("flushes the finalized session record to current-session.json", async () => {
    const stateDir = await tempStateDir();
    const SESSION_STARTED_AT = "2026-05-06T11:00:00Z";

    // Seed a session mapping.
    await writeFile(
      join(stateDir, "sessions.json"),
      JSON.stringify({
        mappings: [
          {
            claudeSessionId: CLAUDE_ID,
            musclemonSessionId: SESSION_ID,
            openedAt: SESSION_STARTED_AT,
          },
        ],
      }),
      "utf8",
    );

    // Seed the current session state as accumulated by the heartbeat pipeline.
    await writeCurrentSessionState(stateDir, {
      sessionId: SESSION_ID,
      source: "claude_code",
      timestamp: "2026-05-06T11:55:00Z",
      turnCount: 3,
      sessionStartedAt: SESSION_STARTED_AT,
    });

    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));

    const code = await runClaudeStop({
      stdin: stdinFrom({
        session_id: CLAUDE_ID,
        hook_event_name: "Stop",
        transcript_path: "/tmp/transcript.jsonl",
        cwd: "/tmp",
        stop_hook_active: false,
        ended_at: ENDED_AT,
      }),
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_API_BASE: "http://api.test",
        MUSCLEMON_AUTH_TOKEN: "token-1",
      },
      fetch,
      clock: { now: () => Date.parse("2026-05-06T12:30:00.000Z") },
      log: log(),
    });

    expect(code).toBe(0);

    // Verify the state file was flushed with finalized data.
    const state = await readCurrentSessionState(stateDir);
    expect(state).toMatchObject({
      sessionId: SESSION_ID,
      source: "claude_code",
      turnCount: 3,
      sessionStartedAt: SESSION_STARTED_AT,
      status: "ended",
      endedAt: ENDED_AT,
      // 60 minutes: 12:00 - 11:00 = 3600000 ms
      cumulativeActiveMs: 3600000,
    });
  });
});

// ---------------------------------------------------------------------------
// parseClaudeCodeStopPayload — NormalizedHookEvent parser
// ---------------------------------------------------------------------------

const CLOCK_ISO = "2026-05-06T12:30:00.000Z";
const fixedClock = { now: () => Date.parse(CLOCK_ISO) };

describe("parseClaudeCodeStopPayload", () => {
  it("returns a NormalizedHookEvent for a minimal valid payload", () => {
    const event = parseClaudeCodeStopPayload(
      JSON.stringify({ session_id: CLAUDE_ID }),
      fixedClock,
    );

    expect(event).toEqual({
      source: "claude_code",
      sourceEventName: "Stop",
      normalizedEventType: "session_end",
      sourceSessionId: CLAUDE_ID,
      timestamp: CLOCK_ISO,
      promptHash: null,
      model: null,
      codexSessionSource: null,
    });
  });

  it("prefers the camelCase endedAt field for the timestamp", () => {
    const event = parseClaudeCodeStopPayload(
      JSON.stringify({
        session_id: CLAUDE_ID,
        endedAt: ENDED_AT,
        ended_at: "2026-05-06T11:00:00Z",
      }),
      fixedClock,
    );

    expect(event?.timestamp).toBe(ENDED_AT);
  });

  it("falls back to snake_case ended_at when camelCase endedAt is absent", () => {
    const event = parseClaudeCodeStopPayload(
      JSON.stringify({ session_id: CLAUDE_ID, ended_at: ENDED_AT }),
      fixedClock,
    );

    expect(event?.timestamp).toBe(ENDED_AT);
  });

  it("falls back to clock when neither timestamp field is valid", () => {
    const event = parseClaudeCodeStopPayload(
      JSON.stringify({
        session_id: CLAUDE_ID,
        endedAt: "not-a-timestamp",
        ended_at: 12345,
      }),
      fixedClock,
    );

    expect(event?.timestamp).toBe(CLOCK_ISO);
  });

  it("strips prohibited fields (cwd, transcript_path) and still parses", () => {
    const event = parseClaudeCodeStopPayload(
      JSON.stringify({
        session_id: CLAUDE_ID,
        ended_at: ENDED_AT,
        cwd: "/home/user/secret",
        transcript_path: "/tmp/transcript.jsonl",
        stop_hook_active: false,
        hook_event_name: "Stop",
      }),
      fixedClock,
    );

    expect(event).not.toBeUndefined();
    expect(event?.sourceSessionId).toBe(CLAUDE_ID);
    expect(event?.timestamp).toBe(ENDED_AT);
    expect(event?.source).toBe("claude_code");
    expect(event?.normalizedEventType).toBe("session_end");
  });

  it("returns undefined for malformed JSON", () => {
    expect(
      parseClaudeCodeStopPayload("{not valid json", fixedClock),
    ).toBeUndefined();
  });

  it("returns undefined for a JSON array", () => {
    expect(
      parseClaudeCodeStopPayload("[1, 2, 3]", fixedClock),
    ).toBeUndefined();
  });

  it("returns undefined for a JSON primitive", () => {
    expect(
      parseClaudeCodeStopPayload('"just-a-string"', fixedClock),
    ).toBeUndefined();
  });

  it("returns undefined when session_id is missing", () => {
    expect(
      parseClaudeCodeStopPayload(
        JSON.stringify({ ended_at: ENDED_AT }),
        fixedClock,
      ),
    ).toBeUndefined();
  });

  it("returns undefined when session_id is an empty string", () => {
    expect(
      parseClaudeCodeStopPayload(
        JSON.stringify({ session_id: "" }),
        fixedClock,
      ),
    ).toBeUndefined();
  });

  it("returns undefined when session_id exceeds the 256-char max length", () => {
    const longId = "x".repeat(257);
    expect(
      parseClaudeCodeStopPayload(
        JSON.stringify({ session_id: longId }),
        fixedClock,
      ),
    ).toBeUndefined();
  });

  it("returns undefined when session_id is a number (wrong type)", () => {
    expect(
      parseClaudeCodeStopPayload(
        JSON.stringify({ session_id: 12345 }),
        fixedClock,
      ),
    ).toBeUndefined();
  });

  it("always sets promptHash to null (no prompt in Stop events)", () => {
    const event = parseClaudeCodeStopPayload(
      JSON.stringify({ session_id: CLAUDE_ID }),
      fixedClock,
    );
    expect(event?.promptHash).toBeNull();
  });

  it("always sets model to null (Stop events carry no model field)", () => {
    const event = parseClaudeCodeStopPayload(
      JSON.stringify({ session_id: CLAUDE_ID }),
      fixedClock,
    );
    expect(event?.model).toBeNull();
  });

  it("always sets codexSessionSource to null (not applicable to Claude Code)", () => {
    const event = parseClaudeCodeStopPayload(
      JSON.stringify({ session_id: CLAUDE_ID }),
      fixedClock,
    );
    expect(event?.codexSessionSource).toBeNull();
  });

  it("accepts a session_id at the 256-char boundary", () => {
    const boundaryId = "x".repeat(256);
    const event = parseClaudeCodeStopPayload(
      JSON.stringify({ session_id: boundaryId }),
      fixedClock,
    );
    expect(event?.sourceSessionId).toBe(boundaryId);
  });
});
