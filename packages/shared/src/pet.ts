/**
 * Pet status data model for Musclemon.
 *
 * Implements Seed AC 10002 Sub-AC 2: pet status data model and state
 * management layer exposing pet name, level, XP, and evolution stage to
 * the UI.
 *
 * This module is intentionally pure: no I/O, no clocks captured at import
 * time. Callers feed actions to `reducePet` and read derived values via
 * the selector helpers below. A thin observable store wrapper for clients
 * (desktop / web / mobile) lives in ./pet-store.ts.
 *
 * The model deliberately omits battle stats (ATK/DEF/HP/SPD) and sprite
 * assets — those land in later sub-ACs (workout → XP → stat mapping, and
 * the asset pipeline). The fields here are exactly the ones the UI in
 * Sub-AC 2 must surface plus `species`, which is required by the Seed
 * ontology and is needed to pick a sprite.
 */
export type EvolutionStage = "hatchling" | "trainee" | "champion";

/** Cumulative XP required to advance one level. */
export const XP_PER_LEVEL = 100;

/** Inclusive level at which a hatchling evolves into a trainee. */
export const STAGE_TRAINEE_MIN_LEVEL = 10;

/** Inclusive level at which a trainee evolves into a champion. */
export const STAGE_CHAMPION_MIN_LEVEL = 25;

export interface PetState {
  /** Stable backend id for this pet. */
  id: string;
  /** User-set display name. Trimmed; falls back to species at the call site. */
  name: string;
  /** Tier-1 sprite species key (matches asset_pipeline). */
  species: string;
  /** Cumulative XP earned across the pet's lifetime. */
  xp: number;
}

export type PetAction =
  | { type: "init"; pet: PetState }
  | { type: "rename"; name: string }
  | { type: "grantXp"; amount: number };

/**
 * Apply an action to the previous state, returning a new state object.
 *
 * `init` is the only legal first action; `rename` and `grantXp` throw
 * before init so we never silently materialize an empty pet.
 */
export function reducePet(prev: PetState | undefined, action: PetAction): PetState {
  switch (action.type) {
    case "init":
      return { ...action.pet, xp: Math.max(0, action.pet.xp) };
    case "rename": {
      if (!prev) throw new Error("reducePet: cannot rename before init");
      const trimmed = action.name.trim();
      if (trimmed.length === 0) return prev;
      return { ...prev, name: trimmed };
    }
    case "grantXp": {
      if (!prev) throw new Error("reducePet: cannot grant XP before init");
      if (action.amount <= 0) return prev;
      return { ...prev, xp: prev.xp + action.amount };
    }
  }
}

/** Derive the integer level from cumulative XP. Level 1 is the floor. */
export function levelFromXp(xp: number): number {
  if (xp <= 0) return 1;
  return Math.floor(xp / XP_PER_LEVEL) + 1;
}

/** Derive the evolution stage from level. */
export function evolutionStageFromLevel(level: number): EvolutionStage {
  if (level >= STAGE_CHAMPION_MIN_LEVEL) return "champion";
  if (level >= STAGE_TRAINEE_MIN_LEVEL) return "trainee";
  return "hatchling";
}

/** XP earned within the current level, in `[0, XP_PER_LEVEL)`. */
export function xpInCurrentLevel(xp: number): number {
  if (xp <= 0) return 0;
  return xp % XP_PER_LEVEL;
}

/** XP still needed to reach the next level, in `(0, XP_PER_LEVEL]`. */
export function xpToNextLevel(xp: number): number {
  return XP_PER_LEVEL - xpInCurrentLevel(xp);
}

/** Progress within the current level as a fraction in `[0, 1)`. */
export function levelProgressFraction(xp: number): number {
  return xpInCurrentLevel(xp) / XP_PER_LEVEL;
}

/**
 * View model the UI renders. Bundles the four required fields (name,
 * level, xp, evolutionStage) plus light derived helpers so the UI does
 * not need to know about XP_PER_LEVEL.
 */
export interface PetStatusView {
  name: string;
  species: string;
  level: number;
  xp: number;
  xpInCurrentLevel: number;
  xpToNextLevel: number;
  evolutionStage: EvolutionStage;
  /** 0..1 progress within the current level. */
  levelProgress: number;
}

/** Build the view model the UI renders from the canonical state. */
export function viewPetStatus(state: PetState): PetStatusView {
  const level = levelFromXp(state.xp);
  return {
    name: state.name,
    species: state.species,
    level,
    xp: state.xp,
    xpInCurrentLevel: xpInCurrentLevel(state.xp),
    xpToNextLevel: xpToNextLevel(state.xp),
    evolutionStage: evolutionStageFromLevel(level),
    levelProgress: levelProgressFraction(state.xp),
  };
}
