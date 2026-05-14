/**
 * Tests for the desktop prompt notifier (Sub-AC 4 of AC 2).
 *
 * The notifier owns two responsibilities for this sub-AC:
 *   1. Construct an OS notification when permission is granted, and
 *   2. Surface ack ("user clicked the notification") and dismiss
 *      ("user closed the notification without clicking") events to a
 *      caller-provided handler so `main.ts` can post them to the
 *      backend's `/v1/notifications/events` route.
 *
 * The OS notification is the smallest piece of the WebView API we can
 * fake: a constructor that captures the handler assignments so the
 * test can drive them. We reset the global between cases so a denied
 * permission in one test does not bleed into the next.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createDesktopPromptDispatcher,
  type PromptInteractionHandler,
} from "../src/prompt-notifier";
import {
  buildExerciseNotification,
  type ExerciseNotification,
} from "../../../packages/shared/src/prompt-notification";

const T0 = Date.parse("2026-05-06T12:00:00Z");
const NOTIF_ID = "11111111-2222-4333-8444-555555555555";

interface FakeNotification {
  title: string;
  options: NotificationOptions | undefined;
  onclick?: () => void;
  onclose?: () => void;
}

function installFakeNotificationGlobal({
  permission,
  storage,
}: {
  permission: NotificationPermission;
  storage: FakeNotification[];
}): void {
  class FakeCtor {
    static permission: NotificationPermission = permission;
    static async requestPermission(): Promise<NotificationPermission> {
      return permission;
    }
    public onclick?: () => void;
    public onclose?: () => void;
    constructor(public title: string, public options?: NotificationOptions) {
      storage.push(this as unknown as FakeNotification);
    }
  }
  // jsdom is not present in this test env; Notification lives on
  // globalThis. We assert-cast to `any` here because the test only
  // needs the bits we use, not the full WebIDL surface.
  (globalThis as Record<string, unknown>).Notification = FakeCtor as unknown as typeof Notification;
  // The dispatcher reads `typeof window` to detect an unsupported
  // environment; provide a minimal shim.
  if (typeof (globalThis as Record<string, unknown>).window === "undefined") {
    (globalThis as Record<string, unknown>).window = globalThis;
  }
}

function uninstallNotificationGlobal(): void {
  delete (globalThis as Record<string, unknown>).Notification;
}

function buildPayload(): ExerciseNotification {
  return buildExerciseNotification({
    notificationId: NOTIF_ID,
    trigger: "no_action_idle",
    now: T0,
  });
}

describe("createDesktopPromptDispatcher", () => {
  let stored: FakeNotification[] = [];

  beforeEach(() => {
    stored = [];
  });

  afterEach(() => {
    uninstallNotificationGlobal();
  });

  it("returns false when the Notification API is unavailable", async () => {
    // No fake installed → capability detected as unsupported.
    const dispatcher = createDesktopPromptDispatcher();
    expect(await dispatcher.send(buildPayload())).toBe(false);
  });

  it("returns false when permission is denied", async () => {
    installFakeNotificationGlobal({ permission: "denied", storage: stored });
    const dispatcher = createDesktopPromptDispatcher();
    expect(await dispatcher.send(buildPayload())).toBe(false);
    expect(stored).toHaveLength(0);
  });

  it("constructs a Notification when permission is granted", async () => {
    installFakeNotificationGlobal({ permission: "granted", storage: stored });
    const dispatcher = createDesktopPromptDispatcher();
    const payload = buildPayload();
    expect(await dispatcher.send(payload)).toBe(true);
    expect(stored).toHaveLength(1);
    expect(stored[0]!.title).toBe(payload.title);
    expect(stored[0]!.options?.body).toBe(payload.body);
    // The shared id is reused as the OS notification tag so duplicate
    // surfaces (push / OS) coalesce into one bubble.
    expect(stored[0]!.options?.tag).toBe(payload.id);
  });

  it("fires onInteraction with 'acknowledged' when the user clicks", async () => {
    installFakeNotificationGlobal({ permission: "granted", storage: stored });
    const handler = vi.fn<PromptInteractionHandler>();
    const dispatcher = createDesktopPromptDispatcher({
      onInteraction: handler,
      now: () => T0 + 1234,
    });
    const payload = buildPayload();
    await dispatcher.send(payload);
    stored[0]!.onclick?.();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith({
      notificationId: payload.id,
      trigger: payload.trigger,
      interaction: "acknowledged",
      occurredAt: T0 + 1234,
    });
  });

  it("fires onInteraction with 'dismissed' when the user closes without clicking", async () => {
    installFakeNotificationGlobal({ permission: "granted", storage: stored });
    const handler = vi.fn<PromptInteractionHandler>();
    const dispatcher = createDesktopPromptDispatcher({
      onInteraction: handler,
      now: () => T0,
    });
    const payload = buildPayload();
    await dispatcher.send(payload);
    stored[0]!.onclose?.();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith({
      notificationId: payload.id,
      trigger: payload.trigger,
      interaction: "dismissed",
      occurredAt: T0,
    });
  });

  it("dedupes onInteraction across click+close on the same notification", async () => {
    // WebKit on macOS fires both onclick and onclose for a clicked
    // notification. The dispatcher must report once — analytics that
    // double-counted ack+dismiss for the same id would be misleading.
    installFakeNotificationGlobal({ permission: "granted", storage: stored });
    const handler = vi.fn<PromptInteractionHandler>();
    const dispatcher = createDesktopPromptDispatcher({ onInteraction: handler });
    const payload = buildPayload();
    await dispatcher.send(payload);
    stored[0]!.onclick?.();
    stored[0]!.onclose?.();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0]![0].interaction).toBe("acknowledged");
  });

  it("does not let a thrown handler crash the WebView event loop", async () => {
    installFakeNotificationGlobal({ permission: "granted", storage: stored });
    const handler = vi.fn(() => {
      throw new Error("boom");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const dispatcher = createDesktopPromptDispatcher({ onInteraction: handler });
    await dispatcher.send(buildPayload());
    expect(() => stored[0]!.onclick?.()).not.toThrow();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("logs but does not throw when the handler rejects asynchronously", async () => {
    installFakeNotificationGlobal({ permission: "granted", storage: stored });
    const handler = vi.fn(async () => {
      throw new Error("network");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const dispatcher = createDesktopPromptDispatcher({ onInteraction: handler });
    await dispatcher.send(buildPayload());
    stored[0]!.onclick?.();
    // Let the rejection settle.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("works with no onInteraction handler at all (e.g. local-only build)", async () => {
    installFakeNotificationGlobal({ permission: "granted", storage: stored });
    const dispatcher = createDesktopPromptDispatcher();
    await dispatcher.send(buildPayload());
    expect(() => stored[0]!.onclick?.()).not.toThrow();
    expect(() => stored[0]!.onclose?.()).not.toThrow();
  });
});
