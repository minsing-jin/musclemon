/**
 * Backend API client for the desktop menu-bar app.
 *
 * Implements Sub-AC 4 of AC 2: the Tauri tray fetches its live pet
 * status from the FastAPI backend (instead of rendering a hard-coded
 * demo pet) and reports prompt acknowledgement / dismissal events
 * back. The shared workout pipeline grants XP through the same routes
 * once that AC lands; this module only owns the HTTP seam.
 *
 * Why this lives in `apps/desktop/src` (not `packages/shared`):
 *   The pet schema's canonical TS definition will move into
 *   `packages/shared` once the backend pet model is exported there.
 *   For now the desktop client mirrors the backend Pydantic shape
 *   (`services/api/app/pet.py`) — kept narrow on purpose so a future
 *   shared move replaces this file with a re-export.
 *
 * Style — matches `apps/web/src/api.ts`:
 *   * Returns an injectable `fetchImpl` so unit tests can stub the
 *     network without monkey-patching globals.
 *   * Throws on non-2xx with a short body excerpt in the message so
 *     the Tauri devtools console prints actionable errors.
 *   * Treats malformed rows as 404-equivalent rather than throwing —
 *     a corrupt response should never freeze the popover.
 *   * No I/O at import time. Construction returns a configured object;
 *     side effects only happen when the caller invokes a method.
 *
 * Privacy:
 *   None of these calls upload workout media. Camera frames stay on
 *   device per the Seed privacy policy; only structured event metadata
 *   (notification_id + action + occurred_at) crosses the wire.
 */

// ---------------------------------------------------------------------------
// Wire-form types — mirror services/api/app/pet.py
// ---------------------------------------------------------------------------

/** Server-derived evolution stage. Matches `EvolutionStage` in
 *  packages/shared/src/pet.ts; duplicated here so the desktop has a
 *  closed enum it can switch on without depending on the shared model. */
export type WirePetEvolutionStage = "hatchling" | "trainee" | "champion";

/** Server-derived pet status. The `level`, `evolution_stage`, and
 *  `xp_in_current_level` / `xp_to_next_level` fields are computed
 *  server-side so every client agrees on the breakpoints. */
export interface WirePetStatus {
  pet_id: string;
  name: string;
  species: string;
  xp: number;
  level: number;
  evolution_stage: WirePetEvolutionStage;
  xp_in_current_level: number;
  xp_to_next_level: number;
  created_at: string;
  updated_at: string;
}

/** What the desktop reports when the user clicks ("acknowledged") or
 *  closes ("dismissed") an exercise prompt notification. Closed enum to
 *  keep server-side validation tight. */
export type NotificationAction = "acknowledged" | "dismissed";

export interface NotificationEventInput {
  notificationId: string;
  action: NotificationAction;
  /** Epoch ms the user actually clicked / dismissed. The server stamps
   *  its own `received_at` separately so client-clock drift is visible
   *  during debugging. */
  occurredAt: number;
  /** The trigger reason the prompt fired with — same closed enum the
   *  shared notification builder uses. Optional so callers that only
   *  surface the id (e.g. a fan-out from the OS notification center)
   *  do not need to track which trigger created which notification. */
  trigger?: string;
}

export interface NotificationEventRecord {
  notificationId: string;
  action: NotificationAction;
  trigger?: string;
  /** ISO 8601 UTC, `...Z` suffix. */
  occurredAt: string;
  /** ISO 8601 UTC, `...Z` suffix. */
  receivedAt: string;
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export interface DesktopApiClientOptions {
  /** Base URL for the FastAPI backend. Falls back to
   *  `VITE_API_BASE_URL` (Vite injects this at build time) and finally
   *  to same-origin. Same precedence the web dashboard uses. */
  baseUrl?: string;
  /** Override `globalThis.fetch` — used by tests to stub the network. */
  fetchImpl?: typeof fetch;
  /** Override the `AbortSignal` constructor — used by tests with fake
   *  timers. The default uses the real one. */
  abortControllerImpl?: typeof AbortController;
  /** Per-request timeout. Default 5 seconds: the menu-bar popover
   *  should never block longer than that on a dead backend. */
  timeoutMs?: number;
}

export interface DesktopApiClient {
  /** Fetch the current user's pet status. Throws on HTTP failure or
   *  malformed response. Returns `null` when the backend reports the
   *  user has no pet yet (404 from `GET /v1/pets/me`). */
  fetchPetStatus(signal?: AbortSignal): Promise<WirePetStatus | null>;
  /** Bootstrap a pet for the current user. Used by the desktop on
   *  first launch when `fetchPetStatus()` returned `null` so the
   *  popover has *something* to render before the workout pipeline
   *  lands. */
  bootstrapPet(input: { name: string; species: string }): Promise<WirePetStatus>;
  /** Record a notification ack / dismissal. Returns the persisted
   *  record so callers can reconcile against local state if needed. */
  reportNotificationEvent(
    input: NotificationEventInput,
  ): Promise<NotificationEventRecord>;
}

/** Resolve the API base URL from Vite env (set at build time). Returns
 *  the empty string when unset so callers can post to the same origin
 *  as the bundle. Trailing slash is stripped so concatenation is safe. */
export function resolveApiBaseUrl(): string {
  const env = (import.meta as ImportMeta & {
    env?: Record<string, string | undefined>;
  }).env;
  const raw = env?.VITE_API_BASE_URL ?? "";
  return raw.endsWith("/") ? raw.slice(0, -1) : raw;
}

const DEFAULT_TIMEOUT_MS = 5_000;

export function createDesktopApiClient(
  options: DesktopApiClientOptions = {},
): DesktopApiClient {
  const baseUrl = options.baseUrl ?? resolveApiBaseUrl();
  const fetchImpl = options.fetchImpl ?? fetch.bind(globalThis);
  const ACImpl = options.abortControllerImpl ?? AbortController;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  function url(path: string): string {
    return `${baseUrl}${path}`;
  }

  async function request(
    path: string,
    init: RequestInit,
    callerSignal: AbortSignal | undefined,
  ): Promise<Response> {
    // Compose the caller's signal (popover unmount) with our own
    // timeout so a hung backend cannot freeze the renderer indefinitely.
    const controller = new ACImpl();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (callerSignal) {
      if (callerSignal.aborted) controller.abort();
      else callerSignal.addEventListener("abort", () => controller.abort(), { once: true });
    }
    try {
      return await fetchImpl(url(path), {
        ...init,
        // `credentials: "include"` so the auth cookie set by the
        // GitHub / Google / Apple / magic-link flow rides along — same
        // contract the web dashboard uses.
        credentials: "include",
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchPetStatus(signal?: AbortSignal): Promise<WirePetStatus | null> {
    const path = "/v1/pets/me";
    let response: Response;
    try {
      response = await request(path, { method: "GET", headers: { Accept: "application/json" } }, signal);
    } catch (cause) {
      throw new Error(
        `Failed to reach backend at ${url(path)}: ${(cause as Error)?.message ?? cause}`,
      );
    }
    if (response.status === 404) return null;
    if (!response.ok) {
      throw new Error(
        `GET ${url(path)} failed: HTTP ${response.status}${await safeBodyExcerpt(response)}`,
      );
    }
    const payload = (await response.json()) as unknown;
    if (!isWirePetStatus(payload)) {
      throw new Error(`GET ${url(path)} returned a malformed pet status`);
    }
    return payload;
  }

  async function bootstrapPet(input: { name: string; species: string }): Promise<WirePetStatus> {
    const path = "/v1/pets/me";
    const response = await request(
      path,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ name: input.name, species: input.species }),
      },
      undefined,
    );
    if (!response.ok) {
      throw new Error(
        `POST ${url(path)} failed: HTTP ${response.status}${await safeBodyExcerpt(response)}`,
      );
    }
    const payload = (await response.json()) as unknown;
    if (!isWirePetStatus(payload)) {
      throw new Error(`POST ${url(path)} returned a malformed pet status`);
    }
    return payload;
  }

  async function reportNotificationEvent(
    input: NotificationEventInput,
  ): Promise<NotificationEventRecord> {
    const path = "/v1/notifications/events";
    const body = {
      notification_id: input.notificationId,
      action: input.action,
      occurred_at: new Date(input.occurredAt).toISOString(),
      ...(input.trigger ? { trigger: input.trigger } : {}),
    };
    const response = await request(
      path,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(body),
      },
      undefined,
    );
    if (!response.ok) {
      throw new Error(
        `POST ${url(path)} failed: HTTP ${response.status}${await safeBodyExcerpt(response)}`,
      );
    }
    const payload = (await response.json()) as Record<string, unknown>;
    return {
      notificationId: String(payload["notification_id"]),
      action: payload["action"] as NotificationAction,
      trigger: typeof payload["trigger"] === "string" ? (payload["trigger"] as string) : undefined,
      occurredAt: String(payload["occurred_at"]),
      receivedAt: String(payload["received_at"]),
    };
  }

  return { fetchPetStatus, bootstrapPet, reportNotificationEvent };
}

// ---------------------------------------------------------------------------
// Validators / helpers
// ---------------------------------------------------------------------------

const STAGE_VALUES: ReadonlyArray<WirePetEvolutionStage> = [
  "hatchling",
  "trainee",
  "champion",
];

/** Type guard for the wire form. Defensive — every field must be the
 *  expected primitive type; one bad field nulls the whole row so the
 *  popover renders the empty state instead of NaN. */
export function isWirePetStatus(value: unknown): value is WirePetStatus {
  if (value === null || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v["pet_id"] === "string" &&
    typeof v["name"] === "string" &&
    typeof v["species"] === "string" &&
    typeof v["xp"] === "number" &&
    Number.isFinite(v["xp"]) &&
    typeof v["level"] === "number" &&
    Number.isFinite(v["level"]) &&
    typeof v["evolution_stage"] === "string" &&
    STAGE_VALUES.includes(v["evolution_stage"] as WirePetEvolutionStage) &&
    typeof v["xp_in_current_level"] === "number" &&
    typeof v["xp_to_next_level"] === "number" &&
    typeof v["created_at"] === "string" &&
    typeof v["updated_at"] === "string"
  );
}

async function safeBodyExcerpt(response: Response): Promise<string> {
  try {
    const text = await response.text();
    if (!text) return "";
    const excerpt = text.length > 240 ? text.slice(0, 240) + "…" : text;
    return ` — ${excerpt}`;
  } catch {
    return "";
  }
}
