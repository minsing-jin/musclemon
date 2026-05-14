import { describe, expect, it } from "vitest";

import { demoPet } from "./pet";
import { TIER1_SPRITES, spriteForPet } from "./pet-sprites";

describe("TIER1_SPRITES", () => {
  it("ships at least one visible 1-to-2 evolution for every tier-1 species", () => {
    for (const [species, stages] of Object.entries(TIER1_SPRITES)) {
      expect(stages.length, species).toBeGreaterThanOrEqual(2);
      expect(stages[0].stage).toBe(1);
      expect(stages[1].stage).toBe(2);
      expect(stages[0].glyph).not.toBe(stages[1].glyph);
      expect(stages[0].assetId).not.toBe(stages[1].assetId);
    }
  });

  it("selects the sprite for the pet's current evolution stage", () => {
    const pet = demoPet();
    expect(spriteForPet({ ...pet, evolutionStage: 1 }).assetId).toBe(
      "tier1/sproutling-stage1",
    );
    expect(spriteForPet({ ...pet, evolutionStage: 2 }).assetId).toBe(
      "tier1/sproutling-stage2",
    );
  });
});
