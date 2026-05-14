import { describe, expect, it, vi } from "vitest";

import {
  patchSessionHeartbeat,
  type PatchSessionHeartbeatDeps,
} from "../src/patch-heartbeat";

const SESSION_ID = "11111111-2222-4333-8444-555555555555";
const LAST_ACTIVITY_AT = "2026-05-06T12:00:00.000Z";
const QUEUED_AT_MS = Date.parse("2026-05-06T12:01:00.000Z");

function deps(
  overrides: Partial<PatchSessionHeartbeatDeps> = {},
): PatchSessionHeartbeatDeps {
  return {
    apiBase: "http://api.test/",
    authToken: "token-1",
    fetch: vi.fn(async () => ({ ok: true, status: 200 })),
    clock: { now: () => QUEUED_AT_MS },
    queueAppend: vi.fn(async () => undefined),
    log: {
      error: vi.fn(),
      warn: vi.fn(),
    },
    ...overrides,
  };
}

describe("patchSessionHeartbeat", () => {
  it("PATCHes the snake_case wire body with auth headers and turn_count", async () => {
    const d = deps();
    const result = await patchSessionHeartbeat(
      {
        musclemonSessionId: SESSION_ID,
        lastActivityAt: LAST_ACTIVITY_AT,
        status: "active",
        turnCount: 3,
      },
      d,
    );

    expect(result).toEqual({ status: "sent" });
    expect(d.fetch).toHaveBeenCalledOnce();
    expect(d.fetch).toHaveBeenCalledWith(
      `http://api.test/v1/sessions/${SESSION_ID}`,
      expect.objectContaining({
        method: "PATCH",
        headers: {
          Authorization: "Bearer token-1",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          last_activity_at: LAST_ACTIVITY_AT,
          status: "active",
          turn_count: 3,
        }),
      }),
    );
    expect(d.queueAppend).not.toHaveBeenCalled();
  });

  it("omits turn_count from the body when not provided", async () => {
    const d = deps();
    await patchSessionHeartbeat(
      {
        musclemonSessionId: SESSION_ID,
        lastActivityAt: LAST_ACTIVITY_AT,
        status: "active",
      },
      d,
    );

    expect(d.fetch).toHaveBeenCalledWith(
      `http://api.test/v1/sessions/${SESSION_ID}`,
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({
          last_activity_at: LAST_ACTIVITY_AT,
          status: "active",
        }),
      }),
    );
  });

  it("drops 4xx responses without queueing", async () => {
    const d = deps({
      fetch: vi.fn(async () => ({ ok: false, status: 409 })),
    });

    const result = await patchSessionHeartbeat(
      {
        musclemonSessionId: SESSION_ID,
        lastActivityAt: LAST_ACTIVITY_AT,
        status: "active",
        turnCount: 1,
      },
      d,
    );

    expect(result).toEqual({ status: "dropped", httpStatus: 409 });
    expect(d.queueAppend).not.toHaveBeenCalled();
    expect(d.log.warn).toHaveBeenCalledWith(
      "Musclemon: session heartbeat PATCH returned 409; dropping without retry.",
    );
  });

  it("queues 5xx responses", async () => {
    const d = deps({
      fetch: vi.fn(async () => ({ ok: false, status: 503 })),
    });

    const result = await patchSessionHeartbeat(
      {
        musclemonSessionId: SESSION_ID,
        lastActivityAt: LAST_ACTIVITY_AT,
        status: "active",
        turnCount: 2,
      },
      d,
    );

    expect(result).toEqual({ status: "queued", reason: "server_error" });
    expect(d.queueAppend).toHaveBeenCalledWith({
      musclemonSessionId: SESSION_ID,
      lastActivityAt: LAST_ACTIVITY_AT,
      status: "active",
      turnCount: 2,
      queuedAt: "2026-05-06T12:01:00.000Z",
    });
  });

  it("queues timeout/network failures", async () => {
    const fetch = vi.fn(
      async (_input: string, init: { signal: AbortSignal }) =>
        new Promise<never>((_resolve, reject) => {
          init.signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    const d = deps({ fetch, timeoutMs: 1 });

    const result = await patchSessionHeartbeat(
      {
        musclemonSessionId: SESSION_ID,
        lastActivityAt: LAST_ACTIVITY_AT,
        status: "active",
        turnCount: 1,
      },
      d,
    );

    expect(result).toEqual({ status: "queued", reason: "network_error" });
    expect(d.queueAppend).toHaveBeenCalledWith({
      musclemonSessionId: SESSION_ID,
      lastActivityAt: LAST_ACTIVITY_AT,
      status: "active",
      turnCount: 1,
      queuedAt: "2026-05-06T12:01:00.000Z",
    });
  });
});
