import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

import { runClaudePromptSubmit } from "../src/adapters/claude-code-prompt-submit";
import { runClaudeStop } from "../src/adapters/claude-code-stop";
import { parseCodexEvent } from "../src/adapters/codex-event";

const SESSION_ID = "11111111-2222-4333-8444-555555555555";

let tempDirs: string[] = [];

async function tempStateDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "musclemon-filter-test-"));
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

async function writeMapping(stateDir: string, sourceSessionId: string): Promise<void> {
  await writeFile(
    join(stateDir, "sessions.json"),
    JSON.stringify({
      mappings: [
        {
          claudeSessionId: sourceSessionId,
          musclemonSessionId: SESSION_ID,
          openedAt: "2026-05-07T09:00:00Z",
        },
      ],
    }),
    "utf8",
  );
}

afterEach(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
  tempDirs = [];
});

describe("parseCodexEvent boundary filter wiring (modern surface)", () => {
  it("strips forbidden fields while preserving valid modern session fields", () => {
    const event = parseCodexEvent({
      stdinText: JSON.stringify({
        session_id: "sess-1",
        hook_event_name: "SessionStart",
        cwd: "/home/user",
        tool_input: { command: "cat secret.txt" },
        video: "base64-video",
      }),
      argv: ["node", "codex-session-start.mjs"],
    });

    expect(event?.sessionId).toBe("sess-1");
    expect(event?.eventName).toBe("SessionStart");
    expect(event).not.toHaveProperty("cwd");
    expect(event).not.toHaveProperty("tool_input");
    expect(event).not.toHaveProperty("video");
  });

  it("strips an invalid modern hook_event_name enum value", () => {
    const event = parseCodexEvent({
      stdinText: JSON.stringify({
        session_id: "sess-1",
        hook_event_name: "UnknownEvent",
      }),
      argv: ["node", "codex-stop.mjs"],
    });

    expect(event?.eventName).toBe("");
  });

  it("strips a modern session_id with an invalid type", () => {
    const event = parseCodexEvent({
      stdinText: JSON.stringify({
        session_id: 42,
        hook_event_name: "SessionStart",
      }),
      argv: ["node", "codex-session-start.mjs"],
    });

    expect(event?.sessionId).toBeUndefined();
  });

  it("passes through all valid modern fields read by Codex adapters", () => {
    const event = parseCodexEvent({
      stdinText: JSON.stringify({
        hook_event_name: "UserPromptSubmit",
        session_id: "sess-1",
        prompt: "hello",
        model: "gpt-5",
        source: "startup",
        turn_id: "t-1",
      }),
      argv: ["node", "codex-prompt-submit.mjs"],
    });

    expect(event).toEqual({
      source: "modern",
      eventName: "UserPromptSubmit",
      sessionId: "sess-1",
      turnId: "t-1",
      promptText: "hello",
      model: "gpt-5",
      codexSessionSource: "startup",
    });
  });
});

describe("parseCodexEvent boundary filter wiring (legacy surface)", () => {
  it("strips forbidden fields while preserving valid legacy argv fields", () => {
    const event = parseCodexEvent({
      stdinText: "",
      argv: [
        "node",
        "codex-notify.mjs",
        JSON.stringify({
          type: "agent-turn-complete",
          "thread-id": "t1",
          cwd: "/home/user",
          "input-messages": ["hello"],
        }),
      ],
    });

    expect(event?.sessionId).toBe("t1");
    expect(event?.eventName).toBe("agent-turn-complete");
    expect(event).not.toHaveProperty("cwd");
    expect(event).not.toHaveProperty("input-messages");
  });

  it("strips an invalid legacy type enum value", () => {
    const event = parseCodexEvent({
      stdinText: "",
      argv: [
        "node",
        "codex-notify.mjs",
        JSON.stringify({
          type: "unknown",
          "thread-id": "t1",
        }),
      ],
    });

    expect(event?.eventName).toBe("");
  });

  it("returns undefined sessionId when legacy thread-id is missing", () => {
    const event = parseCodexEvent({
      stdinText: "",
      argv: [
        "node",
        "codex-notify.mjs",
        JSON.stringify({
          type: "agent-turn-complete",
        }),
      ],
    });

    expect(event?.sessionId).toBeUndefined();
  });
});

describe("runClaudePromptSubmit boundary filter wiring", () => {
  it("strips forbidden fields and sends only the heartbeat body fields", async () => {
    const stateDir = await tempStateDir();
    await writeMapping(stateDir, "s1");
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const logs = log();

    const code = await runClaudePromptSubmit({
      stdin: stdinFrom({
        session_id: "s1",
        submitted_at: "2026-05-07T10:00:00Z",
        cwd: "/home/user",
        transcript_path: "/tmp/transcript.jsonl",
        video: "base64-video",
        tool_input: { command: "cat secret.txt" },
      }),
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_API_BASE: "http://api.test",
        MUSCLEMON_AUTH_TOKEN: "token-1",
      },
      fetch,
      clock: { now: () => Date.parse("2026-05-07T10:30:00.000Z") },
      log: logs,
    });

    expect(code).toBe(0);
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][0]).toBe(`http://api.test/v1/sessions/${SESSION_ID}`);
    const body = JSON.parse(
      (fetch.mock.calls[0][1] as { body: string }).body,
    ) as Record<string, unknown>;
    expect(body).toEqual({
      last_activity_at: "2026-05-07T10:00:00Z",
      status: "active",
      turn_count: 1,
    });
    expect(Object.keys(body).sort()).toEqual([
      "last_activity_at",
      "status",
      "turn_count",
    ]);
    expect(logs.error).not.toHaveBeenCalled();
  });

  it("logs the existing missing session_id error for an empty session_id", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const logs = log();

    const code = await runClaudePromptSubmit({
      stdin: stdinFrom({ session_id: "" }),
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_API_BASE: "http://api.test",
        MUSCLEMON_AUTH_TOKEN: "token-1",
      },
      fetch,
      log: logs,
    });

    expect(code).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(logs.error).toHaveBeenCalledWith(
      "Musclemon: Claude UserPromptSubmit hook event is missing a string session_id.",
    );
  });

  it("falls back to clock.now() when submitted_at is invalid", async () => {
    const stateDir = await tempStateDir();
    await writeMapping(stateDir, "s1");
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));

    const code = await runClaudePromptSubmit({
      stdin: stdinFrom({
        session_id: "s1",
        submitted_at: "not-a-timestamp",
      }),
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_API_BASE: "http://api.test",
        MUSCLEMON_AUTH_TOKEN: "token-1",
      },
      fetch,
      clock: { now: () => Date.parse("2026-05-07T10:30:00.000Z") },
      log: log(),
    });

    expect(code).toBe(0);
    expect(fetch).toHaveBeenCalledOnce();
    expect(JSON.parse((fetch.mock.calls[0][1] as { body: string }).body)).toEqual({
      last_activity_at: "2026-05-07T10:30:00.000Z",
      status: "active",
      turn_count: 1,
    });
  });

  it("processes a valid minimal payload", async () => {
    const stateDir = await tempStateDir();
    await writeMapping(stateDir, "s1");
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));

    const code = await runClaudePromptSubmit({
      stdin: stdinFrom({ session_id: "s1" }),
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_API_BASE: "http://api.test",
        MUSCLEMON_AUTH_TOKEN: "token-1",
      },
      fetch,
      clock: { now: () => Date.parse("2026-05-07T10:30:00.000Z") },
      log: log(),
    });

    expect(code).toBe(0);
    expect(fetch).toHaveBeenCalledOnce();
    expect(JSON.parse((fetch.mock.calls[0][1] as { body: string }).body)).toEqual({
      last_activity_at: "2026-05-07T10:30:00.000Z",
      status: "active",
      turn_count: 1,
    });
  });
});

describe("runClaudeStop boundary filter wiring", () => {
  it("strips forbidden fields and forwards only the session-end body", async () => {
    const stateDir = await tempStateDir();
    await writeMapping(stateDir, "s1");
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const logs = log();

    const code = await runClaudeStop({
      stdin: stdinFrom({
        session_id: "s1",
        ended_at: "2026-05-07T10:00:00Z",
        cwd: "/home/user",
        transcript_path: "/tmp/transcript.jsonl",
        video: "base64-video",
        tool_input: { command: "cat secret.txt" },
        stop_hook_active: false,
        hook_event_name: "Stop",
      }),
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_API_BASE: "http://api.test",
        MUSCLEMON_AUTH_TOKEN: "token-1",
      },
      fetch,
      clock: { now: () => Date.parse("2026-05-07T10:30:00.000Z") },
      log: logs,
    });

    expect(code).toBe(0);
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][0]).toBe(`http://api.test/v1/sessions/${SESSION_ID}/end`);
    const body = JSON.parse(
      (fetch.mock.calls[0][1] as { body: string }).body,
    ) as Record<string, unknown>;
    // Only ended_at appears in the POST body — forbidden fields are stripped
    expect(body).toEqual({ ended_at: "2026-05-07T10:00:00Z" });
    expect(Object.keys(body).sort()).toEqual(["ended_at"]);
    expect(logs.error).not.toHaveBeenCalled();
  });

  it("logs the error for an empty session_id", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const logs = log();

    const code = await runClaudeStop({
      stdin: stdinFrom({ session_id: "" }),
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_API_BASE: "http://api.test",
        MUSCLEMON_AUTH_TOKEN: "token-1",
      },
      fetch,
      log: logs,
    });

    expect(code).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(logs.error).toHaveBeenCalledWith(
      "Musclemon: Claude Stop hook event is missing a string session_id.",
    );
  });

  it("falls back to clock.now() when ended_at is invalid", async () => {
    const stateDir = await tempStateDir();
    await writeMapping(stateDir, "s1");
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));

    const code = await runClaudeStop({
      stdin: stdinFrom({
        session_id: "s1",
        ended_at: "not-a-timestamp",
      }),
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_API_BASE: "http://api.test",
        MUSCLEMON_AUTH_TOKEN: "token-1",
      },
      fetch,
      clock: { now: () => Date.parse("2026-05-07T10:30:00.000Z") },
      log: log(),
    });

    expect(code).toBe(0);
    expect(fetch).toHaveBeenCalledOnce();
    expect(JSON.parse((fetch.mock.calls[0][1] as { body: string }).body)).toEqual({
      ended_at: "2026-05-07T10:30:00.000Z",
    });
  });

  it("processes a valid minimal payload", async () => {
    const stateDir = await tempStateDir();
    await writeMapping(stateDir, "s1");
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));

    const code = await runClaudeStop({
      stdin: stdinFrom({ session_id: "s1" }),
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_API_BASE: "http://api.test",
        MUSCLEMON_AUTH_TOKEN: "token-1",
      },
      fetch,
      clock: { now: () => Date.parse("2026-05-07T10:30:00.000Z") },
      log: log(),
    });

    expect(code).toBe(0);
    expect(fetch).toHaveBeenCalledOnce();
    expect(JSON.parse((fetch.mock.calls[0][1] as { body: string }).body)).toEqual({
      ended_at: "2026-05-07T10:30:00.000Z",
    });
  });
});
