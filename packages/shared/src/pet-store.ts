/**
 * Thin observable store wrapping the pure pet reducer.
 *
 * This is the "state management layer" Sub-AC 2 calls for: it sits
 * between the pure pet model in ./pet.ts and the UI surface (desktop in
 * Sub-AC 2; web/mobile in later sub-ACs). The store owns no I/O — the
 * caller wires it up to backend reads/writes at dispatch boundaries.
 *
 * Intentionally tiny: subscribe / dispatch / getState / getView. No
 * middleware, no persistence, no derived caching. The reducer is fast
 * enough that re-deriving the view on each dispatch is fine.
 */
import {
  reducePet,
  viewPetStatus,
  type PetAction,
  type PetState,
  type PetStatusView,
} from "./pet";

export type Listener = (view: PetStatusView) => void;

export interface PetStore {
  /** Subscribe to view updates. New subscribers receive the current view
   * immediately if the store has been initialized. Returns an
   * unsubscribe function. */
  subscribe(listener: Listener): () => void;
  /** Dispatch an action through the pure reducer. */
  dispatch(action: PetAction): void;
  /** Current raw state, or undefined before init. */
  getState(): PetState | undefined;
  /** Current derived view, or undefined before init. */
  getView(): PetStatusView | undefined;
}

export function createPetStore(initial?: PetState): PetStore {
  let state: PetState | undefined = initial;
  const listeners = new Set<Listener>();

  function emit(): void {
    if (state === undefined) return;
    const view = viewPetStatus(state);
    for (const l of listeners) l(view);
  }

  return {
    subscribe(listener: Listener): () => void {
      listeners.add(listener);
      if (state !== undefined) listener(viewPetStatus(state));
      return () => {
        listeners.delete(listener);
      };
    },
    dispatch(action: PetAction): void {
      state = reducePet(state, action);
      emit();
    },
    getState(): PetState | undefined {
      return state;
    },
    getView(): PetStatusView | undefined {
      return state === undefined ? undefined : viewPetStatus(state);
    },
  };
}
