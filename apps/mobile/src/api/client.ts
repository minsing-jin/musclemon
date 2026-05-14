/**
 * Backend API client for the mobile (Expo) app.
 *
 * Implements Sub-AC 3 of AC 40003: posting captured rep results to the
 * backend verified-workout endpoint (`POST /v1/workouts/verified`) with auth
 * and error handling. The CameraScreen owns the user-facing UI feedback states
 * (idle / submitting / success / error / retrying); this module owns
 * just the HTTP seam.
 *
 * Design parity with `apps/desktop/src/api-client.ts` and
 * `apps/web/src/api.ts`:
 *
 *   * Returns an injectable `fetchImpl` so unit tests can stub the
 *     network without monkey-patching globals.
 *   * Composes the caller's `AbortSignal` with our own per-request
 *     timeout so a hung backend cannot freeze the camera screen.
 *   * Uses `credentials: "include"` so the cookie set by the GitHub /
 *     Google / Apple / magic-link flow rides along when the mobile app
 *     embeds an OAuth web view. RN fetch honors the Set-Cookie header
 *     for the lifetime of the process; the explicit credentials flag
 *     keeps the contract identical to the web dashboard.
 *   * Optionally attaches a `Bearer` token header when the auth flow
 *     hands one out (the mobile path that swaps an OAuth code for a
 *     JWT). The token is read lazily via a provider so the host can
 *     swap it after sign-in / sign-out without rebuilding the client.
 *   * Throws typed errors so the submission state machine can branch
 *     on auth vs. server vs. network failures and decide whether a
 *     retry makes sense.
 *
 * Privacy: this module never uploads workout media. Camera frames stay
 * on-device per the Seed privacy policy; only the verified rep total
 * (and the resulting XP grant) crosses the wire.
 */

// ---------------------------------------------------------------------------
// Wire-form types — mirror services/api/app/pet.py
// ---------------------------------------------------------------------------

/** Server-derived evolution stage. Matches `EvolutionStage` in
 *  packages/shared/src/pet.ts; duplicated here so the mobile client has
 *  a closed enum it can switch on without depending on the shared
 *  package (Metro doesn't resolve out of the Expo project root). */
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

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** Discriminated error kind so the submission state machine can decide
 *  retry vs. surface to the user vs. force a re-auth. The kinds line up
 *  with the user-facing copy the camera overlay shows. */
export type ApiErrorKind =
  /** Network / DNS / abort. The submission overlay shows "couldn't
   *  reach the server" and offers Retry. */
  | "network"
  /** 401 / 403. The submission overlay shows "session expired" and
   *  routes the user to re-auth. Retrying the same request is futile
   *  until a fresh token is acquired. */
  | "auth"
  /** 5xx from the backend. Retry is reasonable — the overlay surfaces
   *  the status code so debugging on a real device is possible. */
  | "server"
  /** 4xx other than auth (validation, conflict, …). The overlay shows
   *  the body excerpt so the user / dev sees why the payload was
   *  rejected; retrying the *same* payload is unlikely to help. */
  | "client"
  /** Response was OK but the body did not match the documented shape.
   *  Treated as a server-side bug — retry won't help. */
  | "malformed";

/** Error class thrown by every method on the client. The `kind` field
 *  is the headline; `status` is populated for HTTP failures so the UI
 *  can show a useful "HTTP 503" line; `bodyExcerpt` gives just enough
 *  context to debug without dumping a multi-KB error page. */
export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status?: number;
  readonly bodyExcerpt?: string;

  constructor(
    kind: ApiErrorKind,
    message: string,
    options: { status?: number; bodyExcerpt?: string; cause?: unknown } = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.kind = kind;
    this.status = options.status;
    this.bodyExcerpt = options.bodyExcerpt;
    if (options.cause !== undefined) {
      // Node 16+ / Hermes both honor `cause` on Error; tolerate
      // older runtimes by setting it via assignment.
      (this as { cause?: unknown }).cause = options.cause;
    }
  }

  /** Convenience for the UI: a single short string suitable for the
   *  error banner. Includes the HTTP status when available. */
  describe(): string {
    if (this.status !== undefined) {
      return `${this.message} (HTTP ${this.status})`;
    }
    return this.message;
  }

  /** Whether retrying the same request is likely to succeed. Network
   *  blips and 5xx are retryable; auth and validation errors are not. */
  get retryable(): boolean {
    return this.kind === "network" || this.kind === "server";
  }
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export interface MobileApiClientOptions {
  /** Base URL for the FastAPI backend. Falls back to
   *  `process.env.EXPO_PUBLIC_API_BASE_URL` (Expo SDK 49+ inlines this
   *  at build time when prefixed with `EXPO_PUBLIC_`) and finally to
   *  the empty string (same-origin — only meaningful in web preview). */
  baseUrl?: string;
  /** Override `globalThis.fetch` — used by tests to stub the network
   *  and by future tracing wrappers. */
  fetchImpl?: typeof fetch;
  /** Override `AbortController` — used by tests that drive fake
   *  timers. The default uses the real one. */
  abortControllerImpl?: typeof AbortController;
  /** Per-request timeout in ms. Default 8 seconds: the camera screen's
   *  submitting overlay has a visible spinner and we'd rather error
   *  out than block the post-verification flow indefinitely. */
  timeoutMs?: number;
  /** Lazy auth-token provider. Called once per request; return `null`
   *  when no token is available (the request still rides cookie auth).
   *  Pulled lazily so a sign-in that completes mid-session takes
   *  effect on the next request without rebuilding the client. */
  getAuthToken?: () => string | null | undefined;
}

/** Verified workout payload accepted by the client. The mobile camera
 *  screen produces these from the rep counter; tests / dev tools can
 *  also produce them by hand. */
export interface VerifiedWorkoutInput {
  /** Which exercise was performed. Closed enum mirrors the Seed
   *  ontology (pushup → ATK, plank → DEF, squat → HP, burpee → SPD). */
  exercise: "pushup" | "plank" | "squat" | "burpee";
  /** Reps completed. For plank this is the count of held-form
   *  intervals (each `PLANK_REP_HOLD_MS` long) per the rep counter. */
  reps: number;
  /** Wall-clock duration of the workout, in milliseconds. Optional —
   *  the XP endpoint does not consume it yet but a future
   *  `/v1/workout-sessions` POST will, so we keep the field on the
   *  input shape to stabilize the call site. */
  durationMs?: number;
  /** How the workout was verified. Closed enum from the Seed; the
   *  forbidden "button-only self-cert" path is intentionally absent. */
  verification: "timer" | "camera_pose" | "wearable";
  /** Epoch ms the workout completed. Defaults to `Date.now()` at
   *  submission time when omitted. */
  completedAtMs?: number;
  /** Optional idempotency key for wearable syncs. Not user-visible. */
  clientWorkoutId?: string;
}

export interface HealthKitWorkoutInput {
  /** Stable HealthKit UUID. Used as the backend idempotency key. */
  uuid: string;
  /** Activity mapped by the mobile bridge into the Seed exercise enum. */
  exercise: VerifiedWorkoutInput["exercise"];
  /** Reps derived from HealthKit samples, or duration buckets for timer-like workouts. */
  reps: number;
  durationMs?: number;
  completedAtMs?: number;
}

export type PushPlatform = "ios" | "android" | "web";
export type PushProvider = "apns" | "fcm" | "web_push";

export interface PushDeviceInput {
  platform: PushPlatform;
  provider: PushProvider;
  token: string;
}

export interface PushDeviceRecord {
  device_id: string;
  platform: PushPlatform;
  provider: PushProvider;
  enabled: boolean;
  updated_at: string;
}

export interface MobileApiClient {
  /** Submit a verified workout's rep total to the backend XP endpoint
   *  and return the freshly updated pet status. Throws `ApiError` on
   *  network / auth / server / client / malformed failures so the
   *  submission state machine can branch on `error.kind`. */
  submitVerifiedWorkout(
    input: VerifiedWorkoutInput,
    signal?: AbortSignal,
  ): Promise<WirePetStatus>;
  /** Submit an iOS HealthKit-derived workout while the user was away.
   *  Uses `verification: "wearable"` and the HealthKit UUID as the
   *  backend client_workout_id so repeat syncs are deterministic. */
  submitHealthKitWorkout(
    input: HealthKitWorkoutInput,
    signal?: AbortSignal,
  ): Promise<WirePetStatus>;
  /** Register a native push token so battle/prompt results can be fanned
   *  out through APNs/FCM instead of remaining web/desktop-only. */
  registerPushDevice(
    input: PushDeviceInput,
    signal?: AbortSignal,
  ): Promise<PushDeviceRecord>;
  /** Compute the XP grant for a given verified workout without
   *  posting. Exposed so the camera UI can show "+100 XP" before the
   *  network round-trip resolves. */
  computeXpGrant(input: VerifiedWorkoutInput): number;
}

/** Resolve the API base URL from the Expo public env (set at build
 *  time). Returns the empty string when unset so callers can post to
 *  the same origin as the bundle (only meaningful in the web preview).
 *  Trailing slash is stripped so concatenation is safe. */
export function resolveApiBaseUrl(): string {
  // Expo SDK 49+ inlines `process.env.EXPO_PUBLIC_*` at build time
  // (Metro replaces the literal expression with a string). We avoid a
  // hard reference to a `process` global so this stays portable across
  // RN, web, and node test runners — the cast through `globalThis`
  // keeps TypeScript happy without depending on @types/node.
  let raw = "";
  try {
    const env = (globalThis as { process?: { env?: Record<string, string | undefined> } })
      .process?.env;
    raw = String(env?.EXPO_PUBLIC_API_BASE_URL ?? "");
  } catch {
    raw = "";
  }
  return raw.endsWith("/") ? raw.slice(0, -1) : raw;
}

const DEFAULT_TIMEOUT_MS = 8_000;

/** XP per rep, by exercise. Demo defaults: 10 reps of pushups → 100
 *  XP, which is exactly the per-level XP threshold (`XP_PER_LEVEL` in
 *  `services/api/app/pet.py` and `packages/shared/src/pet.ts`). The
 *  end-to-end demo loop relies on these numbers — keep them in sync
 *  with the Seed exit conditions. Plank is timer-based so its rep
 *  unit is "5 s held" (see `PLANK_REP_HOLD_MS`); 20 XP per held
 *  interval keeps a 30 s plank meaningful (~120 XP) without
 *  trivializing levels. */
export const XP_PER_REP: Readonly<Record<VerifiedWorkoutInput["exercise"], number>> = Object.freeze({
  pushup: 10,
  plank: 8,
  squat: 8,
  burpee: 12,
});

export function createMobileApiClient(
  options: MobileApiClientOptions = {},
): MobileApiClient {
  const baseUrl = options.baseUrl ?? resolveApiBaseUrl();
  const fetchImpl = options.fetchImpl ?? fetch.bind(globalThis);
  const ACImpl = options.abortControllerImpl ?? AbortController;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const getAuthToken = options.getAuthToken;

  function url(path: string): string {
    return `${baseUrl}${path}`;
  }

  function authHeader(): Record<string, string> {
    const token = getAuthToken?.();
    if (typeof token === "string" && token.length > 0) {
      return { Authorization: `Bearer ${token}` };
    }
    return {};
  }

  async function request(
    path: string,
    init: RequestInit,
    callerSignal: AbortSignal | undefined,
  ): Promise<Response> {
    const controller = new ACImpl();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (callerSignal) {
      if (callerSignal.aborted) controller.abort();
      else
        callerSignal.addEventListener("abort", () => controller.abort(), {
          once: true,
        });
    }
    try {
      return await fetchImpl(url(path), {
        ...init,
        // Cookie auth (parity with desktop / web). Bearer ride-along
        // through the explicit header in `init.headers`.
        credentials: "include",
        signal: controller.signal,
      });
    } catch (cause) {
      // Distinguish a true network failure (offline / DNS / TLS) from
      // a caller-driven abort. The former is retryable; the latter is
      // a normal cancellation and shouldn't show "couldn't reach".
      if (callerSignal?.aborted) {
        throw new ApiError("network", "Request was cancelled", {
          cause,
        });
      }
      if (controller.signal.aborted) {
        throw new ApiError(
          "network",
          `Request to ${url(path)} timed out after ${timeoutMs}ms`,
          { cause },
        );
      }
      throw new ApiError(
        "network",
        `Failed to reach backend at ${url(path)}: ${
          (cause as Error)?.message ?? String(cause)
        }`,
        { cause },
      );
    } finally {
      clearTimeout(timer);
    }
  }

  function computeXpGrant(input: VerifiedWorkoutInput): number {
    const reps = Math.max(0, Math.floor(input.reps));
    const xpPerRep = XP_PER_REP[input.exercise];
    // Floor at 0; cap matches the backend's GrantXpRequest upper
    // bound (10_000) so the request never round-trips a 422.
    return Math.min(10_000, Math.max(0, reps * xpPerRep));
  }

  async function submitVerifiedWorkout(
    input: VerifiedWorkoutInput,
    signal?: AbortSignal,
  ): Promise<WirePetStatus> {
    const amount = computeXpGrant(input);
    if (amount <= 0) {
      // The server's `GrantXpRequest` validator rejects amount=0 with
      // a 422; surface a clear client-side error rather than asking
      // the backend to do it. Mirrors the "no reps verified" UI copy.
      throw new ApiError(
        "client",
        `Refusing to submit zero-XP workout (reps=${input.reps})`,
      );
    }

    const response = await request(
      "/v1/workouts/verified",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          ...authHeader(),
        },
        body: JSON.stringify({
          exercise: input.exercise,
          reps: Math.floor(input.reps),
          verification: input.verification,
          duration_seconds:
            input.durationMs === undefined
              ? undefined
              : Math.max(1, Math.ceil(input.durationMs / 1000)),
          client_workout_id:
            input.clientWorkoutId ??
            (input.completedAtMs === undefined
              ? undefined
              : `mobile_${input.exercise}_${Math.floor(input.completedAtMs)}`),
        }),
      },
      signal,
    );

    if (response.status === 401 || response.status === 403) {
      throw new ApiError(
        "auth",
        "You're signed out — please sign in again to save your workout.",
        { status: response.status, bodyExcerpt: await safeBodyExcerpt(response) },
      );
    }
    if (response.status >= 500) {
      throw new ApiError(
        "server",
        "The Musclemon server hit a snag saving your workout.",
        { status: response.status, bodyExcerpt: await safeBodyExcerpt(response) },
      );
    }
    if (!response.ok) {
      throw new ApiError(
        "client",
        "Workout submission was rejected by the server.",
        { status: response.status, bodyExcerpt: await safeBodyExcerpt(response) },
      );
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch (cause) {
      throw new ApiError(
        "malformed",
        "Server returned a non-JSON response.",
        { status: response.status, cause },
      );
    }
    if (!isVerifiedWorkoutResponse(payload)) {
      throw new ApiError(
        "malformed",
        "Server returned a malformed verified-workout response.",
        { status: response.status },
      );
    }
    return fetchPetStatus(signal);
  }

  async function fetchPetStatus(signal?: AbortSignal): Promise<WirePetStatus> {
    const response = await request(
      "/v1/pets/me",
      {
        method: "GET",
        headers: {
          Accept: "application/json",
          ...authHeader(),
        },
      },
      signal,
    );
    if (response.status === 401 || response.status === 403) {
      throw new ApiError(
        "auth",
        "You're signed out — please sign in again to load your pet.",
        { status: response.status, bodyExcerpt: await safeBodyExcerpt(response) },
      );
    }
    if (response.status >= 500) {
      throw new ApiError(
        "server",
        "The Musclemon server hit a snag loading your pet.",
        { status: response.status, bodyExcerpt: await safeBodyExcerpt(response) },
      );
    }
    if (!response.ok) {
      throw new ApiError(
        "client",
        "Pet status request was rejected by the server.",
        { status: response.status, bodyExcerpt: await safeBodyExcerpt(response) },
      );
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch (cause) {
      throw new ApiError("malformed", "Server returned a non-JSON pet status.", {
        status: response.status,
        cause,
      });
    }
    if (!isWirePetStatus(payload)) {
      throw new ApiError("malformed", "Server returned a malformed pet status.", {
        status: response.status,
      });
    }
    return payload;
  }

  function submitHealthKitWorkout(
    input: HealthKitWorkoutInput,
    signal?: AbortSignal,
  ): Promise<WirePetStatus> {
    return submitVerifiedWorkout(
      {
        exercise: input.exercise,
        reps: input.reps,
        verification: "wearable",
        durationMs: input.durationMs,
        completedAtMs: input.completedAtMs,
        clientWorkoutId: `healthkit_${input.uuid}`.slice(0, 64),
      },
      signal,
    );
  }

  async function registerPushDevice(
    input: PushDeviceInput,
    signal?: AbortSignal,
  ): Promise<PushDeviceRecord> {
    const response = await request(
      "/v1/push/devices",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          ...authHeader(),
        },
        body: JSON.stringify({
          platform: input.platform,
          provider: input.provider,
          token: input.token,
        }),
      },
      signal,
    );
    if (response.status === 401 || response.status === 403) {
      throw new ApiError("auth", "You're signed out — please sign in again to enable push.", {
        status: response.status,
        bodyExcerpt: await safeBodyExcerpt(response),
      });
    }
    if (response.status >= 500) {
      throw new ApiError("server", "The Musclemon server hit a snag registering push.", {
        status: response.status,
        bodyExcerpt: await safeBodyExcerpt(response),
      });
    }
    if (!response.ok) {
      throw new ApiError("client", "Push registration was rejected by the server.", {
        status: response.status,
        bodyExcerpt: await safeBodyExcerpt(response),
      });
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch (cause) {
      throw new ApiError("malformed", "Server returned a non-JSON push registration.", {
        status: response.status,
        cause,
      });
    }
    if (!isPushDeviceRecord(payload)) {
      throw new ApiError("malformed", "Server returned a malformed push registration.", {
        status: response.status,
      });
    }
    return payload;
  }

  return {
    submitVerifiedWorkout,
    submitHealthKitWorkout,
    registerPushDevice,
    computeXpGrant,
  };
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
 *  UI renders a clear error instead of NaN. */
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

function isVerifiedWorkoutResponse(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v["workout_id"] === "string" &&
    typeof v["exercise"] === "string" &&
    typeof v["reps"] === "number" &&
    typeof v["verification"] === "string" &&
    typeof v["xp_awarded"] === "number" &&
    typeof v["total_xp"] === "number" &&
    typeof v["evolution_stage"] === "string" &&
    typeof v["stat_updated"] === "string" &&
    typeof v["stats"] === "object" &&
    typeof v["created_at"] === "string"
  );
}

function isPushDeviceRecord(value: unknown): value is PushDeviceRecord {
  if (value === null || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v["device_id"] === "string" &&
    typeof v["platform"] === "string" &&
    ["ios", "android", "web"].includes(v["platform"]) &&
    typeof v["provider"] === "string" &&
    ["apns", "fcm", "web_push"].includes(v["provider"]) &&
    typeof v["enabled"] === "boolean" &&
    typeof v["updated_at"] === "string"
  );
}

async function safeBodyExcerpt(response: Response): Promise<string> {
  try {
    const text = await response.text();
    if (!text) return "";
    return text.length > 240 ? text.slice(0, 240) + "…" : text;
  } catch {
    return "";
  }
}
