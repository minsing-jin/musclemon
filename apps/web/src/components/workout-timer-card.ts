/**
 * Workout timer card.
 *
 * Sub-AC 2 of AC 30202:
 *   "Build the timer UI component on Web PWA that displays elapsed time and
 *    exposes start/stop controls wired to the timer hook."
 *
 * Sub-AC 4 of AC 30204 (this revision):
 *   "Wire submission result handling and XP feedback display into the timer
 *    component, including success/error states."
 *
 * The card is a render-once-then-subscribe view onto a `WorkoutTimer`:
 *
 *   * The big numeric label (`mm:ss` or `h:mm:ss`) is driven by the
 *     `WorkoutTimerView.elapsedMs` snapshot. While the timer is running,
 *     the hook re-emits on its internal tick cadence (default 250 ms),
 *     which keeps the label fresh without each subscriber owning its
 *     own `setInterval`.
 *   * Two primary controls: **Start** and **Stop**. Their disabled state
 *     mirrors the reducer's no-op rules — `start` is disabled while
 *     running so a duplicate click can't double-count, and `stop` is
 *     disabled before the timer has begun.
 *   * A tertiary **Reset** button gives the user an explicit way to clear
 *     a stopped session without leaving the dashboard. It is the only
 *     visible affordance for the reducer's `reset` action; we avoided
 *     adding pause/resume to keep the surface focused on Sub-AC 2's
 *     start/stop contract.
 *
 * Submission feedback (Sub-AC 4 of AC 30204):
 *   When the timer transitions to `stopped` with a verifiable session
 *   (positive duration + labelled exercise), the card auto-submits the
 *   verified session via `submitVerifiedTimerSession` and surfaces the
 *   outcome inline:
 *
 *     * `idle`        — no submission in flight; feedback panel hidden.
 *     * `submitting`  — "Submitting your workout…" + disabled controls
 *                       so a stray Start can't race the in-flight POST.
 *     * `success`     — "+N XP! …" with the new pet level / XP figures
 *                       echoed from the server. Triggers `onSubmitted`
 *                       so the dashboard can refresh the pet status card.
 *     * `error`       — error message + Retry button. The verified
 *                       session is preserved so Retry POSTs the *same*
 *                       payload (no duplicate-counting if the network
 *                       intermittently drops).
 *
 *   Auto-submit (rather than a manual "Submit" button) keeps the demo
 *   loop tight — the Seed exit condition counts the wall-clock from
 *   "verified workout" to "XP visible". A manual second click would add
 *   user-visible latency without raising trust: the timer-path proof is
 *   already final the moment the reducer transitions to `stopped`.
 *
 * Why this lives in `apps/web/src/components` (not `packages/shared`):
 *   The card is the first interactive surface for the timer hook. Once
 *   the desktop tray and mobile companion sub-ACs land they will share
 *   the underlying `WorkoutTimer` (already a drop-in candidate for the
 *   shared package — see the comment on `workout-timer.ts`) but each
 *   surface needs its own platform-native presentation. Mirroring the
 *   convention set by `pet-status-card.ts` and `session-history-list.ts`,
 *   this component is a pure render function returning an `HTMLElement`.
 *
 * Privacy / verification mapping (Seed):
 *   * The card is *only* a UI for the timer-path verification, which is
 *     the lowest-trust verification method allowed by the Seed (button-
 *     only self-cert is forbidden, but timer + manual-check is permitted).
 *     Camera / wearable surfaces will arrive in their own sub-ACs.
 *   * No raw camera, microphone, or wearable bytes leave the device by
 *     way of this component. The submission helper only forwards the
 *     derived XP scalar — see `workout-submission.ts` for the wire shape.
 *
 * Domain mapping (Seed `MusclemonDomain`):
 *   * `workout_verification` (timer path) → label + Stop interaction
 *   * `exercise_type` (header / metadata) → optional via options
 *   * `xp_event` (workout-derived)         → success-state feedback panel
 */

import {
  createWorkoutTimer,
  formatTimerLabel,
  type WorkoutTimer,
  type WorkoutTimerView,
} from "../workout-timer";
import {
  exerciseGlyph,
  exerciseLabel,
  type ExerciseType,
} from "../workout-session";
import {
  submitVerifiedTimerSession,
  verifiedTimerSessionFromState,
  type SubmitWorkoutSessionResult,
  type VerifiedTimerSession,
  type WirePetStatus,
} from "../workout-submission";

// ---------------------------------------------------------------------------
// Submission lifecycle — pure helpers (testable in node env)
// ---------------------------------------------------------------------------

/**
 * Lifecycle of a single XP grant submission.
 *
 *   * `idle`        — no submission has been attempted, or the user has
 *                     reset the timer after a previous outcome was shown.
 *   * `submitting`  — POST is in flight; controls are temporarily disabled
 *                     so a duplicate Stop / Start can't race it.
 *   * `success`     — server accepted the grant; the new pet status is
 *                     held on the state for the feedback panel to render.
 *   * `error`       — submission failed (network / 4xx / 5xx / malformed
 *                     response). The original verified session is held so
 *                     Retry can POST the same payload without re-deriving.
 */
export type WorkoutSubmissionStatus =
  | "idle"
  | "submitting"
  | "success"
  | "error";

/** Discriminated union of the submission lifecycle. The same shape is
 *  consumed by `submissionFeedbackText` so the feedback panel never sees
 *  a "submitting state with a result attached" / similar broken combo. */
export type WorkoutSubmissionState =
  | { status: "idle" }
  | { status: "submitting"; session: VerifiedTimerSession }
  | { status: "success"; result: SubmitWorkoutSessionResult }
  | { status: "error"; message: string; session: VerifiedTimerSession };

/**
 * Render-ready strings for the feedback panel. Pulled out as a pure
 * function so the (DOM-bound) card can stay slim and so a node-env test
 * can pin the exact copy the user sees.
 *
 * Returns `null` for `idle` — the card uses that signal to hide the
 * feedback panel entirely rather than render an empty shell.
 */
export interface SubmissionFeedbackText {
  /** Headline copy — the first line of the panel. */
  title: string;
  /** Optional supporting copy — the second line, when present. */
  detail?: string;
  /** Whether the panel should render the Retry button. */
  showRetry: boolean;
  /** Visual variant — drives the panel's border/colour treatment. */
  variant: "info" | "success" | "error";
}

export function submissionFeedbackText(
  state: WorkoutSubmissionState,
): SubmissionFeedbackText | null {
  switch (state.status) {
    case "idle":
      return null;
    case "submitting":
      return {
        title: "Submitting your workout…",
        detail: `Granting XP for ${exerciseLabel(state.session.exerciseType)}.`,
        showRetry: false,
        variant: "info",
      };
    case "success": {
      const { xpAwarded, pet, session } = state.result;
      const lvlPart = `Lv ${pet.level} · ${pet.xp_in_current_level}/${pet.xp_to_next_level} XP`;
      return {
        title: `+${xpAwarded} XP earned!`,
        detail: `${pet.name} (${exerciseLabel(session.exerciseType)}) — ${lvlPart}`,
        showRetry: false,
        variant: "success",
      };
    }
    case "error":
      return {
        title: "Couldn't submit your workout.",
        detail: state.message,
        showRetry: true,
        variant: "error",
      };
  }
}

/**
 * One-line ARIA-live announcement for screen readers, derived from the
 * same state. Kept separate from the visible copy so the live region can
 * be terse (e.g. "Earned 30 XP") without dropping detail from the panel.
 */
export function submissionLiveAnnouncement(
  state: WorkoutSubmissionState,
): string {
  switch (state.status) {
    case "idle":
      return "";
    case "submitting":
      return "Submitting workout for XP.";
    case "success":
      return `Earned ${state.result.xpAwarded} XP.`;
    case "error":
      return `Workout submission failed: ${state.message}.`;
  }
}

// ---------------------------------------------------------------------------
// Card options
// ---------------------------------------------------------------------------

export interface WorkoutTimerCardOptions {
  /** Pre-built timer to bind to. The card subscribes for as long as it
   *  is mounted. When omitted the card creates its own timer (the common
   *  case for the dashboard). Tests pass an injected timer so the
   *  scheduler / clock can be deterministic. */
  timer?: WorkoutTimer;
  /** Exercise category recorded against the timer when the user clicks
   *  Start. Surfaces in the header so the card has visual identity even
   *  before any verification submission lands. */
  exerciseType?: ExerciseType;
  /** Optional target duration in ms passed through to `timer.start`.
   *  Useful for plank ("hold for 30s") and similar guided sets. */
  durationTargetMs?: number;
  /** Submission implementation — defaults to the real
   *  `submitVerifiedTimerSession` API client. Tests inject a stub so they
   *  don't have to monkey-patch global `fetch`; the desktop sub-AC can
   *  inject a Tauri-IPC variant when it lands. */
  submitImpl?: (
    session: VerifiedTimerSession,
  ) => Promise<SubmitWorkoutSessionResult>;
  /** Fired after a successful submission. The dashboard threads this
   *  through to refresh its pet status card without having to subscribe
   *  to the timer itself. Errors thrown by the callback are caught so a
   *  buggy listener can't corrupt the card's own state. */
  onSubmitted?: (result: SubmitWorkoutSessionResult) => void;
  /** Fired when a submission attempt fails. Optional — most callers can
   *  read the visible error panel; this exists so a dashboard-level
   *  toast / telemetry pipeline can opt in. */
  onSubmitError?: (error: Error) => void;
}

/** Element returned by `renderWorkoutTimerCard`, augmented with a tear-down
 *  hook so the host page can release the timer subscription (and tick
 *  interval, when the card created its own timer) on navigation. The
 *  property is intentionally optional from the consumer side: dashboards
 *  that never tear down can ignore it without compile errors. */
export interface WorkoutTimerCardElement extends HTMLElement {
  /** Unsubscribe from the timer. If the card *owns* its timer (no
   *  `options.timer` provided), this also calls `timer.destroy()` so the
   *  internal tick interval is cleared. Safe to call multiple times. */
  destroy(): void;
}

/**
 * Render the workout timer card and return its root element. The caller
 * is responsible for placement in the DOM and (optionally) calling
 * `destroy()` when the surface is unmounted.
 */
export function renderWorkoutTimerCard(
  options: WorkoutTimerCardOptions = {},
): WorkoutTimerCardElement {
  // ---- Timer wiring ------------------------------------------------------
  // When the caller didn't supply a timer we create our own and own its
  // lifecycle. `ownsTimer` decides whether `destroy()` should also call
  // `timer.destroy()` — externally owned timers must outlive the card.
  const ownsTimer = options.timer === undefined;
  const timer: WorkoutTimer = options.timer ?? createWorkoutTimer();
  const submitImpl = options.submitImpl ?? submitVerifiedTimerSession;

  // ---- Root --------------------------------------------------------------
  const root = document.createElement("section") as WorkoutTimerCardElement;
  root.className = "workout-timer-card";
  root.setAttribute("aria-label", "Workout timer");

  // ---- Header (exercise identity, when known) ----------------------------
  // The header is rendered unconditionally so the card has consistent
  // vertical rhythm regardless of whether an exercise type was provided.
  // When no type is set, we render generic copy rather than nothing.
  const header = document.createElement("header");
  header.className = "workout-timer-card__header";

  const glyph = document.createElement("span");
  glyph.className = "workout-timer-card__glyph";
  glyph.setAttribute("aria-hidden", "true"); // decorative — label below carries meaning
  glyph.textContent = options.exerciseType
    ? exerciseGlyph(options.exerciseType)
    : "⏱";

  const identity = document.createElement("div");
  identity.className = "workout-timer-card__identity";

  const title = document.createElement("h2");
  title.className = "workout-timer-card__title";
  title.textContent = options.exerciseType
    ? exerciseLabel(options.exerciseType)
    : "Workout timer";

  const subtitle = document.createElement("p");
  subtitle.className = "workout-timer-card__subtitle";
  subtitle.textContent =
    "Tap Start to begin a timed set. Stop when you're done.";

  identity.append(title, subtitle);
  header.append(glyph, identity);

  // ---- Elapsed display ---------------------------------------------------
  // The big number gets `aria-live="polite"` so screen readers periodically
  // announce the new elapsed value while the timer is running, but without
  // interrupting the user. We pair it with `role="timer"` for explicit
  // semantics in browsers that surface them.
  const display = document.createElement("p");
  display.className = "workout-timer-card__display";
  display.setAttribute("role", "timer");
  display.setAttribute("aria-live", "polite");
  display.setAttribute("aria-atomic", "true");
  display.textContent = formatTimerLabel(0);

  // Status caption — "Idle" / "Running" / "Paused" / "Stopped". Mostly for
  // sighted users; the live region above carries enough info on its own.
  const statusLabel = document.createElement("p");
  statusLabel.className = "workout-timer-card__status";
  statusLabel.textContent = "Idle";

  // ---- Controls ----------------------------------------------------------
  const controls = document.createElement("div");
  controls.className = "workout-timer-card__controls";

  const startBtn = document.createElement("button");
  startBtn.type = "button";
  startBtn.className =
    "workout-timer-card__btn workout-timer-card__btn--primary";
  startBtn.dataset.action = "start";
  startBtn.textContent = "Start";

  const stopBtn = document.createElement("button");
  stopBtn.type = "button";
  stopBtn.className = "workout-timer-card__btn workout-timer-card__btn--ghost";
  stopBtn.dataset.action = "stop";
  stopBtn.textContent = "Stop";

  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.className =
    "workout-timer-card__btn workout-timer-card__btn--muted";
  resetBtn.dataset.action = "reset";
  resetBtn.textContent = "Reset";

  controls.append(startBtn, stopBtn, resetBtn);

  // Wire actions through the imperative helpers on the timer hook so the
  // pure reducer remains the single source of truth.
  startBtn.addEventListener("click", () => {
    // Clear any prior outcome before starting a fresh set so the user
    // doesn't see "Earned 30 XP" hovering over a fresh timer.
    setSubmissionState({ status: "idle" });
    timer.start({
      exerciseType: options.exerciseType,
      durationTargetMs: options.durationTargetMs,
    });
  });
  stopBtn.addEventListener("click", () => {
    timer.stop();
  });
  resetBtn.addEventListener("click", () => {
    setSubmissionState({ status: "idle" });
    timer.reset();
  });

  // ---- Feedback panel ----------------------------------------------------
  // Hidden until a submission attempt begins (idle => `hidden = true`).
  // Driven entirely by `setSubmissionState` so the panel is always in
  // sync with the lifecycle the user is observing.
  const feedback = document.createElement("div");
  feedback.className = "workout-timer-card__feedback";
  feedback.dataset.testid = "workout-timer-feedback";
  feedback.hidden = true;
  // `role="status"` rather than `role="alert"`: the success path is the
  // common case and shouldn't interrupt screen reader output. The error
  // variant adds `role="alert"` dynamically so failures *do* steal focus.
  feedback.setAttribute("role", "status");
  feedback.setAttribute("aria-live", "polite");
  feedback.setAttribute("aria-atomic", "true");

  const feedbackTitle = document.createElement("p");
  feedbackTitle.className = "workout-timer-card__feedback-title";

  const feedbackDetail = document.createElement("p");
  feedbackDetail.className = "workout-timer-card__feedback-detail";

  const retryBtn = document.createElement("button");
  retryBtn.type = "button";
  retryBtn.className =
    "workout-timer-card__btn workout-timer-card__btn--ghost workout-timer-card__feedback-retry";
  retryBtn.textContent = "Retry";
  retryBtn.dataset.action = "retry";
  retryBtn.hidden = true;
  retryBtn.addEventListener("click", () => {
    if (submissionState.status !== "error") return;
    void runSubmission(submissionState.session);
  });

  // Off-screen live region carrying the terse announcement string. Kept
  // visually hidden via a CSS utility class so sighted users see only the
  // visible panel copy.
  const liveAnnouncement = document.createElement("span");
  liveAnnouncement.className = "workout-timer-card__sr-only";
  liveAnnouncement.setAttribute("aria-live", "polite");
  liveAnnouncement.setAttribute("aria-atomic", "true");

  feedback.append(feedbackTitle, feedbackDetail, retryBtn, liveAnnouncement);

  // ---- Submission state machine -----------------------------------------
  // The DOM is a projection of `submissionState`. Every state change goes
  // through `setSubmissionState` so the panel and live region can never
  // drift out of sync from the lifecycle.
  let submissionState: WorkoutSubmissionState = { status: "idle" };
  let lastSubmittedCompletedAt: number | undefined = undefined;

  function setSubmissionState(next: WorkoutSubmissionState): void {
    submissionState = next;
    applyFeedback(submissionState, {
      feedback,
      feedbackTitle,
      feedbackDetail,
      retryBtn,
      liveAnnouncement,
    });
    // Re-evaluate control disabled-state: while submitting, Start should
    // not be clickable (would race the in-flight POST and lose the result).
    applyControlsForState({
      submission: submissionState,
      view: timer.getView(),
      startBtn,
      stopBtn,
      resetBtn,
    });
  }

  // Apply the initial (idle) state synchronously so the panel starts
  // correctly hidden — without this the first frame would show the
  // empty default DOM nodes.
  applyFeedback(submissionState, {
    feedback,
    feedbackTitle,
    feedbackDetail,
    retryBtn,
    liveAnnouncement,
  });

  async function runSubmission(session: VerifiedTimerSession): Promise<void> {
    setSubmissionState({ status: "submitting", session });
    try {
      const result = await submitImpl(session);
      setSubmissionState({ status: "success", result });
      try {
        options.onSubmitted?.(result);
      } catch {
        // Swallow listener failures so a buggy dashboard callback can't
        // break the card's success display.
      }
    } catch (cause) {
      const message = (cause as Error)?.message ?? String(cause);
      setSubmissionState({ status: "error", message, session });
      try {
        options.onSubmitError?.(
          cause instanceof Error ? cause : new Error(message),
        );
      } catch {
        // See above.
      }
    }
  }

  // ---- Subscription ------------------------------------------------------
  // Subscribe *after* the controls are wired so the first synchronous emit
  // (delivered immediately on subscribe per the hook contract) paints the
  // initial state into a fully-built DOM tree.
  const unsubscribe = timer.subscribe((view) => {
    applyView({ view, display, statusLabel });
    applyControlsForState({
      submission: submissionState,
      view,
      startBtn,
      stopBtn,
      resetBtn,
    });

    // Auto-submit when the timer transitions to `stopped` with a verifiable
    // payload. We dedupe by `stoppedAt` so a re-emit (e.g. tick / re-render)
    // can't double-fire the POST. Subsequent stops with a *new* completedAt
    // (i.e. user pressed Start → Stop again) submit the new session.
    if (view.isStopped) {
      const state = timer.getState();
      const session = verifiedTimerSessionFromState(state);
      if (session === null) return;
      if (lastSubmittedCompletedAt === session.completedAt) return;
      lastSubmittedCompletedAt = session.completedAt;
      void runSubmission(session);
    } else if (view.isIdle) {
      // A reset wipes `stoppedAt`; allow a future stop to fire again.
      lastSubmittedCompletedAt = undefined;
    }
  });

  root.append(header, display, statusLabel, controls, feedback);

  let destroyed = false;
  root.destroy = () => {
    if (destroyed) return;
    destroyed = true;
    unsubscribe();
    if (ownsTimer) {
      timer.destroy();
    }
  };

  return root;
}

// ---------------------------------------------------------------------------
// View → DOM mutation
// ---------------------------------------------------------------------------

/**
 * Project a `WorkoutTimerView` onto the card's mutable nodes. Pulled out
 * so the subscribe callback stays a one-liner and so we keep all DOM
 * mutation in a single place — easier to audit when the visual language
 * changes.
 */
interface ApplyViewArgs {
  view: WorkoutTimerView;
  display: HTMLElement;
  statusLabel: HTMLElement;
}

function applyView(args: ApplyViewArgs): void {
  const { view, display, statusLabel } = args;

  display.textContent = formatTimerLabel(view.elapsedMs);
  statusLabel.textContent = statusCaption(view);

  // Mirror the status onto the data attribute so CSS can theme the card
  // (e.g. tint the border while running) without duplicating state.
  display.parentElement?.setAttribute("data-status", view.status);
}

/**
 * Apply disabled-state rules. Combines the reducer's no-op rules with the
 * submission lifecycle so a button that would be a no-op (or that would
 * race an in-flight POST) is also visually unavailable:
 *
 *   * Start  — disabled while running (would have been a no-op) and while
 *              a submission is in flight (would race the POST).
 *   * Stop   — disabled when idle / already stopped / submitting.
 *   * Reset  — disabled at the pristine initial state, or while a
 *              submission is in flight (so the user can't wipe the
 *              session that's about to grant XP).
 */
interface ApplyControlsArgs {
  submission: WorkoutSubmissionState;
  view: WorkoutTimerView;
  startBtn: HTMLButtonElement;
  stopBtn: HTMLButtonElement;
  resetBtn: HTMLButtonElement;
}

function applyControlsForState(args: ApplyControlsArgs): void {
  const { submission, view, startBtn, stopBtn, resetBtn } = args;
  const inFlight = submission.status === "submitting";

  startBtn.disabled = view.isRunning || inFlight;
  stopBtn.disabled = view.isIdle || view.isStopped || inFlight;
  resetBtn.disabled =
    inFlight ||
    (view.isIdle && view.elapsedMs === 0 && view.exerciseType === undefined);
}

/**
 * Write the submission state into the feedback panel. `idle` hides the
 * panel; every other state shows it with copy from
 * `submissionFeedbackText` and the appropriate variant class.
 */
interface ApplyFeedbackArgs {
  feedback: HTMLElement;
  feedbackTitle: HTMLElement;
  feedbackDetail: HTMLElement;
  retryBtn: HTMLButtonElement;
  liveAnnouncement: HTMLElement;
}

function applyFeedback(
  state: WorkoutSubmissionState,
  args: ApplyFeedbackArgs,
): void {
  const { feedback, feedbackTitle, feedbackDetail, retryBtn, liveAnnouncement } =
    args;
  const text = submissionFeedbackText(state);
  if (text === null) {
    feedback.hidden = true;
    feedback.removeAttribute("data-variant");
    feedback.removeAttribute("role");
    feedback.setAttribute("role", "status");
    feedbackTitle.textContent = "";
    feedbackDetail.textContent = "";
    retryBtn.hidden = true;
    liveAnnouncement.textContent = "";
    return;
  }

  feedback.hidden = false;
  feedback.setAttribute("data-variant", text.variant);
  // Errors get a louder live region (alert) so screen readers announce the
  // failure even mid-utterance. Success/info stay polite.
  feedback.setAttribute(
    "role",
    text.variant === "error" ? "alert" : "status",
  );
  feedbackTitle.textContent = text.title;
  feedbackDetail.textContent = text.detail ?? "";
  feedbackDetail.hidden = !text.detail;
  retryBtn.hidden = !text.showRetry;
  liveAnnouncement.textContent = submissionLiveAnnouncement(state);
}

/** Sentence-case status string for the small caption under the elapsed
 *  display. Kept exhaustive on purpose so a new status added to the union
 *  triggers a TypeScript error here. */
function statusCaption(view: WorkoutTimerView): string {
  switch (view.status) {
    case "idle":
      return "Idle";
    case "running":
      return "Running…";
    case "paused":
      return "Paused";
    case "stopped":
      return "Stopped";
  }
}

// Re-export the wire pet status type for consumers that thread the
// success result through their own UI without importing from the
// submission module directly.
export type { SubmitWorkoutSessionResult, VerifiedTimerSession, WirePetStatus };
