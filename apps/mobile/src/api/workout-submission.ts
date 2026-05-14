/**
 * Verified-workout submission state machine.
 *
 * Implements Sub-AC 3 of AC 40003: when the camera screen finishes
 * counting reps, this module owns the submitting → success / error
 * lifecycle that the UI binds to. The HTTP seam is in `./client.ts`;
 * the camera screen owns the visible overlay. This module is the
 * glue: it normalises retries, surfaces a single state object the
 * UI re-renders against, and keeps the logic pure enough to unit-test.
 *
 * Why it's its own module (not just a `useState` in the screen):
 *
 *   * The state machine has more transitions than fit cleanly in a
 *     few `useState` hooks (idle / submitting / success / error /
 *     retrying / cancelled). Keeping it in one reducer makes the
 *     transitions obvious and tests deterministic.
 *   * Tests for the camera screen would need React Native's renderer;
 *     by exposing a plain `createSubmissionController(...)`, the
 *     entire submit / retry / success path is exercised in vitest
 *     under Node with no RN runtime.
 *   * Future iterations (the planned `/v1/workout-sessions` POST,
 *     and the wearable-sync path) reuse the same lifecycle; the
 *     reducer here is the single place to evolve.
 *
 * Privacy / verification mapping (Seed):
 *
 *   * The `verification` field on the input is whichever non-button
 *     proof was used (timer / camera_pose / wearable). The Seed
 *     forbids button-only self-cert; this module's input type does
 *     not allow it.
 *   * No camera frames or wearable raw bytes flow through this
 *     module. It only forwards the rep total + verification method.
 */

import {
  ApiError,
  type MobileApiClient,
  type VerifiedWorkoutInput,
  type WirePetStatus,
} from "./client";

// ---------------------------------------------------------------------------
// State machine
// ---------------------------------------------------------------------------

export type SubmissionStatus =
  /** No submission has been attempted yet, or the submission was reset
   *  after a success / error. The UI shows the "Submit reps" CTA. */
  | "idle"
  /** A submission is in flight. The UI shows the spinner overlay and
   *  disables the Cancel/Done buttons that would mutate the result. */
  | "submitting"
  /** The submission resolved successfully. `result` carries the new
   *  pet status from the backend. The UI shows the "+XP" toast and
   *  routes the user back to Home. */
  | "success"
  /** The submission failed. `error` carries the typed `ApiError`. The
   *  UI shows the error banner with a Retry button when the error is
   *  retryable. */
  | "error";

export interface SubmissionState {
  status: SubmissionStatus;
  /** The most recent submission input — preserved across retries so
   *  Retry resubmits the same payload. Null only in the bare initial
   *  state. */
  input: VerifiedWorkoutInput | null;
  /** The pre-computed XP grant for the input. Surfaced to the UI so
   *  the success toast can render "+100 XP" without waiting for the
   *  network response. Always >= 0. */
  pendingXp: number;
  /** Populated after `success`. Cleared on the next `submitting`. */
  result: WirePetStatus | null;
  /** Populated after `error`. Cleared on the next `submitting`. */
  error: ApiError | null;
  /** How many submission attempts have been made for the current
   *  input (counts the original submit and every Retry). Useful for
   *  a "tried 3 times" debug line and for capping auto-retry. */
  attempt: number;
}

/** Initial state when no submission is queued. */
export const INITIAL_SUBMISSION_STATE: SubmissionState = Object.freeze({
  status: "idle",
  input: null,
  pendingXp: 0,
  result: null,
  error: null,
  attempt: 0,
});

export type SubmissionAction =
  /** A new submit was kicked off. Records the input, clears any prior
   *  result/error, and increments the attempt counter. The transition
   *  out of "submitting" comes from `resolve` or `reject`. */
  | {
      type: "submit";
      input: VerifiedWorkoutInput;
      pendingXp: number;
    }
  /** Submission resolved successfully. */
  | { type: "resolve"; result: WirePetStatus }
  /** Submission failed. */
  | { type: "reject"; error: ApiError }
  /** Wipe back to idle. Used by the screen's "Done" button after a
   *  success and by the host when navigating away. */
  | { type: "reset" };

/**
 * Pure reducer for the submission lifecycle. Same convention as the
 * other reducers in this codebase (web `workout-timer.ts`, shared
 * `idle-trigger.ts`, `snooze.ts`): no-op transitions return the same
 * state reference so a subscribe wrapper can cheaply skip notifying.
 */
export function reduceSubmission(
  prev: SubmissionState,
  action: SubmissionAction,
): SubmissionState {
  switch (action.type) {
    case "submit": {
      // A submit while already submitting is a no-op (debounce duplicate
      // taps). The retry path always goes via reset → submit or via
      // the controller's `retry()` which routes here only after the
      // in-flight request resolved.
      if (prev.status === "submitting") return prev;
      const isRetryOfSameInput =
        prev.input !== null && areInputsEqual(prev.input, action.input);
      return {
        status: "submitting",
        input: action.input,
        pendingXp: action.pendingXp,
        result: null,
        error: null,
        attempt: isRetryOfSameInput ? prev.attempt + 1 : 1,
      };
    }
    case "resolve": {
      if (prev.status !== "submitting") return prev;
      return {
        ...prev,
        status: "success",
        result: action.result,
        error: null,
      };
    }
    case "reject": {
      if (prev.status !== "submitting") return prev;
      return {
        ...prev,
        status: "error",
        result: null,
        error: action.error,
      };
    }
    case "reset": {
      if (
        prev.status === "idle" &&
        prev.input === null &&
        prev.result === null &&
        prev.error === null &&
        prev.attempt === 0
      ) {
        return prev;
      }
      return { ...INITIAL_SUBMISSION_STATE };
    }
  }
}

function areInputsEqual(
  a: VerifiedWorkoutInput,
  b: VerifiedWorkoutInput,
): boolean {
  return (
    a.exercise === b.exercise &&
    a.reps === b.reps &&
    a.verification === b.verification &&
    a.durationMs === b.durationMs &&
    a.completedAtMs === b.completedAtMs &&
    a.clientWorkoutId === b.clientWorkoutId
  );
}

// ---------------------------------------------------------------------------
// View helpers
// ---------------------------------------------------------------------------

export interface SubmissionView {
  status: SubmissionStatus;
  pendingXp: number;
  result: WirePetStatus | null;
  /** Short error message suitable for the banner. Empty string when
   *  no error is active. */
  errorMessage: string;
  /** Whether the current error is retryable (network / 5xx). False
   *  when there is no error or the error is fatal (auth / 4xx /
   *  malformed). */
  canRetry: boolean;
  /** Whether the spinner / "submitting" overlay should be shown. */
  isSubmitting: boolean;
  /** Number of attempts (1 = first try). 0 when idle. */
  attempt: number;
}

/** Lift a state to a UI-friendly view. The view is what the camera
 *  screen renders; keeping the projection here means the screen
 *  contains no business logic — it just maps statuses to widgets. */
export function selectSubmissionView(state: SubmissionState): SubmissionView {
  return {
    status: state.status,
    pendingXp: state.pendingXp,
    result: state.result,
    errorMessage: state.error?.describe() ?? "",
    canRetry: state.error?.retryable === true,
    isSubmitting: state.status === "submitting",
    attempt: state.attempt,
  };
}

// ---------------------------------------------------------------------------
// Controller — wraps the reducer + the API client
// ---------------------------------------------------------------------------

export type SubmissionListener = (view: SubmissionView) => void;

export interface SubmissionController {
  /** Subscribe to view updates. The current view is delivered
   *  immediately on subscription. Returns an unsubscribe function. */
  subscribe(listener: SubmissionListener): () => void;
  /** Submit a verified workout. The promise resolves with the new
   *  pet status on success and *rejects with an `ApiError`* on
   *  failure (the controller still updates its internal state to
   *  `error` — the throw lets the caller `await` if they want
   *  imperative flow). Calling `submit` again while a submission
   *  is in flight is a no-op (duplicate-tap protection). */
  submit(input: VerifiedWorkoutInput): Promise<WirePetStatus>;
  /** Retry the most recent submission. Equivalent to calling
   *  `submit` with the last input, except it re-uses the
   *  pre-computed XP grant and increments the attempt counter
   *  rather than restarting it. Throws if there is no prior input
   *  (e.g. retry tapped after `reset`). */
  retry(): Promise<WirePetStatus>;
  /** Wipe back to idle. Used by the screen's "Done" button after a
   *  success and by the host when navigating away. */
  reset(): void;
  /** Current state snapshot — handy for assertions in tests. */
  getState(): SubmissionState;
  /** Current view — handy for reading once without subscribing. */
  getView(): SubmissionView;
  /** Tear down. Aborts any in-flight request, clears subscribers,
   *  and prevents future state changes. Idempotent. */
  destroy(): void;
}

export interface CreateSubmissionControllerOptions {
  /** Backend client. Required — produced by `createMobileApiClient`. */
  client: MobileApiClient;
  /** Initial state. Defaults to `INITIAL_SUBMISSION_STATE`. */
  initial?: SubmissionState;
  /** Override `AbortController` — used by tests with fake timers. */
  abortControllerImpl?: typeof AbortController;
}

/** Build a submission controller with subscribe / submit / retry /
 *  reset semantics. The pure reducer is the single source of truth;
 *  the controller is a thin bridge that dispatches actions and
 *  re-emits the derived view. */
export function createSubmissionController(
  options: CreateSubmissionControllerOptions,
): SubmissionController {
  const ACImpl = options.abortControllerImpl ?? AbortController;
  let state: SubmissionState = options.initial ?? INITIAL_SUBMISSION_STATE;
  const listeners = new Set<SubmissionListener>();
  let inFlight: AbortController | null = null;
  let destroyed = false;

  function emit(): void {
    if (destroyed) return;
    if (listeners.size === 0) return;
    const view = selectSubmissionView(state);
    for (const listener of listeners) listener(view);
  }

  function dispatch(action: SubmissionAction): void {
    if (destroyed) return;
    const next = reduceSubmission(state, action);
    if (next === state) return;
    state = next;
    emit();
  }

  async function runSubmission(
    input: VerifiedWorkoutInput,
  ): Promise<WirePetStatus> {
    if (destroyed) {
      throw new ApiError("client", "Submission controller is destroyed");
    }
    if (state.status === "submitting") {
      // Duplicate-tap guard — return the in-flight promise's resolution
      // by polling the next emit. Simpler approach: throw a typed error
      // so the caller can ignore it. The reducer also no-ops the
      // dispatch.
      throw new ApiError("client", "A submission is already in flight");
    }
    const pendingXp = options.client.computeXpGrant(input);
    dispatch({ type: "submit", input, pendingXp });

    const controller = new ACImpl();
    inFlight = controller;
    try {
      const result = await options.client.submitVerifiedWorkout(
        input,
        controller.signal,
      );
      if (destroyed) {
        throw new ApiError("client", "Submission controller was destroyed");
      }
      dispatch({ type: "resolve", result });
      return result;
    } catch (cause) {
      const error = toApiError(cause);
      if (!destroyed) {
        dispatch({ type: "reject", error });
      }
      throw error;
    } finally {
      if (inFlight === controller) inFlight = null;
    }
  }

  return {
    subscribe(listener: SubmissionListener): () => void {
      listeners.add(listener);
      // Deliver current view immediately so subscribers can render
      // without an awkward "undefined" first paint.
      listener(selectSubmissionView(state));
      return () => {
        listeners.delete(listener);
      };
    },
    submit(input: VerifiedWorkoutInput): Promise<WirePetStatus> {
      return runSubmission(input);
    },
    retry(): Promise<WirePetStatus> {
      const last = state.input;
      if (last === null) {
        return Promise.reject(
          new ApiError("client", "No prior submission to retry"),
        );
      }
      return runSubmission(last);
    },
    reset(): void {
      // Cancel any in-flight request before going back to idle. This
      // also prevents a late `resolve`/`reject` from re-entering an
      // out-of-band state.
      if (inFlight) {
        inFlight.abort();
        inFlight = null;
      }
      dispatch({ type: "reset" });
    },
    getState(): SubmissionState {
      return state;
    },
    getView(): SubmissionView {
      return selectSubmissionView(state);
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      if (inFlight) {
        inFlight.abort();
        inFlight = null;
      }
      listeners.clear();
    },
  };
}

/** Coerce any thrown value into an `ApiError`. The client always
 *  throws `ApiError`s, but defensive code (and a future timeout in
 *  the controller itself) might surface other errors — we want the
 *  state machine to always carry the typed shape. */
function toApiError(cause: unknown): ApiError {
  if (cause instanceof ApiError) return cause;
  const message =
    cause instanceof Error
      ? cause.message
      : typeof cause === "string"
        ? cause
        : "Submission failed for an unknown reason";
  return new ApiError("network", message, { cause });
}
