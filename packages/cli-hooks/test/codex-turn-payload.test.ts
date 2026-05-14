/**
 * Integration tests for Codex CLI per-turn event capture.
 *
 * AC 3.3: Each Codex UserPromptSubmit hook execution must emit a structured
 * turn payload (turn_index, prompt_hash, timestamp) with the correct shape.
 * Raw prompt text must never appear in the network payload.
 */
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

import { runCodexPromptSubmit } from "../src/adapters/codex-cli-prompt-submit";

const SESSION_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const NOW_ISO = "2026-05-06T10:00:00.000Z";

let tempDirs: string[] = [];

async function tempStateDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "musclemon-turn-payload-"));
  tempDirs.push(dir);
  return dir;
}

function stdinFrom(value: unknown): Readable {
  return Readable.from([JSON.stringify(value)]);
}

function log() {
  return { error: vi.fn(), warn: vi.fn() };
}

function sha256(text: string): string {
  return `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.map((d) => rm(d, { recursive: true, force: true })),
  );
  tempDirs = [];
});

describe("Codex per-turn payload shape (AC 3.3)", () => {
  it("emits turn_count (turn_index), prompt_hash, and last_activity_at (timestamp) on each execution", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const prompt = "write a fizzbuzz function in TypeScript";

    const code = await runCodexPromptSubmit({
      stdin: stdinFrom({
        session_id: SESSION_ID,
        hook_event_name: "UserPromptSubmit",
        prompt,
        turn_id: "turn-42",
      }),
      argv: ["node", "codex-prompt-submit.mjs"],
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_AUTH_TOKEN: "tok-test",
      },
      fetch,
      clock: { now: () => Date.parse(NOW_ISO) },
      log: log(),
    });

    expect(code).toBe(0);
    expect(fetch).toHaveBeenCalledOnce();

    const [, init] = fetch.mock.calls[0] as [string, { body: string }];
    const body = JSON.parse(init.body);

    // turn_index
    expect(body.turn_count).toBe(1);
    // timestamp
    expect(body.last_activity_at).toBe(NOW_ISO);
    // prompt_hash — must be the SHA-256 of the prompt, not the raw text
    expect(body.prompt_hash).toBe(sha256(prompt));
    // must include status
    expect(body.status).toBe("active");
  });

  it("turn_index increments monotonically across sequential executions", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));

    for (let i = 0; i < 4; i++) {
      await runCodexPromptSubmit({
        stdin: stdinFrom({
          session_id: SESSION_ID,
          hook_event_name: "UserPromptSubmit",
          prompt: `prompt-${i}`,
        }),
        argv: ["node", "codex-prompt-submit.mjs"],
        env: {
          MUSCLEMON_STATE_DIR: stateDir,
          MUSCLEMON_AUTH_TOKEN: "tok-test",
        },
        fetch,
        clock: { now: () => Date.parse(NOW_ISO) },
        log: log(),
      });
    }

    const indices = fetch.mock.calls.map(
      ([, init]) => JSON.parse((init as { body: string }).body).turn_count,
    );
    expect(indices).toEqual([1, 2, 3, 4]);
  });

  it("raw prompt text never appears in the PATCH request body", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const sensitivePrompt = "my database password is hunter2";

    await runCodexPromptSubmit({
      stdin: stdinFrom({
        session_id: SESSION_ID,
        hook_event_name: "UserPromptSubmit",
        prompt: sensitivePrompt,
        turn_id: "turn-secret",
      }),
      argv: ["node", "codex-prompt-submit.mjs"],
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_AUTH_TOKEN: "tok-test",
      },
      fetch,
      clock: { now: () => Date.parse(NOW_ISO) },
      log: log(),
    });

    const [, init] = fetch.mock.calls[0] as [string, { body: string }];
    const rawBody = init.body;

    // Raw prompt text must not appear in any form
    expect(rawBody).not.toContain("hunter2");
    expect(rawBody).not.toContain("my database password");
    // turn_id must not appear
    expect(rawBody).not.toContain("turn-secret");

    const body = JSON.parse(rawBody);
    // The hash must be present and must be a sha256 string
    expect(body.prompt_hash).toMatch(/^sha256:[0-9a-f]{64}$/);
    // Must equal the known hash
    expect(body.prompt_hash).toBe(sha256(sensitivePrompt));
  });

  it("emits null prompt_hash when no prompt text is present in the event", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));

    await runCodexPromptSubmit({
      stdin: stdinFrom({
        session_id: SESSION_ID,
        hook_event_name: "UserPromptSubmit",
        // no prompt field
      }),
      argv: ["node", "codex-prompt-submit.mjs"],
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_AUTH_TOKEN: "tok-test",
      },
      fetch,
      clock: { now: () => Date.parse(NOW_ISO) },
      log: log(),
    });

    const [, init] = fetch.mock.calls[0] as [string, { body: string }];
    const body = JSON.parse(init.body);
    // prompt_hash absent (null not emitted when null)
    expect(body.prompt_hash).toBeUndefined();
  });

  it("each turn payload targets the correct PATCH URL for the session", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));

    await runCodexPromptSubmit({
      stdin: stdinFrom({
        session_id: SESSION_ID,
        hook_event_name: "UserPromptSubmit",
        prompt: "hello",
      }),
      argv: ["node", "codex-prompt-submit.mjs"],
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_API_BASE: "https://api.musclemon.io",
        MUSCLEMON_AUTH_TOKEN: "tok-test",
      },
      fetch,
      clock: { now: () => Date.parse(NOW_ISO) },
      log: log(),
    });

    const [url] = fetch.mock.calls[0] as [string, unknown];
    expect(url).toBe(`https://api.musclemon.io/v1/sessions/${SESSION_ID}`);
  });

  it("replayed turn payloads have consistent structure (shape regression test)", async () => {
    const stateDir = await tempStateDir();
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));

    // Simulate the full hook call as it would arrive from Codex CLI
    const hookPayload = {
      session_id: "11111111-2222-4333-8444-000000000001",
      hook_event_name: "UserPromptSubmit",
      turn_id: "codex-turn-99",
      prompt: "refactor this module for clarity",
      transcript_path: "/tmp/codex-transcript.jsonl", // must not leak
      cwd: "/Users/dev/project",                       // must not leak
      model: "gpt-5",
      permission_mode: "default",
    };

    await runCodexPromptSubmit({
      stdin: stdinFrom(hookPayload),
      argv: ["node", "codex-prompt-submit.mjs"],
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_AUTH_TOKEN: "tok-test",
      },
      fetch,
      clock: { now: () => Date.parse(NOW_ISO) },
      log: log(),
    });

    const [, init] = fetch.mock.calls[0] as [string, { body: string }];
    const body = JSON.parse(init.body);

    // Exact shape assertion (sorted keys)
    const keys = Object.keys(body).sort();
    expect(keys).toEqual(["last_activity_at", "prompt_hash", "status", "turn_count"]);

    // Value types
    expect(typeof body.turn_count).toBe("number");
    expect(typeof body.last_activity_at).toBe("string");
    expect(typeof body.prompt_hash).toBe("string");
    expect(body.status).toBe("active");

    // No PII fields
    expect(init.body).not.toContain("transcript_path");
    expect(init.body).not.toContain("codex-turn-99");
    expect(init.body).not.toContain("refactor this module");
  });
});
