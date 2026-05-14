import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

import { runClaudePromptSubmit } from "../src/adapters/claude-code-prompt-submit";

const CLAUDE_ID = "claude-internal-uuid";
const SESSION_ID = "11111111-2222-4333-8444-555555555555";
const SUBMITTED_AT = "2026-05-06T12:00:00Z";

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

describe("runClaudePromptSubmit", () => {
  it("resolves the mapping, increments turn_count, and PATCHes the heartbeat", async () => {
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

    const code = await runClaudePromptSubmit({
      stdin: stdinFrom({
        session_id: CLAUDE_ID,
        hook_event_name: "UserPromptSubmit",
        // The real Claude payload also includes ``prompt`` and
        // ``transcript_path`` — confirm we don't pass them through.
        prompt: "please don't ship me",
        transcript_path: "/tmp/transcript.jsonl",
        cwd: "/tmp",
        submitted_at: SUBMITTED_AT,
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
      `http://api.test/v1/sessions/${SESSION_ID}`,
      expect.objectContaining({
        method: "PATCH",
        headers: {
          Authorization: "Bearer token-1",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          last_activity_at: SUBMITTED_AT,
          status: "active",
          turn_count: 1,
        }),
      }),
    );
    expect(logs.error).not.toHaveBeenCalled();

    const persisted = JSON.parse(
      await readFile(join(stateDir, "turn-counts.json"), "utf8"),
    );
    expect(persisted).toEqual({ counts: { [SESSION_ID]: 1 } });
  });

  it("falls back to clock.now() when the event has no timestamp", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const logs = log();

    const code = await runClaudePromptSubmit({
      stdin: stdinFrom({
        session_id: SESSION_ID,
        hook_event_name: "UserPromptSubmit",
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
      `http://api.test/v1/sessions/${SESSION_ID}`,
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({
          last_activity_at: "2026-05-06T12:30:00.000Z",
          status: "active",
          turn_count: 1,
        }),
      }),
    );
  });

  it("increments the local counter monotonically across calls", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));

    for (let i = 0; i < 3; i += 1) {
      await runClaudePromptSubmit({
        stdin: stdinFrom({
          session_id: SESSION_ID,
          hook_event_name: "UserPromptSubmit",
          submitted_at: SUBMITTED_AT,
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
    }

    const turnCounts = fetch.mock.calls.map((call) =>
      JSON.parse((call[1] as { body: string }).body).turn_count,
    );
    expect(turnCounts).toEqual([1, 2, 3]);
  });

  it("does not fetch when MUSCLEMON_AUTH_TOKEN is missing", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const logs = log();

    const code = await runClaudePromptSubmit({
      stdin: stdinFrom({
        session_id: SESSION_ID,
        hook_event_name: "UserPromptSubmit",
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
      "Musclemon: missing MUSCLEMON_AUTH_TOKEN; skipping session heartbeat PATCH.",
    );
  });

  it("auto-creates a local session for a non-UUID Claude id and sends heartbeat", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const logs = log();

    const code = await runClaudePromptSubmit({
      stdin: stdinFrom({
        session_id: "not-a-uuid",
        hook_event_name: "UserPromptSubmit",
        submitted_at: SUBMITTED_AT,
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

    // Auto-create succeeds and heartbeat is sent.
    expect(code).toBe(0);
    expect(fetch).toHaveBeenCalledOnce();
    expect(logs.error).not.toHaveBeenCalled();
    // A warn is emitted to explain the auto-creation.
    expect(logs.warn).toHaveBeenCalledWith(
      expect.stringContaining("auto-created local session"),
    );
  });

  it("rejects events without a string session_id", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const logs = log();

    const code = await runClaudePromptSubmit({
      stdin: stdinFrom({ hook_event_name: "UserPromptSubmit" }),
      env: { MUSCLEMON_STATE_DIR: stateDir, MUSCLEMON_AUTH_TOKEN: "token-1" },
      fetch,
      log: logs,
    });

    expect(code).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(logs.error).toHaveBeenCalledWith(
      "Musclemon: Claude UserPromptSubmit hook event is missing a string session_id.",
    );
  });

  it("writes current-session.json with sessionId, source, timestamp, turnCount on session-start", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));

    await runClaudePromptSubmit({
      stdin: stdinFrom({
        session_id: SESSION_ID,
        hook_event_name: "UserPromptSubmit",
        submitted_at: SUBMITTED_AT,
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

    const state = JSON.parse(
      await readFile(join(stateDir, "current-session.json"), "utf8"),
    );
    expect(state).toMatchObject({
      sessionId: SESSION_ID,
      source: "claude_code",
      timestamp: SUBMITTED_AT,
      turnCount: 1,
      sessionStartedAt: SUBMITTED_AT,
    });
  });

  it("preserves sessionStartedAt across subsequent turns", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const FIRST_TURN_AT = "2026-05-06T12:00:00Z";
    const SECOND_TURN_AT = "2026-05-06T12:05:00Z";

    // First turn (session-start).
    await runClaudePromptSubmit({
      stdin: stdinFrom({
        session_id: SESSION_ID,
        hook_event_name: "UserPromptSubmit",
        submitted_at: FIRST_TURN_AT,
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

    // Second turn — sessionStartedAt must not change.
    await runClaudePromptSubmit({
      stdin: stdinFrom({
        session_id: SESSION_ID,
        hook_event_name: "UserPromptSubmit",
        submitted_at: SECOND_TURN_AT,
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

    const state = JSON.parse(
      await readFile(join(stateDir, "current-session.json"), "utf8"),
    );
    expect(state.turnCount).toBe(2);
    expect(state.timestamp).toBe(SECOND_TURN_AT);
    expect(state.sessionStartedAt).toBe(FIRST_TURN_AT); // unchanged
  });

  it("writes current-session.json even when MUSCLEMON_AUTH_TOKEN is missing", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));

    await runClaudePromptSubmit({
      stdin: stdinFrom({
        session_id: SESSION_ID,
        hook_event_name: "UserPromptSubmit",
        submitted_at: SUBMITTED_AT,
      }),
      env: { MUSCLEMON_STATE_DIR: stateDir },
      fetch,
      clock: { now: () => Date.parse("2026-05-06T12:30:00.000Z") },
      log: log(),
    });

    // State file must be written even when the backend is unreachable.
    const state = JSON.parse(
      await readFile(join(stateDir, "current-session.json"), "utf8"),
    );
    expect(state.sessionId).toBe(SESSION_ID);
    expect(state.turnCount).toBe(1);
    // No fetch should happen without the auth token.
    expect(fetch).not.toHaveBeenCalled();
  });
});
