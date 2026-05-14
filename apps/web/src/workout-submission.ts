/**
 * Workout session submission client — posts verified timer sessions to the
 * backend XP endpoint.
 *
 * Implements Sub-AC 3 of AC 30203:
 *   "Implement workout session submission client (API call) that posts
 *    verified timer sessions to the backend XP endpoint."
 *
 * The two prior sub-ACs already produced the proof:
 *   * Sub-AC 1 (`workout-timer.ts`) owns the reducer and observable wrapper.
 *     A "verified timer session" is precisely a `WorkoutTimerState` that has
 *     transitioned to `stopped` — the reducer never reopens accumulated time
 *     after stop, so a stopped state is a tamper-resistant duration.
 *   * Sub-AC 2 (`components/workout-timer-card.ts`) is the UI surface that
 *     drives the timer through start → stop. The card explicitly does not
 *     post to the API; submission lives here so the network seam stays out
 *     of the render path.
 *
 * Why this lives in `apps/web/src` (not `packages/shared`):
 *   The dashboard is the first surface that needs an XP-grant API client.
 *   The PoC backend exposes a single XP entry point —
 *   `POST /v1/pets/me/grant-xp { amount }` — so this module's job is to
 *   compute an honest XP amount from the verified timer state and forward
 *   it. When the desktop and mobile companion sub-ACs land they will share
 *   the underlying mapping (already a drop-in candidate for shared) but
 *   each surface needs its own platform-native fetch wiring. This mirrors
 *   the convention set by `pet.ts`, `workout-session.ts`, and
 *   `workout-timer.ts`.
 *
 * Privacy & verification mapping (Seed):
 *   * The Seed forbids button-only self-cert as a verification path. The
 *     submission helpers below refuse to build a payload from anything
 *     other than a stopped timer with a positive accumulated duration —
 *     so a click without a timed session can never produce an XP grant.
 *   * No camera, microphone, or wearable bytes pass through this module.
 *     Only the metadata (exercise type + ms duration + ISO completion
 *     timestamp) is considered for XP, and only the derived `amount`
 *     scalar crosses the wire.
 *
 * Domain mapping (Seed `MusclemonDomain`):
 *   * `workout_verification` (timer path)  → VerifiedTimerSession
 *   * `xp_event` (workout-derived)         → SubmitWorkoutSessionResult.xpAwarded
 *   * `pet`                                → SubmitWorkoutSessionResult.pet
 */

import { apiBaseUrl } from "./api";
import type { ExerciseType } from "./workout-session";
import type { WorkoutTimerState } from "./workout-timer";

// ---------------------------------------------------------------------------
// Wire-form types — mirror services/api/app/pet.py::PetStatus
// ---------------------------------------------------------------------------

/** Closed enum for the server-derived evolution stage. Matches
 *  `EvolutionStage` in `services/api/app/pet.py` and the desktop client's
 *  `WirePetEvolutionStage`. Duplicated narrowly here so the dashboard has a
 *  closed enum it can switch on without depending on the desktop bundle. */
export type WirePetEvolutionStage = "hatchling" | "trainee" | "champion";

/** Server-derived pet status. The `level`, `evolution_stage`, and
 *  `xp_in_current_level` / `xp_to_next_level` fields are computed
 *  server-side so every client agrees on the breakpoints even if a
 *  client's bundle is stale. Mirror of `PetStatus` in
 *  `services/api/app/pet.py`. */
export interface WirePetStatus {
  pet_id: string;
  name: string;
  species: string;
  xp: number;
  level: number;
  evolution_stage: WirePetEvolutionStage;
  xp_in_current_level: number;
  xp_to_next_level: number;
  /** ISO 8601 UTC string ending in `Z`. */
  created_at: string;
  /** ISO 8601 UTC string ending in `Z`. */
  updated_at: string;
}

const STAGE_VALUES: ReadonlyArray<WirePetEvolutionStage> = [
  "hatchling",
  "trainee",
  "champion",
];

/** Type guard for the wire form. Defensive — every required field must be
 *  the expected primitive type so a single bad field never silently
 *  produces NaN-rendered XP / level numbers downstream. */
export function isWirePetStatus(value: unknown): value is WirePetStatus {
  if (value === null || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v["pet_id"] === "string" &&
    typeof v["name"] === "string" &&
    typeof v["species"] === "string" &&
    typeof v["xp"] === "number" &&
    Number.isFinite(v["xp"] as number) &&
    typeof v["level"] === "number" &&
    Number.isFinite(v["level"] as number) &&
    typeof v["evolution_stage"] === "string" &&
    STAGE_VALUES.includes(v["evolution_stage"] as WirePetEvolutionStage) &&
    typeof v["xp_in_current_level"] === "number" &&
    Number.isFinite(v["xp_in_current_level"] as number) &&
    typeof v["xp_to_next_level"] === "number" &&
    Number.isFinite(v["xp_to_next_level"] as number) &&
    typeof v["created_at"] === "string" &&
    typeof v["updated_at"] === "string"
  );
}

// ---------------------------------------------------------------------------
// Verified timer session — input shape
// ---------------------------------------------------------------------------

/**
 * One verified timer-path workout, ready to submit. The dashboard derives
 * this from a stopped `WorkoutTimerState` via
 * `verifiedTimerSessionFromState`; tests can construct the shape directly.
 *
 * Invariants enforced by the constructor helpers below (so the network
 * call site can stay simple):
 *
 *   * `durationMs` is a finite, non-negative integer (ms).
 *   * `completedAt` is a finite epoch-ms timestamp.
 *   * `exerciseType` is one of the closed Seed enum values.
 *
 * The server caps grant amounts at 10_000 XP (see `GrantXpRequest` in
 * `services/api/app/pet.py`), so the helpers below clamp before assembling
 * the payload — a surprise 422 from the backend would produce a worse UX
 * than a quietly-rounded grant.
 */
export interface VerifiedTimerSession {
  exerciseType: ExerciseType;
  /** Wall-clock duration of the verified set, in ms. Must be > 0 — a
   *  zero-duration session would be button-only self-cert, which the Seed
   *  forbids. */
  durationMs: number;
  /** Epoch ms when the timer transitioned to `stopped`. */
  completedAt: number;
}

// ---------------------------------------------------------------------------
// Verification → XP mapping
// ---------------------------------------------------------------------------

/** Server-side cap on a single grant. Mirrors `GrantXpRequest.amount.le`
 *  in `services/api/app/pet.py`. Duplicated here so the client clamps
 *  rather than 422-ing a multi-minute session. */
export const MAX_GRANT_XP_AMOUNT = 10_000;

/** Floor on a single grant. Anything that hits this floor only registers
 *  because the user *did* run the timer; per the Seed a verified session
 *  is worth at least one XP. The server already rejects `amount < 1`. */
export const MIN_GRANT_XP_AMOUNT = 1;

/**
 * Compute the XP payload value for a verified timer session.
 *
 * The mapping is deliberately simple (1 XP per full second of timed work)
 * for the PoC — exercise-type weighting and difficulty modifiers can land
 * in a follow-up without breaking the network seam. Clamps to the
 * server-enforced range so a clock-skew jump can never produce a negative
 * or out-of-range grant.
 */
export function computeXpFromTimerSession(
  session: VerifiedTimerSession,
): number {
  const seconds = Math.floor(session.durationMs / 1000);
  if (!Number.isFinite(seconds) || seconds <= 0) return MIN_GRANT_XP_AMOUNT;
  return Math.max(
    MIN_GRANT_XP_AMOUNT,
    Math.min(MAX_GRANT_XP_AMOUNT, seconds),
  );
}

// ---------------------------------------------------------------------------
// Timer state → verified session
// ---------------------------------------------------------------------------

/**
 * Build a `VerifiedTimerSession` from a stopped timer state. Returns
 * `null` (rather than throwing) when the state is not a verifiable
 * proof-of-work — the caller almost always wants to render the empty
 * state, not log an error.
 *
 * The state is treated as verifiable iff:
 *   * `status === "stopped"` (a running / paused / idle timer has not
 *     produced a final duration yet),
 *   * `accumulatedMs > 0` (zero-duration is button-only self-cert),
 *   * an `exerciseType` is set (we need it to label the grant — and the
 *     PoC has no "uncategorised workout" path).
 */
export function verifiedTimerSessionFromState(
  state: WorkoutTimerState,
): VerifiedTimerSession | null {
  if (state.status !== "stopped") return null;
  if (!Number.isFinite(state.accumulatedMs) || state.accumulatedMs <= 0) {
    return null;
  }
  if (state.exerciseType === undefined) return null;
  // `stoppedAt` is always set when the reducer transitions to stopped —
  // fall back to "now" only if a hand-rolled state was passed in.
  const completedAt =
    state.stoppedAt !== undefined && Number.isFinite(state.stoppedAt)
      ? state.stoppedAt
      : Date.now();
  return {
    exerciseType: state.exerciseType,
    durationMs: Math.floor(state.accumulatedMs),
    completedAt,
  };
}

// ---------------------------------------------------------------------------
// API call — POST /v1/pets/me/grant-xp
// ---------------------------------------------------------------------------

export interface SubmitWorkoutSessionOptions {
  /** Optional abort signal so the caller can cancel an in-flight request
   *  on unmount. */
  signal?: AbortSignal;
  /** Override the global `fetch` — used by tests to stub the network. */
  fetchImpl?: typeof fetch;
}

export interface SubmitWorkoutSessionResult {
  /** XP forwarded to the server (after clamp). The backend echoes the new
   *  total via `pet.xp`; this scalar is what the UI animates onto the bar. */
  xpAwarded: number;
  /** The verified session that was submitted. Returned for convenience so
   *  the caller can append it to a local "recent sessions" list without
   *  re-deriving from the timer. */
  session: VerifiedTimerSession;
  /** Updated pet status as returned by the server. The server recomputes
   *  level / evolution_stage from total XP, so this is what the dashboard
   *  should bind to after a successful grant. */
  pet: WirePetStatus;
}

/**
 * Post a verified timer session to the backend XP endpoint and return the
 * updated pet status alongside the XP that was awarded.
 *
 * Throws on:
 *   * non-2xx HTTP responses (the message includes status + body excerpt
 *     so the dashboard error banner is actionable),
 *   * network-level failures (offline, DNS, CORS preflight reject) —
 *     preserves the original cause message,
 *   * malformed JSON or a response that does not match `WirePetStatus`.
 *
 * Privacy: the only field that leaves the device is `{ amount: number }`.
 * No raw camera frames, no microphone bytes, no wearable samples, no
 * timestamp / exercise metadata is uploaded — those stay client-side as
 * the Seed privacy policy requires.
 */
export async function submitVerifiedTimerSession(
  session: VerifiedTimerSession,
  options: SubmitWorkoutSessionOptions = {},
): Promise<SubmitWorkoutSessionResult> {
  const { signal, fetchImpl = fetch } = options;
  // Defensive validation — the helpers above already guard, but a hand-
  // assembled session must not slip through and 422 the backend.
  if (!Number.isFinite(session.durationMs) || session.durationMs <= 0) {
    throw new Error(
      "Refusing to submit a non-positive-duration session: " +
        "button-only self-certification is not a valid verification path.",
    );
  }

  const xpAwarded = computeXpFromTimerSession(session);
  const url = `${apiBaseUrl()}/v1/pets/me/grant-xp`;

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      // `credentials: "include"` so the auth cookie set by the GitHub /
      // Google / Apple / magic-link flow rides along — same contract the
      // dashboard's other API clients use.
      credentials: "include",
      body: JSON.stringify({ amount: xpAwarded }),
      signal,
    });
  } catch (cause) {
    throw new Error(
      `Failed to reach backend at ${url}: ${(cause as Error)?.message ?? cause}`,
    );
  }

  if (!response.ok) {
    const excerpt = await safeBodyExcerpt(response);
    throw new Error(
      `POST ${url} failed: HTTP ${response.status}${excerpt ? ` — ${excerpt}` : ""}`,
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch (cause) {
    throw new Error(
      `POST ${url} returned malformed JSON: ${(cause as Error)?.message ?? cause}`,
    );
  }

  if (!isWirePetStatus(payload)) {
    throw new Error(`POST ${url} returned a malformed pet status`);
  }

  return { xpAwarded, session, pet: payload };
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

async function safeBodyExcerpt(response: Response): Promise<string> {
  try {
    const text = await response.text();
    if (!text) return "";
    return text.length > 240 ? text.slice(0, 240) + "…" : text;
  } catch {
    return "";
  }
}
