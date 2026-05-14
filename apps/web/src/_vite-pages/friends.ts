/**
 * Friends page — composes the friend list, the user-search panel, and
 * the battle invitation modal entry points into a single route.
 *
 * The page is a pure render-into-target function (matches the
 * dashboard convention). The router decides when it runs; nothing here
 * knows about hashchange events.
 *
 * Both list / search components accept fetcher overrides via `options`
 * so the page (and tests) can stub the network without monkey-patching
 * `fetch`. The modal accepts a `battleInitiator` override too, threaded
 * through `friendList.battleInitiator` for parity with the previous
 * shape of the API.
 */

import {
  renderFriendList,
  type FriendListOptions,
} from "../components/friend-list";
import {
  renderFriendSearch,
  type FriendSearchOptions,
} from "../components/friend-search";
import {
  openBattleInviteModal,
  type BattleInviteModalHandle,
  type OpenBattleInviteModalOptions,
} from "../components/battle-invite-modal";
import { fetchFriends } from "../friend-api";
import type { Friend } from "../friend";

export interface FriendsPageOptions {
  /** Threaded through to the friend list component. */
  friendList?: FriendListOptions;
  /** Threaded through to the search component. */
  friendSearch?: FriendSearchOptions;
  /** Modal-level overrides (battle initiator, mount target). The page
   *  injects `friends` / `preselectedFriend` itself based on the user's
   *  click, so callers shouldn't set those. */
  battleModal?: Pick<
    OpenBattleInviteModalOptions,
    "battleInitiator" | "mountTarget"
  >;
  /** Notified after a battle invitation succeeds — useful for surfacing
   *  a toast, telemetry, or refreshing peripheral UI. */
  onBattleStarted?: (info: {
    friend: Friend;
    matchId: string;
  }) => void;
  /** When true, the page raises the battle invitation modal as soon as
   *  the friend list resolves (or immediately, if it was already
   *  cached). Powers the `#/friends/battle` deep-link route used by the
   *  dashboard's "Start a battle" entry point and shareable links. */
  autoOpenBattleModal?: boolean;
  /** When the modal closes from a deep-link entry, the page navigates
   *  back to `#/friends` so the URL doesn't keep re-opening the modal
   *  on refresh. Overridable for tests. Defaults to a hash mutation. */
  navigateOnClose?: (path: string) => void;
}

/** Render the Friends page into `target`, replacing its previous contents. */
export function renderFriendsPage(
  target: HTMLElement,
  options: FriendsPageOptions = {},
): void {
  const main = document.createElement("main");
  main.className = "shell shell--friends";
  main.setAttribute("role", "main");

  const eyebrow = document.createElement("p");
  eyebrow.className = "eyebrow";
  eyebrow.textContent = "Musclemon";

  const title = document.createElement("h1");
  title.textContent = "Friends";

  const subtitle = document.createElement("p");
  subtitle.className = "shell__subtitle";
  subtitle.textContent =
    "Battle a friend's pet or invite someone new to a workout-fueled rivalry.";

  // Cross-link back to the dashboard. Keeps navigation cheap until the
  // app shell grows a proper top bar.
  const navRow = document.createElement("p");
  navRow.className = "shell__navrow";
  const dashLink = document.createElement("a");
  dashLink.className = "shell__link";
  dashLink.href = "#/dashboard";
  dashLink.textContent = "← Back to dashboard";
  navRow.append(dashLink);

  // Row of page-level affordances. A "Start a battle" button opens the
  // modal in friend-picker mode so users who already know who they
  // want to fight don't have to scroll the friend list to find them.
  const actionsRow = document.createElement("div");
  actionsRow.className = "shell__actions";
  const startBattleButton = document.createElement("button");
  startBattleButton.type = "button";
  startBattleButton.className = "shell__action shell__action--primary";
  startBattleButton.textContent = "Start a battle";
  startBattleButton.disabled = true;
  startBattleButton.title = "Loading friends…";
  actionsRow.append(startBattleButton);

  // Toast surface for "Match queued" confirmations — replaces in place
  // so we don't stack toasts across multiple invitations. Using a
  // `<div>` (not `<p>`) so the toast can host interactive children
  // (chip + dismiss button) without violating phrasing-content rules.
  const toast = document.createElement("div");
  toast.className = "shell__toast";
  toast.setAttribute("role", "status");
  toast.setAttribute("aria-live", "polite");
  toast.hidden = true;

  // The friend list and search refer to each other indirectly: when a
  // search result becomes a pending invite, we want the friend list to
  // reflect it. The cheapest way (without lifting state into a store)
  // is to remount the friend list when a request is sent. The list's
  // own fetcher decides whether the new row shows up — the page just
  // triggers the re-fetch.
  let cachedFriends: Friend[] = [];
  let activeModal: BattleInviteModalHandle | null = null;
  let pendingAutoOpen = options.autoOpenBattleModal === true;
  let toastTimer: ReturnType<typeof setTimeout> | null = null;

  const handleBattleStarted = ({
    friend,
    matchId,
  }: {
    friend: Friend;
    matchId: string;
  }): void => {
    options.onBattleStarted?.({ friend, matchId });
    showToast(
      `Battle invitation sent to ${friend.companion?.name ?? "your friend"}.`,
      `Match #${shortId(matchId)}`,
    );
    // Refresh the friend list so any presence / row state that may
    // have flipped reflects in the next render cycle.
    refreshFriendList();
  };

  const openModal = (preselected?: Friend, fromDeepLink = false): void => {
    // Only one modal at a time. If the user double-clicks "Battle" or
    // clicks "Start a battle" while the modal is up, we no-op.
    if (activeModal) return;
    activeModal = openBattleInviteModal({
      friends: cachedFriends,
      preselectedFriend: preselected,
      battleInitiator: options.battleModal?.battleInitiator,
      mountTarget: options.battleModal?.mountTarget,
      onBattleStarted: handleBattleStarted,
      onClose: () => {
        activeModal = null;
        // Restore focus to the trigger when possible. Best-effort —
        // browsers without `<dialog>` reverting focus rely on this.
        const focusTarget =
          startBattleButton.disabled ? null : startBattleButton;
        focusTarget?.focus();
        // Deep-link entry leaves the URL pinned at `/friends/battle`,
        // which would re-open the modal on refresh. Drop back to the
        // bare `/friends` route so the user gets a clean URL after
        // closing — without forcing a full navigation that would
        // remount the page.
        if (fromDeepLink) {
          navigateBackToFriends();
        }
      },
    });
  };

  const navigateBackToFriends = (): void => {
    if (options.navigateOnClose) {
      options.navigateOnClose("#/friends");
      return;
    }
    if (typeof window !== "undefined" && window.location.hash !== "#/friends") {
      // replaceState avoids growing the history stack with a redundant
      // intermediate entry.
      window.history.replaceState(null, "", "#/friends");
    }
  };

  const friendListOptions: FriendListOptions = {
    ...options.friendList,
    // The page intercepts the row's "Battle" click, captures the latest
    // friend list snapshot, and opens the modal. Any caller-provided
    // `onBattleRequested` runs first so test harnesses can observe.
    onBattleRequested: ({ friend, friends }) => {
      options.friendList?.onBattleRequested?.({ friend, friends });
      cachedFriends = friends;
      maybeEnableStartBattle();
      openModal(friend);
    },
  };

  // Wrap the fetcher so we always have an up-to-date snapshot for the
  // top-level "Start a battle" button (which opens the modal without a
  // row click). This is layered on top of the caller's override so
  // tests can stub the data source independently.
  const baseFetcher = options.friendList?.fetcher ?? fetchFriends;
  const wrappedFetcher: FriendListOptions["fetcher"] = async (opts) => {
    const friends = await baseFetcher(opts);
    cachedFriends = friends;
    maybeEnableStartBattle();
    return friends;
  };
  friendListOptions.fetcher = wrappedFetcher;

  let friendListEl = renderFriendList(friendListOptions);

  const friendSearchEl = renderFriendSearch({
    ...options.friendSearch,
    onFriendRequestSent: (info) => {
      // Bubble the original page-level callback first, then refresh.
      options.friendSearch?.onFriendRequestSent?.(info);
      refreshFriendList();
    },
  });

  startBattleButton.addEventListener("click", () => openModal());

  function refreshFriendList(): void {
    const fresh = renderFriendList(friendListOptions);
    friendListEl.replaceWith(fresh);
    friendListEl = fresh;
  }

  function maybeEnableStartBattle(): void {
    const eligibleCount = cachedFriends.filter(
      (f) => f.relationship === "active" && f.companion,
    ).length;
    if (eligibleCount > 0) {
      startBattleButton.disabled = false;
      startBattleButton.title = `Open battle invitation (${eligibleCount} friend${eligibleCount === 1 ? "" : "s"} ready)`;
    } else {
      startBattleButton.disabled = true;
      startBattleButton.title =
        "Add an active friend with a pet to start a battle";
    }

    // Deep-link entry: now that the friend list has resolved, raise the
    // modal once. We guard with `pendingAutoOpen` so a refresh of the
    // list (e.g. after a battle is queued) doesn't reopen the modal.
    if (pendingAutoOpen) {
      pendingAutoOpen = false;
      // Always run as deep-link so close → drop to /friends.
      openModal(undefined, true);
    }
  }

  function showToast(message: string, matchId?: string): void {
    // Cancel any prior auto-hide so the new message gets a full window.
    if (toastTimer !== null) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }

    toast.replaceChildren();

    const text = document.createElement("span");
    text.className = "shell__toast-text";
    text.textContent = message;
    toast.append(text);

    if (matchId) {
      // Surface the match id in a copy-friendly chip — there's no
      // /matches/:id detail route yet, but exposing the id lets users
      // correlate the queued invite with the eventual notification.
      const chip = document.createElement("code");
      chip.className = "shell__toast-chip";
      chip.textContent = matchId;
      toast.append(chip);
    }

    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.className = "shell__toast-dismiss";
    dismiss.setAttribute("aria-label", "Dismiss notification");
    dismiss.textContent = "✕";
    dismiss.addEventListener("click", () => {
      toast.hidden = true;
      if (toastTimer !== null) {
        clearTimeout(toastTimer);
        toastTimer = null;
      }
    });
    toast.append(dismiss);

    toast.hidden = false;

    // Auto-hide after a short window. The dismiss button + the toast
    // surface stay clickable in the meantime.
    toastTimer = setTimeout(() => {
      toast.hidden = true;
      toastTimer = null;
    }, 6000);
  }

  main.append(
    eyebrow,
    title,
    subtitle,
    navRow,
    actionsRow,
    toast,
    friendListEl,
    friendSearchEl,
  );
  target.replaceChildren(main);
}

function shortId(id: string): string {
  return id.length <= 6 ? id : `${id.slice(0, 5)}…`;
}
