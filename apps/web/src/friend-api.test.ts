/**
 * Tests for the friend / battle-invitation API client.
 *
 * Focus: the endpoints introduced in sub-AC 3 — accept, decline, and
 * the pending-battles list — plus the `isPendingBattle` validator. The
 * older endpoints (fetchFriends, searchUsers, sendFriendRequest,
 * initiateBattle) are exercised through the components and the store
 * test suite; we don't re-test their happy paths here.
 *
 * No `import.meta.env` plumbing is needed: `apiBaseUrl()` reads the env
 * defensively and returns `""` outside of Vite, which lets us assert
 * against fully-relative URLs like `/v1/friends/...`.
 */
import { describe, it, expect } from "vitest";

import {
  acceptFriendRequest,
  declineFriendRequest,
  fetchPendingBattles,
  isPendingBattle,
} from "./friend-api";

interface FetchCall {
  url: string;
  init: RequestInit;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeFetchStub(
  responder: (call: FetchCall) => Response | Promise<Response>,
): { fetch: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (
    input: RequestInfo | URL,
    init: RequestInit = {},
  ): Promise<Response> => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const call: FetchCall = { url, init };
    calls.push(call);
    return responder(call);
  }) as typeof fetch;
  return { fetch: fetchImpl, calls };
}

// ---------------------------------------------------------------------------
// isPendingBattle
// ---------------------------------------------------------------------------

describe("isPendingBattle", () => {
  it("accepts a well-formed wire row", () => {
    expect(
      isPendingBattle({
        matchId: "m-1",
        friendshipId: "fr-1",
        status: "pending",
        mode: "standard",
        stake: "none",
      }),
    ).toBe(true);
  });

  it("rejects rows missing required string fields", () => {
    expect(
      isPendingBattle({
        matchId: "",
        friendshipId: "fr-1",
        status: "pending",
        mode: "standard",
        stake: "none",
      }),
    ).toBe(false);
    expect(
      isPendingBattle({
        matchId: "m-1",
        friendshipId: 12,
        status: "pending",
        mode: "standard",
        stake: "none",
      }),
    ).toBe(false);
  });

  it("rejects unknown enum values", () => {
    expect(
      isPendingBattle({
        matchId: "m-1",
        friendshipId: "fr-1",
        status: "weird",
        mode: "standard",
        stake: "none",
      }),
    ).toBe(false);
    expect(
      isPendingBattle({
        matchId: "m-1",
        friendshipId: "fr-1",
        status: "pending",
        mode: "blitz",
        stake: "none",
      }),
    ).toBe(false);
  });

  it("rejects null / arrays / primitives", () => {
    expect(isPendingBattle(null)).toBe(false);
    expect(isPendingBattle([])).toBe(false);
    expect(isPendingBattle("m-1")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// acceptFriendRequest
// ---------------------------------------------------------------------------

describe("acceptFriendRequest", () => {
  it("POSTs to the accept route with credentials and parses the friendship", async () => {
    const stub = makeFetchStub(() =>
      jsonResponse({
        friendship: {
          id: "fr-1",
          handle: "alex",
          relationship: "active",
        },
      }),
    );
    const friendship = await acceptFriendRequest({
      friendshipId: "fr-1",
      fetchImpl: stub.fetch,
    });
    expect(friendship.relationship).toBe("active");
    expect(stub.calls).toHaveLength(1);
    expect(stub.calls[0].url).toContain("/v1/friends/fr-1/accept");
    expect(stub.calls[0].init.method).toBe("POST");
    expect(stub.calls[0].init.credentials).toBe("include");
  });

  it("URL-encodes a friendshipId with special characters", async () => {
    const stub = makeFetchStub(() =>
      jsonResponse({
        friendship: { id: "fr/with slash", handle: "x", relationship: "active" },
      }),
    );
    await acceptFriendRequest({
      friendshipId: "fr/with slash",
      fetchImpl: stub.fetch,
    });
    expect(stub.calls[0].url).toContain(
      `/v1/friends/${encodeURIComponent("fr/with slash")}/accept`,
    );
  });

  it("throws on a non-2xx with the body excerpt", async () => {
    const stub = makeFetchStub(
      () => new Response("nope", { status: 404 }),
    );
    await expect(
      acceptFriendRequest({ friendshipId: "fr-1", fetchImpl: stub.fetch }),
    ).rejects.toThrow(/HTTP 404/);
  });

  it("throws when the response shape is wrong", async () => {
    const stub = makeFetchStub(() =>
      jsonResponse({ friendship: { id: "", handle: "", relationship: "x" } }),
    );
    await expect(
      acceptFriendRequest({ friendshipId: "fr-1", fetchImpl: stub.fetch }),
    ).rejects.toThrow(/malformed/);
  });

  it("throws synchronously on missing friendshipId", async () => {
    await expect(
      acceptFriendRequest({ friendshipId: "" }),
    ).rejects.toThrow(/friendshipId is required/);
  });
});

// ---------------------------------------------------------------------------
// declineFriendRequest
// ---------------------------------------------------------------------------

describe("declineFriendRequest", () => {
  it("POSTs the decline route and resolves on 204", async () => {
    const stub = makeFetchStub(() => new Response(null, { status: 204 }));
    await expect(
      declineFriendRequest({ friendshipId: "fr-1", fetchImpl: stub.fetch }),
    ).resolves.toBeUndefined();
    expect(stub.calls[0].url).toContain("/v1/friends/fr-1/decline");
    expect(stub.calls[0].init.method).toBe("POST");
  });

  it("throws on non-2xx", async () => {
    const stub = makeFetchStub(
      () => new Response("forbidden", { status: 403 }),
    );
    await expect(
      declineFriendRequest({ friendshipId: "fr-1", fetchImpl: stub.fetch }),
    ).rejects.toThrow(/HTTP 403/);
  });

  it("rejects on missing friendshipId", async () => {
    await expect(
      declineFriendRequest({ friendshipId: "" }),
    ).rejects.toThrow(/friendshipId is required/);
  });
});

// ---------------------------------------------------------------------------
// fetchPendingBattles
// ---------------------------------------------------------------------------

describe("fetchPendingBattles", () => {
  it("requests /v1/matches?status=pending and returns parsed rows", async () => {
    const stub = makeFetchStub(() =>
      jsonResponse({
        matches: [
          {
            matchId: "m-1",
            friendshipId: "fr-1",
            status: "pending",
            mode: "standard",
            stake: "none",
          },
          {
            matchId: "m-2",
            friendshipId: "fr-2",
            status: "pending",
            mode: "quick",
            stake: "small",
          },
        ],
      }),
    );
    const rows = await fetchPendingBattles({ fetchImpl: stub.fetch });
    expect(rows).toHaveLength(2);
    expect(stub.calls[0].url).toContain("status=pending");
  });

  it("appends a positive integer limit when provided", async () => {
    const stub = makeFetchStub(() => jsonResponse({ matches: [] }));
    await fetchPendingBattles({ limit: 5, fetchImpl: stub.fetch });
    expect(stub.calls[0].url).toContain("limit=5");
  });

  it("filters malformed rows defensively rather than throwing", async () => {
    const stub = makeFetchStub(() =>
      jsonResponse({
        matches: [
          {
            matchId: "m-good",
            friendshipId: "fr-1",
            status: "pending",
            mode: "standard",
            stake: "none",
          },
          { matchId: "", friendshipId: "fr-x", status: "pending" }, // bad
          null, // bad
        ],
      }),
    );
    const rows = await fetchPendingBattles({ fetchImpl: stub.fetch });
    expect(rows.map((r) => r.matchId)).toEqual(["m-good"]);
  });

  it("throws when the top-level shape is wrong", async () => {
    const stub = makeFetchStub(() => jsonResponse({ unexpected: true }));
    await expect(
      fetchPendingBattles({ fetchImpl: stub.fetch }),
    ).rejects.toThrow(/expected \{ matches:/);
  });

  it("surfaces network failures with the URL", async () => {
    const stub = makeFetchStub(() => {
      throw new Error("offline");
    });
    await expect(
      fetchPendingBattles({ fetchImpl: stub.fetch }),
    ).rejects.toThrow(/Failed to reach backend/);
  });
});
