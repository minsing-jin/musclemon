/**
 * Tests for the Web PWA workout timer (Sub-AC 1 of AC 30201).
 *
 * Covers, in order:
 *   * Pure reducer transitions for every action (start, pause, resume,
 *     stop, reset) and every status (idle, running, paused, stopped).
 *   * Selector arithmetic — elapsedMs across run / pause / resume cycles,
 *     remaining time and progress against an optional target.
 *   * Formatting helper rounds and pads correctly.
 *   * Observable wrapper — subscribe delivery, dispatch routing,
 *     internal tick lifecycle, and destroy cleanup.
 *
 * Convention matches `router.test.ts` and `friend-store.test.ts`:
 * vitest-flavored `describe` / `it` / `expect`, no ambient time. Wall-clock
 * is injected via `now: () => fixedClock` so a tight loop is deterministic.
 */
import { describe, it, expect } from "vitest";

import {
  INITIAL_WORKOUT_TIMER_STATE,
  createWorkoutTimer,
  formatTimerLabel,
  reduceTimer,
  selectElapsedMs,
  selectTimerView,
  type WorkoutTimerState,
  type WorkoutTimerView,
} from "./workout-timer";

const T0 = 1_700_000_000_000; // arbitrary fixed epoch ms

function freshState(
  overrides: Partial<WorkoutTimerState> = {},
): WorkoutTimerState {
  return { ...INITIAL_WORKOUT_TIMER_STATE, ...overrides };
}

// ---------------------------------------------------------------------------
// Reducer — start
// ---------------------------------------------------------------------------

describe("reduceTimer — start", () => {
  it("transitions idle → running with zero accumulated time", () => {
    const next = reduceTimer(freshState(), { type: "start", now: T0 });
    expect(next.status).toBe("running");
    expect(next.runStartedAt).toBe(T0);
    expect(next.accumulatedMs).toBe(0);
    expect(next.stoppedAt).toBeUndefined();
  });

  it("captures exercise type and duration target", () => {
    const next = reduceTimer(freshState(), {
      type: "start",
      now: T0,
      exerciseType: "pushup",
      durationTargetMs: 60_000,
    });
    expect(next.exerciseType).toBe("pushup");
    expect(next.durationTargetMs).toBe(60_000);
  });

  it("is a no-op against an already-running timer (no double-count)", () => {
    const running = reduceTimer(freshState(), { type: "start", now: T0 });
    const next = reduceTimer(running, { type: "start", now: T0 + 5_000 });
    // Same reference signals "no-op" per the codebase reducer convention.
    expect(next).toBe(running);
  });

  it("clears prior accumulated time when starting from a stopped state", () => {
    const stopped: WorkoutTimerState = {
      status: "stopped",
      accumulatedMs: 90_000,
      stoppedAt: T0,
      exerciseType: "plank",
    };
    const next = reduceTimer(stopped, { type: "start", now: T0 + 1_000 });
    expect(next.status).toBe("running");
    expect(next.accumulatedMs).toBe(0);
    expect(next.runStartedAt).toBe(T0 + 1_000);
    expect(next.stoppedAt).toBeUndefined();
    // Prior exerciseType is preserved unless overridden — convenient for
    // "do another set" UX.
    expect(next.exerciseType).toBe("plank");
  });

  it("clears prior accumulated time when starting from a paused state", () => {
    const paused: WorkoutTimerState = {
      status: "paused",
      accumulatedMs: 12_000,
    };
    const next = reduceTimer(paused, { type: "start", now: T0 });
    expect(next.status).toBe("running");
    expect(next.accumulatedMs).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Reducer — pause / resume
// ---------------------------------------------------------------------------

describe("reduceTimer — pause / resume", () => {
  it("pause folds the in-flight interval into accumulatedMs", () => {
    const running = reduceTimer(freshState(), { type: "start", now: T0 });
    const paused = reduceTimer(running, { type: "pause", now: T0 + 7_500 });
    expect(paused.status).toBe("paused");
    expect(paused.accumulatedMs).toBe(7_500);
    expect(paused.runStartedAt).toBeUndefined();
  });

  it("clamps a backwards clock to a zero-length interval", () => {
    const running = reduceTimer(freshState(), { type: "start", now: T0 });
    const paused = reduceTimer(running, { type: "pause", now: T0 - 100 });
    expect(paused.accumulatedMs).toBe(0);
  });

  it("pause is a no-op against an idle / paused / stopped timer", () => {
    const idle = freshState();
    expect(reduceTimer(idle, { type: "pause", now: T0 })).toBe(idle);

    const paused: WorkoutTimerState = {
      status: "paused",
      accumulatedMs: 1_000,
    };
    expect(reduceTimer(paused, { type: "pause", now: T0 })).toBe(paused);

    const stopped: WorkoutTimerState = {
      status: "stopped",
      accumulatedMs: 5_000,
      stoppedAt: T0,
    };
    expect(reduceTimer(stopped, { type: "pause", now: T0 + 5 })).toBe(stopped);
  });

  it("resume re-arms the run interval and preserves accumulatedMs", () => {
    const paused: WorkoutTimerState = {
      status: "paused",
      accumulatedMs: 4_000,
      exerciseType: "burpee",
    };
    const resumed = reduceTimer(paused, { type: "resume", now: T0 });
    expect(resumed.status).toBe("running");
    expect(resumed.runStartedAt).toBe(T0);
    expect(resumed.accumulatedMs).toBe(4_000);
    expect(resumed.exerciseType).toBe("burpee");
  });

  it("resume is a no-op when the timer is not paused", () => {
    const running = reduceTimer(freshState(), { type: "start", now: T0 });
    expect(reduceTimer(running, { type: "resume", now: T0 + 100 })).toBe(
      running,
    );
  });

  it("survives a pause / resume / pause cycle (additive accumulation)", () => {
    let state = reduceTimer(freshState(), { type: "start", now: T0 });
    state = reduceTimer(state, { type: "pause", now: T0 + 3_000 });
    state = reduceTimer(state, { type: "resume", now: T0 + 5_000 });
    state = reduceTimer(state, { type: "pause", now: T0 + 9_000 });
    expect(state.status).toBe("paused");
    // 3s before pause + 4s after resume = 7s.
    expect(state.accumulatedMs).toBe(7_000);
  });
});

// ---------------------------------------------------------------------------
// Reducer — stop
// ---------------------------------------------------------------------------

describe("reduceTimer — stop", () => {
  it("freezes a running timer and records stoppedAt", () => {
    const running = reduceTimer(freshState(), { type: "start", now: T0 });
    const stopped = reduceTimer(running, { type: "stop", now: T0 + 30_000 });
    expect(stopped.status).toBe("stopped");
    expect(stopped.accumulatedMs).toBe(30_000);
    expect(stopped.runStartedAt).toBeUndefined();
    expect(stopped.stoppedAt).toBe(T0 + 30_000);
  });

  it("freezes a paused timer without inventing extra time", () => {
    const paused: WorkoutTimerState = {
      status: "paused",
      accumulatedMs: 2_500,
    };
    const stopped = reduceTimer(paused, { type: "stop", now: T0 + 999_999 });
    expect(stopped.status).toBe("stopped");
    expect(stopped.accumulatedMs).toBe(2_500);
    expect(stopped.stoppedAt).toBe(T0 + 999_999);
  });

  it("is a no-op when the timer is idle (nothing to stop)", () => {
    const idle = freshState();
    const next = reduceTimer(idle, { type: "stop", now: T0 });
    expect(next).toBe(idle);
  });

  it("is a no-op when the timer is already stopped", () => {
    const stopped: WorkoutTimerState = {
      status: "stopped",
      accumulatedMs: 5_000,
      stoppedAt: T0,
    };
    const next = reduceTimer(stopped, { type: "stop", now: T0 + 1 });
    expect(next).toBe(stopped);
  });
});

// ---------------------------------------------------------------------------
// Reducer — reset
// ---------------------------------------------------------------------------

describe("reduceTimer — reset", () => {
  it("returns the initial state from any non-initial state", () => {
    const stopped: WorkoutTimerState = {
      status: "stopped",
      accumulatedMs: 90_000,
      stoppedAt: T0,
      exerciseType: "squat",
      durationTargetMs: 60_000,
    };
    const next = reduceTimer(stopped, { type: "reset" });
    expect(next).toEqual(INITIAL_WORKOUT_TIMER_STATE);
    // New object reference (not a frozen export aliasing).
    expect(next).not.toBe(INITIAL_WORKOUT_TIMER_STATE);
  });

  it("is a no-op when already at the initial state (preserves reference)", () => {
    const idle = freshState();
    const next = reduceTimer(idle, { type: "reset" });
    expect(next).toBe(idle);
  });
});

// ---------------------------------------------------------------------------
// Selector — elapsed / view
// ---------------------------------------------------------------------------

describe("selectElapsedMs", () => {
  it("returns 0 for an idle timer", () => {
    expect(selectElapsedMs(freshState(), T0 + 999_999)).toBe(0);
  });

  it("returns wall-clock delta for a running timer", () => {
    const running = reduceTimer(freshState(), { type: "start", now: T0 });
    expect(selectElapsedMs(running, T0 + 12_345)).toBe(12_345);
  });

  it("ignores `now` for paused / stopped states", () => {
    const paused: WorkoutTimerState = {
      status: "paused",
      accumulatedMs: 4_000,
    };
    expect(selectElapsedMs(paused, T0)).toBe(4_000);
    expect(selectElapsedMs(paused, T0 + 86_400_000)).toBe(4_000);

    const stopped: WorkoutTimerState = {
      status: "stopped",
      accumulatedMs: 60_000,
      stoppedAt: T0,
    };
    expect(selectElapsedMs(stopped, T0 + 86_400_000)).toBe(60_000);
  });

  it("clamps a backwards clock to the accumulated baseline", () => {
    const running = reduceTimer(freshState(), { type: "start", now: T0 });
    expect(selectElapsedMs(running, T0 - 5_000)).toBe(0);
  });

  it("is additive across pause/resume — running view sums prior + current", () => {
    let state = reduceTimer(freshState(), { type: "start", now: T0 });
    state = reduceTimer(state, { type: "pause", now: T0 + 3_000 });
    state = reduceTimer(state, { type: "resume", now: T0 + 10_000 });
    // 3s baseline + 2s of the new running interval = 5s.
    expect(selectElapsedMs(state, T0 + 12_000)).toBe(5_000);
  });
});

describe("selectTimerView", () => {
  it("exposes is* convenience flags consistent with status", () => {
    const idleView = selectTimerView(freshState(), T0);
    expect(idleView.isIdle).toBe(true);
    expect(idleView.isRunning).toBe(false);
    expect(idleView.isPaused).toBe(false);
    expect(idleView.isStopped).toBe(false);

    const running = reduceTimer(freshState(), {
      type: "start",
      now: T0,
      exerciseType: "pushup",
    });
    const runningView = selectTimerView(running, T0 + 1_000);
    expect(runningView.isRunning).toBe(true);
    expect(runningView.exerciseType).toBe("pushup");
  });

  it("computes remainingMs and progress against a target", () => {
    const running = reduceTimer(freshState(), {
      type: "start",
      now: T0,
      exerciseType: "plank",
      durationTargetMs: 30_000,
    });
    const view = selectTimerView(running, T0 + 9_000);
    expect(view.remainingMs).toBe(21_000);
    expect(view.progress).toBeCloseTo(0.3, 6);
    expect(view.durationTargetMs).toBe(30_000);
  });

  it("clamps progress to [0, 1] when elapsed exceeds the target", () => {
    const running = reduceTimer(freshState(), {
      type: "start",
      now: T0,
      durationTargetMs: 10_000,
    });
    const view = selectTimerView(running, T0 + 999_000);
    expect(view.progress).toBe(1);
    expect(view.remainingMs).toBe(0);
  });

  it("omits remaining/progress when no target is configured", () => {
    const running = reduceTimer(freshState(), { type: "start", now: T0 });
    const view = selectTimerView(running, T0 + 1_000);
    expect(view.remainingMs).toBeUndefined();
    expect(view.progress).toBeUndefined();
    expect(view.durationTargetMs).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Formatting helper
// ---------------------------------------------------------------------------

describe("formatTimerLabel", () => {
  it("renders sub-minute durations as mm:ss", () => {
    expect(formatTimerLabel(0)).toBe("00:00");
    expect(formatTimerLabel(7_000)).toBe("00:07");
    expect(formatTimerLabel(59_999)).toBe("00:59");
  });

  it("renders minutes with leading-zero seconds", () => {
    expect(formatTimerLabel(60_000)).toBe("01:00");
    expect(formatTimerLabel(72_000)).toBe("01:12");
  });

  it("renders hour-long durations as h:mm:ss", () => {
    expect(formatTimerLabel(60 * 60 * 1000)).toBe("1:00:00");
    expect(formatTimerLabel(60 * 60 * 1000 + 90 * 1000)).toBe("1:01:30");
  });

  it("clamps negative input to zero", () => {
    expect(formatTimerLabel(-5_000)).toBe("00:00");
  });

  it("floors fractional seconds (no rounding-up surprise on the label)", () => {
    expect(formatTimerLabel(999)).toBe("00:00");
    expect(formatTimerLabel(1_999)).toBe("00:01");
  });
});

// ---------------------------------------------------------------------------
// Observable wrapper — createWorkoutTimer
// ---------------------------------------------------------------------------

describe("createWorkoutTimer — subscribe / dispatch", () => {
  it("delivers the current view immediately on subscribe", () => {
    let clock = T0;
    const timer = createWorkoutTimer({
      now: () => clock,
      tickIntervalMs: 0,
    });
    const seen: WorkoutTimerView[] = [];
    timer.subscribe((v) => seen.push(v));
    expect(seen).toHaveLength(1);
    expect(seen[0].isIdle).toBe(true);
    expect(seen[0].elapsedMs).toBe(0);
    timer.destroy();
  });

  it("emits a fresh view on each meaningful dispatch", () => {
    let clock = T0;
    const timer = createWorkoutTimer({
      now: () => clock,
      tickIntervalMs: 0,
    });
    const seen: WorkoutTimerView[] = [];
    timer.subscribe((v) => seen.push(v));

    // Initial delivery.
    expect(seen).toHaveLength(1);

    timer.start({ exerciseType: "squat", durationTargetMs: 30_000 });
    expect(seen).toHaveLength(2);
    expect(seen[1].isRunning).toBe(true);
    expect(seen[1].exerciseType).toBe("squat");

    clock = T0 + 5_000;
    timer.pause();
    expect(seen).toHaveLength(3);
    expect(seen[2].isPaused).toBe(true);
    expect(seen[2].elapsedMs).toBe(5_000);

    timer.destroy();
  });

  it("skips emit on a no-op dispatch (e.g. start while running)", () => {
    let clock = T0;
    const timer = createWorkoutTimer({
      now: () => clock,
      tickIntervalMs: 0,
    });
    const seen: WorkoutTimerView[] = [];
    timer.subscribe((v) => seen.push(v));

    timer.start();
    const before = seen.length;
    clock = T0 + 1_000;
    timer.start(); // already running → reducer returns same ref → no emit
    expect(seen).toHaveLength(before);

    timer.destroy();
  });

  it("unsubscribes cleanly", () => {
    let clock = T0;
    const timer = createWorkoutTimer({
      now: () => clock,
      tickIntervalMs: 0,
    });
    let count = 0;
    const unsub = timer.subscribe(() => count++);
    timer.start();
    const after = count;
    unsub();
    clock = T0 + 1_000;
    timer.pause();
    expect(count).toBe(after);
    timer.destroy();
  });
});

describe("createWorkoutTimer — tick lifecycle", () => {
  /**
   * Build a fake scheduler that records calls so the test can assert the
   * timer started/stopped its internal interval at the right moments.
   * This is the same pattern the desktop tray uses to test the idle
   * tracker's animation frame hook (see `idle-trigger.test.ts`).
   */
  function makeFakeScheduler() {
    let nextHandle = 0;
    const active = new Map<number, () => void>();
    return {
      setInterval(fn: () => void): unknown {
        const handle = ++nextHandle;
        active.set(handle, fn);
        return handle;
      },
      clearInterval(handle: unknown): void {
        active.delete(handle as number);
      },
      activeCount(): number {
        return active.size;
      },
      tick(handle: number): void {
        const fn = active.get(handle);
        if (fn) fn();
      },
    };
  }

  it("starts ticking on running, stops on pause / stop / destroy", () => {
    let clock = T0;
    const sched = makeFakeScheduler();
    const timer = createWorkoutTimer({
      now: () => clock,
      tickIntervalMs: 250,
      setInterval: sched.setInterval,
      clearInterval: sched.clearInterval,
    });

    expect(sched.activeCount()).toBe(0);

    timer.start();
    expect(sched.activeCount()).toBe(1);

    clock = T0 + 250;
    timer.pause();
    expect(sched.activeCount()).toBe(0);

    timer.resume();
    expect(sched.activeCount()).toBe(1);

    timer.stop();
    expect(sched.activeCount()).toBe(0);

    // Destroy after stop is a no-op for the scheduler but should not throw.
    timer.destroy();
    expect(sched.activeCount()).toBe(0);
  });

  it("never starts an interval when tickIntervalMs === 0", () => {
    const sched = makeFakeScheduler();
    const timer = createWorkoutTimer({
      now: () => T0,
      tickIntervalMs: 0,
      setInterval: sched.setInterval,
      clearInterval: sched.clearInterval,
    });
    timer.start();
    expect(sched.activeCount()).toBe(0);
    timer.destroy();
  });

  it("re-emits on each tick while running so labels stay fresh", () => {
    let clock = T0;
    const sched = makeFakeScheduler();
    const timer = createWorkoutTimer({
      now: () => clock,
      tickIntervalMs: 250,
      setInterval: sched.setInterval,
      clearInterval: sched.clearInterval,
    });
    const seen: WorkoutTimerView[] = [];
    timer.subscribe((v) => seen.push(v));

    timer.start();
    const dispatchEmits = seen.length; // 1 (initial) + 1 (start) = 2

    clock = T0 + 250;
    sched.tick(1); // simulate the first interval tick
    expect(seen.length).toBe(dispatchEmits + 1);
    expect(seen[seen.length - 1].elapsedMs).toBe(250);

    clock = T0 + 500;
    sched.tick(1);
    expect(seen.length).toBe(dispatchEmits + 2);
    expect(seen[seen.length - 1].elapsedMs).toBe(500);

    timer.destroy();
  });

  it("ignores dispatches after destroy", () => {
    let clock = T0;
    const sched = makeFakeScheduler();
    const timer = createWorkoutTimer({
      now: () => clock,
      tickIntervalMs: 250,
      setInterval: sched.setInterval,
      clearInterval: sched.clearInterval,
    });
    timer.destroy();
    timer.start(); // should not crash, should not start an interval
    expect(sched.activeCount()).toBe(0);
    expect(timer.getState().status).toBe("idle");
  });
});

describe("createWorkoutTimer — getState / getView", () => {
  it("getView reflects the latest dispatch without subscribing", () => {
    let clock = T0;
    const timer = createWorkoutTimer({
      now: () => clock,
      tickIntervalMs: 0,
    });
    expect(timer.getView().isIdle).toBe(true);

    timer.start({ exerciseType: "burpee" });
    clock = T0 + 7_000;
    const view = timer.getView();
    expect(view.isRunning).toBe(true);
    expect(view.elapsedMs).toBe(7_000);
    expect(view.exerciseType).toBe("burpee");

    timer.destroy();
  });

  it("getState returns a stopped snapshot suitable for a verification payload", () => {
    let clock = T0;
    const timer = createWorkoutTimer({
      now: () => clock,
      tickIntervalMs: 0,
    });
    timer.start({ exerciseType: "pushup" });
    clock = T0 + 12_500;
    timer.stop();
    const state = timer.getState();
    expect(state.status).toBe("stopped");
    expect(state.accumulatedMs).toBe(12_500);
    expect(state.exerciseType).toBe("pushup");
    expect(state.stoppedAt).toBe(T0 + 12_500);
    timer.destroy();
  });
});
