import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  fetchStatuslineSnapshot,
  renderStatusline,
  runStatusline,
  type CliStatuslineSnapshot,
  type StatuslineFetchFn,
} from "../src/statusline";

let tempDirs: string[] = [];

async function tempStateDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "musclemon-statusline-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
  tempDirs = [];
});

const SNAPSHOT: CliStatuslineSnapshot = {
  pet_name: "A",
  species: "spark",
  xp: 900,
  level: 10,
  evolution_stage: "trainee",
  latest_battle: {
    battle_id: "battle-1",
    opponent_user_id: "bob",
    winner_user_id: "alice",
    result: "win",
    user_score: 42,
    opponent_score: 37,
    created_at: "2026-05-07T12:00:00Z",
  },
  text: "A Lv.10 trainee 900 XP | battle win vs bob 42-37",
};

function log() {
  return { error: vi.fn(), warn: vi.fn() };
}

describe("renderStatusline", () => {
  it("renders backend text with the Musclemon prefix", () => {
    expect(renderStatusline(SNAPSHOT)).toBe(
      "Musclemon A Lv.10 trainee 900 XP | battle win vs bob 42-37",
    );
  });
});

describe("fetchStatuslineSnapshot", () => {
  it("GETs /v1/cli/statusline with bearer auth", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify(SNAPSHOT), { status: 200 }));
    const snapshot = await fetchStatuslineSnapshot({
      apiBase: "http://api.test/",
      authToken: "tok",
      fetch: fetch as unknown as StatuslineFetchFn,
      log: log(),
    });
    expect(snapshot).toEqual(SNAPSHOT);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("http://api.test/v1/cli/statusline");
    expect((init as RequestInit).headers).toMatchObject({
      Accept: "application/json",
      Authorization: "Bearer tok",
    });
  });

  it("returns null for malformed payloads", async () => {
    const logs = log();
    const fetch = vi.fn(async () => new Response(JSON.stringify({ text: "bad" }), { status: 200 }));
    await expect(
      fetchStatuslineSnapshot({
        apiBase: "http://api.test",
        authToken: "tok",
        fetch: fetch as unknown as StatuslineFetchFn,
        log: logs,
      }),
    ).resolves.toBeNull();
    expect(logs.warn).toHaveBeenCalledWith(
      "Musclemon: statusline GET returned malformed JSON.",
    );
  });
});

describe("runStatusline", () => {
  it("writes evolved pet and latest battle text when the backend is reachable", async () => {
    const lines: string[] = [];
    const fetch = vi.fn(async () => new Response(JSON.stringify(SNAPSHOT), { status: 200 }));
    const code = await runStatusline({
      env: {
        MUSCLEMON_API_BASE: "http://api.test",
        MUSCLEMON_AUTH_TOKEN: "tok",
      },
      fetch: fetch as unknown as StatuslineFetchFn,
      log: log(),
      write: (line) => lines.push(line),
    });
    expect(code).toBe(0);
    expect(lines).toEqual([
      "Musclemon A Lv.10 trainee 900 XP | battle win vs bob 42-37",
    ]);
  });

  it("falls back to local current-session.json without auth", async () => {
    const stateDir = await tempStateDir();
    await writeFile(
      join(stateDir, "current-session.json"),
      JSON.stringify({
        sessionId: "1f2eb2a3-2f1e-4695-a311-93c6cd3ed2b5",
        source: "codex_cli",
        timestamp: "2026-05-07T12:05:00Z",
        turnCount: 3,
        sessionStartedAt: "2026-05-07T12:00:00Z",
        status: "active",
      }),
      "utf8",
    );
    const lines: string[] = [];
    await runStatusline({
      env: { MUSCLEMON_STATE_DIR: stateDir },
      fetch: vi.fn() as unknown as StatuslineFetchFn,
      log: log(),
      write: (line) => lines.push(line),
    });
    expect(lines).toEqual(["Musclemon session codex_cli · 3 turns"]);
  });
});
