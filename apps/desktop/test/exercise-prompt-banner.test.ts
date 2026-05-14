/** @vitest-environment happy-dom */
import { describe, expect, it, vi } from "vitest";

import {
  mountExercisePromptBanner,
  type MountExercisePromptBannerOptions,
} from "../src/components/exercise-prompt-banner";
import type { ExerciseNotification } from "../../../packages/shared/src/prompt-notification";
import {
  DEFAULT_SNOOZE_MS,
  type SnoozeState,
} from "../../../packages/shared/src/snooze";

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

function mountBanner(
  overrides: Partial<MountExercisePromptBannerOptions> = {},
): { parent: HTMLElement } {
  const parent = document.createElement("div");
  mountExercisePromptBanner({
    parent,
    notification: buildNotification(),
    state: {},
    activeSessionId: "session-1",
    onSnooze: vi.fn(),
    onDisableForSession: vi.fn(),
    onDismiss: vi.fn(),
    ...overrides,
  });
  return { parent };
}

function findButton(parent: HTMLElement, testid: string): HTMLButtonElement {
  const button = parent.querySelector<HTMLButtonElement>(`[data-testid="${testid}"]`);
  expect(button).not.toBeNull();
  return button!;
}

describe("mountExercisePromptBanner", () => {
  it("renders title and body from the notification", () => {
    const { parent } = mountBanner();
    expect(parent.querySelector('[data-testid="prompt-title"]')?.textContent).toBe("Time to move");
    expect(parent.querySelector('[data-testid="prompt-body"]')?.textContent).toBe(
      "Build ATK with 10 pushups.",
    );
  });

  it("snooze button click invokes onSnooze with the default snooze deadline", () => {
    const onSnooze = vi.fn<(newState: SnoozeState) => void>();
    const { parent } = mountBanner({ onSnooze, now: () => T0 });
    findButton(parent, "snooze-btn").click();
    expect(onSnooze).toHaveBeenCalledTimes(1);
    expect(onSnooze.mock.calls[0]![0].snoozedUntil).toBe(T0 + DEFAULT_SNOOZE_MS);
  });

  it("disable-session button click invokes onDisableForSession with the active session id", () => {
    const onDisableForSession = vi.fn<(newState: SnoozeState) => void>();
    const { parent } = mountBanner({
      activeSessionId: "coding-session-7",
      onDisableForSession,
    });
    findButton(parent, "disable-session-btn").click();
    expect(onDisableForSession).toHaveBeenCalledTimes(1);
    expect(onDisableForSession.mock.calls[0]![0].disabledForSessionId).toBe("coding-session-7");
  });

  it("disables the disable-session button when activeSessionId is undefined", () => {
    const { parent } = mountBanner({ activeSessionId: undefined });
    expect(findButton(parent, "disable-session-btn").disabled).toBe(true);
  });

  it("dismiss button click invokes onDismiss", () => {
    const onDismiss = vi.fn();
    const { parent } = mountBanner({ onDismiss });
    findButton(parent, "dismiss-btn").click();
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("handle.destroy() removes the root element from parent", () => {
    const parent = document.createElement("div");
    const handle = mountExercisePromptBanner({
      parent,
      notification: buildNotification(),
      state: {},
      onSnooze: vi.fn(),
      onDisableForSession: vi.fn(),
      onDismiss: vi.fn(),
    });
    const root = parent.querySelector('[data-testid="exercise-prompt-banner"]');
    expect(root).not.toBeNull();
    handle.destroy();
    expect(parent.contains(root)).toBe(false);
  });
});
