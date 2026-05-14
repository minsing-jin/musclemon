/**
 * Friend list component — renders existing friendships and pending
 * invites, and exposes a per-row "Battle" affordance for active friends.
 *
 * Render strategy:
 *   Mirrors `session-history-list.ts` — the component returns a single
 *   `<section>` element that owns its own loading / error / empty /
 *   populated state. It accepts a `fetcher` callback (defaulting to the
 *   real API client) so the page can compose it without knowing how
 *   data arrives, and so tests can stub the network. The body re-renders
 *   in place; the outer section is stable.
 *
 * Why split active vs pending in the same list:
 *   The Friends page surface is small. Two sections inside one card keep
 *   the user oriented ("who I can battle right now" vs "what's waiting
 *   on me / on them") without forcing tab UI.
 *
 * Battle initiation:
 *   The "Battle" button no longer POSTs directly — it raises an
 *   `onBattleRequested` callback so the page can open the battle
 *   invitation modal where the user picks pacing / stake / message
 *   before sending. The list stays a pure render component; the page
 *   owns the cross-component flow.
 *
 * Accessibility:
 *   The section is announced as "Friends". The body uses
 *   `role="status"` with `aria-live="polite"` so the loading → resolved
 *   transition is announced once it settles. Each presence dot has an
 *   accessible label ("Online", "Idle", "Offline") so the dot color
 *   isn't the only signal.
 */

import { fetchFriends } from "../friend-api";
import {
  companionGlyph,
  friendLabel,
  presenceLabel,
  relationshipLabel,
  type Friend,
  type FriendRelationshipStatus,
  type PresenceState,
} from "../friend";

export interface FriendListOptions {
  /** Override the data source. Defaults to the real API client. */
  fetcher?: typeof fetchFriends;
  /** Maximum number of rows to request. */
  limit?: number;
  /**
   * Invoked when the user clicks "Battle" on an active friend row. The
   * page wires this to the battle invitation modal — the list itself
   * intentionally doesn't know how the modal is implemented so the
   * component stays testable and the modal can be replaced later
   * without churning the row UI. The page receives the full list of
   * loaded friends so the modal can show "switch opponent" affordances
   * without re-fetching.
   *
   * If omitted, the row's "Battle" button is rendered as disabled with
   * an explanatory tooltip. This is preferable to silently no-op'ing.
   */
  onBattleRequested?: (info: {
    friend: Friend;
    friends: Friend[];
  }) => void;
}

/**
 * Build the friend list and kick off its initial fetch. The returned
 * element is safe to drop into the page synchronously; the body
 * upgrades when the network resolves.
 */
export function renderFriendList(
  options: FriendListOptions = {},
): HTMLElement {
  const {
    fetcher = fetchFriends,
    limit = 50,
    onBattleRequested,
  } = options;

  // Most-recent loaded friends. Held in closure so row click handlers
  // can hand the full list to the modal callback without re-fetching.
  let loadedFriends: Friend[] = [];

  const root = document.createElement("section");
  root.className = "friends-list";
  root.setAttribute("aria-label", "Friends");

  // ---- Header -------------------------------------------------------------
  const header = document.createElement("header");
  header.className = "friends-list__header";

  const heading = document.createElement("h2");
  heading.className = "friends-list__title";
  heading.textContent = "Friends";

  const subtitle = document.createElement("p");
  subtitle.className = "friends-list__subtitle";
  subtitle.textContent = "Battle a friend's pet or accept a pending invite.";

  header.append(heading, subtitle);

  // ---- Body (swappable) ---------------------------------------------------
  const body = document.createElement("div");
  body.className = "friends-list__body";
  body.setAttribute("role", "status");
  body.setAttribute("aria-live", "polite");
  body.setAttribute("aria-busy", "true");
  body.append(renderLoading());

  root.append(header, body);

  // Kick off the fetch — see file header for why we don't await here.
  void load();

  async function load(): Promise<void> {
    body.setAttribute("aria-busy", "true");
    try {
      const friends = await fetcher({ limit });
      loadedFriends = friends;
      body.setAttribute("aria-busy", "false");
      if (friends.length === 0) {
        body.replaceChildren(renderEmpty());
        return;
      }
      body.replaceChildren(renderSections(friends));
    } catch (cause) {
      body.setAttribute("aria-busy", "false");
      body.replaceChildren(
        renderError((cause as Error)?.message ?? String(cause), () => {
          body.replaceChildren(renderLoading());
          void load();
        }),
      );
    }
  }

  function renderSections(friends: Friend[]): HTMLElement {
    // Bucket once. Order within each bucket: active alphabetical by
    // label (so the same friend doesn't jump around between renders);
    // pending newest-first would be ideal but the wire shape doesn't
    // expose `createdAt`, so we keep server order for pending rows.
    const active: Friend[] = [];
    const incoming: Friend[] = [];
    const outgoing: Friend[] = [];
    for (const f of friends) {
      switch (f.relationship) {
        case "active":
          active.push(f);
          break;
        case "pending_incoming":
          incoming.push(f);
          break;
        case "pending_outgoing":
          outgoing.push(f);
          break;
      }
    }
    active.sort((a, b) =>
      friendLabel(a).localeCompare(friendLabel(b), undefined, {
        sensitivity: "base",
      }),
    );

    const wrap = document.createElement("div");
    wrap.className = "friends-list__sections";

    if (active.length > 0) {
      wrap.append(renderSubsection("Active", active));
    }
    if (incoming.length > 0) {
      wrap.append(renderSubsection("Awaiting your response", incoming));
    }
    if (outgoing.length > 0) {
      wrap.append(renderSubsection("Invites you sent", outgoing));
    }
    return wrap;
  }

  function renderSubsection(title: string, rows: Friend[]): HTMLElement {
    const section = document.createElement("section");
    section.className = "friends-list__subsection";

    const heading = document.createElement("p");
    heading.className = "friends-list__section-title";
    heading.textContent = title;

    const list = document.createElement("ul");
    list.className = "friends-list__items";
    list.setAttribute("aria-label", title);

    for (const friend of rows) {
      list.append(renderRow(friend));
    }

    section.append(heading, list);
    return section;
  }

  function renderRow(friend: Friend): HTMLLIElement {
    const item = document.createElement("li");
    item.className = "friends-list__item";
    item.dataset.friendshipId = friend.id;
    item.dataset.relationship = friend.relationship;

    // ---- Avatar / glyph -------------------------------------------------
    const glyph = document.createElement("span");
    glyph.className = "friends-list__avatar";
    glyph.setAttribute("aria-hidden", "true");
    // Prefer companion glyph when present; otherwise a generic paw.
    glyph.textContent = friend.companion
      ? companionGlyph(friend.companion.species)
      : "🐾";

    // ---- Identity (label + handle/companion meta) -----------------------
    const identity = document.createElement("div");
    identity.className = "friends-list__identity";

    const name = document.createElement("p");
    name.className = "friends-list__label";
    name.textContent = friendLabel(friend);

    const meta = document.createElement("p");
    meta.className = "friends-list__meta";
    meta.textContent = buildMetaText(friend);

    identity.append(name, meta);

    // ---- Trailing column: presence + action ----------------------------
    const trailing = document.createElement("div");
    trailing.className = "friends-list__trailing";

    if (friend.presence) {
      trailing.append(renderPresenceDot(friend.presence));
    } else {
      trailing.append(renderRelationshipBadge(friend.relationship));
    }

    trailing.append(renderRowAction(friend));

    item.append(glyph, identity, trailing);
    return item;
  }

  function renderRowAction(friend: Friend): HTMLElement {
    // Active + has companion → "Battle". Pending incoming → "Accept"
    // (placeholder; wired in the next sub-AC). Pending outgoing → muted
    // "Pending" label. Active without companion → muted "No pet" label
    // so the row is still visible but the user knows why it's not
    // battleable.
    if (friend.relationship === "active" && friend.companion) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "friends-list__action friends-list__action--battle";
      button.textContent = "Battle";
      button.setAttribute(
        "aria-label",
        `Open battle invitation for ${friendLabel(friend)}'s ${friend.companion.name}`,
      );

      // Inline status line — used to surface a confirmation message
      // ("Match queued") after the modal returns success. Sibling of
      // the button so the row doesn't reflow when status appears.
      const status = document.createElement("p");
      status.className = "friends-list__action-status";
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");

      const wrap = document.createElement("div");
      wrap.className = "friends-list__action-wrap";
      wrap.append(button, status);

      if (!onBattleRequested) {
        // No modal wired up — keep the affordance discoverable but
        // disable it so we don't claim functionality we can't deliver.
        button.disabled = true;
        button.title = "Battle modal not configured for this view";
        return wrap;
      }

      button.addEventListener("click", () => {
        // Hand off to the page-level callback. The modal owns the
        // submit lifecycle from here; this row only re-renders its
        // status line if/when the page calls back via
        // `markFriendBattleQueued`.
        onBattleRequested({ friend, friends: loadedFriends });
      });

      // Stash a ref to the status line so the page can update it after
      // the modal resolves. We use a dataset hook instead of a public
      // method so the list remains a pure render function.
      status.dataset.friendshipId = friend.id;

      return wrap;
    }

    if (friend.relationship === "pending_incoming") {
      // Accept / decline UI lands in the relationships sub-AC. We render
      // a disabled placeholder so the row is visually complete and the
      // affordance is discoverable.
      const button = document.createElement("button");
      button.type = "button";
      button.className = "friends-list__action friends-list__action--accept";
      button.textContent = "Accept";
      button.disabled = true;
      button.title = "Acceptance flow ships in the next sub-AC";
      return button;
    }

    // pending_outgoing OR active-without-companion → muted label.
    const muted = document.createElement("span");
    muted.className = "friends-list__action-muted";
    muted.textContent =
      friend.relationship === "pending_outgoing" ? "Pending" : "No pet";
    return muted;
  }

  return root;
}

// ---------------------------------------------------------------------------
// State renderers
// ---------------------------------------------------------------------------

function renderLoading(): HTMLElement {
  const wrap = document.createElement("p");
  wrap.className = "friends-list__placeholder";
  wrap.textContent = "Loading friends…";
  return wrap;
}

function renderEmpty(): HTMLElement {
  const wrap = document.createElement("p");
  wrap.className = "friends-list__placeholder";
  wrap.textContent =
    "No friends yet. Search for a handle below to send your first invite.";
  return wrap;
}

function renderError(message: string, onRetry: () => void): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "friends-list__error";
  wrap.setAttribute("role", "alert");

  const text = document.createElement("p");
  text.className = "friends-list__error-text";
  text.textContent = `Couldn't load friends: ${message}`;

  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "friends-list__retry";
  retry.textContent = "Retry";
  retry.addEventListener("click", onRetry);

  wrap.append(text, retry);
  return wrap;
}

// ---------------------------------------------------------------------------
// Row helpers
// ---------------------------------------------------------------------------

function buildMetaText(friend: Friend): string {
  const parts: string[] = [];
  // Always show the @handle when we also have a display name, so users
  // can disambiguate two people with the same display name.
  if (friend.displayName && friend.displayName.trim().length > 0) {
    parts.push(`@${friend.handle}`);
  }
  if (friend.companion) {
    parts.push(`${friend.companion.name} · Lv ${friend.companion.level}`);
  }
  return parts.join(" · ");
}

function renderPresenceDot(presence: PresenceState): HTMLElement {
  const dot = document.createElement("span");
  dot.className = `friends-list__presence friends-list__presence--${presence}`;
  // The label is the only audible signal of presence — the dot color is
  // decorative.
  dot.setAttribute("role", "img");
  dot.setAttribute("aria-label", presenceLabel(presence));
  return dot;
}

function renderRelationshipBadge(
  relationship: FriendRelationshipStatus,
): HTMLElement {
  const badge = document.createElement("span");
  badge.className = `friends-list__badge friends-list__badge--${relationship}`;
  badge.textContent = relationshipLabel(relationship);
  return badge;
}

