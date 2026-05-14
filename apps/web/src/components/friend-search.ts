/**
 * Friend search component — discover new users by handle / display
 * name and send a friend request from the result row.
 *
 * Render strategy:
 *   Mirrors `friend-list.ts` and `session-history-list.ts`: a single
 *   `<section>` element owns its own loading / empty / error /
 *   populated state. The form lives in the header; results live in the
 *   swappable body. The component accepts injectable `searcher` and
 *   `requester` callbacks for testability.
 *
 * UX details that matter at this surface:
 *   * Submit-driven (Enter / "Search" button) rather than per-keystroke
 *     debounce. Per-keystroke search is nice but adds complexity — a
 *     debounced fetch needs an aborter, request-id versioning to drop
 *     stale responses, and a min-length gate. Submit semantics give us
 *     the same UX with one fetch per intent.
 *   * The query is normalized via `normalizeSearchQuery` so users can
 *     paste `@handle`, "  Handle  ", etc. without thinking.
 *   * Inline per-row request status (idle → sending → sent / error) so
 *     the list doesn't re-render and lose scroll position when one row
 *     reports back. Errors stay row-local.
 *
 * Privacy:
 *   The query is sent as a URL search parameter. No client-side workout
 *   media is ever uploaded from this surface (it doesn't touch the
 *   camera). The component never reads or writes localStorage — search
 *   queries are not persisted.
 */

import { searchUsers, sendFriendRequest } from "../friend-api";
import {
  companionGlyph,
  normalizeSearchQuery,
  userResultLabel,
  type Friend,
  type FriendRelationshipStatus,
  type UserSearchResult,
} from "../friend";

export interface FriendSearchOptions {
  /** Override the search backend. Defaults to the real API client. */
  searcher?: typeof searchUsers;
  /** Override the request backend. Defaults to the real API client. */
  requester?: typeof sendFriendRequest;
  /** Maximum number of results to render. */
  limit?: number;
  /** Notify the page when a friend request succeeds, so it can refresh
   *  the friend list (or surface a toast). */
  onFriendRequestSent?: (info: {
    user: UserSearchResult;
    friendship: Friend;
  }) => void;
}

/**
 * Build the friend search panel and return its root element. The body
 * starts in an "idle" state ("Search to find friends to battle.") and
 * upgrades to results / empty / error as the user submits queries.
 */
export function renderFriendSearch(
  options: FriendSearchOptions = {},
): HTMLElement {
  const {
    searcher = searchUsers,
    requester = sendFriendRequest,
    limit = 10,
    onFriendRequestSent,
  } = options;

  const root = document.createElement("section");
  root.className = "friends-search";
  root.setAttribute("aria-label", "Find friends");

  // ---- Header --------------------------------------------------------------
  const header = document.createElement("header");
  header.className = "friends-search__header";

  const heading = document.createElement("h2");
  heading.className = "friends-search__title";
  heading.textContent = "Find friends";

  const subtitle = document.createElement("p");
  subtitle.className = "friends-search__subtitle";
  subtitle.textContent = "Search by handle or display name to invite someone.";

  header.append(heading, subtitle);

  // ---- Search form --------------------------------------------------------
  const form = document.createElement("form");
  form.className = "friends-search__form";
  // `noValidate` because we run our own normalization on the query and
  // an empty query is handled by `searcher` (no fetch, empty results).
  form.noValidate = true;
  form.setAttribute("role", "search");

  const inputId = "friends-search-input";

  const label = document.createElement("label");
  label.className = "friends-search__label";
  label.htmlFor = inputId;
  label.textContent = "Search users";

  const input = document.createElement("input");
  input.className = "friends-search__input";
  input.id = inputId;
  input.type = "search";
  input.name = "q";
  input.placeholder = "@handle or name";
  input.autocomplete = "off";
  // `inputMode=search` so mobile keyboards swap Enter → "Search".
  input.inputMode = "search";
  input.setAttribute("spellcheck", "false");
  input.maxLength = 80;

  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "friends-search__submit";
  submit.textContent = "Search";

  form.append(label, input, submit);

  // ---- Body (swappable) --------------------------------------------------
  const body = document.createElement("div");
  body.className = "friends-search__body";
  body.setAttribute("role", "status");
  body.setAttribute("aria-live", "polite");
  body.append(renderIdle());

  root.append(header, form, body);

  // Track the in-flight search so the user pressing Enter twice quickly
  // doesn't race two responses into the body.
  let activeController: AbortController | null = null;

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const raw = input.value;
    const normalized = normalizeSearchQuery(raw);
    if (normalized.length === 0) {
      body.replaceChildren(renderIdleHint());
      return;
    }
    void runSearch(normalized);
  });

  async function runSearch(query: string): Promise<void> {
    // Cancel any in-flight search before kicking off a new one.
    activeController?.abort();
    const controller = new AbortController();
    activeController = controller;

    body.setAttribute("aria-busy", "true");
    body.replaceChildren(renderLoading());

    try {
      const results = await searcher({
        query,
        limit,
        signal: controller.signal,
      });
      // If a newer search has overtaken us, drop the result silently.
      if (controller.signal.aborted) return;
      body.setAttribute("aria-busy", "false");
      if (results.length === 0) {
        body.replaceChildren(renderNoResults(query));
        return;
      }
      body.replaceChildren(renderResults(results));
    } catch (cause) {
      if (controller.signal.aborted) return; // user re-submitted
      body.setAttribute("aria-busy", "false");
      body.replaceChildren(
        renderError((cause as Error)?.message ?? String(cause), () => {
          body.replaceChildren(renderLoading());
          void runSearch(query);
        }),
      );
    }
  }

  function renderResults(results: UserSearchResult[]): HTMLElement {
    const list = document.createElement("ul");
    list.className = "friends-search__results";
    list.setAttribute("aria-label", "Search results");

    for (const result of results) {
      list.append(renderResultRow(result));
    }
    return list;
  }

  function renderResultRow(result: UserSearchResult): HTMLLIElement {
    const item = document.createElement("li");
    item.className = "friends-search__result";
    item.dataset.userId = result.userId;

    const glyph = document.createElement("span");
    glyph.className = "friends-search__avatar";
    glyph.setAttribute("aria-hidden", "true");
    glyph.textContent = result.companion
      ? companionGlyph(result.companion.species)
      : "🐾";

    const identity = document.createElement("div");
    identity.className = "friends-search__identity";

    const name = document.createElement("p");
    name.className = "friends-search__result-label";
    name.textContent = userResultLabel(result);

    const meta = document.createElement("p");
    meta.className = "friends-search__result-meta";
    meta.textContent = buildResultMeta(result);

    identity.append(name, meta);

    const action = renderResultAction(result);

    item.append(glyph, identity, action);
    return item;
  }

  function renderResultAction(result: UserSearchResult): HTMLElement {
    // Already friends → muted label, no button.
    if (result.existingRelationship === "active") {
      const label = document.createElement("span");
      label.className = "friends-search__action-muted";
      label.textContent = "Already friends";
      return label;
    }

    // Existing outgoing invite → muted "Pending" label.
    if (result.existingRelationship === "pending_outgoing") {
      const label = document.createElement("span");
      label.className = "friends-search__action-muted";
      label.textContent = "Pending";
      return label;
    }

    // Incoming invite from this user → "Accept" placeholder until the
    // accept/decline endpoint lands. Disabled, with a tooltip so the
    // user can see the affordance is intentional.
    if (result.existingRelationship === "pending_incoming") {
      const button = document.createElement("button");
      button.type = "button";
      button.className =
        "friends-search__action friends-search__action--accept";
      button.textContent = "Accept";
      button.disabled = true;
      button.title = "Acceptance flow ships in the next sub-AC";
      return button;
    }

    // No relationship yet → "Add friend" button.
    const button = document.createElement("button");
    button.type = "button";
    button.className = "friends-search__action friends-search__action--add";
    button.textContent = "Add friend";
    button.setAttribute(
      "aria-label",
      `Send a friend request to ${userResultLabel(result)}`,
    );

    const status = document.createElement("p");
    status.className = "friends-search__action-status";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");

    const wrap = document.createElement("div");
    wrap.className = "friends-search__action-wrap";
    wrap.append(button, status);

    button.addEventListener("click", async () => {
      button.disabled = true;
      button.textContent = "Sending…";
      status.textContent = "";
      status.classList.remove("friends-search__action-status--error");
      try {
        const friendship = await requester({ userId: result.userId });
        button.textContent = "Invite sent";
        // Replace the button content with a non-interactive label so
        // the row clearly shows the outcome — but keep the wrap so the
        // status text below stays anchored.
        button.classList.add("friends-search__action--sent");
        // Reflect the new relationship in the row data so a follow-up
        // search re-render won't offer "Add friend" again.
        result.existingRelationship =
          friendship.relationship as FriendRelationshipStatus;
        onFriendRequestSent?.({ user: result, friendship });
      } catch (cause) {
        button.disabled = false;
        button.textContent = "Add friend";
        status.textContent =
          (cause as Error)?.message ?? "Couldn't send invite";
        status.classList.add("friends-search__action-status--error");
      }
    });

    return wrap;
  }

  return root;
}

// ---------------------------------------------------------------------------
// State renderers
// ---------------------------------------------------------------------------

function renderIdle(): HTMLElement {
  const wrap = document.createElement("p");
  wrap.className = "friends-search__placeholder";
  wrap.textContent =
    "Search for a handle or display name above to invite someone.";
  return wrap;
}

function renderIdleHint(): HTMLElement {
  // Distinct from `renderIdle` so users who hit Search with an empty
  // box get a nudge that explains what happened.
  const wrap = document.createElement("p");
  wrap.className = "friends-search__placeholder";
  wrap.textContent = "Type at least one character to search.";
  return wrap;
}

function renderLoading(): HTMLElement {
  const wrap = document.createElement("p");
  wrap.className = "friends-search__placeholder";
  wrap.textContent = "Searching…";
  return wrap;
}

function renderNoResults(query: string): HTMLElement {
  const wrap = document.createElement("p");
  wrap.className = "friends-search__placeholder";
  wrap.textContent = `No users matched “${query}”.`;
  return wrap;
}

function renderError(message: string, onRetry: () => void): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "friends-search__error";
  wrap.setAttribute("role", "alert");

  const text = document.createElement("p");
  text.className = "friends-search__error-text";
  text.textContent = `Search failed: ${message}`;

  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "friends-search__retry";
  retry.textContent = "Retry";
  retry.addEventListener("click", onRetry);

  wrap.append(text, retry);
  return wrap;
}

// ---------------------------------------------------------------------------
// Row helpers
// ---------------------------------------------------------------------------

function buildResultMeta(result: UserSearchResult): string {
  const parts: string[] = [];
  if (result.displayName && result.displayName.trim().length > 0) {
    parts.push(`@${result.handle}`);
  }
  if (result.companion) {
    parts.push(`${result.companion.name} · Lv ${result.companion.level}`);
  }
  return parts.join(" · ");
}
