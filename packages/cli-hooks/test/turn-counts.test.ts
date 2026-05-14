import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  appendQueuedSessionHeartbeat,
  incrementTurnCount,
} from "../src/state";

const SESSION_A = "11111111-2222-4333-8444-555555555555";
const SESSION_B = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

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

describe("incrementTurnCount", () => {
  it("starts at 1 and persists per-session counters across calls", async () => {
    const stateDir = await tempStateDir();

    await expect(incrementTurnCount(stateDir, SESSION_A)).resolves.toBe(1);
    await expect(incrementTurnCount(stateDir, SESSION_A)).resolves.toBe(2);
    await expect(incrementTurnCount(stateDir, SESSION_B)).resolves.toBe(1);
    await expect(incrementTurnCount(stateDir, SESSION_A)).resolves.toBe(3);

    const persisted = JSON.parse(
      await readFile(join(stateDir, "turn-counts.json"), "utf8"),
    );
    expect(persisted).toEqual({
      counts: { [SESSION_A]: 3, [SESSION_B]: 1 },
    });
  });

  it("creates the state directory if it does not exist", async () => {
    const parent = await tempStateDir();
    const stateDir = join(parent, "nested", "musclemon");

    await expect(incrementTurnCount(stateDir, SESSION_A)).resolves.toBe(1);

    const persisted = JSON.parse(
      await readFile(join(stateDir, "turn-counts.json"), "utf8"),
    );
    expect(persisted).toEqual({ counts: { [SESSION_A]: 1 } });
  });

  it("ignores corrupt counter files and starts fresh", async () => {
    const stateDir = await tempStateDir();
    await writeFile(join(stateDir, "turn-counts.json"), "{ nope", "utf8");

    await expect(incrementTurnCount(stateDir, SESSION_A)).resolves.toBe(1);
  });

  it("ignores non-integer / negative entries when restoring", async () => {
    const stateDir = await tempStateDir();
    await writeFile(
      join(stateDir, "turn-counts.json"),
      JSON.stringify({
        counts: {
          [SESSION_A]: -3,
          [SESSION_B]: 1.5,
          good: 4,
        },
      }),
      "utf8",
    );

    await expect(incrementTurnCount(stateDir, SESSION_A)).resolves.toBe(1);
    await expect(incrementTurnCount(stateDir, SESSION_B)).resolves.toBe(1);
    await expect(incrementTurnCount(stateDir, "good")).resolves.toBe(5);
  });
});

describe("appendQueuedSessionHeartbeat", () => {
  it("appends one JSON event per line", async () => {
    const stateDir = await tempStateDir();

    await appendQueuedSessionHeartbeat(stateDir, {
      musclemonSessionId: SESSION_A,
      lastActivityAt: "2026-05-06T12:00:00.000Z",
      status: "active",
      turnCount: 3,
      queuedAt: "2026-05-06T12:00:01.000Z",
    });
    await appendQueuedSessionHeartbeat(stateDir, {
      musclemonSessionId: SESSION_B,
      lastActivityAt: "2026-05-06T13:00:00.000Z",
      status: "idle",
      queuedAt: "2026-05-06T13:00:01.000Z",
    });

    const text = await readFile(
      join(stateDir, "queue", "heartbeat-events.ndjson"),
      "utf8",
    );
    expect(
      text.trim().split("\n").map((line) => JSON.parse(line)),
    ).toEqual([
      {
        musclemonSessionId: SESSION_A,
        lastActivityAt: "2026-05-06T12:00:00.000Z",
        status: "active",
        turnCount: 3,
        queuedAt: "2026-05-06T12:00:01.000Z",
      },
      {
        musclemonSessionId: SESSION_B,
        lastActivityAt: "2026-05-06T13:00:00.000Z",
        status: "idle",
        queuedAt: "2026-05-06T13:00:01.000Z",
      },
    ]);
  });
});
