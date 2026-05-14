// Parity tests: Codex CLI adapters must produce wire requests that are
// **byte-identical** to the Claude Code adapters once the vendor-specific
// stdin/argv shape has been parsed.
//
// Why this is its own file: each adapter already has unit tests, but the
// production-lite acceptance criterion calls out "payload normalization
// parity with Claude Code" specifically. The other tests assert each
// adapter against a request shape; these tests assert *both adapters
// against each other*, so a future drift in one side is caught even if
// the matching unit test is updated in lockstep.

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

import { runClaudePromptSubmit } from "../src/adapters/claude-code-prompt-submit";
import { runClaudeStop } from "../src/adapters/claude-code-stop";
import { runCodexPromptSubmit } from "../src/adapters/codex-cli-prompt-submit";
import { runCodexStop } from "../src/adapters/codex-cli-stop";

const SOURCE_ID = "shared-source-session-id";
const SESSION_ID = "11111111-2222-4333-8444-555555555555";
const NOW_ISO = "2026-05-06T12:30:00.000Z";

let tempDirs: string[] = [];

async function tempStateDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "musclemon-parity-"));
  tempDirs.push(dir);
  return dir;
}

function stdinFrom(value: unknown): Readable {
  return Readable.from([JSON.stringify(value)]);
}

function emptyStdin(): Readable {
  return Readable.from([]);
}

function silentLog() {
  return { error: vi.fn(), warn: vi.fn() };
}

function sha256(text: string): string {
  return `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
}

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

interface CapturedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function capture(fetchMock: ReturnType<typeof vi.fn>): CapturedRequest {
  expect(fetchMock).toHaveBeenCalledOnce();
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return {
    url,
    method: String(init.method),
    headers: init.headers as Record<string, string>,
    body: JSON.parse(String(init.body)),
  };
}

afterEach(async () => {
  await Promise.all(
    tempDirs.map((dir) => rm(dir, { recursive: true, force: true })),
  );
  tempDirs = [];
});

describe("Codex/Claude payload normalization parity — Stop", () => {
  it("Codex modern Stop produces the same POST as Claude Stop given the same session+timestamp", async () => {
    const claudeStateDir = await tempStateDir();
    const codexStateDir = await tempStateDir();
    await Promise.all([writeMapping(claudeStateDir), writeMapping(codexStateDir)]);

    const claudeFetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const codexFetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const env = (stateDir: string) => ({
      MUSCLEMON_STATE_DIR: stateDir,
      MUSCLEMON_API_BASE: "http://api.test",
      MUSCLEMON_AUTH_TOKEN: "shared-token",
    });

    // Claude payload carries ``ended_at`` and is therefore the authoritative
    // timestamp source. Codex payloads omit ``ended_at`` on both surfaces, so
    // the Codex adapter relies on ``clock.now()`` — we pin the clock to the
    // same value for an apples-to-apples wire comparison.
    await runClaudeStop({
      stdin: stdinFrom({
        session_id: SOURCE_ID,
        hook_event_name: "Stop",
        ended_at: NOW_ISO,
      }),
      env: env(claudeStateDir),
      fetch: claudeFetch,
      clock: { now: () => Date.parse(NOW_ISO) },
      log: silentLog(),
    });

    await runCodexStop({
      stdin: stdinFrom({
        session_id: SOURCE_ID,
        turn_id: "turn-1",
        hook_event_name: "Stop",
      }),
      argv: ["node", "codex-stop.mjs"],
      env: env(codexStateDir),
      fetch: codexFetch,
      clock: { now: () => Date.parse(NOW_ISO) },
      log: silentLog(),
    });

    const claude = capture(claudeFetch);
    const codex = capture(codexFetch);
    expect(codex.url).toBe(claude.url);
    expect(codex.method).toBe(claude.method);
    expect(codex.headers).toEqual(claude.headers);
    expect(codex.body).toEqual(claude.body);
    expect(codex.body).toEqual({ ended_at: NOW_ISO });
  });

  it("Codex legacy notify Stop produces the same POST as Claude Stop", async () => {
    const claudeStateDir = await tempStateDir();
    const codexStateDir = await tempStateDir();
    await Promise.all([writeMapping(claudeStateDir), writeMapping(codexStateDir)]);

    const claudeFetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const codexFetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const env = (stateDir: string) => ({
      MUSCLEMON_STATE_DIR: stateDir,
      MUSCLEMON_API_BASE: "http://api.test",
      MUSCLEMON_AUTH_TOKEN: "shared-token",
    });

    await runClaudeStop({
      stdin: stdinFrom({ session_id: SOURCE_ID, ended_at: NOW_ISO }),
      env: env(claudeStateDir),
      fetch: claudeFetch,
      clock: { now: () => Date.parse(NOW_ISO) },
      log: silentLog(),
    });

    // Legacy notify: stdin is null, JSON arrives as the last argv element with
    // kebab-case keys (thread-id instead of session_id).
    await runCodexStop({
      stdin: emptyStdin(),
      argv: [
        "node",
        "codex-notify.mjs",
        JSON.stringify({
          type: "agent-turn-complete",
          "thread-id": SOURCE_ID,
          "turn-id": "12345",
        }),
      ],
      env: env(codexStateDir),
      fetch: codexFetch,
      clock: { now: () => Date.parse(NOW_ISO) },
      log: silentLog(),
    });

    const claude = capture(claudeFetch);
    const codex = capture(codexFetch);
    expect(codex).toEqual(claude);
  });
});

describe("Codex/Claude payload normalization parity — UserPromptSubmit", () => {
  it("Codex modern UserPromptSubmit produces the same PATCH as Claude UserPromptSubmit", async () => {
    const claudeStateDir = await tempStateDir();
    const codexStateDir = await tempStateDir();
    await Promise.all([writeMapping(claudeStateDir), writeMapping(codexStateDir)]);

    const claudeFetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const codexFetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const env = (stateDir: string) => ({
      MUSCLEMON_STATE_DIR: stateDir,
      MUSCLEMON_API_BASE: "http://api.test",
      MUSCLEMON_AUTH_TOKEN: "shared-token",
    });

    await runClaudePromptSubmit({
      stdin: stdinFrom({
        session_id: SOURCE_ID,
        hook_event_name: "UserPromptSubmit",
        // Claude has no submitted_at; both adapters fall back to clock.now().
      }),
      env: env(claudeStateDir),
      fetch: claudeFetch,
      clock: { now: () => Date.parse(NOW_ISO) },
      log: silentLog(),
    });

    await runCodexPromptSubmit({
      stdin: stdinFrom({
        session_id: SOURCE_ID,
        turn_id: "turn-2",
        hook_event_name: "UserPromptSubmit",
        prompt: "secret prompt content",
      }),
      argv: ["node", "codex-prompt-submit.mjs"],
      env: env(codexStateDir),
      fetch: codexFetch,
      clock: { now: () => Date.parse(NOW_ISO) },
      log: silentLog(),
    });

    const claude = capture(claudeFetch);
    const codex = capture(codexFetch);
    const codexBody = codex.body as Record<string, unknown>;
    const { prompt_hash: promptHash, ...codexWithoutPromptHash } = codexBody;
    expect({ ...codex, body: codexWithoutPromptHash }).toEqual(claude);
    expect(codex.body).toEqual({
      last_activity_at: NOW_ISO,
      status: "active",
      turn_count: 1,
      prompt_hash: sha256("secret prompt content"),
    });
    expect(promptHash).toBe(sha256("secret prompt content"));
  });

  it("Codex turn_count starts at 1 and matches Claude monotonic shape exactly", async () => {
    const claudeStateDir = await tempStateDir();
    const codexStateDir = await tempStateDir();
    await Promise.all([writeMapping(claudeStateDir), writeMapping(codexStateDir)]);

    const claudeFetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const codexFetch = vi.fn(async () => ({ ok: true, status: 200 }));
    const env = (stateDir: string) => ({
      MUSCLEMON_STATE_DIR: stateDir,
      MUSCLEMON_API_BASE: "http://api.test",
      MUSCLEMON_AUTH_TOKEN: "shared-token",
    });

    for (let i = 0; i < 4; i += 1) {
      await runClaudePromptSubmit({
        stdin: stdinFrom({
          session_id: SOURCE_ID,
          hook_event_name: "UserPromptSubmit",
        }),
        env: env(claudeStateDir),
        fetch: claudeFetch,
        clock: { now: () => Date.parse(NOW_ISO) },
        log: silentLog(),
      });
      await runCodexPromptSubmit({
        stdin: stdinFrom({
          session_id: SOURCE_ID,
          // The Codex authoritative turn_id is intentionally ignored — both
          // adapters must surface the same monotonic local counter.
          turn_id: `turn-${100 + i}`,
          hook_event_name: "UserPromptSubmit",
        }),
        argv: ["node", "codex-prompt-submit.mjs"],
        env: env(codexStateDir),
        fetch: codexFetch,
        clock: { now: () => Date.parse(NOW_ISO) },
        log: silentLog(),
      });
    }

    const claudeBodies = claudeFetch.mock.calls.map((call) =>
      JSON.parse(String((call[1] as { body: string }).body)),
    );
    const codexBodies = codexFetch.mock.calls.map((call) =>
      JSON.parse(String((call[1] as { body: string }).body)),
    );
    expect(codexBodies).toEqual(claudeBodies);
    expect(codexBodies.map((b) => b.turn_count)).toEqual([1, 2, 3, 4]);
  });
});

describe("Codex payload normalization — privacy parity with Claude", () => {
  // Claude carries ``prompt`` and ``transcript_path``; Codex modern payloads
  // additionally carry ``last_assistant_message`` (Stop), ``cwd``, ``model``,
  // ``permission_mode``; legacy notify also carries ``input-messages`` and
  // ``last-assistant-message``. None of these fields can leak into the
  // request body in either adapter.
  const FORBIDDEN_SUBSTRINGS = [
    "secret-prompt-12345",
    "secret-reply-67890",
    "/tmp/transcript.jsonl",
    "input-messages",
    "permission_mode",
    "transcript_path",
    "last_assistant_message",
    "last-assistant-message",
    "model",
    "cwd",
  ];

  it("Codex Stop modern payload: no privileged field leaks into the wire body", async () => {
    const stateDir = await tempStateDir();
    await writeMapping(stateDir);
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));

    await runCodexStop({
      stdin: stdinFrom({
        session_id: SOURCE_ID,
        turn_id: "turn-1",
        hook_event_name: "Stop",
        transcript_path: "/tmp/transcript.jsonl",
        cwd: "/tmp",
        model: "gpt-5",
        permission_mode: "default",
        stop_hook_active: false,
        last_assistant_message: "secret-reply-67890",
        prompt: "secret-prompt-12345",
      }),
      argv: ["node", "codex-stop.mjs"],
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_AUTH_TOKEN: "tok",
      },
      fetch,
      clock: { now: () => Date.parse(NOW_ISO) },
      log: silentLog(),
    });

    const body = String((fetch.mock.calls[0][1] as { body: string }).body);
    for (const forbidden of FORBIDDEN_SUBSTRINGS) {
      expect(body).not.toContain(forbidden);
    }
    expect(JSON.parse(body)).toEqual({ ended_at: NOW_ISO });
  });

  it("Codex Stop legacy notify payload: no privileged field leaks into the wire body", async () => {
    const stateDir = await tempStateDir();
    await writeMapping(stateDir);
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));

    await runCodexStop({
      stdin: emptyStdin(),
      argv: [
        "node",
        "codex-notify.mjs",
        JSON.stringify({
          type: "agent-turn-complete",
          "thread-id": SOURCE_ID,
          "turn-id": "12345",
          cwd: "/Users/example/project",
          client: "codex-tui",
          "input-messages": ["secret-prompt-12345"],
          "last-assistant-message": "secret-reply-67890",
        }),
      ],
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_AUTH_TOKEN: "tok",
      },
      fetch,
      clock: { now: () => Date.parse(NOW_ISO) },
      log: silentLog(),
    });

    const body = String((fetch.mock.calls[0][1] as { body: string }).body);
    for (const forbidden of FORBIDDEN_SUBSTRINGS) {
      expect(body).not.toContain(forbidden);
    }
    expect(JSON.parse(body)).toEqual({ ended_at: NOW_ISO });
  });

  it("Codex UserPromptSubmit payload: no prompt/turn_id/transcript leaks into the wire body", async () => {
    const stateDir = await tempStateDir();
    await writeMapping(stateDir);
    const fetch = vi.fn(async () => ({ ok: true, status: 200 }));

    await runCodexPromptSubmit({
      stdin: stdinFrom({
        session_id: SOURCE_ID,
        turn_id: "turn-secret-99",
        hook_event_name: "UserPromptSubmit",
        prompt: "secret-prompt-12345",
        transcript_path: "/tmp/transcript.jsonl",
      }),
      argv: ["node", "codex-prompt-submit.mjs"],
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_AUTH_TOKEN: "tok",
      },
      fetch,
      clock: { now: () => Date.parse(NOW_ISO) },
      log: silentLog(),
    });

    const body = String((fetch.mock.calls[0][1] as { body: string }).body);
    for (const forbidden of FORBIDDEN_SUBSTRINGS) {
      expect(body).not.toContain(forbidden);
    }
    // The Codex turn_id (Codex's own authoritative id) is also off-limits;
    // only the local monotonic turn_count may go on the wire.
    expect(body).not.toContain("turn-secret-99");
    expect(Object.keys(JSON.parse(body)).sort()).toEqual([
      "last_activity_at",
      "prompt_hash",
      "status",
      "turn_count",
    ]);
    expect(JSON.parse(body).prompt_hash).toMatch(/^sha256:[0-9a-f]{64}$/);
  });
});
