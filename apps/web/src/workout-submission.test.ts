/**
 * Tests for the verified-timer-session submission client (Sub-AC 3 of AC 30203).
 *
 * Covers, in order:
 *   * `isWirePetStatus` validator — happy path + every required field can
 *     veto the row.
 *   * `computeXpFromTimerSession` — second-floor mapping plus min/max clamp.
 *   * `verifiedTimerSessionFromState` — rejects non-stopped / zero-duration
 *     / unlabelled timer states; accepts a clean stopped state.
 *   * `submitVerifiedTimerSession` — URL + method + credentials + body
 *     correctness, success → result shape, non-2xx HTTP → error with
 *     status + excerpt, network failure → actionable wrapped error,
 *     malformed JSON → throw, malformed pet shape → throw, refuses to
 *     submit a non-positive-duration session at all (no fetch issued).
 */
import { describe, it, expect } from "vitest";

import {
  MAX_GRANT_XP_AMOUNT,
  MIN_GRANT_XP_AMOUNT,
  computeXpFromTimerSession,
  isWirePetStatus,
  submitVerifiedTimerSession,
  verifiedTimerSessionFromState,
  type VerifiedTimerSession,
  type WirePetStatus,
} from "./workout-submission";
import type { WorkoutTimerState } from "./workout-timer";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const T0 = 1_700_000_000_000; // arbitrary fixed epoch ms

function freshSession(
  overrides: Partial<VerifiedTimerSession> = {},
): VerifiedTimerSession {
  return {
    exerciseType: "pushup",
    durationMs: 30_000,
    completedAt: T0,
    ...overrides,
  };
}

function freshPetStatus(overrides: Partial<WirePetStatus> = {}): WirePetStatus {
  return {
    pet_id: "pet_user-1",
    name: "Sprout",
    species: "sproutling",
    xp: 30,
    level: 1,
    evolution_stage: "hatchling",
    xp_in_current_level: 30,
    xp_to_next_level: 70,
    created_at: "2026-05-06T10:00:00Z",
    updated_at: "2026-05-06T10:05:00Z",
    ...overrides,
  };
}

interface FetchCall {
  url: string;
  init: RequestInit;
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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

// ---------------------------------------------------------------------------
// isWirePetStatus
// ---------------------------------------------------------------------------

describe("isWirePetStatus", () => {
  it("accepts a well-formed wire pet status row", () => {
    expect(isWirePetStatus(freshPetStatus())).toBe(true);
  });

  it("rejects null / non-objects", () => {
    expect(isWirePetStatus(null)).toBe(false);
    expect(isWirePetStatus(undefined)).toBe(false);
    expect(isWirePetStatus("pet")).toBe(false);
    expect(isWirePetStatus(42)).toBe(false);
  });

  it("rejects when a required string field is missing or wrong type", () => {
    expect(
      isWirePetStatus({ ...freshPetStatus(), pet_id: 0 as unknown as string }),
    ).toBe(false);
    expect(
      isWirePetStatus({ ...freshPetStatus(), name: undefined as unknown }),
    ).toBe(false);
  });

  it("rejects when a numeric field is NaN / Infinity / non-number", () => {
    expect(
      isWirePetStatus({ ...freshPetStatus(), xp: Number.NaN }),
    ).toBe(false);
    expect(
      isWirePetStatus({ ...freshPetStatus(), level: "1" as unknown as number }),
    ).toBe(false);
    expect(
      isWirePetStatus({
        ...freshPetStatus(),
        xp_in_current_level: Number.POSITIVE_INFINITY,
      }),
    ).toBe(false);
  });

  it("rejects an unknown evolution_stage value", () => {
    expect(
      isWirePetStatus({
        ...freshPetStatus(),
        evolution_stage: "legendary" as unknown as WirePetStatus["evolution_stage"],
      }),
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// computeXpFromTimerSession
// ---------------------------------------------------------------------------

describe("computeXpFromTimerSession", () => {
  it("grants 1 XP per full second of timed work", () => {
    expect(computeXpFromTimerSession(freshSession({ durationMs: 1_000 }))).toBe(1);
    expect(computeXpFromTimerSession(freshSession({ durationMs: 30_000 }))).toBe(30);
    expect(computeXpFromTimerSession(freshSession({ durationMs: 90_500 }))).toBe(90);
  });

  it("floors fractional seconds in favour of the lower second", () => {
    expect(computeXpFromTimerSession(freshSession({ durationMs: 1_999 }))).toBe(1);
    expect(computeXpFromTimerSession(freshSession({ durationMs: 999 }))).toBe(
      MIN_GRANT_XP_AMOUNT,
    );
  });

  it("clamps to the server-enforced max for very long sessions", () => {
    // 4 hours = 14_400 s; cap is 10_000 XP.
    expect(
      computeXpFromTimerSession(freshSession({ durationMs: 4 * 60 * 60 * 1000 })),
    ).toBe(MAX_GRANT_XP_AMOUNT);
  });

  it("never returns less than the min on degenerate input", () => {
    // The submission entry point refuses these inputs, but the helper
    // itself stays robust so a hand-built tooltip / preview can call it.
    expect(computeXpFromTimerSession(freshSession({ durationMs: 0 }))).toBe(
      MIN_GRANT_XP_AMOUNT,
    );
    expect(
      computeXpFromTimerSession(freshSession({ durationMs: Number.NaN })),
    ).toBe(MIN_GRANT_XP_AMOUNT);
  });
});

// ---------------------------------------------------------------------------
// verifiedTimerSessionFromState
// ---------------------------------------------------------------------------

describe("verifiedTimerSessionFromState", () => {
  function stoppedState(
    overrides: Partial<WorkoutTimerState> = {},
  ): WorkoutTimerState {
    return {
      status: "stopped",
      accumulatedMs: 30_000,
      stoppedAt: T0,
      exerciseType: "pushup",
      ...overrides,
    };
  }

  it("converts a clean stopped state into a verified session", () => {
    const out = verifiedTimerSessionFromState(stoppedState());
    expect(out).toEqual({
      exerciseType: "pushup",
      durationMs: 30_000,
      completedAt: T0,
    });
  });

  it("rejects a running / paused / idle state", () => {
    expect(
      verifiedTimerSessionFromState(stoppedState({ status: "running" })),
    ).toBeNull();
    expect(
      verifiedTimerSessionFromState(stoppedState({ status: "paused" })),
    ).toBeNull();
    expect(
      verifiedTimerSessionFromState(stoppedState({ status: "idle" })),
    ).toBeNull();
  });

  it("rejects a zero-duration stopped state (button-only self-cert)", () => {
    expect(
      verifiedTimerSessionFromState(stoppedState({ accumulatedMs: 0 })),
    ).toBeNull();
  });

  it("rejects a stopped state without an exercise label", () => {
    expect(
      verifiedTimerSessionFromState(stoppedState({ exerciseType: undefined })),
    ).toBeNull();
  });

  it("floors a fractional accumulatedMs onto an integer ms count", () => {
    const out = verifiedTimerSessionFromState(
      stoppedState({ accumulatedMs: 30_500.7 }),
    );
    expect(out?.durationMs).toBe(30_500);
  });
});

// ---------------------------------------------------------------------------
// submitVerifiedTimerSession — happy path
// ---------------------------------------------------------------------------

describe("submitVerifiedTimerSession — happy path", () => {
  it("POSTs amount=durationSeconds to /v1/pets/me/grant-xp with credentials", async () => {
    const pet = freshPetStatus({ xp: 30, xp_in_current_level: 30 });
    const stub = makeFetchStub(() => jsonResponse(pet));
    const result = await submitVerifiedTimerSession(freshSession(), {
      fetchImpl: stub.fetch,
    });

    expect(stub.calls).toHaveLength(1);
    const call = stub.calls[0]!;
    expect(call.url).toBe("/v1/pets/me/grant-xp"); // apiBaseUrl() === "" outside Vite
    expect(call.init.method).toBe("POST");
    expect(call.init.credentials).toBe("include");
    const headers = call.init.headers as Record<string, string>;
    expect(headers["Content-Type"]).toBe("application/json");
    expect(headers["Accept"]).toBe("application/json");
    expect(call.init.body).toBe(JSON.stringify({ amount: 30 }));

    expect(result.xpAwarded).toBe(30);
    expect(result.session).toEqual(freshSession());
    expect(result.pet).toEqual(pet);
  });

  it("forwards the abort signal on the request init", async () => {
    const controller = new AbortController();
    const stub = makeFetchStub(() => jsonResponse(freshPetStatus()));
    await submitVerifiedTimerSession(freshSession(), {
      fetchImpl: stub.fetch,
      signal: controller.signal,
    });
    expect(stub.calls[0]!.init.signal).toBe(controller.signal);
  });
});

// ---------------------------------------------------------------------------
// submitVerifiedTimerSession — error paths
// ---------------------------------------------------------------------------

describe("submitVerifiedTimerSession — error paths", () => {
  it("throws an actionable error on non-2xx with status + body excerpt", async () => {
    const stub = makeFetchStub(
      () => new Response("no pet", { status: 404 }),
    );
    await expect(
      submitVerifiedTimerSession(freshSession(), { fetchImpl: stub.fetch }),
    ).rejects.toThrow(/HTTP 404.*no pet/);
  });

  it("wraps a network-level failure with the originating URL", async () => {
    const stub = makeFetchStub(() => {
      throw new TypeError("Failed to fetch");
    });
    await expect(
      submitVerifiedTimerSession(freshSession(), { fetchImpl: stub.fetch }),
    ).rejects.toThrow(
      /Failed to reach backend at \/v1\/pets\/me\/grant-xp: Failed to fetch/,
    );
  });

  it("throws when the response body is not valid JSON", async () => {
    const stub = makeFetchStub(
      () =>
        new Response("not json", {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    await expect(
      submitVerifiedTimerSession(freshSession(), { fetchImpl: stub.fetch }),
    ).rejects.toThrow(/malformed JSON/);
  });

  it("throws when the response is well-formed JSON but not a pet status", async () => {
    const stub = makeFetchStub(() => jsonResponse({ unrelated: true }));
    await expect(
      submitVerifiedTimerSession(freshSession(), { fetchImpl: stub.fetch }),
    ).rejects.toThrow(/malformed pet status/);
  });

  it("refuses to submit a zero-duration session and never issues a fetch", async () => {
    const stub = makeFetchStub(() => jsonResponse(freshPetStatus()));
    await expect(
      submitVerifiedTimerSession(freshSession({ durationMs: 0 }), {
        fetchImpl: stub.fetch,
      }),
    ).rejects.toThrow(/button-only self-certification/);
    expect(stub.calls).toHaveLength(0);
  });

  it("refuses to submit a NaN-duration session", async () => {
    const stub = makeFetchStub(() => jsonResponse(freshPetStatus()));
    await expect(
      submitVerifiedTimerSession(freshSession({ durationMs: Number.NaN }), {
        fetchImpl: stub.fetch,
      }),
    ).rejects.toThrow(/non-positive-duration/);
    expect(stub.calls).toHaveLength(0);
  });

  it("clamps a multi-hour session amount onto the MAX cap before posting", async () => {
    const stub = makeFetchStub(() => jsonResponse(freshPetStatus()));
    await submitVerifiedTimerSession(
      freshSession({ durationMs: 4 * 60 * 60 * 1000 }),
      { fetchImpl: stub.fetch },
    );
    expect(stub.calls[0]!.init.body).toBe(
      JSON.stringify({ amount: MAX_GRANT_XP_AMOUNT }),
    );
  });
});
