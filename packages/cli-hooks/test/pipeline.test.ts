// Direct tests for the shared normalization/transport pipeline that both the
// Claude Code and Codex CLI adapters delegate to. The per-adapter tests cover
// end-to-end vendor parsing; these tests pin down the common contract:
//   - mapping resolution (with adapter-supplied "not found" message),
//   - auth-token gating,
//   - exit-code mapping for sent / dropped / queued / queue_failed,
//   - offline-buffer queueing on 5xx and network failures,
//   - turn-counter increment on the heartbeat path.

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { readConfig } from "../src/config";
import {
  runHeartbeatPipeline,
  runSessionEndPipeline,
} from "../src/pipeline";
import {
  readCurrentSessionState,
  writeCurrentSessionState,
} from "../src/state";

const SESSION_ID = "11111111-2222-4333-8444-555555555555";
const SOURCE_ID = "vendor-source-id";
const NOW_ISO = "2026-05-06T12:30:00.000Z";

let tempDirs: string[] = [];

async function tempStateDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "musclemon-pipeline-"));
  tempDirs.push(dir);
  return dir;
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

async function writeMapping(stateDir: string): Promise<void> {
  await writeFile(
    join(stateDir, "sessions.json"),
    JSON.stringify({
      mappings: [
        {
          claudeSessionId: SOURCE_ID,
          musclemonSessionId: SESSION_ID,
          openedAt: "2026-05-06T11:59:00Z",
        },
      ],
    }),
    "utf8",
  );
}

describe("runSessionEndPipeline", () => {
  it("posts to the shared transport when mapping + auth are present", async () => {
    const stateDir = await tempStateDir();
    await writeMapping(stateDir);
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const logs = log();
    const config = readConfig({
      MUSCLEMON_STATE_DIR: stateDir,
      MUSCLEMON_API_BASE: "http://api.test",
      MUSCLEMON_AUTH_TOKEN: "tok",
    });

    const code = await runSessionEndPipeline(
      { sourceSessionId: SOURCE_ID, endedAt: NOW_ISO },
      {
        config,
        fetch,
        clock: { now: () => Date.parse(NOW_ISO) },
        log: logs,
        mappingNotFoundMessage: (id) => `vendor-X not found: ${id}`,
      },
    );

    expect(code).toBe(0);
    expect(fetch).toHaveBeenCalledWith(
      `http://api.test/v1/sessions/${SESSION_ID}/end`,
      expect.objectContaining({
        method: "POST",
        headers: {
          Authorization: "Bearer tok",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ended_at: NOW_ISO }),
      }),
    );
  });

  it("logs the adapter-supplied mapping-not-found message and skips the POST", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const logs = log();
    const config = readConfig({
      MUSCLEMON_STATE_DIR: stateDir,
      MUSCLEMON_AUTH_TOKEN: "tok",
    });

    const code = await runSessionEndPipeline(
      { sourceSessionId: "not-a-uuid", endedAt: NOW_ISO },
      {
        config,
        fetch,
        clock: { now: () => Date.parse(NOW_ISO) },
        log: logs,
        mappingNotFoundMessage: (id) =>
          `Musclemon: no session mapping found for vendor-X session id ${id}.`,
      },
    );

    expect(code).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(logs.error).toHaveBeenCalledWith(
      "Musclemon: no session mapping found for vendor-X session id not-a-uuid.",
    );
  });

  it("warns and skips the POST when MUSCLEMON_AUTH_TOKEN is missing", async () => {
    const stateDir = await tempStateDir();
    await writeMapping(stateDir);
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const logs = log();
    const config = readConfig({ MUSCLEMON_STATE_DIR: stateDir });

    const code = await runSessionEndPipeline(
      { sourceSessionId: SOURCE_ID, endedAt: NOW_ISO },
      {
        config,
        fetch,
        clock: { now: () => Date.parse(NOW_ISO) },
        log: logs,
        mappingNotFoundMessage: () => "irrelevant",
      },
    );

    expect(code).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(logs.warn).toHaveBeenCalledWith(
      "Musclemon: missing MUSCLEMON_AUTH_TOKEN; skipping session end POST.",
    );
  });

  it("queues to the shared offline-buffer on 5xx", async () => {
    const stateDir = await tempStateDir();
    await writeMapping(stateDir);
    const fetch = vi.fn(async () => ({ ok: false, status: 503 }));
    const config = readConfig({
      MUSCLEMON_STATE_DIR: stateDir,
      MUSCLEMON_AUTH_TOKEN: "tok",
    });

    const code = await runSessionEndPipeline(
      { sourceSessionId: SOURCE_ID, endedAt: NOW_ISO },
      {
        config,
        fetch,
        clock: { now: () => Date.parse(NOW_ISO) },
        log: log(),
        mappingNotFoundMessage: () => "irrelevant",
      },
    );

    expect(code).toBe(0);
    const queue = await readFile(
      join(stateDir, "queue", "end-events.ndjson"),
      "utf8",
    );
    expect(JSON.parse(queue.trim())).toMatchObject({
      musclemonSessionId: SESSION_ID,
      endedAt: NOW_ISO,
      queuedAt: NOW_ISO,
    });
  });

  it("propagates strict mode to a non-zero exit on queued retries", async () => {
    const stateDir = await tempStateDir();
    await writeMapping(stateDir);
    const fetch = vi.fn(async () => ({ ok: false, status: 502 }));
    const config = readConfig({
      MUSCLEMON_STATE_DIR: stateDir,
      MUSCLEMON_AUTH_TOKEN: "tok",
      MUSCLEMON_HOOK_STRICT: "1",
    });

    const code = await runSessionEndPipeline(
      { sourceSessionId: SOURCE_ID, endedAt: NOW_ISO },
      {
        config,
        fetch,
        clock: { now: () => Date.parse(NOW_ISO) },
        log: log(),
        mappingNotFoundMessage: () => "irrelevant",
      },
    );

    expect(code).toBe(1);
  });

  it("finalizes current-session.json with status=ended, endedAt, and cumulativeActiveMs", async () => {
    const stateDir = await tempStateDir();
    await writeMapping(stateDir);

    // Seed state as if the heartbeat pipeline wrote it during the session.
    await writeCurrentSessionState(stateDir, {
      sessionId: SESSION_ID,
      source: "claude_code",
      timestamp: "2026-05-06T12:00:00Z",
      turnCount: 4,
      sessionStartedAt: "2026-05-06T11:00:00Z",
    });

    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const config = readConfig({
      MUSCLEMON_STATE_DIR: stateDir,
      MUSCLEMON_API_BASE: "http://api.test",
      MUSCLEMON_AUTH_TOKEN: "tok",
    });

    await runSessionEndPipeline(
      { sourceSessionId: SOURCE_ID, endedAt: NOW_ISO },
      {
        config,
        fetch,
        clock: { now: () => Date.parse(NOW_ISO) },
        log: log(),
        mappingNotFoundMessage: () => "irrelevant",
      },
    );

    const state = await readCurrentSessionState(stateDir);
    expect(state).toMatchObject({
      sessionId: SESSION_ID,
      status: "ended",
      endedAt: NOW_ISO,
      // NOW_ISO (12:30) - sessionStartedAt (11:00) = 90 min = 5400000 ms
      cumulativeActiveMs: 5400000,
    });
  });
});

describe("runHeartbeatPipeline", () => {
  it("increments the shared turn counter and PATCHes the heartbeat", async () => {
    const stateDir = await tempStateDir();
    await writeMapping(stateDir);
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const config = readConfig({
      MUSCLEMON_STATE_DIR: stateDir,
      MUSCLEMON_API_BASE: "http://api.test",
      MUSCLEMON_AUTH_TOKEN: "tok",
    });

    const code = await runHeartbeatPipeline(
      { sourceSessionId: SOURCE_ID, lastActivityAt: NOW_ISO },
      {
        config,
        fetch,
        clock: { now: () => Date.parse(NOW_ISO) },
        log: log(),
        mappingNotFoundMessage: () => "irrelevant",
      },
    );

    expect(code).toBe(0);
    expect(fetch).toHaveBeenCalledWith(
      `http://api.test/v1/sessions/${SESSION_ID}`,
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({
          last_activity_at: NOW_ISO,
          status: "active",
          turn_count: 1,
        }),
      }),
    );
    const persisted = JSON.parse(
      await readFile(join(stateDir, "turn-counts.json"), "utf8"),
    );
    expect(persisted).toEqual({ counts: { [SESSION_ID]: 1 } });
  });

  it("warns and skips the PATCH when MUSCLEMON_AUTH_TOKEN is missing", async () => {
    const stateDir = await tempStateDir();
    await writeMapping(stateDir);
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const logs = log();
    const config = readConfig({ MUSCLEMON_STATE_DIR: stateDir });

    const code = await runHeartbeatPipeline(
      { sourceSessionId: SOURCE_ID, lastActivityAt: NOW_ISO },
      {
        config,
        fetch,
        clock: { now: () => Date.parse(NOW_ISO) },
        log: logs,
        mappingNotFoundMessage: () => "irrelevant",
      },
    );

    expect(code).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(logs.warn).toHaveBeenCalledWith(
      "Musclemon: missing MUSCLEMON_AUTH_TOKEN; skipping session heartbeat PATCH.",
    );
  });

  it("queues to the shared heartbeat offline-buffer on 5xx", async () => {
    const stateDir = await tempStateDir();
    await writeMapping(stateDir);
    const fetch = vi.fn(async () => ({ ok: false, status: 500 }));
    const config = readConfig({
      MUSCLEMON_STATE_DIR: stateDir,
      MUSCLEMON_AUTH_TOKEN: "tok",
    });

    const code = await runHeartbeatPipeline(
      { sourceSessionId: SOURCE_ID, lastActivityAt: NOW_ISO },
      {
        config,
        fetch,
        clock: { now: () => Date.parse(NOW_ISO) },
        log: log(),
        mappingNotFoundMessage: () => "irrelevant",
      },
    );

    expect(code).toBe(0);
    const queue = await readFile(
      join(stateDir, "queue", "heartbeat-events.ndjson"),
      "utf8",
    );
    expect(JSON.parse(queue.trim())).toMatchObject({
      musclemonSessionId: SESSION_ID,
      lastActivityAt: NOW_ISO,
      status: "active",
      turnCount: 1,
      queuedAt: NOW_ISO,
    });
  });
});
