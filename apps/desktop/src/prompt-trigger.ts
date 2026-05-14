/**
 * Prompt trigger factory — wraps any NotificationDispatcher with the
 * snooze and session-disable gate from `packages/shared/src/snooze.ts`.
 *
 * Sub-AC 3c: Before firing any workout prompt, check both snooze state
 * and session-disable state; skip silently if either is active.
 *
 * Extracted from main.ts so the gate is unit-testable without the
 * DOM / timer side-effects that make entry-point modules hard to test.
 */
import {
  shouldAllowPrompt,
  reduceSnooze,
  snoozePrompt,
  pruneExpired,
  DEFAULT_SNOOZE_MS,
  type SnoozeState,
} from '../../../packages/shared/src/snooze';
import {
  buildExerciseNotification,
  type NotificationDispatcher,
  type TriggerReason,
} from '../../../packages/shared/src/prompt-notification';

export interface PromptTriggerOptions {
  /** The underlying surface dispatcher (desktop OS notification, NOOP, etc.). */
  dispatcher: NotificationDispatcher;
  /**
   * The active coding-session id used for session-disable checks. When
   * the user chooses "disable for this session", prompts are blocked
   * until the session id changes (i.e. the CLI is restarted).
   */
  sessionId: string;
  /** Injected clock — `Date.now` in production; a fixed value in tests. */
  now?: () => number;
  /** Injected uuid v4 generator — `crypto.randomUUID` in production. */
  uuidv4?: () => string;
}

export interface PromptTrigger {
  /**
   * Attempt to dispatch a prompt for the given trigger reason.
   *
   * Returns `true` when the notification was delivered, `false` when it
   * was suppressed — either by the snooze/session-disable gate or by the
   * underlying dispatcher returning `false` (permission denied, etc.).
   * Never throws.
   */
  dispatchPrompt(trigger: TriggerReason): Promise<boolean>;
  /**
   * Snooze exercise prompts for `durationMs` (default 5 minutes). Any
   * `dispatchPrompt` call within the window silently returns `false`.
   */
  snooze(durationMs?: number): void;
  /**
   * Suppress all exercise prompts for the remainder of the session bound
   * to `options.sessionId`. Prompts resume automatically once `sessionId`
   * changes — i.e. when the coding session ends and a new one starts.
   */
  disableForSession(): void;
  /** Remove both snooze and session-disable suppression immediately. */
  clearSnooze(): void;
  /** Read-only snapshot of the current snooze state (for devtools / tray UI). */
  getSnoozeState(): Readonly<SnoozeState>;
}

/**
 * Build a prompt trigger for the given surface. The returned object is
 * the single unit that main.ts (desktop) and any future CLI-side prompt
 * dispatcher plug into.
 */
export function createPromptTrigger(options: PromptTriggerOptions): PromptTrigger {
  const clock = options.now ?? Date.now;
  const genId = options.uuidv4 ?? (() => {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    const hex = '0123456789abcdef';
    const buf: string[] = [];
    for (let i = 0; i < 36; i += 1) {
      if (i === 8 || i === 13 || i === 18 || i === 23) buf.push('-');
      else if (i === 14) buf.push('4');
      else if (i === 19) buf.push(hex[(Math.random() * 4) | 8] as string);
      else buf.push(hex[(Math.random() * 16) | 0] as string);
    }
    return buf.join('');
  });

  let snoozeState: SnoozeState = {};

  return {
    async dispatchPrompt(trigger: TriggerReason): Promise<boolean> {
      const now = clock();
      // Prune stale entries so the state stays tidy across long sessions.
      snoozeState = pruneExpired(snoozeState, now, options.sessionId);

      // Gate: check snooze and session-disable before firing any workout prompt.
      const decision = shouldAllowPrompt({
        state: snoozeState,
        activeSessionId: options.sessionId,
        now,
      });
      if (!decision.allowed) {
        // Prompt suppressed by snooze or session-disable — return false
        // silently so the caller (tick loop / manual trigger) can move on.
        return false;
      }

      const notif = buildExerciseNotification({
        notificationId: genId(),
        trigger,
        now,
      });
      try {
        return await options.dispatcher.send(notif);
      } catch {
        // Defensive: the dispatcher contract says "never throw on unsupported
        // surface", but an unexpected rejection must not crash the tick loop.
        return false;
      }
    },

    snooze(durationMs: number = DEFAULT_SNOOZE_MS): void {
      snoozeState = snoozePrompt(snoozeState, durationMs, clock());
    },

    disableForSession(): void {
      snoozeState = reduceSnooze(snoozeState, {
        type: 'disableForSession',
        sessionId: options.sessionId,
      });
    },

    clearSnooze(): void {
      snoozeState = reduceSnooze(snoozeState, { type: 'clear' });
    },

    getSnoozeState(): Readonly<SnoozeState> {
      return snoozeState;
    },
  };
}
