/**
 * Friend & battle-invitation state management for the web app.
 *
 * Why a store (and why now):
 *   The friends page's components have so far been wired through
 *   per-component fetcher overrides. That's fine for a single render of
 *   a single list, but it falls over once we need cross-component
 *   coordination — specifically:
 *     * the friend-list row needs to mute its "Battle" button while a
 *       battle invitation against that friend is still pending,
 *     * the battle-invite-modal needs to know whether the user already
 *       has a pending battle against the chosen friend so it can warn
 *       (or replace) the in-flight one,
 *     * accepting an incoming invite needs to flip the row from
 *       `pending_incoming` → `active` everywhere it's rendered,
 *     * the page wants a single source of truth so optimistic updates
 *       (request sent / accepted / declined) reflect immediately.
 *
 *   Sub-AC 3 names this layer explicitly: "API client and state
 *   management for friend matching and battle initiation endpoints,
 *   including pending invitation status tracking."
 *
 * Shape:
 *   Tiny observable store, modeled after `packages/shared/src/pet-store.ts`:
 *     * Pure reducer over a `FriendsState`.
 *     * `subscribe` / `dispatch` / `getState` / `getView`.
 *     * No middleware, no persistence, no derived caching beyond the
 *       view selector.
 *
 * Connect helpers:
 *   `bindFriendStore(store, deps)` returns a small bag of thunks that
 *   wrap each API call so the page can hand a single object to the
 *   list / search / modal components and the store stays in sync. The
 *   raw reducer + actions are exported for tests and for future
 *   consumers (mobile, desktop) that may want to dispatch directly.
 *
 * Privacy:
 *   The store touches only friend metadata, friendship lifecycle, and
 *   battle-invitation status. It never touches the camera, never reads
 *   localStorage, never persists anything. Battle invitations carry no
 *   workout media — just `{ matchId, friendshipId, status, mode, stake }`.
 */

import {
  acceptFriendRequest as apiAcceptFriendRequest,
  declineFriendRequest as apiDeclineFriendRequest,
  fetchFriends as apiFetchFriends,
  fetchPendingBattles as apiFetchPendingBattles,
  initiateBattle as apiInitiateBattle,
  sendFriendRequest as apiSendFriendRequest,
  type BattleInvitationStatus,
  type BattleMode,
  type BattleStake,
  type InitiateBattleOptions,
  type InitiatedBattle,
  type PendingBattle,
} from "./friend-api";
import type { Friend, FriendRelationshipStatus } from "./friend";

// ---------------------------------------------------------------------------
// State shape
// ---------------------------------------------------------------------------

/** Lifecycle of the initial bulk load. The page renders a placeholder
 *  while `loadStatus === "loading"` (or "idle" before init kicks off). */
export type FriendsLoadStatus = "idle" | "loading" | "ready" | "error";

/** Per-friendship pending-battle marker. Held in a record keyed by
 *  `friendshipId` so the friend-list row can do an O(1) lookup. We
 *  store the matchId so the resolver action can reconcile against the
 *  exact in-flight invitation rather than blowing away a newer one. */
export interface PendingBattleMarker {
  matchId: string;
  status: BattleInvitationStatus;
  mode: BattleMode;
  stake: BattleStake;
  /** Wall-clock millis when the invite was created locally — lets the
   *  UI render "queued 12 s ago" without a server round-trip. */
  createdAt: number;
}

export interface FriendsState {
  loadStatus: FriendsLoadStatus;
  /** Top-level error from the last load. Cleared on the next load. */
  error?: string;
  /** Active + pending friend rows, indexed by `Friend.id` for O(1)
   *  upserts. Order is preserved separately by `order` so re-renders
   *  don't shuffle when one row is updated. */
  friendsById: Record<string, Friend>;
  /** Insertion / load order of friend ids — newest first to match the
   *  server contract. The list component re-buckets by relationship. */
  order: string[];
  /** Pending battle invitations keyed by `friendshipId`. Capped at
   *  one-per-friend on purpose: the modal warns when the user tries to
   *  open a second invite against the same friend. */
  pendingBattlesByFriendship: Record<string, PendingBattleMarker>;
}

export const INITIAL_FRIENDS_STATE: FriendsState = {
  loadStatus: "idle",
  friendsById: {},
  order: [],
  pendingBattlesByFriendship: {},
};

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

/**
 * Action union for the reducer. Names are verb-led ("load_started",
 * "battle_invitation_sent") so dispatch sites read like a journal of
 * what happened, not a description of what should happen — the reducer
 * stays pure and the thunks in `bindFriendStore` stay simple.
 */
export type FriendsAction =
  | { type: "load_started" }
  | { type: "load_succeeded"; friends: Friend[]; pendingBattles: PendingBattle[] }
  | { type: "load_failed"; error: string }
  | { type: "friend_request_sent"; friendship: Friend }
  | {
      type: "friend_request_accepted";
      friendshipId: string;
      friendship: Friend;
    }
  | { type: "friend_request_declined"; friendshipId: string }
  | {
      type: "battle_invitation_sent";
      friendshipId: string;
      matchId: string;
      mode: BattleMode;
      stake: BattleStake;
      now: number;
    }
  | {
      type: "battle_invitation_resolved";
      friendshipId: string;
      matchId: string;
      status: BattleInvitationStatus;
    };

// ---------------------------------------------------------------------------
// Reducer
// ---------------------------------------------------------------------------

/**
 * Pure reducer. Defensive against duplicate ids and out-of-order events
 * (e.g. a `battle_invitation_resolved` for a matchId we never tracked).
 * Always returns a new state object when something changed; returns the
 * input reference verbatim when an event is a no-op so listeners can
 * skip emit on identity equality if they want.
 */
export function reduceFriends(
  state: FriendsState = INITIAL_FRIENDS_STATE,
  action: FriendsAction,
): FriendsState {
  switch (action.type) {
    case "load_started":
      // Keep existing rows visible while a refresh runs — only the
      // status flips. This avoids a "flash of empty list" on retry.
      return state.loadStatus === "loading"
        ? state
        : { ...state, loadStatus: "loading", error: undefined };

    case "load_succeeded": {
      const friendsById: Record<string, Friend> = {};
      const order: string[] = [];
      for (const f of action.friends) {
        if (friendsById[f.id]) continue; // drop duplicate ids server-side
        friendsById[f.id] = f;
        order.push(f.id);
      }
      const pendingBattlesByFriendship: Record<string, PendingBattleMarker> = {};
      // Carry over the local createdAt for any matchId we already had
      // so "queued N s ago" hints don't reset on every refresh.
      const carryByMatchId = new Map<string, PendingBattleMarker>();
      for (const marker of Object.values(state.pendingBattlesByFriendship)) {
        carryByMatchId.set(marker.matchId, marker);
      }
      for (const pb of action.pendingBattles) {
        if (pb.status !== "pending") continue;
        // Only one pending battle per friend, server's choice wins.
        const carry = carryByMatchId.get(pb.matchId);
        pendingBattlesByFriendship[pb.friendshipId] = {
          matchId: pb.matchId,
          status: pb.status,
          mode: pb.mode,
          stake: pb.stake,
          createdAt: carry?.createdAt ?? Date.now(),
        };
      }
      return {
        loadStatus: "ready",
        error: undefined,
        friendsById,
        order,
        pendingBattlesByFriendship,
      };
    }

    case "load_failed":
      return { ...state, loadStatus: "error", error: action.error };

    case "friend_request_sent": {
      const f = action.friendship;
      if (state.friendsById[f.id]) {
        // Already exists (idempotent re-send). Replace in place,
        // preserving ordering.
        return {
          ...state,
          friendsById: { ...state.friendsById, [f.id]: f },
        };
      }
      // Newest first — match the GET /v1/friends ordering contract.
      return {
        ...state,
        friendsById: { ...state.friendsById, [f.id]: f },
        order: [f.id, ...state.order],
      };
    }

    case "friend_request_accepted": {
      const existing = state.friendsById[action.friendshipId];
      if (!existing) {
        // Server returned a row for an unknown friendship — slot it in.
        return {
          ...state,
          friendsById: {
            ...state.friendsById,
            [action.friendship.id]: action.friendship,
          },
          order: state.order.includes(action.friendship.id)
            ? state.order
            : [action.friendship.id, ...state.order],
        };
      }
      return {
        ...state,
        friendsById: {
          ...state.friendsById,
          [action.friendshipId]: action.friendship,
        },
      };
    }

    case "friend_request_declined": {
      if (!state.friendsById[action.friendshipId]) return state;
      const { [action.friendshipId]: _removed, ...rest } = state.friendsById;
      void _removed;
      const order = state.order.filter((id) => id !== action.friendshipId);
      // If somehow there was a pending battle against this friendship
      // (shouldn't happen for a `pending_incoming` decline, but be
      // defensive), drop it too.
      const pending = { ...state.pendingBattlesByFriendship };
      delete pending[action.friendshipId];
      return {
        ...state,
        friendsById: rest,
        order,
        pendingBattlesByFriendship: pending,
      };
    }

    case "battle_invitation_sent": {
      // Only track it if the friend is known and active — we don't
      // want to leak markers for friends the user no longer has.
      const friend = state.friendsById[action.friendshipId];
      if (!friend || friend.relationship !== "active") return state;
      return {
        ...state,
        pendingBattlesByFriendship: {
          ...state.pendingBattlesByFriendship,
          [action.friendshipId]: {
            matchId: action.matchId,
            status: "pending",
            mode: action.mode,
            stake: action.stake,
            createdAt: action.now,
          },
        },
      };
    }

    case "battle_invitation_resolved": {
      const marker = state.pendingBattlesByFriendship[action.friendshipId];
      // Ignore stale resolutions — if the user has already started a
      // newer battle against this friend, the old matchId is dead to us.
      if (!marker || marker.matchId !== action.matchId) return state;
      if (action.status === "pending") {
        // Someone fed us a "still pending" update — keep the marker as is
        // but refresh the status field in case the server is clarifying.
        if (marker.status === action.status) return state;
        return {
          ...state,
          pendingBattlesByFriendship: {
            ...state.pendingBattlesByFriendship,
            [action.friendshipId]: { ...marker, status: action.status },
          },
        };
      }
      // Terminal — drop the marker so the friend row goes back to
      // offering a fresh "Battle" button.
      const next = { ...state.pendingBattlesByFriendship };
      delete next[action.friendshipId];
      return { ...state, pendingBattlesByFriendship: next };
    }

    default:
      // Exhaustiveness: every action type above returns. If a future
      // action is added without a case, TS surfaces it here.
      return state;
  }
}

// ---------------------------------------------------------------------------
// Selectors / view
// ---------------------------------------------------------------------------

/**
 * Convenience snapshot the UI can render off of. Keeps the components
 * unaware of the underlying record-shape so we can re-arrange storage
 * without churning callers.
 */
export interface FriendsView {
  loadStatus: FriendsLoadStatus;
  error?: string;
  /** All friends in load order. Components bucket by relationship. */
  friends: Friend[];
  /** True iff the user has any active friend with a companion — drives
   *  the "Start a battle" page-level button. */
  hasBattleableFriend: boolean;
  /** Look up the pending battle marker for a friendship. Returns
   *  `undefined` when there's no pending invitation. */
  getPendingBattle(friendshipId: string): PendingBattleMarker | undefined;
}

export function viewFriends(state: FriendsState): FriendsView {
  const friends = state.order
    .map((id) => state.friendsById[id])
    .filter((f): f is Friend => f !== undefined);
  const hasBattleableFriend = friends.some(
    (f) => f.relationship === "active" && !!f.companion,
  );
  return {
    loadStatus: state.loadStatus,
    error: state.error,
    friends,
    hasBattleableFriend,
    getPendingBattle: (id) => state.pendingBattlesByFriendship[id],
  };
}

/**
 * Bucket friends by relationship status — handy for the page header
 * counts and for the friend-list component's section split.
 */
export function selectByRelationship(
  state: FriendsState,
): Record<FriendRelationshipStatus, Friend[]> {
  const buckets: Record<FriendRelationshipStatus, Friend[]> = {
    active: [],
    pending_outgoing: [],
    pending_incoming: [],
  };
  for (const id of state.order) {
    const f = state.friendsById[id];
    if (f) buckets[f.relationship].push(f);
  }
  return buckets;
}

// ---------------------------------------------------------------------------
// Observable store
// ---------------------------------------------------------------------------

export type FriendsListener = (view: FriendsView) => void;

export interface FriendsStore {
  subscribe(listener: FriendsListener): () => void;
  dispatch(action: FriendsAction): void;
  getState(): FriendsState;
  getView(): FriendsView;
}

export function createFriendsStore(initial: FriendsState = INITIAL_FRIENDS_STATE): FriendsStore {
  let state: FriendsState = initial;
  const listeners = new Set<FriendsListener>();

  function emit(): void {
    const view = viewFriends(state);
    for (const l of listeners) l(view);
  }

  return {
    subscribe(listener: FriendsListener): () => void {
      listeners.add(listener);
      // Replay current view so the subscriber doesn't need a separate
      // priming call.
      listener(viewFriends(state));
      return () => {
        listeners.delete(listener);
      };
    },
    dispatch(action: FriendsAction): void {
      const next = reduceFriends(state, action);
      if (next === state) return;
      state = next;
      emit();
    },
    getState(): FriendsState {
      return state;
    },
    getView(): FriendsView {
      return viewFriends(state);
    },
  };
}

// ---------------------------------------------------------------------------
// Connect helpers — async thunks that wrap the API client and dispatch
// ---------------------------------------------------------------------------

/**
 * Dependency bag for `bindFriendStore`. Each entry defaults to the real
 * API client; tests override with stubs. Centralizing them here keeps
 * the bound thunks lean and the `apiBaseUrl` resolution out of the
 * reducer.
 */
export interface FriendsStoreApiDeps {
  fetchFriends?: typeof apiFetchFriends;
  fetchPendingBattles?: typeof apiFetchPendingBattles;
  sendFriendRequest?: typeof apiSendFriendRequest;
  acceptFriendRequest?: typeof apiAcceptFriendRequest;
  declineFriendRequest?: typeof apiDeclineFriendRequest;
  initiateBattle?: typeof apiInitiateBattle;
  /** Override `Date.now` for deterministic tests. */
  now?: () => number;
}

/**
 * Side-effecting bindings the page wires into components. Each method
 * dispatches the appropriate optimistic / settled action and rethrows
 * the underlying error so the component can render its own status.
 */
export interface FriendsStoreThunks {
  /** Initial bulk load — fetches both `/v1/friends` and the pending
   *  battle list in parallel. Errors flip the store to `error`. */
  loadAll(): Promise<void>;
  /** Wraps `sendFriendRequest`. Dispatches optimistically on success;
   *  the failure path leaves the store untouched and rethrows. */
  sendFriendRequest(userId: string): Promise<Friend>;
  acceptFriendRequest(friendshipId: string): Promise<Friend>;
  declineFriendRequest(friendshipId: string): Promise<void>;
  /** Wraps `initiateBattle`. On success records a pending-battle
   *  marker keyed by the friendship so cross-component UI can mute
   *  the "Battle" button. */
  initiateBattle(options: InitiateBattleOptions): Promise<InitiatedBattle>;
  /** Reconcile a pending battle marker — terminal statuses evict the
   *  marker; "pending" is a no-op when the matchId already matches.
   *  Used by future server-push / polling layers. */
  resolveBattleInvitation(args: {
    friendshipId: string;
    matchId: string;
    status: BattleInvitationStatus;
  }): void;
}

export function bindFriendStore(
  store: FriendsStore,
  deps: FriendsStoreApiDeps = {},
): FriendsStoreThunks {
  const fetchFriends = deps.fetchFriends ?? apiFetchFriends;
  const fetchPending = deps.fetchPendingBattles ?? apiFetchPendingBattles;
  const sendRequest = deps.sendFriendRequest ?? apiSendFriendRequest;
  const acceptRequest = deps.acceptFriendRequest ?? apiAcceptFriendRequest;
  const declineRequest = deps.declineFriendRequest ?? apiDeclineFriendRequest;
  const startBattle = deps.initiateBattle ?? apiInitiateBattle;
  const now = deps.now ?? (() => Date.now());

  return {
    async loadAll(): Promise<void> {
      store.dispatch({ type: "load_started" });
      try {
        // Pending matches are a small list; running both calls in
        // parallel keeps the page's first paint snappy. Failures in
        // either call mark the whole load as failed — partial success
        // would surface a half-truth in the UI.
        const [friends, pendingBattles] = await Promise.all([
          fetchFriends({}),
          fetchPending({}),
        ]);
        store.dispatch({
          type: "load_succeeded",
          friends,
          pendingBattles,
        });
      } catch (cause) {
        store.dispatch({
          type: "load_failed",
          error: (cause as Error)?.message ?? String(cause),
        });
        throw cause;
      }
    },
    async sendFriendRequest(userId: string): Promise<Friend> {
      const friendship = await sendRequest({ userId });
      store.dispatch({ type: "friend_request_sent", friendship });
      return friendship;
    },
    async acceptFriendRequest(friendshipId: string): Promise<Friend> {
      const friendship = await acceptRequest({ friendshipId });
      store.dispatch({
        type: "friend_request_accepted",
        friendshipId,
        friendship,
      });
      return friendship;
    },
    async declineFriendRequest(friendshipId: string): Promise<void> {
      await declineRequest({ friendshipId });
      store.dispatch({ type: "friend_request_declined", friendshipId });
    },
    async initiateBattle(
      options: InitiateBattleOptions,
    ): Promise<InitiatedBattle> {
      const result = await startBattle(options);
      store.dispatch({
        type: "battle_invitation_sent",
        friendshipId: options.friendshipId,
        matchId: result.matchId,
        mode: options.mode ?? "standard",
        stake: options.stake ?? "none",
        now: now(),
      });
      return result;
    },
    resolveBattleInvitation({ friendshipId, matchId, status }): void {
      store.dispatch({
        type: "battle_invitation_resolved",
        friendshipId,
        matchId,
        status,
      });
    },
  };
}
