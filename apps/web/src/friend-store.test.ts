/**
 * Tests for the friend / battle-invitation state management layer.
 *
 * Covers:
 *   * Pure reducer transitions for every action.
 *   * Observable store emit / subscribe contract.
 *   * Bound thunks dispatch correctly on success and surface errors
 *     without poisoning state.
 *   * Pending battle invitation tracking — the headline behavior
 *     called out by sub-AC 3.
 *
 * No runner-specific imports beyond vitest's `describe / it / expect`
 * so the file matches the convention set by the rest of the suite
 * (`packages/shared/src/*.test.ts`).
 */
import { describe, it, expect } from "vitest";

import {
  bindFriendStore,
  createFriendsStore,
  INITIAL_FRIENDS_STATE,
  reduceFriends,
  selectByRelationship,
  viewFriends,
  type FriendsState,
  type PendingBattleMarker,
} from "./friend-store";
import type { PendingBattle } from "./friend-api";
import type { Friend } from "./friend";

const NOW = 1_700_000_000_000;

const ACTIVE_FRIEND: Friend = {
  id: "fr-active-1",
  handle: "alex",
  displayName: "Alex",
  relationship: "active",
  presence: "online",
  companion: { id: "p-1", name: "Sprout", level: 4, species: "sproutling" },
};

const INCOMING_FRIEND: Friend = {
  id: "fr-incoming-1",
  handle: "bee",
  relationship: "pending_incoming",
};

const OUTGOING_FRIEND: Friend = {
  id: "fr-outgoing-1",
  handle: "cee",
  relationship: "pending_outgoing",
};

const ANOTHER_ACTIVE_FRIEND: Friend = {
  id: "fr-active-2",
  handle: "dee",
  relationship: "active",
  companion: { id: "p-2", name: "Ember", level: 6, species: "emberling" },
};

function pendingBattle(overrides: Partial<PendingBattle> = {}): PendingBattle {
  return {
    matchId: overrides.matchId ?? "m-1",
    friendshipId: overrides.friendshipId ?? ACTIVE_FRIEND.id,
    status: overrides.status ?? "pending",
    mode: overrides.mode ?? "standard",
    stake: overrides.stake ?? "none",
    sentAt: overrides.sentAt,
  };
}

// ---------------------------------------------------------------------------
// Reducer
// ---------------------------------------------------------------------------

describe("reduceFriends — load lifecycle", () => {
  it("starts in idle with no friends and no pending battles", () => {
    expect(INITIAL_FRIENDS_STATE.loadStatus).toBe("idle");
    expect(INITIAL_FRIENDS_STATE.order).toEqual([]);
    expect(INITIAL_FRIENDS_STATE.pendingBattlesByFriendship).toEqual({});
  });

  it("flips to loading on load_started and clears the previous error", () => {
    const errored: FriendsState = {
      ...INITIAL_FRIENDS_STATE,
      loadStatus: "error",
      error: "boom",
    };
    const next = reduceFriends(errored, { type: "load_started" });
    expect(next.loadStatus).toBe("loading");
    expect(next.error).toBeUndefined();
  });

  it("returns the same state object on a redundant load_started", () => {
    const loading: FriendsState = {
      ...INITIAL_FRIENDS_STATE,
      loadStatus: "loading",
    };
    expect(reduceFriends(loading, { type: "load_started" })).toBe(loading);
  });

  it("populates friends and pending battles on load_succeeded", () => {
    const next = reduceFriends(INITIAL_FRIENDS_STATE, {
      type: "load_succeeded",
      friends: [ACTIVE_FRIEND, INCOMING_FRIEND, OUTGOING_FRIEND],
      pendingBattles: [pendingBattle()],
    });
    expect(next.loadStatus).toBe("ready");
    expect(next.order).toEqual([
      ACTIVE_FRIEND.id,
      INCOMING_FRIEND.id,
      OUTGOING_FRIEND.id,
    ]);
    expect(next.friendsById[ACTIVE_FRIEND.id]).toEqual(ACTIVE_FRIEND);
    expect(next.pendingBattlesByFriendship[ACTIVE_FRIEND.id]?.matchId).toBe(
      "m-1",
    );
  });

  it("drops duplicate friend ids on load_succeeded", () => {
    const next = reduceFriends(INITIAL_FRIENDS_STATE, {
      type: "load_succeeded",
      friends: [ACTIVE_FRIEND, ACTIVE_FRIEND],
      pendingBattles: [],
    });
    expect(next.order).toEqual([ACTIVE_FRIEND.id]);
  });

  it("ignores non-pending entries returned in the pending list", () => {
    const next = reduceFriends(INITIAL_FRIENDS_STATE, {
      type: "load_succeeded",
      friends: [ACTIVE_FRIEND],
      pendingBattles: [
        pendingBattle({ status: "resolved", matchId: "m-resolved" }),
      ],
    });
    expect(next.pendingBattlesByFriendship).toEqual({});
  });

  it("preserves local createdAt on refresh when matchId is unchanged", () => {
    const seeded: FriendsState = {
      ...INITIAL_FRIENDS_STATE,
      loadStatus: "ready",
      friendsById: { [ACTIVE_FRIEND.id]: ACTIVE_FRIEND },
      order: [ACTIVE_FRIEND.id],
      pendingBattlesByFriendship: {
        [ACTIVE_FRIEND.id]: {
          matchId: "m-1",
          status: "pending",
          mode: "standard",
          stake: "none",
          createdAt: 1234,
        },
      },
    };
    const next = reduceFriends(seeded, {
      type: "load_succeeded",
      friends: [ACTIVE_FRIEND],
      pendingBattles: [pendingBattle()],
    });
    expect(next.pendingBattlesByFriendship[ACTIVE_FRIEND.id]?.createdAt).toBe(
      1234,
    );
  });

  it("captures the error message on load_failed", () => {
    const next = reduceFriends(INITIAL_FRIENDS_STATE, {
      type: "load_failed",
      error: "network broke",
    });
    expect(next.loadStatus).toBe("error");
    expect(next.error).toBe("network broke");
  });
});

describe("reduceFriends — friend request lifecycle", () => {
  it("inserts a freshly-sent request at the head of order", () => {
    const seeded: FriendsState = {
      ...INITIAL_FRIENDS_STATE,
      friendsById: { [ACTIVE_FRIEND.id]: ACTIVE_FRIEND },
      order: [ACTIVE_FRIEND.id],
    };
    const next = reduceFriends(seeded, {
      type: "friend_request_sent",
      friendship: OUTGOING_FRIEND,
    });
    expect(next.order).toEqual([OUTGOING_FRIEND.id, ACTIVE_FRIEND.id]);
    expect(next.friendsById[OUTGOING_FRIEND.id]).toEqual(OUTGOING_FRIEND);
  });

  it("re-sending an already-tracked request is idempotent (no order change)", () => {
    const seeded: FriendsState = {
      ...INITIAL_FRIENDS_STATE,
      friendsById: { [OUTGOING_FRIEND.id]: OUTGOING_FRIEND },
      order: [OUTGOING_FRIEND.id],
    };
    const updated = { ...OUTGOING_FRIEND, displayName: "Cee Updated" };
    const next = reduceFriends(seeded, {
      type: "friend_request_sent",
      friendship: updated,
    });
    expect(next.order).toEqual([OUTGOING_FRIEND.id]);
    expect(next.friendsById[OUTGOING_FRIEND.id]?.displayName).toBe(
      "Cee Updated",
    );
  });

  it("flips an incoming invite to active on accept", () => {
    const seeded: FriendsState = {
      ...INITIAL_FRIENDS_STATE,
      friendsById: { [INCOMING_FRIEND.id]: INCOMING_FRIEND },
      order: [INCOMING_FRIEND.id],
    };
    const accepted: Friend = { ...INCOMING_FRIEND, relationship: "active" };
    const next = reduceFriends(seeded, {
      type: "friend_request_accepted",
      friendshipId: INCOMING_FRIEND.id,
      friendship: accepted,
    });
    expect(next.friendsById[INCOMING_FRIEND.id]?.relationship).toBe("active");
    // Order is preserved so the row doesn't jump on accept.
    expect(next.order).toEqual([INCOMING_FRIEND.id]);
  });

  it("removes the row entirely on decline", () => {
    const seeded: FriendsState = {
      ...INITIAL_FRIENDS_STATE,
      friendsById: {
        [INCOMING_FRIEND.id]: INCOMING_FRIEND,
        [ACTIVE_FRIEND.id]: ACTIVE_FRIEND,
      },
      order: [INCOMING_FRIEND.id, ACTIVE_FRIEND.id],
    };
    const next = reduceFriends(seeded, {
      type: "friend_request_declined",
      friendshipId: INCOMING_FRIEND.id,
    });
    expect(next.friendsById[INCOMING_FRIEND.id]).toBeUndefined();
    expect(next.order).toEqual([ACTIVE_FRIEND.id]);
  });

  it("decline of an unknown friendship is a no-op", () => {
    const seeded: FriendsState = {
      ...INITIAL_FRIENDS_STATE,
      friendsById: { [ACTIVE_FRIEND.id]: ACTIVE_FRIEND },
      order: [ACTIVE_FRIEND.id],
    };
    expect(
      reduceFriends(seeded, {
        type: "friend_request_declined",
        friendshipId: "nope",
      }),
    ).toBe(seeded);
  });
});

describe("reduceFriends — battle invitation tracking", () => {
  const seededWithFriend: FriendsState = {
    ...INITIAL_FRIENDS_STATE,
    loadStatus: "ready",
    friendsById: {
      [ACTIVE_FRIEND.id]: ACTIVE_FRIEND,
      [ANOTHER_ACTIVE_FRIEND.id]: ANOTHER_ACTIVE_FRIEND,
    },
    order: [ACTIVE_FRIEND.id, ANOTHER_ACTIVE_FRIEND.id],
  };

  it("records a pending battle marker keyed by friendship", () => {
    const next = reduceFriends(seededWithFriend, {
      type: "battle_invitation_sent",
      friendshipId: ACTIVE_FRIEND.id,
      matchId: "m-99",
      mode: "quick",
      stake: "small",
      now: NOW,
    });
    const marker = next.pendingBattlesByFriendship[ACTIVE_FRIEND.id];
    expect(marker).toBeDefined();
    expect(marker?.matchId).toBe("m-99");
    expect(marker?.status).toBe("pending");
    expect(marker?.mode).toBe("quick");
    expect(marker?.stake).toBe("small");
    expect(marker?.createdAt).toBe(NOW);
  });

  it("ignores battle_invitation_sent against an unknown friend", () => {
    const next = reduceFriends(seededWithFriend, {
      type: "battle_invitation_sent",
      friendshipId: "fr-ghost",
      matchId: "m-1",
      mode: "standard",
      stake: "none",
      now: NOW,
    });
    expect(next).toBe(seededWithFriend);
  });

  it("ignores battle_invitation_sent against a non-active friend", () => {
    const seeded: FriendsState = {
      ...seededWithFriend,
      friendsById: {
        ...seededWithFriend.friendsById,
        [INCOMING_FRIEND.id]: INCOMING_FRIEND,
      },
      order: [...seededWithFriend.order, INCOMING_FRIEND.id],
    };
    const next = reduceFriends(seeded, {
      type: "battle_invitation_sent",
      friendshipId: INCOMING_FRIEND.id,
      matchId: "m-1",
      mode: "standard",
      stake: "none",
      now: NOW,
    });
    expect(next).toBe(seeded);
  });

  it("evicts the marker on terminal resolution", () => {
    const seeded: FriendsState = {
      ...seededWithFriend,
      pendingBattlesByFriendship: {
        [ACTIVE_FRIEND.id]: {
          matchId: "m-99",
          status: "pending",
          mode: "standard",
          stake: "none",
          createdAt: NOW,
        },
      },
    };
    const next = reduceFriends(seeded, {
      type: "battle_invitation_resolved",
      friendshipId: ACTIVE_FRIEND.id,
      matchId: "m-99",
      status: "resolved",
    });
    expect(next.pendingBattlesByFriendship[ACTIVE_FRIEND.id]).toBeUndefined();
  });

  it("ignores resolution for a stale matchId", () => {
    const seeded: FriendsState = {
      ...seededWithFriend,
      pendingBattlesByFriendship: {
        [ACTIVE_FRIEND.id]: {
          matchId: "m-newer",
          status: "pending",
          mode: "standard",
          stake: "none",
          createdAt: NOW,
        },
      },
    };
    const next = reduceFriends(seeded, {
      type: "battle_invitation_resolved",
      friendshipId: ACTIVE_FRIEND.id,
      matchId: "m-stale",
      status: "resolved",
    });
    expect(next).toBe(seeded);
  });

  it("surfaces a non-pending status update without evicting when status === pending", () => {
    const marker: PendingBattleMarker = {
      matchId: "m-99",
      status: "pending",
      mode: "standard",
      stake: "none",
      createdAt: NOW,
    };
    const seeded: FriendsState = {
      ...seededWithFriend,
      pendingBattlesByFriendship: { [ACTIVE_FRIEND.id]: marker },
    };
    const next = reduceFriends(seeded, {
      type: "battle_invitation_resolved",
      friendshipId: ACTIVE_FRIEND.id,
      matchId: "m-99",
      status: "pending",
    });
    expect(next).toBe(seeded);
  });

  it("declining a friend also clears any stale pending battle marker", () => {
    const seeded: FriendsState = {
      ...seededWithFriend,
      friendsById: {
        ...seededWithFriend.friendsById,
        [INCOMING_FRIEND.id]: INCOMING_FRIEND,
      },
      order: [...seededWithFriend.order, INCOMING_FRIEND.id],
      pendingBattlesByFriendship: {
        [INCOMING_FRIEND.id]: {
          matchId: "m-orphan",
          status: "pending",
          mode: "standard",
          stake: "none",
          createdAt: NOW,
        },
      },
    };
    const next = reduceFriends(seeded, {
      type: "friend_request_declined",
      friendshipId: INCOMING_FRIEND.id,
    });
    expect(next.pendingBattlesByFriendship[INCOMING_FRIEND.id]).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Selectors
// ---------------------------------------------------------------------------

describe("viewFriends / selectByRelationship", () => {
  const seeded: FriendsState = {
    ...INITIAL_FRIENDS_STATE,
    loadStatus: "ready",
    friendsById: {
      [ACTIVE_FRIEND.id]: ACTIVE_FRIEND,
      [INCOMING_FRIEND.id]: INCOMING_FRIEND,
      [OUTGOING_FRIEND.id]: OUTGOING_FRIEND,
    },
    order: [ACTIVE_FRIEND.id, INCOMING_FRIEND.id, OUTGOING_FRIEND.id],
    pendingBattlesByFriendship: {
      [ACTIVE_FRIEND.id]: {
        matchId: "m-99",
        status: "pending",
        mode: "standard",
        stake: "none",
        createdAt: NOW,
      },
    },
  };

  it("flattens friends in load order and reports battleable presence", () => {
    const view = viewFriends(seeded);
    expect(view.friends.map((f) => f.id)).toEqual([
      ACTIVE_FRIEND.id,
      INCOMING_FRIEND.id,
      OUTGOING_FRIEND.id,
    ]);
    expect(view.hasBattleableFriend).toBe(true);
  });

  it("exposes pending battle markers via getPendingBattle", () => {
    const view = viewFriends(seeded);
    expect(view.getPendingBattle(ACTIVE_FRIEND.id)?.matchId).toBe("m-99");
    expect(view.getPendingBattle(INCOMING_FRIEND.id)).toBeUndefined();
  });

  it("buckets friends by relationship status", () => {
    const buckets = selectByRelationship(seeded);
    expect(buckets.active.map((f) => f.id)).toEqual([ACTIVE_FRIEND.id]);
    expect(buckets.pending_incoming.map((f) => f.id)).toEqual([
      INCOMING_FRIEND.id,
    ]);
    expect(buckets.pending_outgoing.map((f) => f.id)).toEqual([
      OUTGOING_FRIEND.id,
    ]);
  });
});

// ---------------------------------------------------------------------------
// Observable store
// ---------------------------------------------------------------------------

describe("createFriendsStore", () => {
  it("replays the current view on subscribe", () => {
    const store = createFriendsStore();
    const seen: number[] = [];
    store.subscribe((view) => seen.push(view.friends.length));
    expect(seen).toEqual([0]);
  });

  it("notifies listeners after a state-changing dispatch", () => {
    const store = createFriendsStore();
    const seen: number[] = [];
    store.subscribe((view) => seen.push(view.friends.length));
    store.dispatch({
      type: "load_succeeded",
      friends: [ACTIVE_FRIEND],
      pendingBattles: [],
    });
    expect(seen).toEqual([0, 1]);
  });

  it("skips emit when the reducer returns the same reference", () => {
    const store = createFriendsStore();
    let emits = 0;
    store.subscribe(() => {
      emits += 1;
    });
    // Initial replay = 1
    expect(emits).toBe(1);
    // Decline of unknown friendship is a no-op → no emit.
    store.dispatch({
      type: "friend_request_declined",
      friendshipId: "ghost",
    });
    expect(emits).toBe(1);
  });

  it("returns an unsubscribe function that stops further notifications", () => {
    const store = createFriendsStore();
    let emits = 0;
    const unsubscribe = store.subscribe(() => {
      emits += 1;
    });
    unsubscribe();
    store.dispatch({
      type: "load_succeeded",
      friends: [ACTIVE_FRIEND],
      pendingBattles: [],
    });
    expect(emits).toBe(1); // only the initial replay
  });
});

// ---------------------------------------------------------------------------
// Bound thunks
// ---------------------------------------------------------------------------

describe("bindFriendStore — loadAll", () => {
  it("dispatches load_succeeded after both endpoints resolve", async () => {
    const store = createFriendsStore();
    const thunks = bindFriendStore(store, {
      fetchFriends: async () => [ACTIVE_FRIEND, INCOMING_FRIEND],
      fetchPendingBattles: async () => [pendingBattle()],
      now: () => NOW,
    });
    await thunks.loadAll();
    const state = store.getState();
    expect(state.loadStatus).toBe("ready");
    expect(state.order).toEqual([ACTIVE_FRIEND.id, INCOMING_FRIEND.id]);
    expect(state.pendingBattlesByFriendship[ACTIVE_FRIEND.id]?.matchId).toBe(
      "m-1",
    );
  });

  it("dispatches load_failed and rethrows when an endpoint rejects", async () => {
    const store = createFriendsStore();
    const thunks = bindFriendStore(store, {
      fetchFriends: async () => {
        throw new Error("offline");
      },
      fetchPendingBattles: async () => [],
    });
    await expect(thunks.loadAll()).rejects.toThrow("offline");
    expect(store.getState().loadStatus).toBe("error");
    expect(store.getState().error).toBe("offline");
  });

  it("flips loadStatus through loading on the way to ready", async () => {
    const store = createFriendsStore();
    const seen: string[] = [];
    store.subscribe((view) => seen.push(view.loadStatus));
    let resolveFriends: (rows: Friend[]) => void = () => {};
    const friendsPromise = new Promise<Friend[]>((resolve) => {
      resolveFriends = resolve;
    });
    const thunks = bindFriendStore(store, {
      fetchFriends: () => friendsPromise,
      fetchPendingBattles: async () => [],
    });
    const inFlight = thunks.loadAll();
    // Allow the load_started dispatch to land synchronously.
    await Promise.resolve();
    resolveFriends([]);
    await inFlight;
    expect(seen).toEqual(["idle", "loading", "ready"]);
  });
});

describe("bindFriendStore — friend request thunks", () => {
  it("sendFriendRequest dispatches friend_request_sent on success", async () => {
    const store = createFriendsStore();
    const thunks = bindFriendStore(store, {
      sendFriendRequest: async ({ userId }) => ({
        ...OUTGOING_FRIEND,
        id: `fr-from-${userId}`,
      }),
    });
    const friendship = await thunks.sendFriendRequest("user-99");
    expect(friendship.id).toBe("fr-from-user-99");
    expect(store.getState().friendsById["fr-from-user-99"]).toBeDefined();
  });

  it("acceptFriendRequest swaps the row to active without changing order", async () => {
    const store = createFriendsStore();
    store.dispatch({
      type: "load_succeeded",
      friends: [INCOMING_FRIEND, ACTIVE_FRIEND],
      pendingBattles: [],
    });
    const thunks = bindFriendStore(store, {
      acceptFriendRequest: async ({ friendshipId }) => ({
        ...INCOMING_FRIEND,
        id: friendshipId,
        relationship: "active",
        companion: { id: "p-x", name: "Bee", level: 2, species: "tideling" },
      }),
    });
    await thunks.acceptFriendRequest(INCOMING_FRIEND.id);
    const state = store.getState();
    expect(state.friendsById[INCOMING_FRIEND.id]?.relationship).toBe("active");
    expect(state.order).toEqual([INCOMING_FRIEND.id, ACTIVE_FRIEND.id]);
  });

  it("declineFriendRequest removes the row", async () => {
    const store = createFriendsStore();
    store.dispatch({
      type: "load_succeeded",
      friends: [INCOMING_FRIEND, ACTIVE_FRIEND],
      pendingBattles: [],
    });
    const thunks = bindFriendStore(store, {
      declineFriendRequest: async () => undefined,
    });
    await thunks.declineFriendRequest(INCOMING_FRIEND.id);
    expect(store.getState().friendsById[INCOMING_FRIEND.id]).toBeUndefined();
    expect(store.getState().order).toEqual([ACTIVE_FRIEND.id]);
  });

  it("declineFriendRequest does not mutate the store when the API rejects", async () => {
    const store = createFriendsStore();
    store.dispatch({
      type: "load_succeeded",
      friends: [INCOMING_FRIEND],
      pendingBattles: [],
    });
    const before = store.getState();
    const thunks = bindFriendStore(store, {
      declineFriendRequest: async () => {
        throw new Error("server angry");
      },
    });
    await expect(
      thunks.declineFriendRequest(INCOMING_FRIEND.id),
    ).rejects.toThrow("server angry");
    expect(store.getState()).toBe(before);
  });
});

describe("bindFriendStore — battle invitations", () => {
  it("records a pending marker after a successful initiateBattle", async () => {
    const store = createFriendsStore();
    store.dispatch({
      type: "load_succeeded",
      friends: [ACTIVE_FRIEND],
      pendingBattles: [],
    });
    const thunks = bindFriendStore(store, {
      initiateBattle: async ({ friendshipId }) => ({
        matchId: `m-from-${friendshipId}`,
      }),
      now: () => NOW,
    });
    const result = await thunks.initiateBattle({
      friendshipId: ACTIVE_FRIEND.id,
      mode: "endurance",
      stake: "large",
    });
    expect(result.matchId).toBe(`m-from-${ACTIVE_FRIEND.id}`);
    const marker = store.getState().pendingBattlesByFriendship[ACTIVE_FRIEND.id];
    expect(marker?.matchId).toBe(`m-from-${ACTIVE_FRIEND.id}`);
    expect(marker?.mode).toBe("endurance");
    expect(marker?.stake).toBe("large");
    expect(marker?.createdAt).toBe(NOW);
  });

  it("defaults mode and stake on the marker when the caller omits them", async () => {
    const store = createFriendsStore();
    store.dispatch({
      type: "load_succeeded",
      friends: [ACTIVE_FRIEND],
      pendingBattles: [],
    });
    const thunks = bindFriendStore(store, {
      initiateBattle: async () => ({ matchId: "m-default" }),
    });
    await thunks.initiateBattle({ friendshipId: ACTIVE_FRIEND.id });
    const marker = store.getState().pendingBattlesByFriendship[ACTIVE_FRIEND.id];
    expect(marker?.mode).toBe("standard");
    expect(marker?.stake).toBe("none");
  });

  it("does not record a marker when the API rejects", async () => {
    const store = createFriendsStore();
    store.dispatch({
      type: "load_succeeded",
      friends: [ACTIVE_FRIEND],
      pendingBattles: [],
    });
    const thunks = bindFriendStore(store, {
      initiateBattle: async () => {
        throw new Error("queue full");
      },
    });
    await expect(
      thunks.initiateBattle({ friendshipId: ACTIVE_FRIEND.id }),
    ).rejects.toThrow("queue full");
    expect(
      store.getState().pendingBattlesByFriendship[ACTIVE_FRIEND.id],
    ).toBeUndefined();
  });

  it("resolveBattleInvitation evicts the pending marker on terminal status", () => {
    const store = createFriendsStore();
    store.dispatch({
      type: "load_succeeded",
      friends: [ACTIVE_FRIEND],
      pendingBattles: [pendingBattle({ matchId: "m-99" })],
    });
    const thunks = bindFriendStore(store);
    thunks.resolveBattleInvitation({
      friendshipId: ACTIVE_FRIEND.id,
      matchId: "m-99",
      status: "resolved",
    });
    expect(
      store.getState().pendingBattlesByFriendship[ACTIVE_FRIEND.id],
    ).toBeUndefined();
  });
});
