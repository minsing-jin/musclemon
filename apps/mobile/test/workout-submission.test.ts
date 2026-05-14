/**
 * Tests for the verified-workout submission flow (AC 40003 Sub-AC 3).
 *
 * Covers two layers:
 *
 *   1. The HTTP seam (`createMobileApiClient`) — we stub `fetch` and
 *      assert the expected URL, body, and error mapping. The mobile app
 *      posts to `POST /v1/workouts/verified`, then refreshes
 *      `GET /v1/pets/me` so exercise stats and evolution stay server-owned.
 *
 *   2. The submission state machine (`createSubmissionController`) —
 *      we drive it with stub clients to assert the four UI states
 *      the camera screen binds to: idle / submitting / success /
 *      error, plus retry semantics for retryable errors.
 *
 * The module under test deliberately has no React Native dependencies
 * so the whole flow runs under vitest's default Node environment with
 * no Metro / RN runtime.
 */

import { describe, expect, it, vi } from "vitest";

import {
  ApiError,
  XP_PER_REP,
  createMobileApiClient,
  isWirePetStatus,
  type VerifiedWorkoutInput,
  type WirePetStatus,
} from "../src/api/client";
import {
  INITIAL_SUBMISSION_STATE,
  createSubmissionController,
  reduceSubmission,
  selectSubmissionView,
  type SubmissionView,
} from "../src/api/workout-submission";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function textResponse(status: number, body = ""): Response {
  return new Response(body, { status });
}

const SAMPLE_PET: WirePetStatus = {
  pet_id: "pet_user-1",
  name: "Sparkjet",
  species: "boltchik",
  xp: 100,
  level: 2,
  evolution_stage: "hatchling",
  xp_in_current_level: 0,
  xp_to_next_level: 100,
  created_at: "2026-05-06T12:00:00Z",
  updated_at: "2026-05-06T12:00:30Z",
};

const SAMPLE_INPUT: VerifiedWorkoutInput = {
  exercise: "pushup",
  reps: 10,
  verification: "camera_pose",
  durationMs: 30_000,
  completedAtMs: Date.parse("2026-05-06T12:00:30Z"),
};

const VERIFIED_WORKOUT_RESPONSE = {
  workout_id: "workout-1",
  exercise: "pushup",
  reps: 10,
  verification: "camera_pose",
  xp_awarded: 100,
  total_xp: 100,
  evolution_stage: "hatchling",
  stat_updated: "atk",
  stats: { atk: 10, defense: 0, hp: 0, spd: 0 },
  created_at: "2026-05-06T12:00:30Z",
};

// ---------------------------------------------------------------------------
// HTTP seam: createMobileApiClient
// ---------------------------------------------------------------------------

describe("isWirePetStatus", () => {
  it("accepts a well-formed payload", () => {
    expect(isWirePetStatus(SAMPLE_PET)).toBe(true);
  });

  it("rejects an unknown evolution_stage", () => {
    expect(isWirePetStatus({ ...SAMPLE_PET, evolution_stage: "godmode" })).toBe(
      false,
    );
  });

  it("rejects null and primitives", () => {
    expect(isWirePetStatus(null)).toBe(false);
    expect(isWirePetStatus(42)).toBe(false);
    expect(isWirePetStatus("nope")).toBe(false);
  });
});

describe("XP_PER_REP", () => {
  it("matches the demo loop's 10 pushups → 100 XP target", () => {
    expect(XP_PER_REP.pushup * 10).toBe(100);
  });

  it("covers every Seed exercise type", () => {
    expect(Object.keys(XP_PER_REP).sort()).toEqual([
      "burpee",
      "plank",
      "pushup",
      "squat",
    ]);
  });
});

describe("createMobileApiClient.computeXpGrant", () => {
  it("multiplies reps by the per-exercise XP rate", () => {
    const client = createMobileApiClient({
      baseUrl: "http://api.test",
      fetchImpl: vi.fn() as unknown as typeof fetch,
    });
    expect(client.computeXpGrant({ ...SAMPLE_INPUT, reps: 10 })).toBe(100);
    expect(
      client.computeXpGrant({ ...SAMPLE_INPUT, exercise: "burpee", reps: 4 }),
    ).toBe(48);
  });

  it("clamps at the backend's grant cap", () => {
    const client = createMobileApiClient({
      baseUrl: "http://api.test",
      fetchImpl: vi.fn() as unknown as typeof fetch,
    });
    // 10_000 is the upper bound on GrantXpRequest in services/api/app/pet.py
    expect(
      client.computeXpGrant({ ...SAMPLE_INPUT, reps: 99_999 }),
    ).toBeLessThanOrEqual(10_000);
  });

  it("floors at 0 for non-positive reps", () => {
    const client = createMobileApiClient({
      baseUrl: "http://api.test",
      fetchImpl: vi.fn() as unknown as typeof fetch,
    });
    expect(client.computeXpGrant({ ...SAMPLE_INPUT, reps: 0 })).toBe(0);
    expect(client.computeXpGrant({ ...SAMPLE_INPUT, reps: -3 })).toBe(0);
  });
});

describe("createMobileApiClient.submitVerifiedWorkout", () => {
  it("posts verified-workout JSON, then fetches pet status with credentials and bearer token", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(201, VERIFIED_WORKOUT_RESPONSE))
      .mockResolvedValueOnce(jsonResponse(200, SAMPLE_PET));
    const client = createMobileApiClient({
      baseUrl: "http://api.test",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getAuthToken: () => "tok-xyz",
    });
    const pet = await client.submitVerifiedWorkout(SAMPLE_INPUT);
    expect(pet).toEqual(SAMPLE_PET);

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("http://api.test/v1/workouts/verified");
    expect((init as RequestInit).method).toBe("POST");
    expect((init as RequestInit).credentials).toBe("include");
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers["Content-Type"]).toBe("application/json");
    expect(headers["Authorization"]).toBe("Bearer tok-xyz");
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({
      exercise: "pushup",
      reps: 10,
      verification: "camera_pose",
      duration_seconds: 30,
      client_workout_id: `mobile_pushup_${SAMPLE_INPUT.completedAtMs}`,
    });

    const [petUrl, petInit] = fetchImpl.mock.calls[1]!;
    expect(petUrl).toBe("http://api.test/v1/pets/me");
    expect((petInit as RequestInit).method).toBe("GET");
    expect((petInit as RequestInit).credentials).toBe("include");
  });

  it("omits the Authorization header when no token is available", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(201, VERIFIED_WORKOUT_RESPONSE))
      .mockResolvedValueOnce(jsonResponse(200, SAMPLE_PET));
    const client = createMobileApiClient({
      baseUrl: "http://api.test",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getAuthToken: () => null,
    });
    await client.submitVerifiedWorkout(SAMPLE_INPUT);
    for (const [, init] of fetchImpl.mock.calls) {
      const headers = (init as RequestInit).headers as Record<string, string>;
      expect(headers["Authorization"]).toBeUndefined();
    }
  });

  it("maps 401 to an `auth` ApiError that is not retryable", async () => {
    const fetchImpl = vi.fn(async () => textResponse(401, "expired"));
    const client = createMobileApiClient({
      baseUrl: "http://api.test",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(client.submitVerifiedWorkout(SAMPLE_INPUT)).rejects.toMatchObject({
      kind: "auth",
      status: 401,
      retryable: false,
    });
  });

  it("maps 503 to a `server` ApiError that is retryable", async () => {
    const fetchImpl = vi.fn(async () => textResponse(503, "overloaded"));
    const client = createMobileApiClient({
      baseUrl: "http://api.test",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(client.submitVerifiedWorkout(SAMPLE_INPUT)).rejects.toMatchObject({
      kind: "server",
      status: 503,
      retryable: true,
    });
  });

  it("maps 422 to a `client` ApiError that is not retryable", async () => {
    const fetchImpl = vi.fn(async () =>
      textResponse(422, "amount must be positive"),
    );
    const client = createMobileApiClient({
      baseUrl: "http://api.test",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(client.submitVerifiedWorkout(SAMPLE_INPUT)).rejects.toMatchObject({
      kind: "client",
      status: 422,
      retryable: false,
    });
  });

  it("wraps a fetch failure as a retryable `network` ApiError", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("Network request failed");
    });
    const client = createMobileApiClient({
      baseUrl: "http://api.test",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(client.submitVerifiedWorkout(SAMPLE_INPUT)).rejects.toMatchObject({
      kind: "network",
      retryable: true,
    });
  });

  it("rejects malformed pet payloads as `malformed`", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(201, { name: "Sparkjet" }));
    const client = createMobileApiClient({
      baseUrl: "http://api.test",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(client.submitVerifiedWorkout(SAMPLE_INPUT)).rejects.toMatchObject({
      kind: "malformed",
      retryable: false,
    });
  });

  it("refuses to submit a zero-XP workout (no network round-trip)", async () => {
    const fetchImpl = vi.fn();
    const client = createMobileApiClient({
      baseUrl: "http://api.test",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(
      client.submitVerifiedWorkout({ ...SAMPLE_INPUT, reps: 0 }),
    ).rejects.toMatchObject({ kind: "client" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("submits HealthKit workouts as wearable verified workouts with idempotency key", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(201, {
          ...VERIFIED_WORKOUT_RESPONSE,
          verification: "wearable",
          stat_updated: "hp",
        }),
      )
      .mockResolvedValueOnce(jsonResponse(200, SAMPLE_PET));
    const client = createMobileApiClient({
      baseUrl: "http://api.test",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await client.submitHealthKitWorkout({
      uuid: "hk-workout-abc",
      exercise: "squat",
      reps: 12,
      durationMs: 60_000,
    });
    const body = JSON.parse(String((fetchImpl.mock.calls[0]![1] as RequestInit).body));
    expect(body).toMatchObject({
      exercise: "squat",
      reps: 12,
      verification: "wearable",
      duration_seconds: 60,
      client_workout_id: "healthkit_hk-workout-abc",
    });
  });

  it("registers native push devices through /v1/push/devices", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(201, {
        device_id: "push-1",
        platform: "ios",
        provider: "apns",
        enabled: true,
        updated_at: "2026-05-07T12:00:00Z",
      }),
    );
    const client = createMobileApiClient({
      baseUrl: "http://api.test",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getAuthToken: () => "tok-xyz",
    });
    await expect(
      client.registerPushDevice({
        platform: "ios",
        provider: "apns",
        token: "apns-token-123",
      }),
    ).resolves.toMatchObject({ platform: "ios", provider: "apns" });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("http://api.test/v1/push/devices");
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({
      platform: "ios",
      provider: "apns",
      token: "apns-token-123",
    });
  });
});

// ---------------------------------------------------------------------------
// Reducer
// ---------------------------------------------------------------------------

describe("reduceSubmission", () => {
  it("transitions idle → submitting → success", () => {
    const after = reduceSubmission(INITIAL_SUBMISSION_STATE, {
      type: "submit",
      input: SAMPLE_INPUT,
      pendingXp: 100,
    });
    expect(after.status).toBe("submitting");
    expect(after.attempt).toBe(1);
    expect(after.pendingXp).toBe(100);
    const final = reduceSubmission(after, { type: "resolve", result: SAMPLE_PET });
    expect(final.status).toBe("success");
    expect(final.result).toEqual(SAMPLE_PET);
  });

  it("transitions idle → submitting → error and preserves the input", () => {
    const submitting = reduceSubmission(INITIAL_SUBMISSION_STATE, {
      type: "submit",
      input: SAMPLE_INPUT,
      pendingXp: 100,
    });
    const err = new ApiError("network", "boom");
    const final = reduceSubmission(submitting, { type: "reject", error: err });
    expect(final.status).toBe("error");
    expect(final.error).toBe(err);
    expect(final.input).toEqual(SAMPLE_INPUT);
  });

  it("increments attempt when the same input is resubmitted", () => {
    const a = reduceSubmission(INITIAL_SUBMISSION_STATE, {
      type: "submit",
      input: SAMPLE_INPUT,
      pendingXp: 100,
    });
    const b = reduceSubmission(a, {
      type: "reject",
      error: new ApiError("server", "5xx"),
    });
    const c = reduceSubmission(b, {
      type: "submit",
      input: SAMPLE_INPUT,
      pendingXp: 100,
    });
    expect(c.attempt).toBe(2);
  });

  it("resets attempt counter on a different input", () => {
    const a = reduceSubmission(INITIAL_SUBMISSION_STATE, {
      type: "submit",
      input: SAMPLE_INPUT,
      pendingXp: 100,
    });
    const b = reduceSubmission(a, {
      type: "reject",
      error: new ApiError("server", "5xx"),
    });
    const c = reduceSubmission(b, {
      type: "submit",
      input: { ...SAMPLE_INPUT, reps: 12 },
      pendingXp: 120,
    });
    expect(c.attempt).toBe(1);
  });

  it("no-ops a submit while already submitting", () => {
    const a = reduceSubmission(INITIAL_SUBMISSION_STATE, {
      type: "submit",
      input: SAMPLE_INPUT,
      pendingXp: 100,
    });
    const b = reduceSubmission(a, {
      type: "submit",
      input: SAMPLE_INPUT,
      pendingXp: 100,
    });
    expect(b).toBe(a);
  });

  it("reset returns the canonical initial state", () => {
    const a = reduceSubmission(INITIAL_SUBMISSION_STATE, {
      type: "submit",
      input: SAMPLE_INPUT,
      pendingXp: 100,
    });
    const b = reduceSubmission(a, { type: "resolve", result: SAMPLE_PET });
    const c = reduceSubmission(b, { type: "reset" });
    expect(c.status).toBe("idle");
    expect(c.input).toBeNull();
    expect(c.result).toBeNull();
    expect(c.error).toBeNull();
    expect(c.attempt).toBe(0);
  });

  it("reset on a fresh state is a no-op (same reference)", () => {
    const a = reduceSubmission(INITIAL_SUBMISSION_STATE, { type: "reset" });
    expect(a).toBe(INITIAL_SUBMISSION_STATE);
  });
});

describe("selectSubmissionView", () => {
  it("flags retryable errors", () => {
    const submitting = reduceSubmission(INITIAL_SUBMISSION_STATE, {
      type: "submit",
      input: SAMPLE_INPUT,
      pendingXp: 100,
    });
    const errored = reduceSubmission(submitting, {
      type: "reject",
      error: new ApiError("server", "transient", { status: 503 }),
    });
    const view = selectSubmissionView(errored);
    expect(view.canRetry).toBe(true);
    expect(view.errorMessage).toContain("HTTP 503");
  });

  it("flags non-retryable errors", () => {
    const submitting = reduceSubmission(INITIAL_SUBMISSION_STATE, {
      type: "submit",
      input: SAMPLE_INPUT,
      pendingXp: 100,
    });
    const errored = reduceSubmission(submitting, {
      type: "reject",
      error: new ApiError("auth", "session expired", { status: 401 }),
    });
    expect(selectSubmissionView(errored).canRetry).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Controller — end-to-end submit / retry / reset
// ---------------------------------------------------------------------------

interface StubClient {
  submitVerifiedWorkout: ReturnType<typeof vi.fn>;
  computeXpGrant: ReturnType<typeof vi.fn>;
}

function makeStubClient(
  responder: (input: VerifiedWorkoutInput) => Promise<WirePetStatus>,
): StubClient {
  return {
    submitVerifiedWorkout: vi.fn(async (input: VerifiedWorkoutInput) =>
      responder(input),
    ),
    computeXpGrant: vi.fn((input: VerifiedWorkoutInput) =>
      Math.max(0, input.reps) * 10,
    ),
  };
}

function recordViews(controller: ReturnType<typeof createSubmissionController>): {
  views: SubmissionView[];
  unsubscribe: () => void;
} {
  const views: SubmissionView[] = [];
  const unsubscribe = controller.subscribe((v) => {
    views.push(v);
  });
  return { views, unsubscribe };
}

describe("createSubmissionController", () => {
  it("emits idle → submitting → success on a happy path submit", async () => {
    const client = makeStubClient(async () => SAMPLE_PET);
    const controller = createSubmissionController({ client });
    const { views } = recordViews(controller);

    const result = await controller.submit(SAMPLE_INPUT);
    expect(result).toEqual(SAMPLE_PET);

    const statuses = views.map((v) => v.status);
    expect(statuses).toEqual(["idle", "submitting", "success"]);
    const final = views[views.length - 1]!;
    expect(final.result).toEqual(SAMPLE_PET);
    expect(final.pendingXp).toBe(100);
    expect(final.errorMessage).toBe("");
    expect(final.canRetry).toBe(false);

    controller.destroy();
  });

  it("emits idle → submitting → error on rejection and exposes a retryable flag", async () => {
    const client = makeStubClient(async () => {
      throw new ApiError("server", "boom", { status: 503 });
    });
    const controller = createSubmissionController({ client });
    const { views } = recordViews(controller);

    await expect(controller.submit(SAMPLE_INPUT)).rejects.toMatchObject({
      kind: "server",
    });

    const statuses = views.map((v) => v.status);
    expect(statuses).toEqual(["idle", "submitting", "error"]);
    const final = views[views.length - 1]!;
    expect(final.canRetry).toBe(true);
    expect(final.errorMessage).toContain("HTTP 503");

    controller.destroy();
  });

  it("retry resubmits the same payload and increments attempt", async () => {
    let attempts = 0;
    const client = makeStubClient(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new ApiError("server", "first try fails", { status: 503 });
      }
      return SAMPLE_PET;
    });
    const controller = createSubmissionController({ client });

    await expect(controller.submit(SAMPLE_INPUT)).rejects.toBeInstanceOf(
      ApiError,
    );
    expect(controller.getView().attempt).toBe(1);

    const result = await controller.retry();
    expect(result).toEqual(SAMPLE_PET);
    expect(controller.getView().attempt).toBe(2);
    expect(client.submitVerifiedWorkout).toHaveBeenCalledTimes(2);

    controller.destroy();
  });

  it("retry without prior input rejects synchronously", async () => {
    const client = makeStubClient(async () => SAMPLE_PET);
    const controller = createSubmissionController({ client });
    await expect(controller.retry()).rejects.toMatchObject({
      kind: "client",
    });
    controller.destroy();
  });

  it("reset returns to idle and clears the in-flight submission", async () => {
    let resolveFn: ((p: WirePetStatus) => void) | null = null;
    const client = makeStubClient(
      () =>
        new Promise<WirePetStatus>((res) => {
          resolveFn = res;
        }),
    );
    const controller = createSubmissionController({ client });
    const submitPromise = controller.submit(SAMPLE_INPUT);
    expect(controller.getView().status).toBe("submitting");

    controller.reset();
    expect(controller.getView().status).toBe("idle");
    // Resolving the now-orphaned promise must not flip state back.
    resolveFn?.(SAMPLE_PET);
    await submitPromise.catch(() => {
      /* swallowed: the controller aborted */
    });
    expect(controller.getView().status).toBe("idle");

    controller.destroy();
  });

  it("destroy aborts in-flight requests and ignores subsequent emits", async () => {
    let resolveFn: ((p: WirePetStatus) => void) | null = null;
    const client = makeStubClient(
      () =>
        new Promise<WirePetStatus>((res) => {
          resolveFn = res;
        }),
    );
    const controller = createSubmissionController({ client });
    const { views } = recordViews(controller);
    const submitPromise = controller.submit(SAMPLE_INPUT);
    controller.destroy();
    resolveFn?.(SAMPLE_PET);
    await submitPromise.catch(() => {
      /* swallowed: controller torn down */
    });
    // No emits past destroy; final emitted view is "submitting" or earlier.
    const last = views[views.length - 1]!;
    expect(["idle", "submitting"]).toContain(last.status);
  });

  it("rejects a duplicate submit while a submission is in flight", async () => {
    let resolveFn: ((p: WirePetStatus) => void) | null = null;
    const client = makeStubClient(
      () =>
        new Promise<WirePetStatus>((res) => {
          resolveFn = res;
        }),
    );
    const controller = createSubmissionController({ client });
    const first = controller.submit(SAMPLE_INPUT);
    await expect(controller.submit(SAMPLE_INPUT)).rejects.toMatchObject({
      kind: "client",
    });
    resolveFn?.(SAMPLE_PET);
    await expect(first).resolves.toEqual(SAMPLE_PET);
    controller.destroy();
  });
});
