// End-to-end integration tests: drive the Codex CLI adapters against a real
// loopback HTTP server (no fetch mock). These tests exist to satisfy the
// "end-to-end delivery to the backend" portion of AC 205.3.5: every other
// test in this package stubs ``fetch``; this one binds a real Node ``http``
// server, lets the adapter use ``globalThis.fetch``, and asserts the actual
// bytes that arrive on the wire.

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runCodexPromptSubmit } from "../src/adapters/codex-cli-prompt-submit";
import { runCodexStop } from "../src/adapters/codex-cli-stop";

const SOURCE_ID = "codex-thread-uuid";
const SESSION_ID = "11111111-2222-4333-8444-555555555555";
const NOW_ISO = "2026-05-06T12:30:00.000Z";

let tempDirs: string[] = [];

async function tempStateDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "musclemon-e2e-"));
  tempDirs.push(dir);
  return dir;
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

function stdinFrom(value: unknown): Readable {
  return Readable.from([JSON.stringify(value)]);
}

function emptyStdin(): Readable {
  return Readable.from([]);
}

function silentLog() {
  return { error: vi.fn(), warn: vi.fn() };
}

interface ReceivedRequest {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

interface FakeBackend {
  url: string;
  received: ReceivedRequest[];
  setResponse(status: number, body?: string): void;
  close(): Promise<void>;
}

async function startFakeBackend(): Promise<FakeBackend> {
  let nextStatus = 204;
  let nextBody = "";
  const received: ReceivedRequest[] = [];

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      received.push({
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      res.statusCode = nextStatus;
      res.setHeader("Content-Type", "application/json");
      res.end(nextBody);
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${address.port}`;

  return {
    url,
    received,
    setResponse(status: number, body = "") {
      nextStatus = status;
      nextBody = body;
    },
    close() {
      return new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}

let backend: FakeBackend;

beforeEach(async () => {
  backend = await startFakeBackend();
});

afterEach(async () => {
  await backend.close();
  await Promise.all(
    tempDirs.map((dir) => rm(dir, { recursive: true, force: true })),
  );
  tempDirs = [];
});

describe("Codex Stop — end-to-end against a real backend", () => {
  it("modern Stop event: real fetch reaches POST /v1/sessions/{id}/end with the expected body and headers", async () => {
    const stateDir = await tempStateDir();
    await writeMapping(stateDir);
    backend.setResponse(204);

    const code = await runCodexStop({
      stdin: stdinFrom({
        session_id: SOURCE_ID,
        turn_id: "turn-1",
        hook_event_name: "Stop",
        // privacy: the backend must NOT see any of these fields
        transcript_path: "/tmp/transcript.jsonl",
        cwd: "/tmp",
        model: "gpt-5",
        permission_mode: "default",
        last_assistant_message: "leaked-secret-reply",
      }),
      argv: ["node", "codex-stop.mjs"],
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_API_BASE: backend.url,
        MUSCLEMON_AUTH_TOKEN: "real-token",
      },
      // No ``fetch`` override → uses globalThis.fetch.
      clock: { now: () => Date.parse(NOW_ISO) },
      log: silentLog(),
    });

    expect(code).toBe(0);
    expect(backend.received).toHaveLength(1);
    const req = backend.received[0];
    expect(req.method).toBe("POST");
    expect(req.url).toBe(`/v1/sessions/${SESSION_ID}/end`);
    expect(req.headers.authorization).toBe("Bearer real-token");
    expect(req.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(req.body)).toEqual({ ended_at: NOW_ISO });
    // Privacy: no leaked field appears anywhere on the wire request.
    expect(req.body).not.toContain("transcript_path");
    expect(req.body).not.toContain("leaked-secret-reply");
    expect(req.body).not.toContain("last_assistant_message");
  });

  it("legacy notify event: real fetch reaches POST /v1/sessions/{id}/end with the same body shape", async () => {
    const stateDir = await tempStateDir();
    await writeMapping(stateDir);
    backend.setResponse(200, '{"ok":true}');

    const code = await runCodexStop({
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
          "input-messages": ["leaked-secret-prompt"],
          "last-assistant-message": "leaked-secret-reply",
        }),
      ],
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_API_BASE: backend.url,
        MUSCLEMON_AUTH_TOKEN: "real-token",
      },
      clock: { now: () => Date.parse(NOW_ISO) },
      log: silentLog(),
    });

    expect(code).toBe(0);
    expect(backend.received).toHaveLength(1);
    const req = backend.received[0];
    expect(req.method).toBe("POST");
    expect(req.url).toBe(`/v1/sessions/${SESSION_ID}/end`);
    expect(JSON.parse(req.body)).toEqual({ ended_at: NOW_ISO });
    expect(req.body).not.toContain("leaked-secret-prompt");
    expect(req.body).not.toContain("leaked-secret-reply");
    expect(req.body).not.toContain("input-messages");
  });
});

describe("Codex UserPromptSubmit — end-to-end against a real backend", () => {
  it("real fetch reaches PATCH /v1/sessions/{id} with bumped turn_count and active status", async () => {
    const stateDir = await tempStateDir();
    await writeMapping(stateDir);
    backend.setResponse(200, '{"ok":true}');

    const code = await runCodexPromptSubmit({
      stdin: stdinFrom({
        session_id: SOURCE_ID,
        turn_id: "turn-codex-authoritative",
        hook_event_name: "UserPromptSubmit",
        // privacy: prompt/transcript_path must not appear on the wire
        prompt: "leaked-secret-prompt",
        transcript_path: "/tmp/transcript.jsonl",
      }),
      argv: ["node", "codex-prompt-submit.mjs"],
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_API_BASE: backend.url,
        MUSCLEMON_AUTH_TOKEN: "real-token",
      },
      clock: { now: () => Date.parse(NOW_ISO) },
      log: silentLog(),
    });

    expect(code).toBe(0);
    expect(backend.received).toHaveLength(1);
    const req = backend.received[0];
    expect(req.method).toBe("PATCH");
    expect(req.url).toBe(`/v1/sessions/${SESSION_ID}`);
    expect(req.headers.authorization).toBe("Bearer real-token");
    expect(req.headers["content-type"]).toBe("application/json");
    const body = JSON.parse(req.body);
    expect(body.last_activity_at).toBe(NOW_ISO);
    expect(body.status).toBe("active");
    expect(body.turn_count).toBe(1);
    // prompt_hash must be present (SHA-256 of the prompt text)
    expect(body.prompt_hash).toMatch(/^sha256:[0-9a-f]{64}$/);
    // raw prompt text must never appear on the wire
    expect(req.body).not.toContain("leaked-secret-prompt");
    expect(req.body).not.toContain("transcript_path");
    expect(req.body).not.toContain("turn-codex-authoritative");
  });

  it("multiple prompts produce monotonically increasing turn_count over the real wire", async () => {
    const stateDir = await tempStateDir();
    await writeMapping(stateDir);
    backend.setResponse(200);

    for (let i = 0; i < 3; i += 1) {
      await runCodexPromptSubmit({
        stdin: stdinFrom({
          session_id: SOURCE_ID,
          hook_event_name: "UserPromptSubmit",
        }),
        argv: ["node", "codex-prompt-submit.mjs"],
        env: {
          MUSCLEMON_STATE_DIR: stateDir,
          MUSCLEMON_API_BASE: backend.url,
          MUSCLEMON_AUTH_TOKEN: "real-token",
        },
        clock: { now: () => Date.parse(NOW_ISO) },
        log: silentLog(),
      });
    }

    expect(backend.received).toHaveLength(3);
    const turnCounts = backend.received.map(
      (r) => JSON.parse(r.body).turn_count,
    );
    expect(turnCounts).toEqual([1, 2, 3]);
  });
});

describe("Codex backend delivery — failure modes against a real server", () => {
  it("a real 5xx response causes the adapter to queue rather than crash", async () => {
    const stateDir = await tempStateDir();
    await writeMapping(stateDir);
    backend.setResponse(503);

    const code = await runCodexStop({
      stdin: stdinFrom({
        session_id: SOURCE_ID,
        hook_event_name: "Stop",
      }),
      argv: ["node", "codex-stop.mjs"],
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_API_BASE: backend.url,
        MUSCLEMON_AUTH_TOKEN: "real-token",
      },
      clock: { now: () => Date.parse(NOW_ISO) },
      log: silentLog(),
    });

    expect(code).toBe(0);
    expect(backend.received).toHaveLength(1);
    expect(backend.received[0].method).toBe("POST");
  });

  it("a real connection failure (closed port) is non-fatal in default mode", async () => {
    const stateDir = await tempStateDir();
    await writeMapping(stateDir);
    // Close the backend before the adapter runs so the real fetch hits a
    // refused connection on the bound port.
    const deadUrl = backend.url;
    await backend.close();
    backend = await startFakeBackend(); // replace so afterEach can close it

    const code = await runCodexStop({
      stdin: stdinFrom({
        session_id: SOURCE_ID,
        hook_event_name: "Stop",
      }),
      argv: ["node", "codex-stop.mjs"],
      env: {
        MUSCLEMON_STATE_DIR: stateDir,
        MUSCLEMON_API_BASE: deadUrl,
        MUSCLEMON_AUTH_TOKEN: "real-token",
      },
      clock: { now: () => Date.parse(NOW_ISO) },
      log: silentLog(),
    });

    expect(code).toBe(0);
  });
});
