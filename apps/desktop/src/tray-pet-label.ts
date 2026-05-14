/**
 * Helpers for the Tauri tray context menu pet-label item.
 *
 * Sub-AC 2a-iii: the first item in the tray context menu shows
 * "<name> · Lv <level>" (non-clickable, informational). This module
 * owns two concerns:
 *
 *   1. `formatPetTrayLabel` — pure function that builds the label
 *      string from a name and level. Kept separate so unit tests do
 *      not need to touch the Tauri runtime.
 *
 *   2. `updateTrayPetLabel` — async side-effectful function that reads
 *      the current view from the shared `PetStore` and invokes the
 *      Tauri command `update_tray_pet_label`. Degrades gracefully
 *      outside Tauri (dev browser, unit tests).
 *
 * The Rust side of the contract lives in
 * `src-tauri/src/lib.rs` → `update_tray_pet_label` command and
 * `PetLabelState`. The initial placeholder text (`"Loading pet…"`) is
 * set there; this module only handles post-sync updates.
 */

import type { PetStore } from '../../../packages/shared/src/pet-store';

/**
 * Build the pet-label text shown in the tray context menu.
 *
 * Format: `"<name> · Lv <level>"` — middle dot (U+00B7) with spaces.
 *
 * @example
 * formatPetTrayLabel('Sparkjet', 3) // → "Sparkjet · Lv 3"
 * formatPetTrayLabel('Blaze', 25)   // → "Blaze · Lv 25"
 */
export function formatPetTrayLabel(name: string, level: number): string {
  return `${name} · Lv ${level}`;
}

/**
 * Update the Tauri tray context menu's pet-label item from the current
 * state in `petStore`.
 *
 * No-ops gracefully when:
 * - The store has no view yet (before the first pet sync completes).
 * - The Tauri runtime is unavailable (browser dev mode, unit tests).
 * - The native menu item update fails (platform error, rare).
 *
 * Callers fire-and-forget with `void updateTrayPetLabel(store)`.
 */
export async function updateTrayPetLabel(petStore: PetStore): Promise<void> {
  const view = petStore.getView();
  if (!view) return;
  const label = formatPetTrayLabel(view.name, view.level);
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('update_tray_pet_label', { label });
  } catch {
    // Not running in Tauri or tray unavailable — ignore.
  }
}
