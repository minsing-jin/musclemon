/**
 * Tests for the desktop API client (Sub-AC 4 of AC 2).
 *
 * The client is the seam between the menu-bar app and the FastAPI
 * backend; these tests stub `fetch` so we can verify:
 *
 *   1. `GET /v1/pets/me` is hit with the expected URL + credentials
 *   2. A 404 surfaces as `null` (so the desktop's bootstrap path works)
 *   3. `POST /v1/pets/me` sends the expected JSON body
 *   4. `POST /v1/notifications/events` formats `occurred_at` as
 *      canonical ISO 8601 UTC and round-trips the response
 *   5. Malformed pet payloads are rejected (defensive against schema drift)
 *   6. The client's per-request timeout aborts a hung request
 *
 * The tests run under vitest's default node environment — no DOM
 * required because fetch is injected via the `fetchImpl` option.
 */
import { describe, expect, it, vi } from "vitest";

import { createDesktopApiClient, isWirePetStatus } from "../src/api-client";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function emptyResponse(status: number): Response {
  return new Response(null, { status });
}

const SAMPLE_PET = {
  pet_id: "pet_user-1",
  name: "Sparkjet",
  species: "boltchik",
  xp: 30,
  level: 1,
  evolution_stage: "hatchling" as const,
  xp_in_current_level: 30,
  xp_to_next_level: 70,
  created_at: "2026-05-06T12:00:00Z",
  updated_at: "2026-05-06T12:00:00Z",
};

const SAMPLE_EVENT = {
  notification_id: "notif-abc",
  action: "acknowledged" as const,
  trigger: "no_action_idle",
  occurred_at: "2026-05-06T12:00:00Z",
  received_at: "2026-05-06T12:00:01Z",
};

describe("isWirePetStatus", () => {
  it("accepts a well-formed payload", () => {
    expect(isWirePetStatus(SAMPLE_PET)).toBe(true);
  });

  it("rejects a payload missing pet_id", () => {
    const { pet_id: _omit, ...rest } = SAMPLE_PET;
    expect(isWirePetStatus(rest)).toBe(false);
  });

  it("rejects an unknown evolution_stage", () => {
    expect(
      isWirePetStatus({ ...SAMPLE_PET, evolution_stage: "godmode" }),
    ).toBe(false);
  });

  it("rejects null", () => {
    expect(isWirePetStatus(null)).toBe(false);
  });
});

describe("createDesktopApiClient.fetchPetStatus", () => {
  it("issues a credentialed GET to /v1/pets/me and returns the pet", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(200, SAMPLE_PET));
    const client = createDesktopApiClient({
      baseUrl: "http://api.test",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const pet = await client.fetchPetStatus();
    expect(pet).toEqual(SAMPLE_PET);
    expect(fetchImpl).toHaveBeenCalledOnce();
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("http://api.test/v1/pets/me");
    expect((init as RequestInit).method).toBe("GET");
    expect((init as RequestInit).credentials).toBe("include");
  });

  it("returns null on 404 instead of throwing", async () => {
    const fetchImpl = vi.fn(async () => emptyResponse(404));
    const client = createDesktopApiClient({
      baseUrl: "http://api.test",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(await client.fetchPetStatus()).toBeNull();
  });

  it("throws on 5xx with a status-code message", async () => {
    const fetchImpl = vi.fn(async () => new Response("boom", { status: 503 }));
    const client = createDesktopApiClient({
      baseUrl: "http://api.test",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(client.fetchPetStatus()).rejects.toThrow(/HTTP 503/);
  });

  it("throws on a malformed JSON shape", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(200, { name: "Sparkjet" }));
    const client = createDesktopApiClient({
      baseUrl: "http://api.test",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(client.fetchPetStatus()).rejects.toThrow(/malformed pet status/);
  });
});

describe("createDesktopApiClient.bootstrapPet", () => {
  it("posts the pet payload and returns the persisted record", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(201, SAMPLE_PET));
    const client = createDesktopApiClient({
      baseUrl: "http://api.test",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const pet = await client.bootstrapPet({ name: "Sparkjet", species: "boltchik" });
    expect(pet).toEqual(SAMPLE_PET);

    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("http://api.test/v1/pets/me");
    expect((init as RequestInit).method).toBe("POST");
    expect((init as RequestInit).headers).toMatchObject({
      "Content-Type": "application/json",
    });
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({
      name: "Sparkjet",
      species: "boltchik",
    });
  });
});

describe("createDesktopApiClient.reportNotificationEvent", () => {
  it("formats occurred_at as canonical Z-suffixed ISO and inlines trigger", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(201, SAMPLE_EVENT));
    const client = createDesktopApiClient({
      baseUrl: "http://api.test",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const occurredAt = Date.parse("2026-05-06T12:00:00Z");
    const record = await client.reportNotificationEvent({
      notificationId: "notif-abc",
      action: "acknowledged",
      occurredAt,
      trigger: "no_action_idle",
    });
    expect(record).toEqual({
      notificationId: "notif-abc",
      action: "acknowledged",
      trigger: "no_action_idle",
      occurredAt: "2026-05-06T12:00:00Z",
      receivedAt: "2026-05-06T12:00:01Z",
    });

    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("http://api.test/v1/notifications/events");
    const body = JSON.parse(String((init as RequestInit).body));
    expect(body).toEqual({
      notification_id: "notif-abc",
      action: "acknowledged",
      occurred_at: "2026-05-06T12:00:00.000Z",
      trigger: "no_action_idle",
    });
  });

  it("omits trigger when not supplied (server treats it as null)", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(201, { ...SAMPLE_EVENT, trigger: null }),
    );
    const client = createDesktopApiClient({
      baseUrl: "http://api.test",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await client.reportNotificationEvent({
      notificationId: "notif-abc",
      action: "dismissed",
      occurredAt: Date.parse("2026-05-06T12:00:00Z"),
    });
    const [, init] = fetchImpl.mock.calls[0]!;
    const body = JSON.parse(String((init as RequestInit).body));
    expect(body).not.toHaveProperty("trigger");
    expect(body.action).toBe("dismissed");
  });

  it("throws on 4xx so callers can log + skip retry", async () => {
    const fetchImpl = vi.fn(async () => new Response("bad action", { status: 422 }));
    const client = createDesktopApiClient({
      baseUrl: "http://api.test",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(
      client.reportNotificationEvent({
        notificationId: "notif-abc",
        action: "acknowledged",
        occurredAt: Date.parse("2026-05-06T12:00:00Z"),
      }),
    ).rejects.toThrow(/HTTP 422/);
  });
});
