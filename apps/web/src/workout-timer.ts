/**
 * Workout timer — exercise duration tracking for the Web PWA.
 *
 * Implements Sub-AC 1 of AC 30201:
 *   "Create timer state hook/logic module on Web PWA that manages exercise
 *    duration tracking (start, pause, stop, elapsed time)."
 *
 * Two layers, one source of truth:
 *
 *   1. A pure reducer (`reduceTimer`) and pure selector (`selectTimerView`)
 *      that own the state machine. The reducer never reads a clock — every
 *      action carries an explicit `now` so the same code is trivially
 *      testable and deterministic. This is the layer the camera-pose,
 *      wearable, and CLI-prompt sub-ACs will share when they snap a
 *      duration onto a `workout_verification` payload.
 *
 *   2. A thin observable wrapper (`createWorkoutTimer`) that ticks via
 *      `setInterval` and emits a derived `WorkoutTimerView` to subscribers.
 *      This is what the dashboard exercise-prompt UI binds to: the wrapper
 *      owns the tick cadence so individual components don't have to.
 *
 * Why this lives in `apps/web/src` (not `packages/shared`):
 *   The PWA timer is the first surface that needs an interactive
 *   start/pause/stop control. The pure reducer here is intentionally a
 *   self-contained drop-in candidate for `packages/shared` once the
 *   desktop and mobile sub-ACs land — at that point this module becomes a
 *   thin re-export. This mirrors the pattern set by `pet.ts` and
 *   `workout-session.ts`.
 *
 * Privacy & verification mapping (Seed):
 *   * The `timer` verification path requires a tamper-resistant duration —
 *     callers SHOULD treat `selectTimerView(...).elapsedMs` from a stopped
 *     state as the canonical figure passed to `workout_verification`. The
 *     reducer never overwrites a stopped timer's accumulated duration on a
 *     subsequent `start`/`reset`, so a result that has been stopped can
 *     always be re-read for the network call.
 *   * No camera, microphone, or wearable bytes pass through this module —
 *     it only counts wall-clock milliseconds.
 *
 * Domain mapping (Seed `MusclemonDomain`):
 *   * `workout_verification` (timer path)        → WorkoutTimerView.elapsedMs
 *   * `exercise_type` attached to a session      → WorkoutTimerState.exerciseType
 *   * `exercise_trigger` -> prompted workout     → status: idle → running flow
 */

import type { ExerciseType } from "./workout-session";

// ---------------------------------------------------------------------------
// State shape
// ---------------------------------------------------------------------------

/**
 * Lifecycle of a single timer instance.
 *
 *   * `idle`    — never started, or freshly `reset`. Elapsed time is 0.
 *   * `running` — actively accumulating milliseconds against the wall clock.
 *   * `paused`  — frozen mid-workout. The accumulated duration so far is
 *                 preserved; a `resume` continues from there.
 *   * `stopped` — terminal. The final elapsed value is frozen and the timer
 *                 is consumable for verification. A subsequent `start`
 *                 implicitly resets first (see reducer notes).
 */
export type WorkoutTimerStatus = "idle" | "running" | "paused" | "stopped";

/**
 * Internal state for the timer. Plain data — safe to log, snapshot, and
 * deep-equal. No references to DOM, network, or `Date.now`.
 */
export interface WorkoutTimerState {
  status: WorkoutTimerStatus;
  /** Exercise category the timer is counting for, when known. The Seed
   *  enumerates these (pushup / plank / squat / burpee). The timer itself
   *  is exercise-agnostic; this field is metadata so the verification
   *  payload can be assembled without an out-of-band lookup. */
  exerciseType?: ExerciseType;
  /** Optional target duration in ms. Useful for plank ("hold for 30s") and
   *  for guided pushup sets. The timer never auto-stops at the target —
   *  callers decide whether to honor or ignore it via the selector — but
   *  it is surfaced on the view so the UI can render a progress bar. */
  durationTargetMs?: number;
  /** Epoch ms when the current run interval began. Set by `start` and by
   *  `resume`; cleared (i.e. `undefined`) whenever the timer is not
   *  currently running. */
  runStartedAt?: number;
  /** Sum of all *completed* run intervals (before the current one, if any).
   *  This is what gets carried across pause/resume cycles, and what the
   *  selector returns once the timer is paused or stopped. Always >= 0. */
  accumulatedMs: number;
  /** Epoch ms when the timer most recently transitioned to `stopped`,
   *  if ever. Useful for `completedAt` on the verification payload. */
  stoppedAt?: number;
}

/**
 * The freshly-minted state of a timer that has never been started.
 * Exported so the observable wrapper and tests can seed from a known
 * baseline.
 */
export const INITIAL_WORKOUT_TIMER_STATE: WorkoutTimerState = {
  status: "idle",
  accumulatedMs: 0,
};

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

/**
 * Discriminated union of every transition the reducer accepts. The shape
 * mirrors the `idle-trigger` / `snooze` reducers in `packages/shared`:
 * each non-trivial action carries an explicit `now`.
 */
export type WorkoutTimerAction =
  /** Begin a new workout. Resets any prior accumulated time. The optional
   *  `exerciseType` and `durationTargetMs` are stored for downstream
   *  verification metadata. A `start` against an already-running timer is
   *  a no-op (it must not double-count). */
  | {
      type: "start";
      now: number;
      exerciseType?: ExerciseType;
      durationTargetMs?: number;
    }
  /** Freeze the run interval. Stop accumulating time. Pausing a timer that
   *  is not `running` is a no-op. */
  | { type: "pause"; now: number }
  /** Resume a paused timer. The next run interval starts at `now`. Resuming
   *  a timer that is not `paused` is a no-op. */
  | { type: "resume"; now: number }
  /** Terminate the run. Folds any in-flight run interval into
   *  `accumulatedMs`, captures `stoppedAt`, and transitions to `stopped`.
   *  Stopping an already-stopped timer is a no-op. Stopping an `idle`
   *  timer leaves it `idle` (there is nothing to stop). */
  | { type: "stop"; now: number }
  /** Wipe the timer back to its initial state. Used when the user
   *  dismisses a workout prompt or starts over after a stopped session.
   *  Distinct from `start` so consumers can render a fresh "0:00" without
   *  immediately beginning to count. */
  | { type: "reset" };

// ---------------------------------------------------------------------------
// Reducer
// ---------------------------------------------------------------------------

/**
 * Apply an action to the previous state, returning a *new* state object on
 * any meaningful transition. No-op transitions return the same reference,
 * matching the convention set by the shared reducers — this lets
 * subscribers cheaply skip notifying when nothing has changed.
 *
 * Invariants enforced here (so the selector can stay simple):
 *
 *   * `runStartedAt` is set iff `status === "running"`.
 *   * `accumulatedMs` is monotonically non-decreasing during a single
 *     workout instance (idle → running → ... → stopped). A `reset` clears
 *     it back to 0; a fresh `start` from a stopped or paused state likewise
 *     clears it (a new workout is a new measurement).
 *   * `now` going slightly backward of `runStartedAt` is clamped to a
 *     zero-length contribution rather than producing a negative number.
 */
export function reduceTimer(
  prev: WorkoutTimerState,
  action: WorkoutTimerAction,
): WorkoutTimerState {
  switch (action.type) {
    case "start": {
      // No-op when already running — protects against duplicate clicks /
      // duplicate prompt-acceptance events.
      if (prev.status === "running") return prev;
      return {
        status: "running",
        exerciseType: action.exerciseType ?? prev.exerciseType,
        durationTargetMs:
          action.durationTargetMs !== undefined
            ? action.durationTargetMs
            : prev.durationTargetMs,
        runStartedAt: action.now,
        accumulatedMs: 0,
        stoppedAt: undefined,
      };
    }
    case "pause": {
      if (prev.status !== "running") return prev;
      const interval = clampInterval(action.now, prev.runStartedAt);
      return {
        ...prev,
        status: "paused",
        runStartedAt: undefined,
        accumulatedMs: prev.accumulatedMs + interval,
      };
    }
    case "resume": {
      if (prev.status !== "paused") return prev;
      return {
        ...prev,
        status: "running",
        runStartedAt: action.now,
      };
    }
    case "stop": {
      if (prev.status === "stopped" || prev.status === "idle") return prev;
      const interval =
        prev.status === "running"
          ? clampInterval(action.now, prev.runStartedAt)
          : 0;
      return {
        ...prev,
        status: "stopped",
        runStartedAt: undefined,
        accumulatedMs: prev.accumulatedMs + interval,
        stoppedAt: action.now,
      };
    }
    case "reset": {
      // A reset against a never-started timer has nothing to do.
      if (
        prev.status === "idle" &&
        prev.accumulatedMs === 0 &&
        prev.runStartedAt === undefined &&
        prev.stoppedAt === undefined &&
        prev.exerciseType === undefined &&
        prev.durationTargetMs === undefined
      ) {
        return prev;
      }
      return { ...INITIAL_WORKOUT_TIMER_STATE };
    }
  }
}

/**
 * Compute the contribution of a single run interval to elapsed time,
 * clamped to be non-negative. A clock that ticks backward (NTP correction
 * on a laptop waking from sleep is a real example) would otherwise emit a
 * negative duration that confuses the verification payload.
 */
function clampInterval(now: number, runStartedAt: number | undefined): number {
  if (runStartedAt === undefined) return 0;
  if (!Number.isFinite(now) || !Number.isFinite(runStartedAt)) return 0;
  return Math.max(0, now - runStartedAt);
}

// ---------------------------------------------------------------------------
// Selector / view
// ---------------------------------------------------------------------------

/**
 * Read-only projection of the timer suitable for direct render binding.
 * The `elapsedMs` field is the headline number — it is what every
 * caller (UI label, progress bar, verification payload) ultimately wants.
 */
export interface WorkoutTimerView {
  status: WorkoutTimerStatus;
  /** Total elapsed milliseconds for this workout, recomputed against
   *  `now`. Stable when paused or stopped (the input `now` is ignored
   *  unless the timer is currently running). Always >= 0. */
  elapsedMs: number;
  /** Non-negative remaining milliseconds versus `durationTargetMs`, if
   *  one was set. `undefined` when no target is configured. */
  remainingMs?: number;
  /** Fraction of the target completed in [0, 1], if a target is set.
   *  Useful for a progress bar. `undefined` when no target. */
  progress?: number;
  exerciseType?: ExerciseType;
  durationTargetMs?: number;
  /** Convenience flags so consumers can skip switch-on-status. */
  isRunning: boolean;
  isPaused: boolean;
  isStopped: boolean;
  isIdle: boolean;
}

/**
 * Compute the elapsed milliseconds for a given timer state at a given
 * wall-clock time. Pure: identical inputs return an identical number.
 */
export function selectElapsedMs(
  state: WorkoutTimerState,
  now: number,
): number {
  if (state.status === "running") {
    return state.accumulatedMs + clampInterval(now, state.runStartedAt);
  }
  return state.accumulatedMs;
}

/**
 * Build the read-only view. `now` is only consulted while the timer is
 * running — for paused / stopped / idle states the result is independent
 * of `now`, so callers can re-render lazily without ticking a clock.
 */
export function selectTimerView(
  state: WorkoutTimerState,
  now: number,
): WorkoutTimerView {
  const elapsedMs = selectElapsedMs(state, now);
  let remainingMs: number | undefined;
  let progress: number | undefined;
  if (state.durationTargetMs !== undefined && state.durationTargetMs > 0) {
    remainingMs = Math.max(0, state.durationTargetMs - elapsedMs);
    progress = Math.max(0, Math.min(1, elapsedMs / state.durationTargetMs));
  }
  return {
    status: state.status,
    elapsedMs,
    remainingMs,
    progress,
    exerciseType: state.exerciseType,
    durationTargetMs: state.durationTargetMs,
    isRunning: state.status === "running",
    isPaused: state.status === "paused",
    isStopped: state.status === "stopped",
    isIdle: state.status === "idle",
  };
}

// ---------------------------------------------------------------------------
// Formatting helper
// ---------------------------------------------------------------------------

/**
 * Render an elapsed duration as a `mm:ss` (or `h:mm:ss`) label suitable
 * for the prompt UI. Mirrors `formatDuration` in `workout-session.ts`
 * but uses a colon-delimited format because the timer label is read as
 * a clock (e.g. "00:42") rather than as a history-row metadata blurb
 * ("42s"). Always >= "00:00" — clamps negative input to zero.
 */
export function formatTimerLabel(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  if (hours > 0) {
    return `${hours}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

// ---------------------------------------------------------------------------
// Observable wrapper — the "hook" surface used by UI components
// ---------------------------------------------------------------------------

export type WorkoutTimerListener = (view: WorkoutTimerView) => void;

export interface WorkoutTimer {
  /** Subscribe to view updates. The current view is delivered immediately
   *  on subscription. Returns an unsubscribe function. */
  subscribe(listener: WorkoutTimerListener): () => void;
  /** Dispatch an action through the pure reducer. The view is recomputed
   *  and listeners are notified. */
  dispatch(action: WorkoutTimerAction): void;
  /** Imperative convenience helpers — compose the action object for the
   *  caller. They are thin wrappers over `dispatch`. */
  start(options?: {
    exerciseType?: ExerciseType;
    durationTargetMs?: number;
  }): void;
  pause(): void;
  resume(): void;
  stop(): void;
  reset(): void;
  /** Current raw state. Useful for assembling a verification payload at
   *  workout completion (post-`stop`). */
  getState(): WorkoutTimerState;
  /** Current derived view. Lazily recomputed against the configured
   *  clock so callers can poll without subscribing. */
  getView(): WorkoutTimerView;
  /** Tear down the internal tick interval and drop all subscribers. Safe
   *  to call multiple times. */
  destroy(): void;
}

export interface CreateWorkoutTimerOptions {
  /** Initial state. Defaults to `INITIAL_WORKOUT_TIMER_STATE`. */
  initial?: WorkoutTimerState;
  /** Wall-clock source. Defaults to `Date.now`. Tests inject a deterministic
   *  clock to avoid flake. */
  now?: () => number;
  /** Tick cadence in ms while the timer is running. Defaults to 250 ms,
   *  which keeps a `mm:ss` label within ~quarter-second freshness without
   *  hammering the main thread. Pass `0` to disable internal ticking
   *  entirely (for tests, or for callers that drive ticks themselves). */
  tickIntervalMs?: number;
  /** Scheduler hooks. Defaults to `setInterval` / `clearInterval`. Tests
   *  pass synchronous fakes; environments without `setInterval` can
   *  pass `0` for `tickIntervalMs` instead. */
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
}

const DEFAULT_TICK_INTERVAL_MS = 250;

/**
 * Build a workout timer with subscribe / dispatch / view semantics, plus
 * imperative `start` / `pause` / `stop` / `reset` helpers. The wrapper
 * owns:
 *
 *   * the current state (mutated only via the pure reducer),
 *   * a tick interval that re-emits the view while `running` so a
 *     `mm:ss` label stays current without each subscriber owning its
 *     own setInterval,
 *   * lifecycle: ticks start when transitioning into `running`, stop on
 *     transition out of it, and on `destroy()`.
 *
 * The reducer is the source of truth — every mutation goes through
 * `dispatch`. This keeps the observable layer trivially auditable: a bug
 * in the timer is either in the reducer or in the (very small) bridge.
 */
export function createWorkoutTimer(
  options: CreateWorkoutTimerOptions = {},
): WorkoutTimer {
  const now = options.now ?? Date.now;
  const tickIntervalMs =
    options.tickIntervalMs === undefined
      ? DEFAULT_TICK_INTERVAL_MS
      : Math.max(0, Math.floor(options.tickIntervalMs));
  const scheduleInterval =
    options.setInterval ??
    ((fn: () => void, ms: number) => {
      // Cast through `unknown` to keep the signature DOM/Node-agnostic.
      return setInterval(fn, ms) as unknown;
    });
  const cancelInterval =
    options.clearInterval ??
    ((handle: unknown) => {
      clearInterval(handle as ReturnType<typeof setInterval>);
    });

  let state: WorkoutTimerState = options.initial ?? {
    ...INITIAL_WORKOUT_TIMER_STATE,
  };
  const listeners = new Set<WorkoutTimerListener>();
  let tickHandle: unknown = undefined;
  let destroyed = false;

  function emit(): void {
    if (listeners.size === 0) return;
    const view = selectTimerView(state, now());
    for (const listener of listeners) listener(view);
  }

  function startTicking(): void {
    if (tickHandle !== undefined) return;
    if (tickIntervalMs <= 0) return;
    tickHandle = scheduleInterval(emit, tickIntervalMs);
  }

  function stopTicking(): void {
    if (tickHandle === undefined) return;
    cancelInterval(tickHandle);
    tickHandle = undefined;
  }

  function dispatch(action: WorkoutTimerAction): void {
    if (destroyed) return;
    const next = reduceTimer(state, action);
    if (next === state) return; // pure reducer returned the same ref → no-op
    state = next;
    if (state.status === "running") {
      startTicking();
    } else {
      stopTicking();
    }
    emit();
  }

  return {
    subscribe(listener: WorkoutTimerListener): () => void {
      listeners.add(listener);
      // Deliver current view immediately so subscribers can render
      // without an awkward "undefined" first paint.
      listener(selectTimerView(state, now()));
      return () => {
        listeners.delete(listener);
      };
    },
    dispatch,
    start(opts = {}): void {
      dispatch({
        type: "start",
        now: now(),
        exerciseType: opts.exerciseType,
        durationTargetMs: opts.durationTargetMs,
      });
    },
    pause(): void {
      dispatch({ type: "pause", now: now() });
    },
    resume(): void {
      dispatch({ type: "resume", now: now() });
    },
    stop(): void {
      dispatch({ type: "stop", now: now() });
    },
    reset(): void {
      dispatch({ type: "reset" });
    },
    getState(): WorkoutTimerState {
      return state;
    },
    getView(): WorkoutTimerView {
      return selectTimerView(state, now());
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      stopTicking();
      listeners.clear();
    },
  };
}
