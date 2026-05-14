/**
 * Battle invitation modal — friend selection + asynchronous auto-battle
 * parameter configuration before sending an invite.
 *
 * Why a modal (and a `<dialog>`):
 *   The Friends list "Battle" button used to POST `/v1/matches`
 *   immediately. That works for a one-parameter invite but doesn't scale
 *   once the user can configure pacing, XP stakes, or a note. We use the
 *   native `<dialog>` element rather than a hand-rolled overlay so we
 *   inherit Esc-to-close, the inert background, focus trapping, and
 *   automatic ARIA dialog semantics. Browsers without `<dialog>` support
 *   (older Safari < 15.4) get a fallback that mounts the same content
 *   but absolutely-positions it; we never depend on `<dialog>`-only
 *   behavior for correctness.
 *
 * Two ways to open:
 *   1. From a friend row's "Battle" button — friend is pre-selected and
 *      the friend selector is collapsed into a header card.
 *   2. From a top-level "Start a battle" button on the Friends page —
 *      the user picks an active friend from a dropdown inside the modal.
 *
 * What gets configured:
 *   - **mode**: quick / standard / endurance (auto-battle pacing).
 *   - **stake**: none / small / large (XP wager — server resolves the
 *     exact amount from pet levels).
 *   - **message**: optional ≤200-char note. Trimmed before send.
 *
 * Privacy:
 *   The modal touches only friend metadata + the invite payload. It
 *   never touches the camera, never reads localStorage, and never
 *   uploads any media.
 */

import { initiateBattle } from "../friend-api";
import {
  BATTLE_MESSAGE_MAX_LENGTH,
  BATTLE_MODES,
  BATTLE_STAKES,
  type BattleMode,
  type BattleStake,
} from "../friend-api";
import {
  companionGlyph,
  friendLabel,
  type Friend,
} from "../friend";

export interface OpenBattleInviteModalOptions {
  /** Active friends with companions. Filtered defensively inside the
   *  modal — passing the full list is fine. */
  friends: Friend[];
  /** Friend pre-selected when the modal opens. Optional: when omitted
   *  the modal renders a friend picker first. */
  preselectedFriend?: Friend;
  /** Override the network call. Defaults to the real client. */
  battleInitiator?: typeof initiateBattle;
  /** Notified after a successful POST so the caller can surface a
   *  confirmation toast / refresh the friend list. */
  onBattleStarted?: (info: {
    friend: Friend;
    matchId: string;
    mode: BattleMode;
    stake: BattleStake;
  }) => void;
  /** Optional callback fired after the modal is closed (regardless of
   *  whether a battle was started). Useful for restoring focus to the
   *  trigger element. */
  onClose?: () => void;
  /** Mount target. Defaults to `document.body` so the dialog escapes
   *  the page's stacking context. */
  mountTarget?: HTMLElement;
}

/** Imperative entry point — opens the modal and returns a handle so the
 *  caller can close it programmatically (e.g. on route change). */
export interface BattleInviteModalHandle {
  /** Close the dialog and clean up. Idempotent. */
  close(): void;
  /** Root dialog element, exposed so callers can read `.open` etc.
   *  Treat as read-only. */
  readonly element: HTMLDialogElement;
}

/**
 * Open the battle invite modal. Returns a handle the caller can use to
 * close it programmatically. Each call mounts a fresh element — multiple
 * concurrent modals are not supported (and not useful) so callers
 * should avoid double-opening.
 */
export function openBattleInviteModal(
  options: OpenBattleInviteModalOptions,
): BattleInviteModalHandle {
  const {
    friends,
    preselectedFriend,
    battleInitiator = initiateBattle,
    onBattleStarted,
    onClose,
    mountTarget = document.body,
  } = options;

  // Only active friends with a companion are battleable. Filter
  // defensively so a caller can pass the full list without thinking
  // about it. We keep the original array order so the dropdown matches
  // the friend list above.
  const eligible = friends.filter(
    (f) => f.relationship === "active" && f.companion,
  );

  const dialog = document.createElement("dialog");
  dialog.className = "battle-modal";
  dialog.setAttribute("aria-labelledby", "battle-modal-title");
  dialog.setAttribute("aria-describedby", "battle-modal-desc");

  // We hold the current selection in a closure so the friend selector
  // and the submit handler share state without re-reading the DOM.
  // `null` means "no friend chosen yet" — the submit button is disabled
  // in that state.
  let selected: Friend | null =
    preselectedFriend && isEligible(preselectedFriend) ? preselectedFriend : null;

  // ---- Header --------------------------------------------------------------
  const header = document.createElement("header");
  header.className = "battle-modal__header";

  const eyebrow = document.createElement("p");
  eyebrow.className = "battle-modal__eyebrow";
  eyebrow.textContent = "Async auto-battle";

  const title = document.createElement("h2");
  title.id = "battle-modal-title";
  title.className = "battle-modal__title";
  title.textContent = "Send a battle invitation";

  const desc = document.createElement("p");
  desc.id = "battle-modal-desc";
  desc.className = "battle-modal__desc";
  desc.textContent =
    "Choose a friend, set the pacing and stakes, then send. The match runs server-side and you'll get a notification when it resolves.";

  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "battle-modal__close";
  closeButton.setAttribute("aria-label", "Close battle invitation");
  closeButton.textContent = "✕";
  closeButton.addEventListener("click", () => handle.close());

  header.append(eyebrow, title, desc, closeButton);

  // ---- Body: form ---------------------------------------------------------
  const form = document.createElement("form");
  form.className = "battle-modal__form";
  form.method = "dialog"; // graceful fallback if JS submit handler fails
  form.noValidate = true;

  // Friend section: either a card (preselected) or a select dropdown.
  const friendField = document.createElement("div");
  friendField.className = "battle-modal__field battle-modal__field--friend";

  const friendLegend = document.createElement("p");
  friendLegend.className = "battle-modal__legend";
  friendLegend.textContent = "Opponent";

  friendField.append(friendLegend);

  // We need a stable ref to the friend-summary card so we can update it
  // when the user changes selection from the dropdown.
  const friendSummary = document.createElement("div");
  friendSummary.className = "battle-modal__friend-summary";
  friendSummary.setAttribute("role", "status");
  friendSummary.setAttribute("aria-live", "polite");

  if (preselectedFriend && isEligible(preselectedFriend)) {
    // Pre-selected path: render a static card and skip the dropdown.
    friendField.append(renderFriendSummary(preselectedFriend, friendSummary));
  } else {
    // Picker path: render a select with eligible friends. If there are
    // none, render an empty-state with a deep link back to the friend
    // list so the user can add someone first.
    if (eligible.length === 0) {
      const empty = document.createElement("p");
      empty.className = "battle-modal__empty";
      empty.textContent =
        "You don't have any active friends with a pet yet. Add a friend to start your first battle.";
      friendField.append(empty);
    } else {
      const selectId = "battle-modal-friend";
      const label = document.createElement("label");
      label.className = "battle-modal__select-label";
      label.htmlFor = selectId;
      label.textContent = "Pick a friend";

      const select = document.createElement("select");
      select.id = selectId;
      select.className = "battle-modal__select";
      select.required = true;

      // Lead with a placeholder option so the dropdown can start with
      // no selection — keeps the submit button disabled until the user
      // explicitly picks someone.
      const placeholder = document.createElement("option");
      placeholder.value = "";
      placeholder.textContent = "Select a friend…";
      placeholder.disabled = true;
      placeholder.selected = true;
      select.append(placeholder);

      for (const f of eligible) {
        const option = document.createElement("option");
        option.value = f.id;
        // Companion is guaranteed by the eligibility filter.
        option.textContent = `${friendLabel(f)} · ${f.companion!.name} (Lv ${f.companion!.level})`;
        select.append(option);
      }

      select.addEventListener("change", () => {
        const next = eligible.find((f) => f.id === select.value) ?? null;
        selected = next;
        renderFriendSummary(next, friendSummary);
        updateSubmitState();
      });

      friendField.append(label, select, friendSummary);
    }
  }

  // ---- Mode (radio group) -------------------------------------------------
  const modeField = renderRadioGroup({
    name: "mode",
    legend: "Pacing",
    helper:
      "Quick = 1 round · Standard = best of 3 · Endurance = best of 5",
    options: BATTLE_MODES.map((mode) => ({
      value: mode,
      label: modeLabel(mode),
      description: modeDescription(mode),
    })),
    defaultValue: "standard",
  });

  // ---- Stake (radio group) ------------------------------------------------
  const stakeField = renderRadioGroup({
    name: "stake",
    legend: "XP stake",
    helper:
      "Friendly battles don't move XP. Stakes are paid out from the loser's level XP.",
    options: BATTLE_STAKES.map((stake) => ({
      value: stake,
      label: stakeLabel(stake),
      description: stakeDescription(stake),
    })),
    defaultValue: "none",
  });

  // ---- Optional message --------------------------------------------------
  const messageField = document.createElement("div");
  messageField.className = "battle-modal__field";

  const messageLabel = document.createElement("label");
  messageLabel.className = "battle-modal__legend";
  messageLabel.htmlFor = "battle-modal-message";
  messageLabel.textContent = "Note (optional)";

  const messageInput = document.createElement("textarea");
  messageInput.id = "battle-modal-message";
  messageInput.className = "battle-modal__textarea";
  messageInput.name = "message";
  messageInput.maxLength = BATTLE_MESSAGE_MAX_LENGTH;
  messageInput.placeholder = "Trash talk, encouragement, or just a 👋";
  messageInput.rows = 2;

  const counter = document.createElement("p");
  counter.className = "battle-modal__counter";
  counter.setAttribute("aria-live", "polite");
  counter.textContent = `0 / ${BATTLE_MESSAGE_MAX_LENGTH}`;

  messageInput.addEventListener("input", () => {
    counter.textContent = `${messageInput.value.length} / ${BATTLE_MESSAGE_MAX_LENGTH}`;
  });

  messageField.append(messageLabel, messageInput, counter);

  // ---- Footer (status + actions) -----------------------------------------
  const footer = document.createElement("footer");
  footer.className = "battle-modal__footer";

  const status = document.createElement("p");
  status.className = "battle-modal__status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");

  const actions = document.createElement("div");
  actions.className = "battle-modal__actions";

  const cancelButton = document.createElement("button");
  cancelButton.type = "button";
  cancelButton.className = "battle-modal__btn battle-modal__btn--ghost";
  cancelButton.textContent = "Cancel";
  cancelButton.addEventListener("click", () => handle.close());

  const submitButton = document.createElement("button");
  submitButton.type = "submit";
  submitButton.className = "battle-modal__btn battle-modal__btn--primary";
  submitButton.textContent = "Send invitation";

  actions.append(cancelButton, submitButton);
  footer.append(status, actions);

  form.append(friendField, modeField, stakeField, messageField, footer);
  dialog.append(header, form);

  // ---- Submit -------------------------------------------------------------
  // Lifecycle of the submit button maps to a state machine:
  //   idle      → "Send invitation"
  //   loading   → spinner + "Sending…", form disabled
  //   success   → "✓ Match queued", auto-close after a beat
  //   error     → original label restored, retry hint above the button
  // We hold the current state in a closure so retries can roll back to
  // idle without re-reading classes off the DOM.
  let submitting = false;
  type SubmitPhase = "idle" | "loading" | "success" | "error";
  let phase: SubmitPhase = "idle";
  const SUBMIT_LABEL = submitButton.textContent ?? "Send invitation";

  // Visual loading indicator — a tiny spinner that piggybacks on the
  // submit button so the user has an unmistakable "something is
  // happening" cue without us tearing down the button. Hidden by
  // default; toggled via `[hidden]`.
  const spinner = document.createElement("span");
  spinner.className = "battle-modal__spinner";
  spinner.setAttribute("aria-hidden", "true");
  spinner.hidden = true;
  submitButton.prepend(spinner);

  function setPhase(next: SubmitPhase, message = ""): void {
    phase = next;
    // Reset the styling state then opt back in. Avoids stale classes
    // bleeding between phases (e.g. a success after an error retry).
    status.classList.remove(
      "battle-modal__status--error",
      "battle-modal__status--success",
      "battle-modal__status--loading",
    );
    dialog.classList.remove(
      "battle-modal--loading",
      "battle-modal--success",
      "battle-modal--error",
    );
    status.textContent = message;

    switch (next) {
      case "idle":
        spinner.hidden = true;
        submitButton.disabled = selected === null;
        cancelButton.disabled = false;
        submitButton.textContent = SUBMIT_LABEL;
        submitButton.prepend(spinner);
        return;
      case "loading":
        spinner.hidden = false;
        submitButton.disabled = true;
        cancelButton.disabled = true;
        submitButton.textContent = "Sending…";
        submitButton.prepend(spinner);
        status.classList.add("battle-modal__status--loading");
        dialog.classList.add("battle-modal--loading");
        return;
      case "success":
        spinner.hidden = true;
        submitButton.disabled = true;
        cancelButton.disabled = true;
        submitButton.textContent = "✓ Match queued";
        status.classList.add("battle-modal__status--success");
        dialog.classList.add("battle-modal--success");
        return;
      case "error":
        spinner.hidden = true;
        submitButton.disabled = false;
        cancelButton.disabled = false;
        submitButton.textContent = SUBMIT_LABEL;
        submitButton.prepend(spinner);
        status.classList.add("battle-modal__status--error");
        dialog.classList.add("battle-modal--error");
        return;
    }
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submitting) return;
    if (!selected) {
      setPhase("error", "Pick a friend before sending.");
      return;
    }

    const formData = new FormData(form);
    const mode = (formData.get("mode") as BattleMode | null) ?? "standard";
    const stake = (formData.get("stake") as BattleStake | null) ?? "none";
    const rawMessage = (formData.get("message") as string | null) ?? "";
    const message = rawMessage.trim();

    submitting = true;
    setPhase("loading", "Sending invitation…");

    try {
      const { matchId } = await battleInitiator({
        friendshipId: selected.id,
        mode,
        stake,
        message: message.length > 0 ? message : undefined,
      });
      // Show an in-modal confirmation for a beat before closing — gives
      // the user a clear "it worked" signal even when the network call
      // resolves so fast that a toast feels disconnected from their
      // click. The page-level `onBattleStarted` runs immediately so the
      // toast/refresh kicks off in parallel; only the visual close is
      // delayed.
      const friend = selected;
      setPhase("success", `Match queued — Match #${shortMatchId(matchId)}`);
      onBattleStarted?.({
        friend,
        matchId,
        mode,
        stake,
      });
      // The delay is short enough that users can't sensibly interact
      // with the modal during it (everything is disabled), but long
      // enough that the success message registers. Tests can override
      // by passing their own initiator that resolves synchronously and
      // observing the success class before the timer fires.
      setTimeout(() => {
        handle.close();
      }, 900);
    } catch (cause) {
      submitting = false;
      setPhase(
        "error",
        (cause as Error)?.message ?? "Couldn't send invitation. Try again.",
      );
    }
  });

  // ---- Mount + open ------------------------------------------------------
  mountTarget.append(dialog);

  function updateSubmitState(): void {
    // Only the idle phase reflects the picker's enabled/disabled state
    // — loading/success/error own the submit button until the phase
    // changes back via `setPhase("idle")`.
    if (phase !== "idle") return;
    submitButton.disabled = selected === null;
  }
  updateSubmitState();

  // Native dialog close (Esc, form-method=dialog) → run our cleanup so
  // the caller's `onClose` is honored uniformly.
  let closed = false;
  const handleNativeClose = (): void => {
    if (closed) return;
    closed = true;
    dialog.removeEventListener("close", handleNativeClose);
    dialog.remove();
    onClose?.();
  };
  dialog.addEventListener("close", handleNativeClose);

  // Some browsers (e.g. older Safari) lack `showModal`. Fall back to
  // `open = true` which renders the dialog non-modally — good enough as
  // a degraded experience without breaking the flow.
  if (typeof dialog.showModal === "function") {
    try {
      dialog.showModal();
    } catch {
      dialog.open = true;
    }
  } else {
    dialog.open = true;
  }

  // Defer focus until after the dialog paints so the focus ring lands
  // on the right control. Preselected: focus the mode group's first
  // option. Picker mode: focus the select.
  queueMicrotask(() => {
    const focusTarget = preselectedFriend
      ? modeField.querySelector<HTMLInputElement>('input[name="mode"]:checked')
      : friendField.querySelector<HTMLSelectElement>("select");
    focusTarget?.focus();
  });

  const handle: BattleInviteModalHandle = {
    close(): void {
      if (closed) return;
      // Prefer native close; the `close` listener runs cleanup.
      if (typeof dialog.close === "function" && dialog.open) {
        dialog.close();
      } else {
        handleNativeClose();
      }
    },
    get element() {
      return dialog;
    },
  };

  return handle;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isEligible(friend: Friend): boolean {
  return friend.relationship === "active" && !!friend.companion;
}

/** Compact match id for the modal's success line — matches the format
 *  used by the friends-page toast so users see consistent identifiers. */
function shortMatchId(id: string): string {
  return id.length <= 6 ? id : `${id.slice(0, 5)}…`;
}

/** Replace the contents of a friend-summary card with the latest pick.
 *  Pass `null` to render an empty-state placeholder. Returns the
 *  same element so callers can chain the first call into `.append`. */
function renderFriendSummary(
  friend: Friend | null,
  target: HTMLElement,
): HTMLElement {
  target.replaceChildren();
  if (!friend || !friend.companion) {
    const hint = document.createElement("p");
    hint.className = "battle-modal__friend-empty";
    hint.textContent = "No friend selected yet.";
    target.append(hint);
    return target;
  }

  const glyph = document.createElement("span");
  glyph.className = "battle-modal__friend-glyph";
  glyph.setAttribute("aria-hidden", "true");
  glyph.textContent = companionGlyph(friend.companion.species);

  const identity = document.createElement("div");
  identity.className = "battle-modal__friend-identity";

  const name = document.createElement("p");
  name.className = "battle-modal__friend-name";
  name.textContent = friendLabel(friend);

  const meta = document.createElement("p");
  meta.className = "battle-modal__friend-meta";
  meta.textContent = `${friend.companion.name} · Lv ${friend.companion.level}`;

  identity.append(name, meta);
  target.append(glyph, identity);
  return target;
}

interface RadioOption<T extends string> {
  value: T;
  label: string;
  description: string;
}

interface RadioGroupSpec<T extends string> {
  name: string;
  legend: string;
  helper: string;
  options: RadioOption<T>[];
  defaultValue: T;
}

function renderRadioGroup<T extends string>(
  spec: RadioGroupSpec<T>,
): HTMLFieldSetElement {
  const fieldset = document.createElement("fieldset");
  fieldset.className = "battle-modal__field battle-modal__field--radio";

  const legend = document.createElement("legend");
  legend.className = "battle-modal__legend";
  legend.textContent = spec.legend;
  fieldset.append(legend);

  if (spec.helper) {
    const helper = document.createElement("p");
    helper.className = "battle-modal__helper";
    helper.textContent = spec.helper;
    fieldset.append(helper);
  }

  const list = document.createElement("div");
  list.className = "battle-modal__radio-list";

  for (const option of spec.options) {
    const id = `battle-modal-${spec.name}-${option.value}`;
    const wrap = document.createElement("label");
    wrap.className = "battle-modal__radio";
    wrap.htmlFor = id;

    const input = document.createElement("input");
    input.type = "radio";
    input.name = spec.name;
    input.id = id;
    input.value = option.value;
    if (option.value === spec.defaultValue) {
      input.checked = true;
    }

    const text = document.createElement("span");
    text.className = "battle-modal__radio-text";

    const labelText = document.createElement("span");
    labelText.className = "battle-modal__radio-label";
    labelText.textContent = option.label;

    const descText = document.createElement("span");
    descText.className = "battle-modal__radio-desc";
    descText.textContent = option.description;

    text.append(labelText, descText);
    wrap.append(input, text);
    list.append(wrap);
  }

  fieldset.append(list);
  return fieldset;
}

function modeLabel(mode: BattleMode): string {
  switch (mode) {
    case "quick":
      return "Quick";
    case "standard":
      return "Standard";
    case "endurance":
      return "Endurance";
  }
}

function modeDescription(mode: BattleMode): string {
  switch (mode) {
    case "quick":
      return "1 round · ~10 s";
    case "standard":
      return "Best of 3 · ~30 s";
    case "endurance":
      return "Best of 5 · ~60 s";
  }
}

function stakeLabel(stake: BattleStake): string {
  switch (stake) {
    case "none":
      return "Friendly";
    case "small":
      return "Small";
    case "large":
      return "Large";
  }
}

function stakeDescription(stake: BattleStake): string {
  switch (stake) {
    case "none":
      return "No XP changes hands";
    case "small":
      return "Loser pays ~10% level XP";
    case "large":
      return "Loser pays ~25% level XP";
  }
}
