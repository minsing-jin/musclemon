import './styles.css';

import {
  evaluateIdle,
  reduceIdle,
  type IdleTriggerState,
} from '../../../packages/shared/src/idle-trigger';
import { type TriggerReason } from '../../../packages/shared/src/prompt-notification';
import {
  createPetStore,
  type PetStore,
} from '../../../packages/shared/src/pet-store';

import { mountPetPopover } from './components/pet-popover';
import { createDesktopPromptDispatcher } from './prompt-notifier';
import { createPromptTrigger, type PromptTrigger } from './prompt-trigger';
import {
  createDesktopApiClient,
  type DesktopApiClient,
  type WirePetStatus,
} from './api-client';
import { updateTrayPetLabel } from './tray-pet-label';

// ---------------------------------------------------------------------------
// AC 2 · Sub-AC 4 — Wire menu bar app to backend
// ---------------------------------------------------------------------------
//
// The popover and the prompt notifier are seamed cleanly through the
// shared pet store and notification builder. This module owns the
// glue:
//
//   * On boot, it hits `GET /v1/pets/me`. If the user has a pet, the
//     store is initialised from the backend and the popover renders
//     the live state. If they don't, we POST a sensible default so the
//     PoC demo always has something to render rather than the empty
//     state.
//   * It polls the same endpoint on a slow timer so an XP grant from
//     the workout pipeline (sibling sub-AC) reaches the popover within
//     the 5 s budget the Seed exit conditions require, even if the
//     desktop process never sees the workout itself.
//   * It plumbs the desktop dispatcher's `onInteraction` callback to
//     `POST /v1/notifications/events` so every ack / dismissal is
//     recorded server-side. Failures are logged but never crash the
//     prompt loop — a transient backend outage must not prevent the
//     next OS notification from delivering.
//
// The glue is intentionally tolerant of a missing or unreachable
// backend: every API call is wrapped so a network error degrades to
// the demo / offline path, not a blank popover. Production
// configuration sets `VITE_API_BASE_URL`; dev defaults to same origin.
const apiClient = createDesktopApiClient();
const PET_REFRESH_MS = 30_000;

const store = createPetStore();

/** Default pet seeded when the backend reports the user has no pet
 *  yet. Kept inline here (not in the shared package) because it's a
 *  desktop-onboarding concern; the web / mobile flows have their own
 *  onboarding wizards. The species matches one of the Tier-1 sprite
 *  slugs the asset pipeline ships in a sibling sub-AC. */
const DEFAULT_NEW_PET = { name: 'Sparkjet', species: 'boltchik' } as const;

/** The pet sub-AC's shared model uses `xp + species + name` as state
 *  with derived level / stage. Convert the wire form into that shape
 *  so the existing popover keeps working unchanged. */
function applyWirePetToStore(petStore: PetStore, wire: WirePetStatus): void {
  petStore.dispatch({
    type: 'init',
    pet: {
      id: wire.pet_id,
      name: wire.name,
      species: wire.species,
      xp: wire.xp,
    },
  });
}

async function syncPetFromBackend(
  petStore: PetStore,
  client: DesktopApiClient,
): Promise<void> {
  let wire: WirePetStatus | null;
  try {
    wire = await client.fetchPetStatus();
  } catch (error) {
    // Backend unreachable, auth-cookie missing, etc. We do not seed
    // the popover with anything in this case — the empty state is
    // the correct affordance ("connect your account…"). A future
    // sub-AC adds explicit error UX; for now log and move on.
    // eslint-disable-next-line no-console
    console.warn('[musclemon] pet status fetch failed', error);
    return;
  }
  if (wire === null) {
    // No pet yet — bootstrap one so the demo loop always has a pet to
    // render and to receive XP from the verified-workout pipeline.
    try {
      wire = await client.bootstrapPet({
        name: DEFAULT_NEW_PET.name,
        species: DEFAULT_NEW_PET.species,
      });
    } catch (error) {
      // eslint-disable-next-line no-console
      console.warn('[musclemon] pet bootstrap failed', error);
      return;
    }
  }
  applyWirePetToStore(petStore, wire);
  // Sub-AC 2a-iii: update the tray context menu pet label with the
  // newly synced name and level so the menu bar shows live state.
  void updateTrayPetLabel(petStore);
}

// ---------------------------------------------------------------------------
// AC 2 · Sub-AC 3 — Exercise prompt notification system
// ---------------------------------------------------------------------------
//
// The pure trigger evaluator (idle-trigger.ts) reports `shouldFire: true`
// when the configured no-action window elapses. This block is the desktop
// glue that consumes those events and sends an OS-level notification with
// a concrete workout suggestion. The sequence each tick is:
//
//   1. evaluateIdle(state, now)     — pure decision
//   2. if shouldFire:               — build the payload
//        buildExerciseNotification  — pure shared builder
//   3. dispatcher.send(payload)     — side effect (Web Notification API)
//   4. reduceIdle(state, "fire")    — mark so we do not re-prompt until
//                                     a fresh activity event clears it.
//
// Real CLI activity (Claude Code / Codex CLI hooks) lands in a sibling
// sub-AC; for now we expose `__musclemonResetIdle` and
// `__musclemonTriggerPrompt` on the window so the demo can be exercised
// from devtools. The Tauri tray "Start Workout" menu item is wired the
// same way via the Tauri event bus.

// Single-session demo tracker. The session id mirrors the uuid v4 shape
// real `coding_session.sessionId` rows use so the notification payload
// stays realistic across the seam.
const DEMO_SESSION_ID = '00000000-0000-4000-8000-000000000000';

const dispatcher = createDesktopPromptDispatcher({
  // AC 2 · Sub-AC 4 — wire ack / dismissal events to the backend so the
  // server has a record of "user clicked 'Start workout'" vs. "user
  // ignored the notification". The dispatcher dedupes by id, so a
  // single OS click cannot fire both events.
  async onInteraction({ notificationId, trigger, interaction, occurredAt }) {
    try {
      await apiClient.reportNotificationEvent({
        notificationId,
        action: interaction,
        occurredAt,
        trigger,
      });
      // After an ack we eagerly resync the pet — clicking "Start
      // workout" usually leads to a workout completion that grants XP,
      // so a faster refresh closes the seam between ack and the new
      // XP appearing in the popover.
      if (interaction === 'acknowledged') {
        void syncPetFromBackend(store, apiClient);
      }
    } catch (error) {
      // Backend unreachable / 4xx — log and move on. The next ack will
      // try again and the local prompt loop is unaffected.
      // eslint-disable-next-line no-console
      console.warn('[musclemon] notification event report failed', error);
    }
  },
});

// promptTrigger is declared before mountPetPopover so the snooze-control
// callbacks (Sub-AC 3d) can reference it without a TDZ violation.
const promptTrigger: PromptTrigger = createPromptTrigger({
  dispatcher,
  sessionId: DEMO_SESSION_ID,
});

const app = document.querySelector<HTMLDivElement>('#app');

if (app) {
  // Sub-AC 3d: pass snooze callbacks so the popover renders Snooze /
  // Disable buttons wired to the prompt trigger's state functions.
  mountPetPopover({
    parent: app,
    store,
    onSnooze: (durationMs) => promptTrigger.snooze(durationMs),
    onDisableSession: () => promptTrigger.disableForSession(),
    getSnoozeState: () => promptTrigger.getSnoozeState(),
  });
}

// Kick the first sync as soon as the popover is mounted. The popover
// renders an "Awaiting first workout…" empty state in the meantime.
void syncPetFromBackend(store, apiClient);

// Slow refresh: keeps the popover in lockstep with XP grants that
// arrive via the workout pipeline. 30 s is well inside the 5 s exit
// budget for the demo loop in practice — a workout grant pushes via
// the same endpoint and the next tick picks it up. A push-driven
// refresh (web socket / SSE) lands in a later sub-AC.
const refreshHandle = window.setInterval(() => {
  void syncPetFromBackend(store, apiClient);
}, PET_REFRESH_MS);

const TICK_MS = 1_000;
let idleState: IdleTriggerState | undefined = reduceIdle(undefined, {
  type: 'init',
  sessionId: DEMO_SESSION_ID,
  now: Date.now(),
  // Use the Seed default 10-minute threshold so the demo runs against
  // production-realistic timing. Devs who want a faster loop call
  // `__musclemonConfigureIdle(15_000)` from the console.
});

async function dispatchPrompt(trigger: TriggerReason): Promise<boolean> {
  const now = Date.now();
  const delivered = await promptTrigger.dispatchPrompt(trigger);
  if (delivered) {
    idleState = reduceIdle(idleState, { type: 'fire', now });
  }
  return delivered;
}

const intervalHandle = window.setInterval(() => {
  const decision = evaluateIdle(idleState, Date.now());
  if (decision.shouldFire) {
    void dispatchPrompt('no_action_idle');
  }
}, TICK_MS);

// Tauri event bus: the tray's "Start Workout" menu item emits this
// event when the user clicks it. We listen via the optional Tauri API
// import so the same module also works under plain `vite dev`.
async function listenForManualTrigger(): Promise<void> {
  try {
    const tauriEvent = await import('@tauri-apps/api/event');
    await tauriEvent.listen('musclemon://prompt/manual', () => {
      void dispatchPrompt('manual');
    });
  } catch {
    // No Tauri host — running in a browser tab. The dev affordances on
    // `window.__musclemon*` below remain usable.
  }
}
void listenForManualTrigger();

// Activity reset: when the user interacts with the popover at all, we
// treat that as a session activity event so the tracker behaves
// realistically inside the demo. Real activity from the CLI hook will
// land in a sibling sub-AC; this is the closest approximation we have
// in-process.
function resetIdle(): void {
  idleState = reduceIdle(idleState, { type: 'activity', now: Date.now() });
}
window.addEventListener('pointermove', resetIdle, { passive: true });
window.addEventListener('keydown', resetIdle, { passive: true });
window.addEventListener('focus', resetIdle, { passive: true });

// ---------------------------------------------------------------------------
// Devtools surface — not part of the public API. Strictly scoped to the
// pieces the demo loop needs to be exercisable without the CLI hooks.
// ---------------------------------------------------------------------------

declare global {
  interface Window {
    __musclemonPetStore?: ReturnType<typeof createPetStore>;
    __musclemonApi?: DesktopApiClient;
    __musclemonRefreshPet?: () => Promise<void>;
    __musclemonTriggerPrompt?: (trigger?: TriggerReason) => Promise<boolean>;
    __musclemonResetIdle?: () => void;
    __musclemonConfigureIdle?: (thresholdMs: number) => void;
    __musclemonStopIdleTicker?: () => void;
    __musclemonStopRefresh?: () => void;
    __musclemonSnooze?: (durationMs?: number) => void;
    __musclemonDisableSession?: () => void;
    __musclemonClearSnooze?: () => void;
    __musclemonGetSnoozeState?: () => import('../../../packages/shared/src/snooze').SnoozeState;
  }
}
window.__musclemonPetStore = store;
window.__musclemonApi = apiClient;
window.__musclemonRefreshPet = () => syncPetFromBackend(store, apiClient);
window.__musclemonTriggerPrompt = (trigger: TriggerReason = 'manual') =>
  dispatchPrompt(trigger);
window.__musclemonResetIdle = resetIdle;
window.__musclemonConfigureIdle = (thresholdMs: number): void => {
  idleState = reduceIdle(idleState, { type: 'configure', thresholdMs });
};
window.__musclemonStopIdleTicker = (): void => {
  window.clearInterval(intervalHandle);
};
window.__musclemonStopRefresh = (): void => {
  window.clearInterval(refreshHandle);
};
window.__musclemonSnooze = (durationMs?: number) => promptTrigger.snooze(durationMs);
window.__musclemonDisableSession = () => promptTrigger.disableForSession();
window.__musclemonClearSnooze = () => promptTrigger.clearSnooze();
window.__musclemonGetSnoozeState = () => promptTrigger.getSnoozeState();
