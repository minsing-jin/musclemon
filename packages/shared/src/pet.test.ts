/**
 * Tests for the pet status data model and the observable store.
 * Uses the same vitest convention as ./snooze.test.ts.
 */
import { describe, it, expect } from "vitest";

import {
  evolutionStageFromLevel,
  levelFromXp,
  levelProgressFraction,
  reducePet,
  STAGE_CHAMPION_MIN_LEVEL,
  STAGE_TRAINEE_MIN_LEVEL,
  viewPetStatus,
  XP_PER_LEVEL,
  xpInCurrentLevel,
  xpToNextLevel,
  type PetState,
} from "./pet";

import { createPetStore } from "./pet-store";

const HATCHLING: PetState = {
  id: "p-1",
  name: "Sparkjet",
  species: "boltchik",
  xp: 0,
};

describe("levelFromXp", () => {
  it("starts at level 1 with no XP", () => {
    expect(levelFromXp(0)).toBe(1);
  });

  it("clamps negative XP to level 1", () => {
    expect(levelFromXp(-50)).toBe(1);
  });

  it("does not level up just below the boundary", () => {
    expect(levelFromXp(XP_PER_LEVEL - 1)).toBe(1);
  });

  it("levels up at the XP_PER_LEVEL boundary", () => {
    expect(levelFromXp(XP_PER_LEVEL)).toBe(2);
  });

  it("computes higher levels", () => {
    expect(levelFromXp(XP_PER_LEVEL * 9)).toBe(10);
    expect(levelFromXp(XP_PER_LEVEL * 24)).toBe(25);
  });
});

describe("evolutionStageFromLevel", () => {
  it("is hatchling at level 1", () => {
    expect(evolutionStageFromLevel(1)).toBe("hatchling");
  });

  it("is hatchling just below the trainee threshold", () => {
    expect(evolutionStageFromLevel(STAGE_TRAINEE_MIN_LEVEL - 1)).toBe("hatchling");
  });

  it("is trainee at the trainee threshold", () => {
    expect(evolutionStageFromLevel(STAGE_TRAINEE_MIN_LEVEL)).toBe("trainee");
  });

  it("is trainee just below the champion threshold", () => {
    expect(evolutionStageFromLevel(STAGE_CHAMPION_MIN_LEVEL - 1)).toBe("trainee");
  });

  it("is champion at the champion threshold", () => {
    expect(evolutionStageFromLevel(STAGE_CHAMPION_MIN_LEVEL)).toBe("champion");
  });
});

describe("xpInCurrentLevel / xpToNextLevel / levelProgressFraction", () => {
  it("are 0 / full / 0 at the start of a fresh level", () => {
    expect(xpInCurrentLevel(0)).toBe(0);
    expect(xpToNextLevel(0)).toBe(XP_PER_LEVEL);
    expect(levelProgressFraction(0)).toBe(0);
  });

  it("track progress within a level", () => {
    expect(xpInCurrentLevel(XP_PER_LEVEL + 30)).toBe(30);
    expect(xpToNextLevel(XP_PER_LEVEL + 30)).toBe(XP_PER_LEVEL - 30);
    expect(levelProgressFraction(XP_PER_LEVEL + 30)).toBeCloseTo(0.3);
  });

  it("treat negative XP as zero progress", () => {
    expect(xpInCurrentLevel(-10)).toBe(0);
    expect(levelProgressFraction(-10)).toBe(0);
  });
});

describe("reducePet", () => {
  it("inits a pet from an init action", () => {
    expect(reducePet(undefined, { type: "init", pet: HATCHLING })).toEqual(HATCHLING);
  });

  it("clamps initial XP to >= 0", () => {
    const next = reducePet(undefined, {
      type: "init",
      pet: { ...HATCHLING, xp: -10 },
    });
    expect(next.xp).toBe(0);
  });

  it("renames with a trimmed value", () => {
    const next = reducePet(HATCHLING, { type: "rename", name: "  Brawly  " });
    expect(next.name).toBe("Brawly");
  });

  it("ignores empty-after-trim renames", () => {
    expect(reducePet(HATCHLING, { type: "rename", name: "   " })).toEqual(HATCHLING);
  });

  it("grants XP additively", () => {
    const after100 = reducePet(HATCHLING, { type: "grantXp", amount: 25 });
    const after150 = reducePet(after100, { type: "grantXp", amount: 50 });
    expect(after100.xp).toBe(25);
    expect(after150.xp).toBe(75);
  });

  it("ignores non-positive XP grants", () => {
    expect(reducePet(HATCHLING, { type: "grantXp", amount: 0 })).toEqual(HATCHLING);
    expect(reducePet(HATCHLING, { type: "grantXp", amount: -5 })).toEqual(HATCHLING);
  });

  it("throws if XP is granted before init", () => {
    expect(() => reducePet(undefined, { type: "grantXp", amount: 10 })).toThrow();
  });

  it("throws if rename is dispatched before init", () => {
    expect(() => reducePet(undefined, { type: "rename", name: "Foo" })).toThrow();
  });

  it("does not mutate the previous state", () => {
    const prev: PetState = { ...HATCHLING };
    reducePet(prev, { type: "grantXp", amount: 50 });
    expect(prev.xp).toBe(0);
  });
});

describe("viewPetStatus", () => {
  it("exposes name, species, level, xp, evolution stage and progress", () => {
    const v = viewPetStatus({ ...HATCHLING, xp: XP_PER_LEVEL * 9 });
    expect(v.name).toBe("Sparkjet");
    expect(v.species).toBe("boltchik");
    expect(v.level).toBe(10);
    expect(v.xp).toBe(XP_PER_LEVEL * 9);
    expect(v.evolutionStage).toBe("trainee");
    expect(v.xpInCurrentLevel).toBe(0);
    expect(v.xpToNextLevel).toBe(XP_PER_LEVEL);
    expect(v.levelProgress).toBe(0);
  });

  it("reflects evolution at champion threshold", () => {
    const v = viewPetStatus({ ...HATCHLING, xp: XP_PER_LEVEL * (STAGE_CHAMPION_MIN_LEVEL - 1) });
    expect(v.level).toBe(STAGE_CHAMPION_MIN_LEVEL);
    expect(v.evolutionStage).toBe("champion");
  });
});

describe("createPetStore", () => {
  it("starts with no view when no initial state is given", () => {
    const store = createPetStore();
    expect(store.getView()).toBeUndefined();
    expect(store.getState()).toBeUndefined();
  });

  it("emits the initial view to a new subscriber after init", () => {
    const store = createPetStore();
    const seen: string[] = [];
    store.subscribe((v) => seen.push(`${v.name}/${v.level}/${v.evolutionStage}`));
    store.dispatch({ type: "init", pet: HATCHLING });
    expect(seen).toEqual(["Sparkjet/1/hatchling"]);
  });

  it("emits the current view immediately to subscribers added after init", () => {
    const store = createPetStore(HATCHLING);
    const seen: number[] = [];
    store.subscribe((v) => seen.push(v.level));
    expect(seen).toEqual([1]);
  });

  it("emits updates after grantXp crosses a level boundary", () => {
    const store = createPetStore(HATCHLING);
    const seen: number[] = [];
    store.subscribe((v) => seen.push(v.level));
    store.dispatch({ type: "grantXp", amount: XP_PER_LEVEL });
    store.dispatch({ type: "grantXp", amount: XP_PER_LEVEL * 8 });
    expect(seen).toEqual([1, 2, 10]);
    expect(store.getView()?.evolutionStage).toBe("trainee");
  });

  it("supports unsubscribing", () => {
    const store = createPetStore(HATCHLING);
    const seen: number[] = [];
    const unsub = store.subscribe((v) => seen.push(v.level));
    unsub();
    store.dispatch({ type: "grantXp", amount: XP_PER_LEVEL * 5 });
    expect(seen).toEqual([1]); // only the initial emission
  });

  it("exposes the current view via getView after dispatches", () => {
    const store = createPetStore(HATCHLING);
    store.dispatch({ type: "grantXp", amount: XP_PER_LEVEL * 9 });
    store.dispatch({ type: "rename", name: "Champ" });
    const v = store.getView();
    expect(v?.name).toBe("Champ");
    expect(v?.level).toBe(10);
    expect(v?.evolutionStage).toBe("trainee");
  });
});
