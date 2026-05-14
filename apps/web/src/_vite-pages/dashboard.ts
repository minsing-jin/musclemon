/**
 * Dashboard page — renders the pet status card and the verified-workout
 * session history list inside the route shell.
 *
 * The page is a pure render-into-target function. The router decides when
 * it runs; nothing here knows about hashchange events.
 */

import { renderPetStatusCard } from "../components/pet-status-card";
import {
  renderBattleResultCard,
  type BattleResultCardOptions,
} from "../components/battle-result-card";
import {
  renderCameraPoseCard,
  type CameraPoseCardOptions,
} from "../components/camera-pose-card";
import {
  renderSessionHistoryList,
  type SessionHistoryListOptions,
} from "../components/session-history-list";
import {
  renderWorkoutTimerCard,
  type WorkoutTimerCardOptions,
} from "../components/workout-timer-card";
import { demoPet, type Pet } from "../pet";

export interface DashboardOptions {
  /** The pet to display. Defaults to the demo pet so the route renders
   *  before the API client lands. */
  pet?: Pet;
  /** Override how the session history list fetches data. Threaded through
   *  to the component so tests can stub the network without monkey-patching
   *  global `fetch`. */
  sessionHistory?: SessionHistoryListOptions;
  /** Override how the workout timer card is configured. Threaded through
   *  so the desktop sub-AC and tests can swap in an injected `WorkoutTimer`
   *  rather than relying on the card's own `setInterval` ticker. */
  workoutTimer?: WorkoutTimerCardOptions;
  cameraPose?: CameraPoseCardOptions;
  battleResult?: BattleResultCardOptions;
}

/** Render the dashboard into `target`, replacing its previous contents. */
export function renderDashboard(
  target: HTMLElement,
  options: DashboardOptions = {},
): void {
  const pet = options.pet ?? demoPet();

  // Build the page in a detached fragment, then swap atomically. This keeps
  // the live DOM consistent if the render throws partway through.
  const main = document.createElement("main");
  main.className = "shell shell--dashboard";
  main.setAttribute("role", "main");

  const eyebrow = document.createElement("p");
  eyebrow.className = "eyebrow";
  eyebrow.textContent = "Musclemon";

  const title = document.createElement("h1");
  title.textContent = "Dashboard";

  const subtitle = document.createElement("p");
  subtitle.className = "shell__subtitle";
  subtitle.textContent =
    "Your companion's progress at a glance — XP, evolution, and battle stats.";

  // Cheap top-level navigation row until the app grows a proper shell.
  // Provides two entry points into the friend-battle initiation flow:
  //   * "Friends & battles" → lands on the list, where the user picks
  //     a row before opening the modal.
  //   * "Start a battle" → deep-links straight to `#/friends/battle`,
  //     which raises the battle invitation modal as soon as the friend
  //     list resolves. Lets users skip a step when they already know
  //     they want to fight.
  const navRow = document.createElement("div");
  navRow.className = "shell__navrow shell__navrow--split";

  const startBattleLink = document.createElement("a");
  startBattleLink.className = "shell__action shell__action--primary";
  startBattleLink.href = "#/friends/battle";
  startBattleLink.textContent = "Start a battle";
  startBattleLink.setAttribute(
    "aria-label",
    "Open the friend battle invitation modal",
  );

  const friendsLink = document.createElement("a");
  friendsLink.className = "shell__link";
  friendsLink.href = "#/friends";
  friendsLink.textContent = "Friends & battles →";

  navRow.append(startBattleLink, friendsLink);

  main.append(
    eyebrow,
    title,
    subtitle,
    renderPetStatusCard(pet),
    renderWorkoutTimerCard(options.workoutTimer),
    renderCameraPoseCard(options.cameraPose),
    renderBattleResultCard(options.battleResult),
    renderSessionHistoryList(options.sessionHistory),
    navRow,
  );

  target.replaceChildren(main);
}
