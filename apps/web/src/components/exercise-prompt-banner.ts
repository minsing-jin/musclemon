import type { ExerciseNotification } from "../../../../packages/shared/src/prompt-notification";
import { formatSuggestion } from "../../../../packages/shared/src/prompt-notification";
import {
  DEFAULT_SNOOZE_MS,
  reduceSnooze,
  snoozePrompt,
  type SnoozeState,
} from "../../../../packages/shared/src/snooze";

export interface ExercisePromptBannerOptions {
  notification: ExerciseNotification;
  state: SnoozeState;
  activeSessionId?: string;
  onSnooze(newState: SnoozeState): void;
  onDisableForSession(newState: SnoozeState): void;
  onDismiss(): void;
  now?: () => number;
}

export function renderExercisePromptBanner(options: ExercisePromptBannerOptions): HTMLElement {
  const root = document.createElement("div");
  root.className = "prompt-banner";
  root.dataset.testid = "exercise-prompt-banner";

  const title = document.createElement("h2");
  title.className = "prompt-banner__title";
  title.dataset.testid = "prompt-title";
  title.textContent = options.notification.title;

  const body = document.createElement("p");
  body.className = "prompt-banner__body";
  body.dataset.testid = "prompt-body";
  body.textContent = options.notification.body;

  const suggestion = document.createElement("p");
  suggestion.className = "prompt-banner__suggestion";
  suggestion.textContent = formatSuggestion(options.notification.suggestion);

  const actions = document.createElement("div");
  actions.className = "prompt-banner__actions";

  const snoozeBtn = makeButton(
    "Snooze 5 min",
    "prompt-banner__btn prompt-banner__btn--snooze",
    "snooze-btn",
  );
  snoozeBtn.addEventListener("click", () => {
    const now = options.now ?? Date.now;
    const next = snoozePrompt(options.state, DEFAULT_SNOOZE_MS, now());
    options.onSnooze(next);
  });

  const disableBtn = makeButton(
    "Disable for session",
    "prompt-banner__btn prompt-banner__btn--disable",
    "disable-session-btn",
  );
  disableBtn.disabled = options.activeSessionId === undefined;
  disableBtn.addEventListener("click", () => {
    if (options.activeSessionId === undefined) return;
    const next = reduceSnooze(options.state, {
      type: "disableForSession",
      sessionId: options.activeSessionId,
    });
    options.onDisableForSession(next);
  });

  const dismissBtn = makeButton(
    "Dismiss",
    "prompt-banner__btn prompt-banner__btn--dismiss",
    "dismiss-btn",
  );
  dismissBtn.addEventListener("click", () => {
    options.onDismiss();
  });

  actions.append(snoozeBtn, disableBtn, dismissBtn);
  root.append(title, body, suggestion, actions);
  return root;
}

function makeButton(text: string, className: string, testid: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.dataset.testid = testid;
  button.textContent = text;
  return button;
}
