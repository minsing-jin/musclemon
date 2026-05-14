import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

import { runCodexStop } from "../src/adapters/codex-cli-stop";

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

afterEach(async () => {
  await Promise.all(
    tempDirs.map((dir) => rm(dir, { recursive: true, force: true })),
  );
  tempDirs = [];
});

describe("runCodexStop", () => {
  it("modern hooks: resolves the mapping and posts the end event with clock now()", async () => {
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

    const code = await runCodexStop({
      stdin: stdinFrom({
        session_id: CODEX_THREAD_ID,
        turn_id: "turn-1",
        hook_event_name: "Stop",
        // privacy: these fields exist in the real payload but must not leak
        transcript_path: "/tmp/transcript.jsonl",
        cwd: "/tmp",
        model: "gpt-5",
        permission_mode: "default",
        stop_hook_active: false,
        last_assistant_message: "secret reply",
      }),
      argv: ["node", "codex-stop.mjs"],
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
      `http://api.test/v1/sessions/${SESSION_ID}/end`,
      expect.objectContaining({
        method: "POST",
        headers: {
          Authorization: "Bearer token-1",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ended_at: NOW_ISO }),
      }),
    );
    expect(logs.error).not.toHaveBeenCalled();
    expect(logs.warn).not.toHaveBeenCalled();
  });

  it("legacy notify: parses kebab-case JSON from the last argv element", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const logs = log();
    const legacyPayload = {
      type: "agent-turn-complete",
      "thread-id": SESSION_ID,
      "turn-id": "12345",
      cwd: "/Users/example/project",
      client: "codex-tui",
      // privacy: must not leak
      "input-messages": ["Rename `foo` to `bar`."],
      "last-assistant-message": "Rename complete.",
    };

    const code = await runCodexStop({
      stdin: emptyStdin(),
      argv: ["node", "codex-notify.mjs", JSON.stringify(legacyPayload)],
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
      `http://api.test/v1/sessions/${SESSION_ID}/end`,
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ ended_at: NOW_ISO }),
      }),
    );
    // Body must be exactly { ended_at }; nothing from input-messages or
    // last-assistant-message can have leaked through.
    const sentBody = JSON.parse((fetch.mock.calls[0][1] as { body: string }).body);
    expect(Object.keys(sentBody)).toEqual(["ended_at"]);
    expect(logs.error).not.toHaveBeenCalled();
  });

  it("does not fetch when MUSCLEMON_AUTH_TOKEN is missing", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const logs = log();

    const code = await runCodexStop({
      stdin: stdinFrom({
        session_id: SESSION_ID,
        hook_event_name: "Stop",
      }),
      argv: ["node", "codex-stop.mjs"],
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
      "Musclemon: missing MUSCLEMON_AUTH_TOKEN; skipping session end POST.",
    );
  });

  it("errors when neither stdin nor argv carries a parseable Codex event", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const logs = log();

    const code = await runCodexStop({
      stdin: emptyStdin(),
      argv: ["node", "codex-stop.mjs"],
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
      "Musclemon: Codex Stop hook event is missing a Codex session id (session_id or thread-id).",
    );
  });

  it("errors when the resolved session is missing for a non-UUID Codex id", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const logs = log();

    const code = await runCodexStop({
      stdin: stdinFrom({
        session_id: "not-a-uuid",
        hook_event_name: "Stop",
      }),
      argv: ["node", "codex-stop.mjs"],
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
      "Musclemon: no session mapping found for Codex session id not-a-uuid.",
    );
  });

  it("strict mode returns a non-zero exit code on missing session id", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const logs = log();

    const code = await runCodexStop({
      stdin: stdinFrom({ hook_event_name: "Stop" }),
      argv: ["node", "codex-stop.mjs"],
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_AUTH_TOKEN: "token-1",
        MUSCLEMON_HOOK_STRICT: "1",
      },
      fetch,
      log: logs,
    });

    expect(code).toBe(1);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("queues a retry entry on 5xx server error", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: false, status: 503 }));
    const logs = log();

    const code = await runCodexStop({
      stdin: stdinFrom({
        session_id: SESSION_ID,
        hook_event_name: "Stop",
      }),
      argv: ["node", "codex-stop.mjs"],
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_AUTH_TOKEN: "token-1",
      },
      fetch,
      clock: { now: () => Date.parse(NOW_ISO) },
      log: logs,
    });

    expect(code).toBe(0);
    const queue = await readFile(
      join(stateDir, "queue", "end-events.ndjson"),
      "utf8",
    );
    const entry = JSON.parse(queue.trim());
    expect(entry).toMatchObject({
      musclemonSessionId: SESSION_ID,
      endedAt: NOW_ISO,
      queuedAt: NOW_ISO,
    });
  });

  it("warns and proceeds when the event name is unexpected", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const logs = log();

    const code = await runCodexStop({
      stdin: stdinFrom({
        session_id: SESSION_ID,
        hook_event_name: "PostToolUse",
      }),
      argv: ["node", "codex-stop.mjs"],
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_AUTH_TOKEN: "token-1",
      },
      fetch,
      clock: { now: () => Date.parse(NOW_ISO) },
      log: logs,
    });

    expect(code).toBe(0);
    expect(fetch).toHaveBeenCalledOnce();
    expect(logs.warn).toHaveBeenCalledWith(
      expect.stringContaining("PostToolUse"),
    );
  });
});
