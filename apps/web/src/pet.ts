/**
 * Pet model used by the web dashboard.
 *
 * Why this lives in `apps/web/src` (not `packages/shared`):
 *   The canonical cross-language pet schema will land alongside the FastAPI
 *   backend in a later AC. The dashboard sub-AC only needs a view-side shape
 *   to render the status card. Once the shared schema exists, this file
 *   becomes a thin re-export of the shared type — keeping the dashboard
 *   render code unchanged.
 *
 * Seed mapping:
 *   * `pet`           → Pet
 *   * `pet_stats`     → Pet.stats (pushup→ATK, plank→DEF, squat→HP, burpee→SPD)
 *   * `pet_evolution` → Pet.evolutionStage / Pet.evolutionStageCount
 */

/** Battle-relevant stats. Mapping per Seed:
 *   ATK ← pushups, DEF ← planks, HP ← squats, SPD ← burpees. */
export interface PetStats {
  atk: number;
  def: number;
  hp: number;
  spd: number;
}

/** Tier-1 Musclemon species. The PoC ships bundled CC0/free pixel assets;
 *  we only need the slug here so the card can choose a glyph. */
export type PetSpecies = "sproutling" | "emberling" | "tideling" | "stoneling";

export interface Pet {
  id: string;
  name: string;
  species: PetSpecies;
  level: number;
  /** XP accumulated *within the current level*. */
  xp: number;
  /** XP required to reach the next level from xp=0 of the current level. */
  xpToNext: number;
  /** 1-indexed current evolution stage. */
  evolutionStage: number;
  /** Total number of evolution stages for this species. */
  evolutionStageCount: number;
  /** Display label for each evolution stage, ordered by stage. */
  evolutionStageLabels: string[];
  stats: PetStats;
}

export interface XpProgress {
  /** Current XP within the level, clamped to [0, xpToNext]. */
  current: number;
  /** XP required to reach next level. */
  total: number;
  /** Ratio in [0, 1]. */
  ratio: number;
  /** Percent in [0, 100], rounded to one decimal for display. */
  percent: number;
}

/**
 * Compute the XP-bar progress for a pet. Defensive against malformed input
 * (negative xp, zero xpToNext) so the dashboard never throws or NaN-renders.
 */
export function computeXpProgress(pet: Pet): XpProgress {
  const total = Math.max(1, Math.floor(pet.xpToNext));
  const current = Math.max(0, Math.min(total, Math.floor(pet.xp)));
  const ratio = current / total;
  const percent = Math.round(ratio * 1000) / 10;
  return { current, total, ratio, percent };
}

/**
 * Demo pet used by the dashboard until the API is wired up. Kept here (not
 * inside the page) so the next AC that adds the API client can simply
 * delete this export and replace the call site with a fetch.
 */
export function demoPet(): Pet {
  return {
    id: "demo-sproutling",
    name: "Sprout",
    species: "sproutling",
    level: 3,
    xp: 120,
    xpToNext: 200,
    evolutionStage: 2,
    evolutionStageCount: 3,
    evolutionStageLabels: ["Sprout", "Bud", "Bloom"],
    stats: { atk: 14, def: 11, hp: 22, spd: 9 },
  };
}

/** Pixel-glyph used as a placeholder until Tier 1 sprites bundle in. */
export function speciesGlyph(species: PetSpecies): string {
  switch (species) {
    case "sproutling":
      return "🌱";
    case "emberling":
      return "🔥";
    case "tideling":
      return "🌊";
    case "stoneling":
      return "🪨";
  }
}
