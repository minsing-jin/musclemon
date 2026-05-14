# Pet status — integration notes

Implements Seed AC 10002 Sub-AC 2: a pet status data model and a
state-management layer that exposes pet **name, level, XP, and evolution
stage** to the UI. Workout-driven XP grants, battle stats (ATK/DEF/HP/
SPD), evolution sprite animations, and backend persistence land in later
sub-ACs.

## Files

| File | Owner of this Sub-AC |
| --- | --- |
| `packages/shared/src/pet.ts` | Pure types, reducer, selectors (`levelFromXp`, `evolutionStageFromLevel`, `viewPetStatus`) |
| `packages/shared/src/pet-store.ts` | Tiny observable store (`createPetStore`) — the state-management layer between the pure model and any UI |
| `packages/shared/src/pet.test.ts` | vitest unit tests for the model and the store |
| `apps/desktop/src/main.ts` | Subscribes to the store and renders name / level / XP / stage in the menu-bar window |

## Concept ↔ field mapping

| Seed concept | Field |
| --- | --- |
| `pet.species` | `PetState.species` (Tier-1 sprite key) |
| `pet.level` | derived: `levelFromXp(xp)` |
| `pet.xp` | `PetState.xp` (cumulative) |
| `pet.evolution_stage` | derived: `evolutionStageFromLevel(level)` |

`PetState` deliberately omits `pet_stats` (ATK/DEF/HP/SPD) and sprite
asset references. They're added in the workout-pipeline sub-AC and the
asset-pipeline sub-AC respectively, so this module stays minimal.

## Level / evolution math

```
level             = floor(xp / XP_PER_LEVEL) + 1     // XP_PER_LEVEL = 100
evolution_stage   = level >= 25 ? "champion"
                  : level >= 10 ? "trainee"
                  :               "hatchling"
```

The thresholds are exported as `STAGE_TRAINEE_MIN_LEVEL` and
`STAGE_CHAMPION_MIN_LEVEL` so the asset pipeline and battle simulator can
reference one source of truth. Adjust them in one place when later sub-ACs
calibrate the pacing.

## Client integration

```ts
import { createPetStore } from "@musclemon/shared/pet-store";

const store = createPetStore({ id, name, species, xp });

// Re-render whenever the view changes:
store.subscribe((view) => {
  ui.update({
    name: view.name,
    level: view.level,
    xp: view.xp,
    stage: view.evolutionStage,
    progress: view.levelProgress, // 0..1, for the XP bar
  });
});

// After a verified workout:
store.dispatch({ type: "grantXp", amount: 25 });
```

The store owns no I/O. Callers wrap `dispatch` with their backend write
(POST `/v1/pets/{id}/xp` once that endpoint lands) and seed the store
from a backend read on launch. That keeps the desktop / web / mobile
clients sharing one model while letting each pick its own networking.
