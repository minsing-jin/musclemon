import type { ExerciseNotification } from "../../../../packages/shared/src/prompt-notification";
import { formatSuggestion } from "../../../../packages/shared/src/prompt-notification";
import {
  DEFAULT_SNOOZE_MS,
  reduceSnooze,
  snoozePrompt,
  type SnoozeState,
} from "../../../../packages/shared/src/snooze";

export interface MountExercisePromptBannerOptions {
  parent: HTMLElement;
  notification: ExerciseNotification;
  state: SnoozeState;
  activeSessionId?: string;
  onSnooze(newState: SnoozeState): void;
  onDisableForSession(newState: SnoozeState): void;
  onDismiss(): void;
  now?: () => number;
}

export interface ExercisePromptBannerHandle {
  destroy(): void;
}

export function mountExercisePromptBanner(
  options: MountExercisePromptBannerOptions,
): ExercisePromptBannerHandle {
  const root = buildShell(options.notification, options.activeSessionId);

  root.snoozeBtn.addEventListener("click", () => {
    const now = options.now ?? Date.now;
    const next = snoozePrompt(options.state, DEFAULT_SNOOZE_MS, now());
    options.onSnooze(next);
  });

  root.disableBtn.addEventListener("click", () => {
    if (options.activeSessionId === undefined) return;
    const next = reduceSnooze(options.state, {
      type: "disableForSession",
      sessionId: options.activeSessionId,
    });
    options.onDisableForSession(next);
  });

  root.dismissBtn.addEventListener("click", () => {
    options.onDismiss();
  });

  options.parent.appendChild(root.element);

  return {
    destroy(): void {
      if (root.element.parentNode === options.parent) {
        options.parent.removeChild(root.element);
      }
    },
  };
}

interface ShellRefs {
  element: HTMLElement;
  snoozeBtn: HTMLButtonElement;
  disableBtn: HTMLButtonElement;
  dismissBtn: HTMLButtonElement;
}

function buildShell(
  notification: ExerciseNotification,
  activeSessionId: string | undefined,
): ShellRefs {
  const element = document.createElement("div");
  element.className = "prompt-banner";
  element.dataset.testid = "exercise-prompt-banner";

  const title = document.createElement("h2");
  title.className = "prompt-banner__title";
  title.dataset.testid = "prompt-title";
  title.textContent = notification.title;

  const body = document.createElement("p");
  body.className = "prompt-banner__body";
  body.dataset.testid = "prompt-body";
  body.textContent = notification.body;

  const suggestion = document.createElement("p");
  suggestion.className = "prompt-banner__suggestion";
  suggestion.textContent = formatSuggestion(notification.suggestion);

  const actions = document.createElement("div");
  actions.className = "prompt-banner__actions";

  const snoozeBtn = makeButton(
    "Snooze 5 min",
    "prompt-banner__btn prompt-banner__btn--snooze",
    "snooze-btn",
  );

  const disableBtn = makeButton(
    "Disable for session",
    "prompt-banner__btn prompt-banner__btn--disable",
    "disable-session-btn",
  );
  disableBtn.disabled = activeSessionId === undefined;

  const dismissBtn = makeButton(
    "Dismiss",
    "prompt-banner__btn prompt-banner__btn--dismiss",
    "dismiss-btn",
  );

  actions.append(snoozeBtn, disableBtn, dismissBtn);
  element.append(title, body, suggestion, actions);

  return { element, snoozeBtn, disableBtn, dismissBtn };
}

function makeButton(text: string, className: string, testid: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.dataset.testid = testid;
  button.textContent = text;
  return button;
}
