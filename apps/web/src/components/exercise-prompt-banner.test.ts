/** @vitest-environment happy-dom */
import { describe, expect, it, vi } from "vitest";

import type { ExerciseNotification } from "../../../../packages/shared/src/prompt-notification";
import {
  DEFAULT_SNOOZE_MS,
  type SnoozeState,
} from "../../../../packages/shared/src/snooze";
import {
  renderExercisePromptBanner,
  type ExercisePromptBannerOptions,
} from "./exercise-prompt-banner";

const T0 = 1_700_000_000_000;

function buildNotification(): ExerciseNotification {
  return {
    id: "11111111-2222-4333-8444-555555555555",
    trigger: "no_action_idle",
    scheduledAt: "2026-05-06T12:00:00.000Z",
    title: "Time to move",
    body: "Build ATK with 10 pushups.",
    actionLabel: "Start workout",
    suggestion: {
      exerciseType: "pushup",
      targetReps: 10,
      targetDurationMs: 0,
    },
  };
}

function renderBanner(overrides: Partial<ExercisePromptBannerOptions> = {}): HTMLElement {
  return renderExercisePromptBanner({
    notification: buildNotification(),
    state: {},
    activeSessionId: "session-1",
    onSnooze: vi.fn(),
    onDisableForSession: vi.fn(),
    onDismiss: vi.fn(),
    ...overrides,
  });
}

function findButton(root: HTMLElement, testid: string): HTMLButtonElement {
  const button = root.querySelector<HTMLButtonElement>(`[data-testid="${testid}"]`);
  expect(button).not.toBeNull();
  return button!;
}

describe("renderExercisePromptBanner", () => {
  it("returns the root banner element and exposes queryable buttons", () => {
    const root = renderBanner();
    expect(root.dataset.testid).toBe("exercise-prompt-banner");
    expect(root.querySelector('[data-testid="snooze-btn"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="disable-session-btn"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="dismiss-btn"]')).not.toBeNull();
  });

  it("renders title and body from the notification", () => {
    const root = renderBanner();
    expect(root.querySelector('[data-testid="prompt-title"]')?.textContent).toBe("Time to move");
    expect(root.querySelector('[data-testid="prompt-body"]')?.textContent).toBe(
      "Build ATK with 10 pushups.",
    );
  });

  it("snooze button click invokes onSnooze with the default snooze deadline", () => {
    const onSnooze = vi.fn<(newState: SnoozeState) => void>();
    const root = renderBanner({ onSnooze, now: () => T0 });
    findButton(root, "snooze-btn").click();
    expect(onSnooze).toHaveBeenCalledTimes(1);
    expect(onSnooze.mock.calls[0]![0].snoozedUntil).toBe(T0 + DEFAULT_SNOOZE_MS);
  });

  it("disable-session button click invokes onDisableForSession with the active session id", () => {
    const onDisableForSession = vi.fn<(newState: SnoozeState) => void>();
    const root = renderBanner({
      activeSessionId: "coding-session-7",
      onDisableForSession,
    });
    findButton(root, "disable-session-btn").click();
    expect(onDisableForSession).toHaveBeenCalledTimes(1);
    expect(onDisableForSession.mock.calls[0]![0].disabledForSessionId).toBe("coding-session-7");
  });

  it("disables the disable-session button when activeSessionId is undefined", () => {
    const root = renderBanner({ activeSessionId: undefined });
    expect(findButton(root, "disable-session-btn").disabled).toBe(true);
  });

  it("dismiss button click invokes onDismiss", () => {
    const onDismiss = vi.fn();
    const root = renderBanner({ onDismiss });
    findButton(root, "dismiss-btn").click();
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
