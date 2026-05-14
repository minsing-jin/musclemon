/**
 * Backend API client for the Friends page.
 *
 * Mirrors the structure of `./api.ts` but for friend / user-discovery
 * endpoints. Each call:
 *   * resolves the API base from `import.meta.env.VITE_API_BASE_URL`
 *     (same convention as `apiBaseUrl()` in `./api.ts`),
 *   * sends `credentials: "include"` so the auth cookie set by the
 *     OAuth / magic-link flow rides along,
 *   * filters malformed rows (drops them) rather than failing the whole
 *     render, so a single bad record can't blank the list,
 *   * never uploads any client-side workout media — the friends surface
 *     only handles user metadata and battle initiation.
 *
 * Endpoints the components target. They are placeholders for the
 * upcoming FastAPI surface (matching the friends/matching endpoints
 * called out in the Seed) and are wired through fetcher overrides in
 * the components so the UI renders against stubbed data until the
 * backend lands.
 *
 *   GET    /v1/friends                       → { friends: Friend[] }
 *   GET    /v1/users/search?q=...            → { results: UserSearchResult[] }
 *   POST   /v1/friends                       → 201 { friendship: Friend }
 *     body: { userId: string }
 *   POST   /v1/friends/:id/accept            → 200 { friendship: Friend }
 *   POST   /v1/friends/:id/decline           → 204 (no body)
 *   POST   /v1/matches                       → 201 { matchId: string }
 *     body: { friendshipId: string }
 *   GET    /v1/matches?status=pending        → { matches: PendingBattle[] }
 *
 * Sub-AC 3 expands the surface beyond list/search/send/initiate:
 *   * accept / decline endpoints close the loop on incoming invites so
 *     the friend-store can transition `pending_incoming` → `active` (or
 *     drop the row entirely) without a full re-fetch.
 *   * the pending-matches endpoint feeds the store's pending-battle map,
 *     which is what `friend-store.ts` consumes to render the "Pending
 *     battle" badge on a friend row before the deterministic server
 *     simulation publishes its result.
 */

import { apiBaseUrl } from "./api";
import {
  isFriend,
  isUserSearchResult,
  normalizeSearchQuery,
  type Friend,
  type UserSearchResult,
} from "./friend";

// ---------------------------------------------------------------------------
// Shared request helpers
// ---------------------------------------------------------------------------

interface RequestContext {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

/** Read a short body excerpt (≤240 chars) so error messages are useful
 *  without dumping a multi-KB HTML 500 page into the UI. */
async function safeBodyExcerpt(response: Response): Promise<string> {
  try {
    const text = await response.text();
    if (!text) return "";
    return text.length > 240 ? text.slice(0, 240) + "…" : text;
  } catch {
    return "";
  }
}

async function readJson(response: Response, url: string): Promise<unknown> {
  try {
    return await response.json();
  } catch (cause) {
    throw new Error(
      `${url} returned malformed JSON: ${(cause as Error)?.message ?? cause}`,
    );
  }
}

// ---------------------------------------------------------------------------
// GET /v1/friends — list current friendships (active + pending)
// ---------------------------------------------------------------------------

export interface FetchFriendsOptions extends RequestContext {
  /** Optional cap on the number of rows to render. The backend caps
   *  server-side too; this is purely a UI hint. */
  limit?: number;
}

/**
 * Fetch the user's friendships, including pending invites in either
 * direction. Newest first.
 */
export async function fetchFriends(
  options: FetchFriendsOptions = {},
): Promise<Friend[]> {
  const { signal, fetchImpl = fetch, limit } = options;
  const params = new URLSearchParams();
  if (limit !== undefined && Number.isInteger(limit) && limit > 0) {
    params.set("limit", String(limit));
  }
  const qs = params.toString();
  const url = `${apiBaseUrl()}/v1/friends${qs ? `?${qs}` : ""}`;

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

  if (!response.ok) {
    const excerpt = await safeBodyExcerpt(response);
    throw new Error(
      `GET ${url} failed: HTTP ${response.status}${excerpt ? ` — ${excerpt}` : ""}`,
    );
  }

  const payload = await readJson(response, `GET ${url}`);

  if (
    payload === null ||
    typeof payload !== "object" ||
    !Array.isArray((payload as { friends?: unknown }).friends)
  ) {
    throw new Error(
      `GET ${url}: expected { friends: [...] }, got ${typeof payload}`,
    );
  }

  // Drop malformed rows defensively (see file header).
  return (payload as { friends: unknown[] }).friends.filter(isFriend);
}

// ---------------------------------------------------------------------------
// GET /v1/users/search?q=… — discover new users to befriend
// ---------------------------------------------------------------------------

export interface SearchUsersOptions extends RequestContext {
  /** Free-text query (handle / display name / email). Will be
   *  normalized via `normalizeSearchQuery` before the request fires. */
  query: string;
  /** Optional row cap. Backend also caps server-side. */
  limit?: number;
}

export async function searchUsers(
  options: SearchUsersOptions,
): Promise<UserSearchResult[]> {
  const { query, signal, fetchImpl = fetch, limit } = options;
  const q = normalizeSearchQuery(query);
  if (q.length === 0) {
    // Empty query is a no-op — the component should treat "no query" as
    // "no results" rather than asking the backend for everything.
    return [];
  }

  const params = new URLSearchParams({ q });
  if (limit !== undefined && Number.isInteger(limit) && limit > 0) {
    params.set("limit", String(limit));
  }
  const url = `${apiBaseUrl()}/v1/users/search?${params.toString()}`;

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

  if (!response.ok) {
    const excerpt = await safeBodyExcerpt(response);
    throw new Error(
      `GET ${url} failed: HTTP ${response.status}${excerpt ? ` — ${excerpt}` : ""}`,
    );
  }

  const payload = await readJson(response, `GET ${url}`);

  if (
    payload === null ||
    typeof payload !== "object" ||
    !Array.isArray((payload as { results?: unknown }).results)
  ) {
    throw new Error(
      `GET ${url}: expected { results: [...] }, got ${typeof payload}`,
    );
  }

  return (payload as { results: unknown[] }).results.filter(isUserSearchResult);
}

// ---------------------------------------------------------------------------
// POST /v1/friends — send a friend request
// ---------------------------------------------------------------------------

export interface SendFriendRequestOptions extends RequestContext {
  /** User id of the search result row the user clicked "Add". */
  userId: string;
}

/**
 * Send a friend request. Returns the resulting `Friend` row in
 * `pending_outgoing` state so the UI can optimistically slot it into
 * the pending section.
 */
export async function sendFriendRequest(
  options: SendFriendRequestOptions,
): Promise<Friend> {
  const { userId, signal, fetchImpl = fetch } = options;
  const url = `${apiBaseUrl()}/v1/friends`;

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      credentials: "include",
      body: JSON.stringify({ userId }),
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

  const payload = await readJson(response, `POST ${url}`);

  if (payload === null || typeof payload !== "object") {
    throw new Error(
      `POST ${url}: expected { friendship: ... }, got ${typeof payload}`,
    );
  }
  const friendship = (payload as { friendship?: unknown }).friendship;
  if (!isFriend(friendship)) {
    throw new Error(`POST ${url}: response.friendship is malformed`);
  }
  return friendship;
}

// ---------------------------------------------------------------------------
// POST /v1/matches — initiate a battle against an active friend
// ---------------------------------------------------------------------------

/**
 * Auto-battle pacing.
 *   - "quick": single decisive round, fastest result.
 *   - "standard": best-of-three rounds (default).
 *   - "endurance": best-of-five, rewards higher HP / SPD pets.
 *
 * The server is the source of truth for the deterministic simulation;
 * this string is forwarded verbatim and validated server-side.
 */
export const BATTLE_MODES = ["quick", "standard", "endurance"] as const;
export type BattleMode = (typeof BATTLE_MODES)[number];

/**
 * Optional XP wager.
 *   - "none": friendly battle, no XP changes hands.
 *   - "small": ~10% of the lower pet's level XP.
 *   - "large": ~25% of the lower pet's level XP.
 *
 * Exact amounts are computed server-side at simulation time so the
 * client doesn't need pet detail at invitation time.
 */
export const BATTLE_STAKES = ["none", "small", "large"] as const;
export type BattleStake = (typeof BATTLE_STAKES)[number];

/** Cap on the optional invite message. Server enforces too — this is
 *  here so the textarea can show a counter. */
export const BATTLE_MESSAGE_MAX_LENGTH = 200;

export interface InitiateBattleOptions extends RequestContext {
  /** Friendship id (NOT the friend's user id) that the battle is
   *  scoped to. Server resolves both pets from the friendship row. */
  friendshipId: string;
  /** Auto-battle pacing. Defaults to `"standard"` server-side when
   *  omitted. */
  mode?: BattleMode;
  /** Optional XP wager. Defaults to `"none"` server-side when omitted. */
  stake?: BattleStake;
  /** Optional short note to include with the invitation. Truncated /
   *  rejected server-side beyond `BATTLE_MESSAGE_MAX_LENGTH`. */
  message?: string;
}

export interface InitiatedBattle {
  /** Server-assigned match id. The Friends UI just needs this so it can
   *  link to the eventual /matches/:id detail view; the server does the
   *  deterministic simulation asynchronously. */
  matchId: string;
}

export async function initiateBattle(
  options: InitiateBattleOptions,
): Promise<InitiatedBattle> {
  const { friendshipId, signal, fetchImpl = fetch, mode, stake, message } =
    options;
  const url = `${apiBaseUrl()}/v1/matches`;

  // Build the request body defensively. We only include fields the user
  // actually configured so the server's defaults stay authoritative.
  const body: Record<string, string> = { friendshipId };
  if (mode !== undefined) body.mode = mode;
  if (stake !== undefined) body.stake = stake;
  if (message !== undefined) {
    const trimmed = message.trim();
    if (trimmed.length > 0) {
      // Defensive cap — UI also enforces this; the server is the final
      // gatekeeper.
      body.message = trimmed.slice(0, BATTLE_MESSAGE_MAX_LENGTH);
    }
  }

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      credentials: "include",
      body: JSON.stringify(body),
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

  const payload = await readJson(response, `POST ${url}`);

  if (
    payload === null ||
    typeof payload !== "object" ||
    typeof (payload as { matchId?: unknown }).matchId !== "string" ||
    (payload as { matchId: string }).matchId.length === 0
  ) {
    throw new Error(`POST ${url}: expected { matchId: "..." }`);
  }
  return { matchId: (payload as { matchId: string }).matchId };
}

// ---------------------------------------------------------------------------
// POST /v1/friends/:id/accept — accept an incoming invite
// ---------------------------------------------------------------------------

export interface AcceptFriendRequestOptions extends RequestContext {
  /** Friendship id (the one carried on a `pending_incoming` row). */
  friendshipId: string;
}

/**
 * Accept an incoming friend invitation. Returns the updated `Friend`
 * row in `active` state so the store can swap the row in place without
 * a full list refetch.
 */
export async function acceptFriendRequest(
  options: AcceptFriendRequestOptions,
): Promise<Friend> {
  const { friendshipId, signal, fetchImpl = fetch } = options;
  if (typeof friendshipId !== "string" || friendshipId.length === 0) {
    throw new Error("acceptFriendRequest: friendshipId is required");
  }
  const url = `${apiBaseUrl()}/v1/friends/${encodeURIComponent(friendshipId)}/accept`;

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: { Accept: "application/json" },
      credentials: "include",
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

  const payload = await readJson(response, `POST ${url}`);
  if (payload === null || typeof payload !== "object") {
    throw new Error(
      `POST ${url}: expected { friendship: ... }, got ${typeof payload}`,
    );
  }
  const friendship = (payload as { friendship?: unknown }).friendship;
  if (!isFriend(friendship)) {
    throw new Error(`POST ${url}: response.friendship is malformed`);
  }
  return friendship;
}

// ---------------------------------------------------------------------------
// POST /v1/friends/:id/decline — decline an incoming invite
// ---------------------------------------------------------------------------

export interface DeclineFriendRequestOptions extends RequestContext {
  /** Friendship id to decline. Server deletes the row. */
  friendshipId: string;
}

/**
 * Decline an incoming friend invitation. Returns nothing on success —
 * the store removes the row locally; the server is the source of truth
 * but a successful 2xx is enough for optimistic removal.
 */
export async function declineFriendRequest(
  options: DeclineFriendRequestOptions,
): Promise<void> {
  const { friendshipId, signal, fetchImpl = fetch } = options;
  if (typeof friendshipId !== "string" || friendshipId.length === 0) {
    throw new Error("declineFriendRequest: friendshipId is required");
  }
  const url = `${apiBaseUrl()}/v1/friends/${encodeURIComponent(friendshipId)}/decline`;

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: { Accept: "application/json" },
      credentials: "include",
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
  // No body on 204; if the server returns 200 with a payload we ignore
  // it — the store treats decline as terminal.
}

// ---------------------------------------------------------------------------
// GET /v1/matches?status=pending — list pending battle invitations
// ---------------------------------------------------------------------------

/**
 * Lifecycle states for a battle invitation, as tracked client-side by
 * the friend-store. Server may report a richer set; the store collapses
 * everything that hasn't resolved into `pending`.
 *
 *   - "pending":  invitation accepted by the queue, simulation not yet
 *                 run (or running). The "Battle" button is muted.
 *   - "resolved": deterministic simulation completed; result exists on
 *                 a /matches/:id detail view (out of scope for this
 *                 sub-AC).
 *   - "expired":  recipient never accepted before the TTL — server may
 *                 surface this so the UI can offer a "send again"
 *                 affordance.
 *   - "cancelled": sender or recipient cancelled before resolution.
 */
export const BATTLE_INVITATION_STATUSES = [
  "pending",
  "resolved",
  "expired",
  "cancelled",
] as const;
export type BattleInvitationStatus =
  (typeof BATTLE_INVITATION_STATUSES)[number];

export interface PendingBattle {
  /** Server-assigned match id. */
  matchId: string;
  /** Friendship id this battle is scoped to — used as the store key so
   *  per-friend pending state is O(1) to look up from a friend row. */
  friendshipId: string;
  /** Lifecycle. The store keeps `pending` rows; terminal rows surface
   *  via `onBattleResolved` callbacks then get evicted. */
  status: BattleInvitationStatus;
  /** Pacing the inviter chose. Forwarded verbatim from the POST body. */
  mode: BattleMode;
  /** XP wager. */
  stake: BattleStake;
  /** ISO-8601 timestamp the invitation was sent — used by the UI to
   *  render "queued 12s ago" hints. Optional because the server may
   *  omit it for synthetic rows. */
  sentAt?: string;
}

function isBattleMode(raw: unknown): raw is BattleMode {
  return (
    typeof raw === "string" && (BATTLE_MODES as readonly string[]).includes(raw)
  );
}

function isBattleStake(raw: unknown): raw is BattleStake {
  return (
    typeof raw === "string" && (BATTLE_STAKES as readonly string[]).includes(raw)
  );
}

function isBattleInvitationStatus(raw: unknown): raw is BattleInvitationStatus {
  return (
    typeof raw === "string" &&
    (BATTLE_INVITATION_STATUSES as readonly string[]).includes(raw)
  );
}

export function isPendingBattle(raw: unknown): raw is PendingBattle {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return false;
  }
  const r = raw as Record<string, unknown>;
  if (typeof r.matchId !== "string" || r.matchId.length === 0) return false;
  if (typeof r.friendshipId !== "string" || r.friendshipId.length === 0) {
    return false;
  }
  if (!isBattleInvitationStatus(r.status)) return false;
  if (!isBattleMode(r.mode)) return false;
  if (!isBattleStake(r.stake)) return false;
  if (r.sentAt !== undefined && typeof r.sentAt !== "string") return false;
  return true;
}

export interface FetchPendingBattlesOptions extends RequestContext {
  /** Optional explicit cap. Server caps too. */
  limit?: number;
}

/**
 * Fetch this user's outstanding (non-resolved) battle invitations —
 * both directions. Used by the store to seed the per-friend
 * pending-battle map on initial load and on background refresh.
 */
export async function fetchPendingBattles(
  options: FetchPendingBattlesOptions = {},
): Promise<PendingBattle[]> {
  const { signal, fetchImpl = fetch, limit } = options;
  const params = new URLSearchParams({ status: "pending" });
  if (limit !== undefined && Number.isInteger(limit) && limit > 0) {
    params.set("limit", String(limit));
  }
  const url = `${apiBaseUrl()}/v1/matches?${params.toString()}`;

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

  if (!response.ok) {
    const excerpt = await safeBodyExcerpt(response);
    throw new Error(
      `GET ${url} failed: HTTP ${response.status}${excerpt ? ` — ${excerpt}` : ""}`,
    );
  }

  const payload = await readJson(response, `GET ${url}`);
  if (
    payload === null ||
    typeof payload !== "object" ||
    !Array.isArray((payload as { matches?: unknown }).matches)
  ) {
    throw new Error(
      `GET ${url}: expected { matches: [...] }, got ${typeof payload}`,
    );
  }
  return (payload as { matches: unknown[] }).matches.filter(isPendingBattle);
}
