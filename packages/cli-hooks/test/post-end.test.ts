import { describe, expect, it, vi } from "vitest";

import { postSessionEnd, type PostSessionEndDeps } from "../src/post-end";

const SESSION_ID = "11111111-2222-4333-8444-555555555555";
const ENDED_AT = "2026-05-06T12:00:00.000Z";
const QUEUED_AT_MS = Date.parse("2026-05-06T12:01:00.000Z");

function deps(overrides: Partial<PostSessionEndDeps> = {}): PostSessionEndDeps {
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

describe("postSessionEnd", () => {
  it("posts the snake_case wire body with auth headers", async () => {
    const d = deps();
    const result = await postSessionEnd(
      { musclemonSessionId: SESSION_ID, endedAt: ENDED_AT },
      d,
    );

    expect(result).toEqual({ status: "sent" });
    expect(d.fetch).toHaveBeenCalledOnce();
    expect(d.fetch).toHaveBeenCalledWith(
      `http://api.test/v1/sessions/${SESSION_ID}/end`,
      expect.objectContaining({
        method: "POST",
        headers: {
          Authorization: "Bearer token-1",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ended_at: ENDED_AT }),
      }),
    );
    expect(d.queueAppend).not.toHaveBeenCalled();
  });

  it("drops 4xx responses without queueing", async () => {
    const d = deps({
      fetch: vi.fn(async () => ({ ok: false, status: 409 })),
    });

    const result = await postSessionEnd(
      { musclemonSessionId: SESSION_ID, endedAt: ENDED_AT },
      d,
    );

    expect(result).toEqual({ status: "dropped", httpStatus: 409 });
    expect(d.queueAppend).not.toHaveBeenCalled();
    expect(d.log.warn).toHaveBeenCalledWith(
      "Musclemon: session end POST returned 409; dropping without retry.",
    );
  });

  it("queues 5xx responses", async () => {
    const d = deps({
      fetch: vi.fn(async () => ({ ok: false, status: 503 })),
    });

    const result = await postSessionEnd(
      { musclemonSessionId: SESSION_ID, endedAt: ENDED_AT },
      d,
    );

    expect(result).toEqual({ status: "queued", reason: "server_error" });
    expect(d.queueAppend).toHaveBeenCalledWith({
      musclemonSessionId: SESSION_ID,
      endedAt: ENDED_AT,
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

    const result = await postSessionEnd(
      { musclemonSessionId: SESSION_ID, endedAt: ENDED_AT },
      d,
    );

    expect(result).toEqual({ status: "queued", reason: "network_error" });
    expect(d.queueAppend).toHaveBeenCalledWith({
      musclemonSessionId: SESSION_ID,
      endedAt: ENDED_AT,
      queuedAt: "2026-05-06T12:01:00.000Z",
    });
  });
});
