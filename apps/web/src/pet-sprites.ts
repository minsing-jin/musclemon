import type { Pet, PetSpecies } from "./pet";

export interface PetSpriteStage {
  stage: number;
  label: string;
  assetId: string;
  glyph: string;
  alt: string;
}

export type PetSpriteCatalog = Record<PetSpecies, PetSpriteStage[]>;

export const TIER1_SPRITES: PetSpriteCatalog = {
  sproutling: [
    {
      stage: 1,
      label: "Sprout",
      assetId: "tier1/sproutling-stage1",
      glyph: "🌱",
      alt: "Sproutling stage 1 seed sprout",
    },
    {
      stage: 2,
      label: "Bud",
      assetId: "tier1/sproutling-stage2",
      glyph: "🌿",
      alt: "Sproutling stage 2 leafy bud",
    },
    {
      stage: 3,
      label: "Bloom",
      assetId: "tier1/sproutling-stage3",
      glyph: "🌻",
      alt: "Sproutling stage 3 flower bloom",
    },
  ],
  emberling: [
    {
      stage: 1,
      label: "Spark",
      assetId: "tier1/emberling-stage1",
      glyph: "🔥",
      alt: "Emberling stage 1 spark",
    },
    {
      stage: 2,
      label: "Flare",
      assetId: "tier1/emberling-stage2",
      glyph: "♨",
      alt: "Emberling stage 2 flare",
    },
    {
      stage: 3,
      label: "Blaze",
      assetId: "tier1/emberling-stage3",
      glyph: "☀",
      alt: "Emberling stage 3 blaze",
    },
  ],
  tideling: [
    {
      stage: 1,
      label: "Drop",
      assetId: "tier1/tideling-stage1",
      glyph: "💧",
      alt: "Tideling stage 1 water drop",
    },
    {
      stage: 2,
      label: "Ripple",
      assetId: "tier1/tideling-stage2",
      glyph: "🌊",
      alt: "Tideling stage 2 ripple",
    },
    {
      stage: 3,
      label: "Surge",
      assetId: "tier1/tideling-stage3",
      glyph: "🫧",
      alt: "Tideling stage 3 surge",
    },
  ],
  stoneling: [
    {
      stage: 1,
      label: "Pebble",
      assetId: "tier1/stoneling-stage1",
      glyph: "🪨",
      alt: "Stoneling stage 1 pebble",
    },
    {
      stage: 2,
      label: "Boulder",
      assetId: "tier1/stoneling-stage2",
      glyph: "⛰",
      alt: "Stoneling stage 2 boulder",
    },
    {
      stage: 3,
      label: "Crag",
      assetId: "tier1/stoneling-stage3",
      glyph: "🏔",
      alt: "Stoneling stage 3 crag",
    },
  ],
};

export function spriteForPet(pet: Pet): PetSpriteStage {
  const stages = TIER1_SPRITES[pet.species];
  const stage = Math.max(1, Math.min(stages.length, Math.floor(pet.evolutionStage)));
  return stages[stage - 1];
}
