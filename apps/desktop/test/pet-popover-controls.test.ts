/**
 * Tests for the snooze-control buttons added to the pet popover in
 * Sub-AC 3d.
 *
 * Verified behaviour:
 *   1. Both buttons are present in the rendered DOM.
 *   2. Clicking "Snooze 5 min" invokes `onSnooze` with DEFAULT_SNOOZE_MS.
 *   3. Clicking "Disable for session" invokes `onDisableSession`.
 *   4. The snooze status line is hidden when `getSnoozeState` is not provided.
 *   5. The snooze status line appears and shows remaining time when snoozed.
 *   6. The snooze status line shows a session-disabled message.
 *   7. `destroy()` stops the status-refresh interval (no timer leaks).
 *
 * Runs under the happy-dom environment so `document.createElement` is
 * available without a full browser. The component is pure-DOM and has no
 * network or file I/O, so no additional stubs are needed.
 */

/** @vitest-environment happy-dom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mountPetPopover } from "../src/components/pet-popover";
import { createPetStore } from "../../../packages/shared/src/pet-store";
import { DEFAULT_SNOOZE_MS } from "../../../packages/shared/src/snooze";
import type { SnoozeState } from "../../../packages/shared/src/snooze";

const T0 = 1_700_000_000_000; // arbitrary fixed epoch ms

function makeParent(): HTMLDivElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  return el;
}

describe("pet popover — snooze controls (Sub-AC 3d)", () => {
  let parent: HTMLDivElement;

  beforeEach(() => {
    parent = makeParent();
    vi.useFakeTimers();
  });

  afterEach(() => {
    parent.remove();
    vi.useRealTimers();
  });

  it("renders the snooze button with correct test-id", () => {
    const store = createPetStore();
    const handle = mountPetPopover({ parent, store });
    const btn = parent.querySelector("[data-testid='snooze-btn']");
    expect(btn).not.toBeNull();
    expect((btn as HTMLButtonElement).textContent).toBe("Snooze 5 min");
    handle.destroy();
  });

  it("renders the disable-for-session button with correct test-id", () => {
    const store = createPetStore();
    const handle = mountPetPopover({ parent, store });
    const btn = parent.querySelector("[data-testid='disable-session-btn']");
    expect(btn).not.toBeNull();
    expect((btn as HTMLButtonElement).textContent).toBe("Disable for session");
    handle.destroy();
  });

  it("calls onSnooze with DEFAULT_SNOOZE_MS when the snooze button is clicked", () => {
    const store = createPetStore();
    const onSnooze = vi.fn<(durationMs?: number) => void>();
    const handle = mountPetPopover({ parent, store, onSnooze });

    const btn = parent.querySelector<HTMLButtonElement>("[data-testid='snooze-btn']")!;
    btn.click();

    expect(onSnooze).toHaveBeenCalledTimes(1);
    expect(onSnooze).toHaveBeenCalledWith(DEFAULT_SNOOZE_MS);
    handle.destroy();
  });

  it("calls onDisableSession when the disable button is clicked", () => {
    const store = createPetStore();
    const onDisableSession = vi.fn<() => void>();
    const handle = mountPetPopover({ parent, store, onDisableSession });

    const btn = parent.querySelector<HTMLButtonElement>("[data-testid='disable-session-btn']")!;
    btn.click();

    expect(onDisableSession).toHaveBeenCalledTimes(1);
    handle.destroy();
  });

  it("does not throw when no callbacks are provided and buttons are clicked", () => {
    const store = createPetStore();
    const handle = mountPetPopover({ parent, store });

    const snoozeBtn = parent.querySelector<HTMLButtonElement>("[data-testid='snooze-btn']")!;
    const disableBtn = parent.querySelector<HTMLButtonElement>("[data-testid='disable-session-btn']")!;

    expect(() => snoozeBtn.click()).not.toThrow();
    expect(() => disableBtn.click()).not.toThrow();
    handle.destroy();
  });

  it("hides the snooze status line when getSnoozeState is not provided", () => {
    const store = createPetStore();
    const handle = mountPetPopover({ parent, store });

    const status = parent.querySelector<HTMLElement>("[data-testid='snooze-status']")!;
    expect(status.hasAttribute("hidden")).toBe(true);
    handle.destroy();
  });

  it("shows the status line and idle text when getSnoozeState is provided but no snooze is active", () => {
    const store = createPetStore();
    let state: SnoozeState = {};
    const handle = mountPetPopover({
      parent,
      store,
      getSnoozeState: () => state,
      now: () => T0,
    });

    const status = parent.querySelector<HTMLElement>("[data-testid='snooze-status']")!;
    expect(status.hasAttribute("hidden")).toBe(false);
    expect(status.dataset.status).toBe("idle");
    expect(status.textContent).toBe("");
    handle.destroy();
  });

  it("shows remaining snooze time when snoozed", () => {
    const store = createPetStore();
    // Snoozed until T0 + 5 minutes
    const state: SnoozeState = { snoozedUntil: T0 + DEFAULT_SNOOZE_MS };
    const handle = mountPetPopover({
      parent,
      store,
      getSnoozeState: () => state,
      now: () => T0,
    });

    const status = parent.querySelector<HTMLElement>("[data-testid='snooze-status']")!;
    expect(status.dataset.status).toBe("snoozed");
    expect(status.textContent).toContain("5m");
    handle.destroy();
  });

  it("shows session-disabled message when prompts are disabled for the session", () => {
    const store = createPetStore();
    const state: SnoozeState = { disabledForSessionId: "sess-abc" };
    const handle = mountPetPopover({
      parent,
      store,
      getSnoozeState: () => state,
      now: () => T0,
    });

    const status = parent.querySelector<HTMLElement>("[data-testid='snooze-status']")!;
    expect(status.dataset.status).toBe("disabled");
    expect(status.textContent).toContain("disabled");
    handle.destroy();
  });

  it("refreshes the snooze status on a 1-second interval", () => {
    const store = createPetStore();
    let clock = T0;
    let state: SnoozeState = { snoozedUntil: T0 + 60_000 };

    const handle = mountPetPopover({
      parent,
      store,
      getSnoozeState: () => state,
      now: () => clock,
    });

    const status = parent.querySelector<HTMLElement>("[data-testid='snooze-status']")!;
    // Initial: 60 s remaining
    expect(status.dataset.status).toBe("snoozed");

    // Expire the snooze, advance clock, tick the interval
    state = {};
    clock = T0 + 61_000;
    vi.advanceTimersByTime(1_000);

    expect(status.dataset.status).toBe("idle");
    handle.destroy();
  });

  it("destroy() stops the status-refresh interval (no timer leak)", () => {
    const store = createPetStore();
    const refreshFn = vi.fn(() => ({}) as SnoozeState);
    const handle = mountPetPopover({
      parent,
      store,
      getSnoozeState: refreshFn,
      now: () => T0,
    });

    const callsAfterMount = refreshFn.mock.calls.length;
    handle.destroy();
    // Advance 5 seconds — should trigger no further refreshes.
    vi.advanceTimersByTime(5_000);
    expect(refreshFn.mock.calls.length).toBe(callsAfterMount);
  });
});
