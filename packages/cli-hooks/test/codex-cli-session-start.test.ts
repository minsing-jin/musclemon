import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

import { runCodexSessionStart } from "../src/adapters/codex-cli-session-start";

const CODEX_SESSION_ID = "codex-session-abc";
const NOW_ISO = "2026-05-06T12:00:00.000Z";

let tempDirs: string[] = [];

async function tempStateDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "musclemon-session-start-"));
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
  return { error: vi.fn(), warn: vi.fn() };
}

afterEach(async () => {
  await Promise.all(
    tempDirs.map((dir) => rm(dir, { recursive: true, force: true })),
  );
  tempDirs = [];
});

describe("runCodexSessionStart", () => {
  it("creates a session mapping and writes current-session.json", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 201 }));
    const logs = log();

    const code = await runCodexSessionStart({
      stdin: stdinFrom({
        session_id: CODEX_SESSION_ID,
        hook_event_name: "SessionStart",
        source: "startup",
        model: "gpt-5",
        permission_mode: "default",
        // privacy: cwd and transcript_path must not be forwarded
        cwd: "/Users/test/project",
        transcript_path: null,
      }),
      argv: ["node", "codex-session-start.mjs"],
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
      "http://api.test/v1/sessions",
      expect.objectContaining({
        method: "POST",
        headers: {
          Authorization: "Bearer token-1",
          "Content-Type": "application/json",
        },
      }),
    );

    const sentBody = JSON.parse(
      (fetch.mock.calls[0][1] as { body: string }).body,
    );
    expect(sentBody.session_id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(sentBody.source).toBe("codex_cli");
    expect(sentBody.started_at).toBe(NOW_ISO);
    expect(sentBody.workspace_label).toBeNull();
    expect(sentBody.cwd).toBeUndefined();

    const stateText = await readFile(
      join(stateDir, "current-session.json"),
      "utf8",
    );
    const state = JSON.parse(stateText);
    expect(state.source).toBe("codex_cli");
    expect(state.turnCount).toBe(0);
    expect(state.status).toBe("active");
    expect(state.sessionStartedAt).toBe(NOW_ISO);
  });

  it("handles resume event (409 conflict) as success", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: false, status: 409 }));
    const logs = log();

    const code = await runCodexSessionStart({
      stdin: stdinFrom({
        session_id: CODEX_SESSION_ID,
        hook_event_name: "SessionStart",
        source: "resume",
        model: "gpt-5",
      }),
      argv: ["node", "codex-session-start.mjs"],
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
    expect(logs.error).not.toHaveBeenCalled();
  });

  it("skips POST when MUSCLEMON_AUTH_TOKEN is missing", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 201 }));
    const logs = log();

    const code = await runCodexSessionStart({
      stdin: stdinFrom({
        session_id: CODEX_SESSION_ID,
        hook_event_name: "SessionStart",
        source: "startup",
      }),
      argv: ["node", "codex-session-start.mjs"],
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_API_BASE: "http://api.test",
      },
      fetch,
      clock: { now: () => Date.parse(NOW_ISO) },
      log: logs,
    });

    expect(code).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(logs.warn).toHaveBeenCalledWith(
      "Musclemon: missing MUSCLEMON_AUTH_TOKEN; skipping session start POST.",
    );

    const stateText = await readFile(
      join(stateDir, "current-session.json"),
      "utf8",
    );
    const state = JSON.parse(stateText);
    expect(state.source).toBe("codex_cli");
    expect(state.status).toBe("active");
  });

  it("errors when session_id is missing from the payload", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 201 }));
    const logs = log();

    const code = await runCodexSessionStart({
      stdin: stdinFrom({
        hook_event_name: "SessionStart",
        source: "startup",
      }),
      argv: ["node", "codex-session-start.mjs"],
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
      "Musclemon: Codex SessionStart hook event is missing a session_id.",
    );
  });

  it("strict mode returns 1 when session_id is missing", async () => {
    const stateDir = await tempStateDir();
    const logs = log();

    const code = await runCodexSessionStart({
      stdin: stdinFrom({ hook_event_name: "SessionStart" }),
      argv: ["node", "codex-session-start.mjs"],
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_AUTH_TOKEN: "token-1",
        MUSCLEMON_HOOK_STRICT: "1",
      },
      fetch: vi.fn(),
      log: logs,
    });

    expect(code).toBe(1);
  });

  it("ignores legacy notify payloads (no SessionStart in legacy)", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 201 }));
    const logs = log();
    const legacyPayload = {
      type: "agent-turn-complete",
      "thread-id": "some-session",
    };

    const code = await runCodexSessionStart({
      stdin: emptyStdin(),
      argv: ["node", "codex-notify.mjs", JSON.stringify(legacyPayload)],
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_AUTH_TOKEN: "token-1",
      },
      fetch,
      clock: { now: () => Date.parse(NOW_ISO) },
      log: logs,
    });

    expect(code).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(logs.warn).toHaveBeenCalledWith(
      "Musclemon: Codex legacy notify program does not emit SessionStart; ignoring.",
    );
  });

  it("warns and continues when unexpected event name is received", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 201 }));
    const logs = log();

    const code = await runCodexSessionStart({
      stdin: stdinFrom({
        session_id: CODEX_SESSION_ID,
        hook_event_name: "UserPromptSubmit",
        source: "startup",
      }),
      argv: ["node", "codex-session-start.mjs"],
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_AUTH_TOKEN: "token-1",
      },
      fetch,
      clock: { now: () => Date.parse(NOW_ISO) },
      log: logs,
    });

    expect(code).toBe(0);
    expect(logs.warn).toHaveBeenCalledWith(
      expect.stringContaining("UserPromptSubmit"),
    );
  });

  it("strict mode returns 1 on server error (5xx)", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: false, status: 503 }));
    const logs = log();

    const code = await runCodexSessionStart({
      stdin: stdinFrom({
        session_id: CODEX_SESSION_ID,
        hook_event_name: "SessionStart",
        source: "startup",
      }),
      argv: ["node", "codex-session-start.mjs"],
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_AUTH_TOKEN: "token-1",
        MUSCLEMON_HOOK_STRICT: "1",
      },
      fetch,
      clock: { now: () => Date.parse(NOW_ISO) },
      log: logs,
    });

    expect(code).toBe(1);
  });
});
