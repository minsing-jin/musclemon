/**
 * Backend API client for the dashboard.
 *
 * Why this is its own module:
 *   The dashboard's `session-history-list` component is intentionally
 *   ignorant of how data arrives — it accepts a `fetcher` callback so it
 *   can be rendered in isolation (and, later, tested with a stub). This
 *   module is the production fetcher: it knows the route path, the base
 *   URL, and how to filter malformed records out of the response.
 *
 * Base URL:
 *   `import.meta.env.VITE_API_BASE_URL` — Vite is configured with
 *   `envPrefix: ['VITE_']` so this is the only env var the client
 *   reads. When unset (default in dev), the client posts to the same
 *   origin as the static bundle, which is what the FastAPI dev server
 *   expects when proxied through Vite.
 *
 * Privacy:
 *   This client never uploads workout media. The verification method is
 *   reported as a string (`"camera_pose"` etc.) but the raw frames stay
 *   on-device per the Seed privacy policy.
 */

import {
  isVerifiedWorkoutSession,
  type VerifiedWorkoutSession,
} from "./workout-session";

/** Resolve the API base URL from the Vite env, falling back to same origin. */
export function apiBaseUrl(): string {
  // `import.meta.env` is replaced at build time by Vite. We read it
  // defensively so unit-style invocations (without Vite) don't blow up.
  const env = (import.meta as ImportMeta & {
    env?: Record<string, string | undefined>;
  }).env;
  const raw = env?.VITE_API_BASE_URL ?? "";
  // Strip trailing slash so we can `${base}${path}` without a double `//`.
  return raw.endsWith("/") ? raw.slice(0, -1) : raw;
}

export interface FetchVerifiedWorkoutSessionsOptions {
  /** Maximum number of rows to request. The backend caps this server-side
   *  too; the dashboard sub-AC only renders the most-recent slice. */
  limit?: number;
  /** Optional abort signal so the caller can cancel an in-flight request
   *  on unmount. */
  signal?: AbortSignal;
  /** Override the global `fetch` — used by tests to stub the network. */
  fetchImpl?: typeof fetch;
}

export interface LatestBattle {
  battle_id: string;
  opponent_user_id: string;
  winner_user_id: string;
  user_score: number;
  opponent_score: number;
  notification_channels: string[];
  created_at: string;
}

export interface FetchLatestBattleOptions {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

export function isLatestBattle(value: unknown): value is LatestBattle {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const v = value as Record<string, unknown>;
  return (
    typeof v["battle_id"] === "string" &&
    typeof v["opponent_user_id"] === "string" &&
    typeof v["winner_user_id"] === "string" &&
    typeof v["user_score"] === "number" &&
    typeof v["opponent_score"] === "number" &&
    Array.isArray(v["notification_channels"]) &&
    typeof v["created_at"] === "string"
  );
}

/**
 * Fetch the user's verified workout sessions, newest first.
 *
 * Throws on:
 *   * non-2xx HTTP responses (the message includes status + body excerpt
 *     so the error banner is actionable),
 *   * malformed JSON,
 *   * a top-level shape that isn't `{ sessions: [...] }`.
 *
 * Individual rows that fail the validator are *dropped* rather than
 * throwing — a single corrupt row should not blank the whole list.
 */
export async function fetchVerifiedWorkoutSessions(
  options: FetchVerifiedWorkoutSessionsOptions = {},
): Promise<VerifiedWorkoutSession[]> {
  const { limit, signal, fetchImpl = fetch } = options;
  const params = new URLSearchParams();
  if (limit !== undefined && Number.isInteger(limit) && limit > 0) {
    params.set("limit", String(limit));
  }
  const qs = params.toString();
  const url = `${apiBaseUrl()}/v1/workout-sessions${qs ? `?${qs}` : ""}`;

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      // `credentials: "include"` so the auth cookie set by the GitHub /
      // Google / Apple / magic-link flow rides along. The backend pins
      // CORS to the PWA origin.
      credentials: "include",
      signal,
    });
  } catch (cause) {
    // Network-level failure (offline, DNS, CORS preflight reject). Let
    // the caller render an error banner; preserve the original message.
    throw new Error(
      `Failed to reach backend at ${url}: ${(cause as Error)?.message ?? cause}`,
    );
  }

  if (!response.ok) {
    // Read at most a short body excerpt so the error message is useful
    // without dumping a multi-KB HTML 500 page into the UI.
    const excerpt = await safeBodyExcerpt(response);
    throw new Error(
      `GET ${url} failed: HTTP ${response.status}${excerpt ? ` — ${excerpt}` : ""}`,
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch (cause) {
    throw new Error(
      `GET ${url} returned malformed JSON: ${(cause as Error)?.message ?? cause}`,
    );
  }

  if (
    payload === null ||
    typeof payload !== "object" ||
    !Array.isArray((payload as { sessions?: unknown }).sessions)
  ) {
    throw new Error(
      `GET ${url}: expected { sessions: [...] }, got ${typeof payload}`,
    );
  }

  const rows = (payload as { sessions: unknown[] }).sessions;
  // Drop malformed rows rather than failing the whole render. The
  // backend is expected to return well-formed rows; defensive filtering
  // covers schema-skew during in-flight upgrades.
  return rows.filter(isVerifiedWorkoutSession);
}

export async function fetchLatestBattle(
  options: FetchLatestBattleOptions = {},
): Promise<LatestBattle | null> {
  const { signal, fetchImpl = fetch } = options;
  const url = `${apiBaseUrl()}/v1/battles/latest`;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      credentials: "include",
      signal,
    });
  } catch (cause) {
    throw new Error(
      `Failed to reach backend at ${url}: ${(cause as Error)?.message ?? cause}`,
    );
  }
  if (response.status === 404) return null;
  if (!response.ok) {
    const excerpt = await safeBodyExcerpt(response);
    throw new Error(
      `GET ${url} failed: HTTP ${response.status}${excerpt ? ` — ${excerpt}` : ""}`,
    );
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (cause) {
    throw new Error(
      `GET ${url} returned malformed JSON: ${(cause as Error)?.message ?? cause}`,
    );
  }
  if (!isLatestBattle(payload)) {
    throw new Error(`GET ${url} returned a malformed battle result`);
  }
  return payload;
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
