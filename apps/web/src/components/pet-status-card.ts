/**
 * Pet status card.
 *
 * Pure renderer: takes a Pet, returns an HTMLElement. No fetching, no
 * lifecycle, no global state — the dashboard page composes it into the
 * route shell. This separation keeps the card trivially testable later.
 */

import { computeXpProgress, speciesGlyph, type Pet } from "../pet";
import { spriteForPet } from "../pet-sprites";

/** Build a single evolution-stage pip element. */
function renderStagePip(args: {
  stageIndex: number; // 1-based
  currentStage: number;
  label: string;
}): HTMLLIElement {
  const { stageIndex, currentStage, label } = args;
  const pip = document.createElement("li");
  pip.className = "pet-card__stage-pip";

  // States: locked (future), current, unlocked (past). Past stages are kept
  // visually distinct from locked ones so the user can see how far they have
  // evolved. The current stage is the visual focus.
  if (stageIndex < currentStage) {
    pip.classList.add("is-unlocked");
  } else if (stageIndex === currentStage) {
    pip.classList.add("is-current");
    pip.setAttribute("aria-current", "step");
  } else {
    pip.classList.add("is-locked");
  }

  const dot = document.createElement("span");
  dot.className = "pet-card__stage-dot";
  dot.setAttribute("aria-hidden", "true");
  dot.textContent = String(stageIndex);

  const text = document.createElement("span");
  text.className = "pet-card__stage-label";
  text.textContent = label;

  pip.append(dot, text);
  return pip;
}

/**
 * Render the pet status card for `pet` and return its root element. The
 * caller is responsible for placement in the DOM.
 */
export function renderPetStatusCard(pet: Pet): HTMLElement {
  const root = document.createElement("article");
  root.className = "pet-card";
  root.setAttribute("aria-label", `${pet.name} status`);

  // ---- Header: avatar + name/species/level ---------------------------------
  const header = document.createElement("header");
  header.className = "pet-card__header";

  const avatar = document.createElement("div");
  const sprite = spriteForPet(pet);
  avatar.className = "pet-card__avatar";
  avatar.setAttribute("role", "img");
  avatar.setAttribute("aria-label", sprite.alt);
  avatar.dataset.sprite = sprite.assetId;
  avatar.textContent = sprite.glyph || speciesGlyph(pet.species);

  const idBlock = document.createElement("div");
  idBlock.className = "pet-card__identity";

  const name = document.createElement("h2");
  name.className = "pet-card__name";
  name.textContent = pet.name;

  const meta = document.createElement("p");
  meta.className = "pet-card__meta";
  // e.g. "Sproutling · Lv 3"
  meta.textContent = `${capitalize(pet.species)} · Lv ${pet.level}`;

  idBlock.append(name, meta);
  header.append(avatar, idBlock);

  // ---- Evolution stage visualization --------------------------------------
  const stageSection = document.createElement("section");
  stageSection.className = "pet-card__stages";
  stageSection.setAttribute("aria-label", "Evolution stages");

  const stageHeading = document.createElement("p");
  stageHeading.className = "pet-card__section-title";
  stageHeading.textContent = "Evolution";

  const stageList = document.createElement("ol");
  stageList.className = "pet-card__stage-list";

  const stageCount = Math.max(1, pet.evolutionStageCount);
  for (let i = 1; i <= stageCount; i++) {
    const label =
      pet.evolutionStageLabels[i - 1] ?? `Stage ${i}`;
    stageList.append(
      renderStagePip({
        stageIndex: i,
        currentStage: pet.evolutionStage,
        label,
      }),
    );
  }

  stageSection.append(stageHeading, stageList);

  // ---- XP bar -------------------------------------------------------------
  const xp = computeXpProgress(pet);

  const xpSection = document.createElement("section");
  xpSection.className = "pet-card__xp";
  xpSection.setAttribute("aria-label", "Experience progress");

  const xpHeading = document.createElement("p");
  xpHeading.className = "pet-card__section-title";
  xpHeading.textContent = "XP";

  const xpRow = document.createElement("div");
  xpRow.className = "pet-card__xp-row";

  const bar = document.createElement("div");
  bar.className = "pet-card__xp-bar";
  // Native semantics so screen readers announce progress.
  bar.setAttribute("role", "progressbar");
  bar.setAttribute("aria-valuemin", "0");
  bar.setAttribute("aria-valuemax", String(xp.total));
  bar.setAttribute("aria-valuenow", String(xp.current));
  bar.setAttribute(
    "aria-valuetext",
    `${xp.current} of ${xp.total} XP (${xp.percent}%)`,
  );

  const fill = document.createElement("div");
  fill.className = "pet-card__xp-fill";
  // Width via inline style is intentional — the fill ratio is dynamic data,
  // not a theme concern.
  fill.style.width = `${Math.max(0, Math.min(100, xp.ratio * 100))}%`;
  bar.append(fill);

  const xpLabel = document.createElement("p");
  xpLabel.className = "pet-card__xp-label";
  xpLabel.textContent = `${xp.current} / ${xp.total} XP`;

  xpRow.append(bar, xpLabel);
  xpSection.append(xpHeading, xpRow);

  // ---- Stats summary ------------------------------------------------------
  // Surface the Seed-mandated stat mapping so the card is meaningful even
  // before battles are wired up.
  const statsSection = document.createElement("section");
  statsSection.className = "pet-card__stats";
  statsSection.setAttribute("aria-label", "Battle stats");

  const statsHeading = document.createElement("p");
  statsHeading.className = "pet-card__section-title";
  statsHeading.textContent = "Stats";

  const statsList = document.createElement("dl");
  statsList.className = "pet-card__stat-list";

  for (const [key, label] of [
    ["atk", "ATK"],
    ["def", "DEF"],
    ["hp", "HP"],
    ["spd", "SPD"],
  ] as const) {
    const dt = document.createElement("dt");
    dt.className = "pet-card__stat-label";
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.className = "pet-card__stat-value";
    dd.textContent = String(pet.stats[key]);
    statsList.append(dt, dd);
  }
  statsSection.append(statsHeading, statsList);

  root.append(header, stageSection, xpSection, statsSection);
  return root;
}

function capitalize(s: string): string {
  return s.length === 0 ? s : s[0].toUpperCase() + s.slice(1);
}
