/**
 * Tests for the snooze/session-disable gate wired into the prompt trigger.
 *
 * Sub-AC 3c: before firing any workout prompt, both snooze state and
 * session-disable state are checked; if either is active the prompt is
 * suppressed without delivering the notification.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createPromptTrigger } from '../src/prompt-trigger';
import type { NotificationDispatcher } from '../../../packages/shared/src/prompt-notification';

const SESSION_ID = 'aabbccdd-1111-4000-8000-000000000001';
const T0 = 1_700_000_000_000;

function makeDispatcher(): { dispatcher: NotificationDispatcher; state: { sent: number } } {
  const state = { sent: 0 };
  return {
    dispatcher: {
      async send(): Promise<boolean> {
        state.sent += 1;
        return true;
      },
    },
    state,
  };
}

describe('createPromptTrigger — snooze gate', () => {
  it('delivers a prompt when snooze state is empty', async () => {
    const { dispatcher, state } = makeDispatcher();
    const trigger = createPromptTrigger({
      dispatcher,
      sessionId: SESSION_ID,
      now: () => T0,
      uuidv4: () => '00000000-0000-4000-8000-000000000099',
    });
    const result = await trigger.dispatchPrompt('no_action_idle');
    expect(result).toBe(true);
    expect(state.sent).toBe(1);
  });

  it('suppresses a prompt while snooze is active', async () => {
    const { dispatcher, state } = makeDispatcher();
    let clock = T0;
    const trigger = createPromptTrigger({
      dispatcher,
      sessionId: SESSION_ID,
      now: () => clock,
      uuidv4: () => '00000000-0000-4000-8000-000000000099',
    });

    trigger.snooze(5 * 60_000);

    clock = T0 + 1_000;
    const result = await trigger.dispatchPrompt('no_action_idle');
    expect(result).toBe(false);
    expect(state.sent).toBe(0);
  });

  it('allows prompts again after the snooze window elapses', async () => {
    const { dispatcher, state } = makeDispatcher();
    let clock = T0;
    const trigger = createPromptTrigger({
      dispatcher,
      sessionId: SESSION_ID,
      now: () => clock,
      uuidv4: () => '00000000-0000-4000-8000-000000000099',
    });

    trigger.snooze(60_000);

    clock = T0 + 60_001;
    const result = await trigger.dispatchPrompt('no_action_idle');
    expect(result).toBe(true);
    expect(state.sent).toBe(1);
  });

  it('suppresses a prompt when the session is disabled', async () => {
    const { dispatcher, state } = makeDispatcher();
    const trigger = createPromptTrigger({
      dispatcher,
      sessionId: SESSION_ID,
      now: () => T0,
      uuidv4: () => '00000000-0000-4000-8000-000000000099',
    });

    trigger.disableForSession();
    const result = await trigger.dispatchPrompt('cumulative_session');
    expect(result).toBe(false);
    expect(state.sent).toBe(0);
  });

  it('allows prompts again after clearSnooze', async () => {
    const { dispatcher, state } = makeDispatcher();
    const trigger = createPromptTrigger({
      dispatcher,
      sessionId: SESSION_ID,
      now: () => T0,
      uuidv4: () => '00000000-0000-4000-8000-000000000099',
    });

    trigger.snooze(5 * 60_000);
    trigger.clearSnooze();
    const result = await trigger.dispatchPrompt('manual');
    expect(result).toBe(true);
    expect(state.sent).toBe(1);
  });

  it('suppresses when both snooze and session-disable are set', async () => {
    const { dispatcher, state } = makeDispatcher();
    const trigger = createPromptTrigger({
      dispatcher,
      sessionId: SESSION_ID,
      now: () => T0,
      uuidv4: () => '00000000-0000-4000-8000-000000000099',
    });

    trigger.snooze(5 * 60_000);
    trigger.disableForSession();
    const result = await trigger.dispatchPrompt('turn_count');
    expect(result).toBe(false);
    expect(state.sent).toBe(0);
  });

  it('getSnoozeState reflects the current snooze', () => {
    const { dispatcher } = makeDispatcher();
    const trigger = createPromptTrigger({
      dispatcher,
      sessionId: SESSION_ID,
      now: () => T0,
    });

    expect(trigger.getSnoozeState()).toEqual({});
    trigger.snooze(30_000);
    expect(trigger.getSnoozeState().snoozedUntil).toBe(T0 + 30_000);
    trigger.clearSnooze();
    expect(trigger.getSnoozeState()).toEqual({});
  });

  it('getSnoozeState reflects session-disable', () => {
    const { dispatcher } = makeDispatcher();
    const trigger = createPromptTrigger({
      dispatcher,
      sessionId: SESSION_ID,
      now: () => T0,
    });

    trigger.disableForSession();
    expect(trigger.getSnoozeState().disabledForSessionId).toBe(SESSION_ID);
  });

  it('does not throw when the dispatcher rejects', async () => {
    const badDispatcher: NotificationDispatcher = {
      async send() {
        throw new Error('network error');
      },
    };
    const trigger = createPromptTrigger({
      dispatcher: badDispatcher,
      sessionId: SESSION_ID,
      now: () => T0,
    });
    const result = await trigger.dispatchPrompt('manual');
    expect(result).toBe(false);
  });
});
