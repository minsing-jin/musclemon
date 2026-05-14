/**
 * Tray dropdown / popover UI component.
 *
 * Implements Seed AC 10003 Sub-AC 3: the menu-bar popover that surfaces
 * pet name, level, XP progress, and evolution stage. The Tauri tray
 * (see src-tauri/src/lib.rs) shows the host window when the icon is
 * clicked; this component owns what renders inside it.
 *
 * Sub-AC 3d adds snooze controls to the popover: a "Snooze 5 min"
 * button that calls `onSnooze()` and a "Disable for session" button
 * that calls `onDisableSession()`. Both are wired from main.ts to the
 * PromptTrigger returned by createPromptTrigger(). A status line below
 * the buttons reflects the current snooze state (refreshed on a
 * 1-second ticker so the remaining time counts down live).
 *
 * Boundaries:
 *  - Pure DOM. No I/O, no global state, no clocks captured at import
 *    time. The state layer is injected as a `PetStore` from the shared
 *    package, matching the convention used elsewhere in the app.
 *  - Stage / level / progress derivations live on the shared `PetStatusView`
 *    so this component never needs to know XP_PER_LEVEL or stage rules.
 *  - The component renders a fixed shell on mount and updates only the
 *    text and progress-bar nodes on subsequent emissions, so the popover
 *    does not flicker when the user opens it after an XP grant.
 */
import type { EvolutionStage, PetStatusView } from "../../../../packages/shared/src/pet";
import type { PetStore } from "../../../../packages/shared/src/pet-store";
import {
  DEFAULT_SNOOZE_MS,
  formatRemainingSnooze,
  type SnoozeState,
} from "../../../../packages/shared/src/snooze";

/** User-facing label for each evolution stage. Kept here, not in the
 *  shared model, because it's a UI concern (the model exposes raw stage
 *  ids; other clients may want different labels). */
const STAGE_LABELS: Record<EvolutionStage, string> = {
  hatchling: "Hatchling",
  trainee: "Trainee",
  champion: "Champion",
};

/** Empty-state copy shown before the store has been initialized. */
const EMPTY_NAME = "No pet yet";
const EMPTY_SPECIES = "—";
const EMPTY_STAGE_LABEL = "—";

export interface MountPetPopoverOptions {
  /** Where to mount the popover (typically `#app` in index.html). */
  parent: HTMLElement;
  /** The pet state-management layer from the shared package. */
  store: PetStore;
  /**
   * Called when the user clicks "Snooze 5 min". The durationMs argument
   * is always DEFAULT_SNOOZE_MS — the parameter is there so callers can
   * pass the same signature as `PromptTrigger.snooze`. If omitted the
   * button is rendered but clicking it is a no-op (useful in tests that
   * only care about the pet view).
   */
  onSnooze?: (durationMs?: number) => void;
  /**
   * Called when the user clicks "Disable for session". If omitted the
   * button is rendered but clicking it is a no-op.
   */
  onDisableSession?: () => void;
  /**
   * Returns a snapshot of the current snooze state for the status line.
   * When provided, the popover refreshes the status label once per second.
   * When omitted the status line is hidden.
   */
  getSnoozeState?: () => SnoozeState;
  /**
   * Override the clock used for the snooze status refresh. Defaults to
   * `Date.now`. Pass a fixed function in tests for determinism.
   */
  now?: () => number;
}

export interface PetPopoverHandle {
  /** Tear down the subscription and remove the rendered tree. */
  destroy(): void;
}

/**
 * Mount the pet popover into `parent` and subscribe it to `store`.
 *
 * Returns a handle whose `destroy()` cleans up the subscription. The
 * caller (typically `main.ts`) keeps the handle for lifecycle parity
 * with HMR; production builds simply mount once and never tear down.
 */
export function mountPetPopover(options: MountPetPopoverOptions): PetPopoverHandle {
  const { parent, store } = options;
  const clock = options.now ?? Date.now;

  // Build the static shell once. Subsequent updates poke the text and
  // progress-bar nodes directly so we don't reflow the entire popover.
  const root = buildShell();
  parent.replaceChildren(root.element);

  // ---- Snooze button -------------------------------------------------------
  root.snoozeBtn.addEventListener("click", () => {
    options.onSnooze?.(DEFAULT_SNOOZE_MS);
  });

  // ---- Disable-for-session button ------------------------------------------
  root.disableBtn.addEventListener("click", () => {
    options.onDisableSession?.();
  });

  // ---- Snooze status refresh -----------------------------------------------
  // When the caller provides getSnoozeState, we refresh the status line every
  // second so the remaining countdown ticks down live. When it's not provided
  // we hide the status area entirely.
  let snoozeTickHandle: ReturnType<typeof window.setInterval> | undefined;

  function refreshSnoozeStatus(): void {
    if (!options.getSnoozeState) return;
    const state = options.getSnoozeState();
    const now = clock();

    if (state.snoozedUntil !== undefined && state.snoozedUntil > now) {
      const remaining = formatRemainingSnooze(state, now) ?? "";
      root.snoozeStatus.textContent = `Snoozed — ${remaining} remaining`;
      root.snoozeStatus.dataset.status = "snoozed";
    } else if (state.disabledForSessionId !== undefined) {
      root.snoozeStatus.textContent = "Prompts disabled for this session";
      root.snoozeStatus.dataset.status = "disabled";
    } else {
      root.snoozeStatus.textContent = "";
      root.snoozeStatus.dataset.status = "idle";
    }
  }

  if (options.getSnoozeState) {
    // Show the status area and start the ticker.
    root.snoozeStatus.removeAttribute("hidden");
    refreshSnoozeStatus();
    snoozeTickHandle = window.setInterval(refreshSnoozeStatus, 1_000);
  }

  // ---- Pet view subscription -----------------------------------------------
  function applyView(view: PetStatusView | undefined): void {
    if (view === undefined) {
      // Empty/loading state. Rare in practice (the desktop seeds a demo
      // pet at boot) but we still want the popover to render *something*
      // rather than blank during the gap between window-show and the
      // first dispatch.
      root.name.textContent = EMPTY_NAME;
      root.species.textContent = EMPTY_SPECIES;
      root.level.textContent = "—";
      root.stage.textContent = EMPTY_STAGE_LABEL;
      root.xp.textContent = "—";
      root.fill.style.width = "0%";
      root.caption.textContent = "Awaiting first workout…";
      root.bar.setAttribute("aria-valuenow", "0");
      root.bar.setAttribute("aria-valuemax", "0");
      root.bar.setAttribute("aria-valuetext", "no progress yet");
      // Stage data attribute drives stage-specific styling (color tints).
      root.element.dataset.stage = "unknown";
      return;
    }

    const totalForLevel = view.xpInCurrentLevel + view.xpToNextLevel;
    const progressPct = clampPercent(view.levelProgress * 100);
    const stageLabel = STAGE_LABELS[view.evolutionStage];

    root.name.textContent = view.name;
    root.species.textContent = view.species;
    root.level.textContent = String(view.level);
    root.stage.textContent = stageLabel;
    root.xp.textContent = String(view.xp);
    root.fill.style.width = `${progressPct}%`;
    root.caption.textContent =
      `${view.xpInCurrentLevel} / ${totalForLevel} XP to L${view.level + 1}`;

    // Native progress semantics so screen readers and a11y tooling can
    // announce XP progress without depending on the visual bar.
    root.bar.setAttribute("aria-valuenow", String(view.xpInCurrentLevel));
    root.bar.setAttribute("aria-valuemax", String(totalForLevel));
    root.bar.setAttribute(
      "aria-valuetext",
      `${view.xpInCurrentLevel} of ${totalForLevel} XP toward level ${view.level + 1}`,
    );

    root.element.dataset.stage = view.evolutionStage;
  }

  // Render the current view (if any) before subscribing so the popover
  // never flashes the empty state when an initial state was provided.
  applyView(store.getView());

  const unsubscribe = store.subscribe(applyView);

  return {
    destroy(): void {
      unsubscribe();
      if (snoozeTickHandle !== undefined) {
        window.clearInterval(snoozeTickHandle);
      }
      if (root.element.parentNode === parent) {
        parent.removeChild(root.element);
      }
    },
  };
}

interface ShellRefs {
  element: HTMLElement;
  name: HTMLElement;
  species: HTMLElement;
  level: HTMLElement;
  stage: HTMLElement;
  xp: HTMLElement;
  bar: HTMLElement;
  fill: HTMLElement;
  caption: HTMLElement;
  /** "Snooze 5 min" button. */
  snoozeBtn: HTMLButtonElement;
  /** "Disable for session" button. */
  disableBtn: HTMLButtonElement;
  /** One-line status label showing remaining snooze or session-disable state. */
  snoozeStatus: HTMLElement;
}

/**
 * Build the popover DOM once and return references to the cells the
 * subscription updates. Using a structured builder (rather than
 * innerHTML) avoids re-parsing on each tick and lets us hold direct
 * node references for fast updates.
 */
function buildShell(): ShellRefs {
  const element = document.createElement("main");
  element.className = "popover";
  element.dataset.testid = "pet-status";
  element.dataset.stage = "unknown";

  const eyebrow = document.createElement("p");
  eyebrow.className = "popover__eyebrow";
  eyebrow.textContent = "Musclemon";

  const name = document.createElement("h1");
  name.className = "popover__name";
  name.dataset.testid = "pet-name";

  const species = document.createElement("p");
  species.className = "popover__species";
  species.dataset.testid = "pet-species";

  const stats = document.createElement("dl");
  stats.className = "popover__stats";

  const level = makeStatCell(stats, "Level", "pet-level");
  const stage = makeStatCell(stats, "Stage", "pet-stage");
  const xp = makeStatCell(stats, "XP", "pet-xp");

  const bar = document.createElement("div");
  bar.className = "popover__xp-bar";
  bar.setAttribute("role", "progressbar");
  bar.setAttribute("aria-label", "XP progress to next level");
  bar.setAttribute("aria-valuemin", "0");

  const fill = document.createElement("div");
  fill.className = "popover__xp-fill";
  bar.appendChild(fill);

  const caption = document.createElement("p");
  caption.className = "popover__xp-caption";
  caption.dataset.testid = "pet-xp-caption";

  // ---- Snooze controls (Sub-AC 3d) -----------------------------------------

  const snoozeControls = document.createElement("div");
  snoozeControls.className = "popover__snooze-controls";
  snoozeControls.dataset.testid = "snooze-controls";

  const snoozeBtn = document.createElement("button");
  snoozeBtn.className = "popover__btn popover__btn--snooze";
  snoozeBtn.dataset.testid = "snooze-btn";
  snoozeBtn.type = "button";
  snoozeBtn.textContent = "Snooze 5 min";

  const disableBtn = document.createElement("button");
  disableBtn.className = "popover__btn popover__btn--disable";
  disableBtn.dataset.testid = "disable-session-btn";
  disableBtn.type = "button";
  disableBtn.textContent = "Disable for session";

  snoozeControls.append(snoozeBtn, disableBtn);

  // Status line: hidden by default; mountPetPopover removes `hidden`
  // when getSnoozeState is provided so callers that don't need the
  // feature incur zero layout cost.
  const snoozeStatus = document.createElement("p");
  snoozeStatus.className = "popover__snooze-status";
  snoozeStatus.dataset.testid = "snooze-status";
  snoozeStatus.dataset.status = "idle";
  snoozeStatus.setAttribute("hidden", "");
  snoozeStatus.setAttribute("aria-live", "polite");
  snoozeStatus.setAttribute("aria-atomic", "true");

  element.append(eyebrow, name, species, stats, bar, caption, snoozeControls, snoozeStatus);

  return { element, name, species, level, stage, xp, bar, fill, caption, snoozeBtn, disableBtn, snoozeStatus };
}

function makeStatCell(parent: HTMLElement, label: string, testid: string): HTMLElement {
  const cell = document.createElement("div");
  cell.className = "popover__stat";

  const dt = document.createElement("dt");
  dt.textContent = label;

  const dd = document.createElement("dd");
  dd.dataset.testid = testid;

  cell.append(dt, dd);
  parent.appendChild(cell);
  return dd;
}

function clampPercent(pct: number): number {
  if (!Number.isFinite(pct)) return 0;
  if (pct < 0) return 0;
  if (pct > 100) return 100;
  // Round to one decimal so the bar moves smoothly without producing
  // long floating-point strings in the inline style attribute.
  return Math.round(pct * 10) / 10;
}
