import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  appendQueuedSessionEnd,
  createSessionMapping,
  disableForSession,
  finalizeCurrentSessionState,
  isSessionDisabled,
  readCurrentSessionState,
  resetSession,
  resolveMusclemonSessionId,
  writeCurrentSessionState,
} from "../src/state";

const CLAUDE_ID = "claude-session-1";
const OLD_ID = "11111111-2222-4333-8444-555555555555";
const NEW_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

let tempDirs: string[] = [];

async function tempStateDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "musclemon-cli-hooks-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
  tempDirs = [];
});

describe("resolveMusclemonSessionId", () => {
  it("uses the most recent matching mapping", async () => {
    const stateDir = await tempStateDir();
    await writeFile(
      join(stateDir, "sessions.json"),
      JSON.stringify({
        mappings: [
          {
            claudeSessionId: CLAUDE_ID,
            musclemonSessionId: OLD_ID,
            openedAt: "2026-05-06T10:00:00Z",
          },
          {
            claudeSessionId: "other",
            musclemonSessionId: "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff",
            openedAt: "2026-05-06T10:30:00Z",
          },
          {
            claudeSessionId: CLAUDE_ID,
            musclemonSessionId: NEW_ID,
            openedAt: "2026-05-06T11:00:00Z",
          },
        ],
      }),
      "utf8",
    );

    await expect(resolveMusclemonSessionId(stateDir, CLAUDE_ID)).resolves.toBe(NEW_ID);
  });

  it("falls back to the Claude session id when it is already a uuid v4", async () => {
    const stateDir = await tempStateDir();

    await expect(resolveMusclemonSessionId(stateDir, OLD_ID)).resolves.toBe(OLD_ID);
  });

  it("treats a missing mapping file as no mapping", async () => {
    const stateDir = await tempStateDir();

    await expect(resolveMusclemonSessionId(stateDir, "not-a-uuid")).resolves.toBeUndefined();
  });

  it("treats malformed JSON as no mapping", async () => {
    const stateDir = await tempStateDir();
    await writeFile(join(stateDir, "sessions.json"), "{ nope", "utf8");

    await expect(resolveMusclemonSessionId(stateDir, "not-a-uuid")).resolves.toBeUndefined();
  });
});

describe("isSessionDisabled / disableForSession / resetSession", () => {
  it("returns false when the file does not exist", async () => {
    const stateDir = await tempStateDir();
    await expect(isSessionDisabled(stateDir, OLD_ID)).resolves.toBe(false);
  });

  it("returns false for an unknown session even when the file exists", async () => {
    const stateDir = await tempStateDir();
    await disableForSession(stateDir, OLD_ID);
    await expect(isSessionDisabled(stateDir, NEW_ID)).resolves.toBe(false);
  });

  it("returns true after disableForSession is called", async () => {
    const stateDir = await tempStateDir();
    await disableForSession(stateDir, OLD_ID);
    await expect(isSessionDisabled(stateDir, OLD_ID)).resolves.toBe(true);
  });

  it("is idempotent — calling disableForSession twice does not corrupt state", async () => {
    const stateDir = await tempStateDir();
    await disableForSession(stateDir, OLD_ID);
    await disableForSession(stateDir, OLD_ID);
    await expect(isSessionDisabled(stateDir, OLD_ID)).resolves.toBe(true);
  });

  it("disabling one session does not affect another", async () => {
    const stateDir = await tempStateDir();
    await disableForSession(stateDir, OLD_ID);
    await expect(isSessionDisabled(stateDir, NEW_ID)).resolves.toBe(false);
    await expect(isSessionDisabled(stateDir, OLD_ID)).resolves.toBe(true);
  });

  it("resetSession re-enables prompts for a disabled session", async () => {
    const stateDir = await tempStateDir();
    await disableForSession(stateDir, OLD_ID);
    await resetSession(stateDir, OLD_ID);
    await expect(isSessionDisabled(stateDir, OLD_ID)).resolves.toBe(false);
  });

  it("resetSession does not affect other disabled sessions", async () => {
    const stateDir = await tempStateDir();
    await disableForSession(stateDir, OLD_ID);
    await disableForSession(stateDir, NEW_ID);
    await resetSession(stateDir, OLD_ID);
    await expect(isSessionDisabled(stateDir, OLD_ID)).resolves.toBe(false);
    await expect(isSessionDisabled(stateDir, NEW_ID)).resolves.toBe(true);
  });

  it("resetSession is idempotent — safe to call when session was never disabled", async () => {
    const stateDir = await tempStateDir();
    await expect(resetSession(stateDir, OLD_ID)).resolves.toBeUndefined();
    await expect(isSessionDisabled(stateDir, OLD_ID)).resolves.toBe(false);
  });

  it("treats malformed JSON in the disabled file as an empty set", async () => {
    const stateDir = await tempStateDir();
    const { writeFile: wf } = await import("node:fs/promises");
    const { join: j } = await import("node:path");
    await wf(j(stateDir, "session-disabled.json"), "{ bad json", "utf8");
    await expect(isSessionDisabled(stateDir, OLD_ID)).resolves.toBe(false);
  });
});

describe("createSessionMapping", () => {
  it("appends a new mapping and resolves to the new UUID", async () => {
    const stateDir = await tempStateDir();
    const newId = await createSessionMapping(stateDir, "claude-abc", "2026-05-06T12:00:00Z");

    // The returned ID is a UUID v4.
    expect(newId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );

    // resolveMusclemonSessionId now finds it.
    await expect(resolveMusclemonSessionId(stateDir, "claude-abc")).resolves.toBe(newId);
  });

  it("generates distinct UUIDs on successive calls", async () => {
    const stateDir = await tempStateDir();
    const id1 = await createSessionMapping(stateDir, "claude-abc", "2026-05-06T12:00:00Z");
    const id2 = await createSessionMapping(stateDir, "claude-abc", "2026-05-06T12:01:00Z");
    expect(id1).not.toBe(id2);
    // resolveMusclemonSessionId returns the most recent (last) entry.
    await expect(resolveMusclemonSessionId(stateDir, "claude-abc")).resolves.toBe(id2);
  });
});

describe("writeCurrentSessionState / readCurrentSessionState", () => {
  it("round-trips a session state", async () => {
    const stateDir = await tempStateDir();
    await writeCurrentSessionState(stateDir, {
      sessionId: OLD_ID,
      source: "claude_code",
      timestamp: "2026-05-06T12:00:00Z",
      turnCount: 3,
      sessionStartedAt: "2026-05-06T11:00:00Z",
    });

    const state = await readCurrentSessionState(stateDir);
    expect(state).toEqual({
      sessionId: OLD_ID,
      source: "claude_code",
      timestamp: "2026-05-06T12:00:00Z",
      turnCount: 3,
      sessionStartedAt: "2026-05-06T11:00:00Z",
    });
  });

  it("returns null when the file does not exist", async () => {
    const stateDir = await tempStateDir();
    await expect(readCurrentSessionState(stateDir)).resolves.toBeNull();
  });

  it("returns null for malformed JSON", async () => {
    const stateDir = await tempStateDir();
    await writeFile(join(stateDir, "current-session.json"), "{ bad", "utf8");
    await expect(readCurrentSessionState(stateDir)).resolves.toBeNull();
  });
});

describe("finalizeCurrentSessionState", () => {
  it("sets status=ended, endedAt, and cumulativeActiveMs on the state file", async () => {
    const stateDir = await tempStateDir();
    await writeCurrentSessionState(stateDir, {
      sessionId: OLD_ID,
      source: "claude_code",
      timestamp: "2026-05-06T12:00:00Z",
      turnCount: 5,
      sessionStartedAt: "2026-05-06T11:00:00Z",
    });

    await finalizeCurrentSessionState(stateDir, OLD_ID, "2026-05-06T12:30:00.000Z");

    const state = await readCurrentSessionState(stateDir);
    expect(state).toMatchObject({
      sessionId: OLD_ID,
      source: "claude_code",
      timestamp: "2026-05-06T12:00:00Z",
      turnCount: 5,
      sessionStartedAt: "2026-05-06T11:00:00Z",
      status: "ended",
      endedAt: "2026-05-06T12:30:00.000Z",
      // 90 minutes wall-clock: 12:30 - 11:00 = 5400000 ms
      cumulativeActiveMs: 5400000,
    });
  });

  it("is a no-op when the file does not exist", async () => {
    const stateDir = await tempStateDir();
    // Should not throw when no state file is present.
    await expect(
      finalizeCurrentSessionState(stateDir, OLD_ID, "2026-05-06T12:30:00.000Z"),
    ).resolves.toBeUndefined();
  });

  it("is a no-op when the session id does not match the on-disk session", async () => {
    const stateDir = await tempStateDir();
    await writeCurrentSessionState(stateDir, {
      sessionId: OLD_ID,
      source: "claude_code",
      timestamp: "2026-05-06T12:00:00Z",
      turnCount: 2,
      sessionStartedAt: "2026-05-06T11:00:00Z",
    });

    // Finalize with a different session id — state file must be unchanged.
    await finalizeCurrentSessionState(stateDir, NEW_ID, "2026-05-06T12:30:00.000Z");

    const state = await readCurrentSessionState(stateDir);
    expect(state?.status).toBeUndefined();
    expect(state?.endedAt).toBeUndefined();
    expect(state?.cumulativeActiveMs).toBeUndefined();
  });

  it("sets cumulativeActiveMs to 0 when endedAt precedes sessionStartedAt", async () => {
    const stateDir = await tempStateDir();
    await writeCurrentSessionState(stateDir, {
      sessionId: OLD_ID,
      source: "codex_cli",
      timestamp: "2026-05-06T11:05:00Z",
      turnCount: 1,
      sessionStartedAt: "2026-05-06T11:00:00Z",
    });

    // endedAt earlier than startedAt — should clamp to 0, not go negative.
    await finalizeCurrentSessionState(stateDir, OLD_ID, "2026-05-06T10:00:00.000Z");

    const state = await readCurrentSessionState(stateDir);
    expect(state?.status).toBe("ended");
    expect(state?.cumulativeActiveMs).toBe(0);
  });
});

describe("appendQueuedSessionEnd", () => {
  it("appends one JSON event per line", async () => {
    const stateDir = await tempStateDir();

    await appendQueuedSessionEnd(stateDir, {
      musclemonSessionId: OLD_ID,
      endedAt: "2026-05-06T12:00:00.000Z",
      queuedAt: "2026-05-06T12:01:00.000Z",
    });
    await appendQueuedSessionEnd(stateDir, {
      musclemonSessionId: NEW_ID,
      endedAt: "2026-05-06T13:00:00.000Z",
      queuedAt: "2026-05-06T13:01:00.000Z",
    });

    const text = await readFile(join(stateDir, "queue", "end-events.ndjson"), "utf8");
    expect(text.trim().split("\n").map((line) => JSON.parse(line))).toEqual([
      {
        musclemonSessionId: OLD_ID,
        endedAt: "2026-05-06T12:00:00.000Z",
        queuedAt: "2026-05-06T12:01:00.000Z",
      },
      {
        musclemonSessionId: NEW_ID,
        endedAt: "2026-05-06T13:00:00.000Z",
        queuedAt: "2026-05-06T13:01:00.000Z",
      },
    ]);
  });
});
