/**
 * Desktop-side dispatcher for exercise-prompt notifications.
 *
 * Implements the `NotificationDispatcher` contract from
 * `packages/shared/src/prompt-notification.ts` for the Tauri menu-bar
 * app. The Tauri WebView (WKWebView on macOS, WebView2 on Windows,
 * WebKitGTK on Linux) routes the HTML5 Notification API through the
 * host OS notification center on supported platforms and falls back to
 * a no-op when the API is unavailable (e.g. headless preview).
 *
 * Why not the dedicated `tauri-plugin-notification` *yet*: it would add
 * a new npm dep + capability. The Web Notification API is sufficient
 * for the production-lite PoC and gives us:
 *   - native macOS / Windows notifications inside the Tauri shell
 *   - graceful degradation in `vite dev` previewed in a browser
 *   - no extra install step blocking the demo
 * A later sub-AC can swap this implementation for the plugin without
 * touching any caller — the contract is the seam.
 *
 * Boundaries:
 *   - The shared payload is built by `buildExerciseNotification` and
 *     only travels into this file via `send()`. The dispatcher does
 *     not pick exercises, format copy, or know about triggers.
 *   - Permission is requested lazily: we ask once on first send, cache
 *     the result for the life of the renderer, and degrade to "false"
 *     (suppressed) if the user denies. We never throw on the
 *     unsupported / denied paths — the seed contract for `send` says
 *     return `false`, do not throw.
 */
import type {
  ExerciseNotification,
  NotificationDispatcher,
} from "../../../packages/shared/src/prompt-notification";

/** What the underlying environment supports for desktop notifications. */
type Capability = "web-notification" | "unsupported";

/** User interaction with a delivered prompt. The desktop reports these
 *  to the backend so a future analytics / debugging query can answer
 *  "how many prompts did the user ack vs. dismiss?". Closed enum on
 *  purpose; mirrors `NotificationAction` in api-client.ts. */
export type PromptInteraction = "acknowledged" | "dismissed";

/** Callback the dispatcher fires when the user clicks ("acknowledged")
 *  or closes ("dismissed") a delivered notification. Returning a
 *  Promise lets the desktop main module await the network round-trip
 *  in tests; rejections are logged and swallowed by the dispatcher so
 *  one bad ack never breaks the next prompt. */
export type PromptInteractionHandler = (event: {
  notificationId: string;
  trigger: ExerciseNotification["trigger"];
  interaction: PromptInteraction;
  occurredAt: number;
}) => void | Promise<void>;

interface InternalState {
  capability: Capability;
  /** `undefined` until we have asked once. After: "granted" / "denied" / "default". */
  permission?: NotificationPermission;
  /** In-flight permission request, deduped so two near-simultaneous
   *  triggers do not pop two OS dialogs. */
  permissionRequest?: Promise<NotificationPermission>;
  /** Notification ids we have already reported an interaction for.
   *  WebKit fires both `onclick` and `onclose` for the same notification
   *  on macOS — without this, every ack would also produce a dismissal
   *  in the analytics stream. */
  reportedIds: Set<string>;
}

function detectCapability(): Capability {
  if (typeof window === "undefined") return "unsupported";
  if (typeof Notification === "undefined") return "unsupported";
  return "web-notification";
}

async function ensurePermission(
  state: InternalState,
): Promise<NotificationPermission> {
  if (state.permission && state.permission !== "default") {
    return state.permission;
  }
  // Some embeddings expose Notification.permission synchronously without
  // ever being "granted" — fall through to requestPermission in that
  // case.
  const current = Notification.permission;
  if (current === "granted") {
    state.permission = current;
    return current;
  }
  if (state.permissionRequest) return state.permissionRequest;
  state.permissionRequest = Notification.requestPermission()
    .then((result) => {
      state.permission = result;
      return result;
    })
    .catch(() => {
      // requestPermission can reject in older Safari-flavored WebViews
      // when called outside a user gesture. Treat that as "default" so
      // a future user gesture can ask again.
      state.permission = "default";
      return "default" as NotificationPermission;
    })
    .finally(() => {
      state.permissionRequest = undefined;
    });
  return state.permissionRequest;
}

/** Options accepted by the desktop dispatcher constructor. The
 *  `onInteraction` handler is what wires Sub-AC 4 to the backend —
 *  `main.ts` plugs in a callback that POSTs the ack / dismissal to
 *  `/v1/notifications/events`. Optional so unit tests can construct a
 *  dispatcher without an API client. */
export interface CreateDesktopPromptDispatcherOptions {
  /** Fires once per delivered notification when the user interacts
   *  with it. Implementations typically post to the backend; see
   *  api-client.ts:reportNotificationEvent. */
  onInteraction?: PromptInteractionHandler;
  /** Override for tests — provides a deterministic clock without
   *  depending on the global `Date.now`. */
  now?: () => number;
}

/**
 * Build a desktop dispatcher. The returned object satisfies the shared
 * `NotificationDispatcher` contract.
 *
 * The constructor is a function (not a class) to keep parity with the
 * other small modules in this codebase and to make swapping in a fake
 * dispatcher in tests as easy as `{ send: async () => true }`.
 */
export function createDesktopPromptDispatcher(
  options: CreateDesktopPromptDispatcherOptions = {},
): NotificationDispatcher {
  const state: InternalState = {
    capability: detectCapability(),
    reportedIds: new Set(),
  };
  const now = options.now ?? Date.now;
  const onInteraction = options.onInteraction;

  function reportOnce(
    notification: ExerciseNotification,
    interaction: PromptInteraction,
  ): void {
    if (!onInteraction) return;
    if (state.reportedIds.has(notification.id)) return;
    state.reportedIds.add(notification.id);
    let outcome: void | Promise<void>;
    try {
      outcome = onInteraction({
        notificationId: notification.id,
        trigger: notification.trigger,
        interaction,
        occurredAt: now(),
      });
    } catch (error) {
      // The handler is user-supplied — never let a synchronous throw
      // crash the WebView's event loop. Log and move on.
      // eslint-disable-next-line no-console
      console.warn("[musclemon] notification interaction handler threw", error);
      return;
    }
    if (outcome && typeof (outcome as Promise<void>).then === "function") {
      (outcome as Promise<void>).catch((error) => {
        // eslint-disable-next-line no-console
        console.warn("[musclemon] notification interaction handler rejected", error);
      });
    }
  }

  return {
    async send(notification: ExerciseNotification): Promise<boolean> {
      if (state.capability === "unsupported") return false;

      let permission: NotificationPermission;
      try {
        permission = await ensurePermission(state);
      } catch {
        return false;
      }
      if (permission !== "granted") return false;

      try {
        // The Notification constructor is the side effect. We capture
        // the instance only to attach an onclick handler for the
        // primary action; the OS owns the lifecycle (auto-dismiss,
        // user click, action-center hand-off).
        const n = new Notification(notification.title, {
          body: notification.body,
          // `tag` lets the OS coalesce duplicate notifications when a
          // single trigger fans out to multiple surfaces. The shared
          // builder already deduplicates by uuid; reusing `id` here
          // keeps that contract.
          tag: notification.id,
          // No explicit icon — Tauri sets the app icon system-side, and
          // the OS uses that as the notification glyph. Browser-preview
          // shows a default Chrome / Safari icon.
        });
        // The "Start workout" CTA: clicking the notification focuses
        // the Tauri window so the user can begin verification. We
        // intentionally do not navigate anywhere — the workout flow
        // lives in a sibling AC; this is the smallest hand-off that
        // makes the prompt feel actionable instead of decorative.
        n.onclick = (): void => {
          reportOnce(notification, "acknowledged");
          try {
            window.focus();
          } catch {
            /* best-effort — Tauri windows manage focus elsewhere */
          }
        };
        // `onclose` fires when the user dismisses the notification
        // without clicking — either by closing the OS bubble or by
        // ignoring it long enough for the OS to retire it to the
        // notification center. We treat both as "dismissed" because
        // the user neither acknowledged nor started a workout.
        n.onclose = (): void => {
          reportOnce(notification, "dismissed");
        };
        return true;
      } catch {
        // Some older WebViews reject the Notification constructor
        // even after permission is granted (sandboxed iframes, etc.).
        // We have already promised the caller we never throw on a
        // supported surface — return false instead.
        return false;
      }
    },
  };
}
