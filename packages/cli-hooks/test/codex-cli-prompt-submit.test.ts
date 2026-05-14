import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

import { runCodexPromptSubmit } from "../src/adapters/codex-cli-prompt-submit";

const CODEX_THREAD_ID = "codex-thread-uuid";
const SESSION_ID = "11111111-2222-4333-8444-555555555555";
const NOW_ISO = "2026-05-06T12:30:00.000Z";

let tempDirs: string[] = [];

async function tempStateDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "musclemon-cli-hooks-"));
  tempDirs.push(dir);
  return dir;
}

function stdinFrom(value: unknown): Readable {
  return Readable.from([JSON.stringify(value)]);
}

function emptyStdin(): Readable {
  return Readable.from([]);
}

function log() {
  return {
    error: vi.fn(),
    warn: vi.fn(),
  };
}

function sha256(text: string): string {
  return `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.map((dir) => rm(dir, { recursive: true, force: true })),
  );
  tempDirs = [];
});

describe("runCodexPromptSubmit", () => {
  it("modern hooks: resolves the mapping, increments turn_count, and PATCHes the heartbeat", async () => {
    const stateDir = await tempStateDir();
    await writeFile(
      join(stateDir, "sessions.json"),
      JSON.stringify({
        mappings: [
          {
            claudeSessionId: CODEX_THREAD_ID,
            musclemonSessionId: SESSION_ID,
            openedAt: "2026-05-06T11:59:00Z",
          },
        ],
      }),
      "utf8",
    );
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const logs = log();

    const code = await runCodexPromptSubmit({
      stdin: stdinFrom({
        session_id: CODEX_THREAD_ID,
        turn_id: "turn-1",
        hook_event_name: "UserPromptSubmit",
        // privacy: these fields exist but must not leak
        prompt: "please don't ship me",
        transcript_path: "/tmp/transcript.jsonl",
        cwd: "/tmp",
        model: "gpt-5",
        permission_mode: "default",
      }),
      argv: ["node", "codex-prompt-submit.mjs"],
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_API_BASE: "http://api.test",
        MUSCLEMON_AUTH_TOKEN: "token-1",
      },
      fetch,
      clock: { now: () => Date.parse(NOW_ISO) },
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
        body: expect.any(String),
      }),
    );
    expect(JSON.parse((fetch.mock.calls[0][1] as { body: string }).body)).toEqual({
      last_activity_at: NOW_ISO,
      status: "active",
      turn_count: 1,
      prompt_hash: sha256("please don't ship me"),
    });
    expect(logs.error).not.toHaveBeenCalled();

    const persisted = JSON.parse(
      await readFile(join(stateDir, "turn-counts.json"), "utf8"),
    );
    expect(persisted).toEqual({ counts: { [SESSION_ID]: 1 } });
  });

  it("does not leak prompt content or turn_id into the request body", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));

    await runCodexPromptSubmit({
      stdin: stdinFrom({
        session_id: SESSION_ID,
        turn_id: "turn-secret",
        hook_event_name: "UserPromptSubmit",
        prompt: "DROP TABLE users; --",
      }),
      argv: ["node", "codex-prompt-submit.mjs"],
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_AUTH_TOKEN: "token-1",
      },
      fetch,
      clock: { now: () => Date.parse(NOW_ISO) },
      log: log(),
    });

    const body = JSON.parse(
      (fetch.mock.calls[0][1] as { body: string }).body,
    );
    expect(Object.keys(body).sort()).toEqual([
      "last_activity_at",
      "prompt_hash",
      "status",
      "turn_count",
    ]);
    expect(body.prompt_hash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(JSON.stringify(body)).not.toContain("DROP TABLE");
    expect(JSON.stringify(body)).not.toContain("turn-secret");
  });

  it("increments the local counter monotonically across calls", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));

    for (let i = 0; i < 3; i += 1) {
      await runCodexPromptSubmit({
        stdin: stdinFrom({
          session_id: SESSION_ID,
          hook_event_name: "UserPromptSubmit",
        }),
        argv: ["node", "codex-prompt-submit.mjs"],
        env: {
          MUSCLEMON_STATE_DIR: stateDir,
          MUSCLEMON_AUTH_TOKEN: "token-1",
        },
        fetch,
        clock: { now: () => Date.parse(NOW_ISO) },
        log: log(),
      });
    }

    const turnCounts = fetch.mock.calls.map((call) =>
      JSON.parse((call[1] as { body: string }).body).turn_count,
    );
    expect(turnCounts).toEqual([1, 2, 3]);
  });

  it("ignores legacy notify payloads (no UserPromptSubmit equivalent)", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const logs = log();
    const legacyPayload = {
      type: "agent-turn-complete",
      "thread-id": SESSION_ID,
      "turn-id": "12345",
    };

    const code = await runCodexPromptSubmit({
      stdin: emptyStdin(),
      argv: ["node", "codex-prompt-submit.mjs", JSON.stringify(legacyPayload)],
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_AUTH_TOKEN: "token-1",
      },
      fetch,
      log: logs,
    });

    expect(code).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(logs.warn).toHaveBeenCalledWith(
      "Musclemon: Codex legacy notify program does not emit UserPromptSubmit; ignoring payload.",
    );
  });

  it("does not fetch when MUSCLEMON_AUTH_TOKEN is missing", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const logs = log();

    const code = await runCodexPromptSubmit({
      stdin: stdinFrom({
        session_id: SESSION_ID,
        hook_event_name: "UserPromptSubmit",
      }),
      argv: ["node", "codex-prompt-submit.mjs"],
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
      },
      fetch,
      clock: { now: () => Date.parse(NOW_ISO) },
      log: logs,
    });

    expect(code).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(logs.warn).toHaveBeenCalledWith(
      "Musclemon: missing MUSCLEMON_AUTH_TOKEN; skipping session heartbeat PATCH.",
    );
  });

  it("rejects events without a string session_id", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const logs = log();

    const code = await runCodexPromptSubmit({
      stdin: stdinFrom({ hook_event_name: "UserPromptSubmit" }),
      argv: ["node", "codex-prompt-submit.mjs"],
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
      "Musclemon: Codex UserPromptSubmit hook event is missing a Codex session_id.",
    );
  });
});
