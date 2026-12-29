/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Boot-light bridge to `alignment-controller.ts` so eager section palette
 * adapters do not pull the alignment evaluator, model export selection, and
 * STEP record availability modules into the startup bundle.
 */

export interface AlignmentControllerBridge {
  chooseAlignmentMode: () => void;
  leaveAlignmentMode: () => void;
  setAlignmentDistance: (distance: number) => Promise<void>;
}

/**
 * Create a generation-guarded lazy bridge around `loadController`.
 *
 * Leaving or re-entering alignment mode advances a monotonic generation counter
 * so a pending lazy `import()` can never disable picking or apply a stale
 * alignment mode / station distance after the user switched actions.
 */
export function createAlignmentBridge(
  loadController: () => Promise<AlignmentControllerBridge>,
) {
  let controller: AlignmentControllerBridge | null = null;
  let generation = 0;

  return {
    /** Called once when `alignment-controller.ts` evaluates in the lazy section chunk. */
    registerAlignmentController(next: AlignmentControllerBridge): void {
      controller = next;
    },

    /** Advance the bridge generation without re-entering `leaveAlignmentMode`. */
    invalidateAlignmentBridge(): void {
      generation++;
    },

    /** Synchronous no-op before load, while invalidating any pending lazy import. */
    leaveAlignmentModeIfLoaded(): void {
      generation++;
      controller?.leaveAlignmentMode();
    },

    /** Enter alignment selection mode, loading the controller chunk on first use. */
    chooseAlignmentModeLazy(): void {
      const token = ++generation;
      if (controller) {
        controller.chooseAlignmentMode();
        return;
      }
      void loadController()
        .then((m) => {
          controller ??= m;
          if (token !== generation) return;
          m.chooseAlignmentMode();
        })
        .catch((err) => {
          console.warn('[section] failed to load alignment controller:', err);
        });
    },

    /** Evaluate an alignment station distance, loading the controller if needed. */
    setAlignmentDistanceLazy(distance: number): Promise<void> {
      const token = ++generation;
      if (controller) {
        return controller.setAlignmentDistance(distance).catch((err) => {
          console.warn('[section] failed to load alignment controller:', err);
        });
      }
      return loadController()
        .then((m) => {
          controller ??= m;
          if (token !== generation) return;
          return m.setAlignmentDistance(distance);
        })
        .catch((err) => {
          console.warn('[section] failed to load alignment controller:', err);
        });
    },
  };
}

const defaultBridge = createAlignmentBridge(() => import('./alignment-controller'));

export const {
  registerAlignmentController,
  invalidateAlignmentBridge,
  leaveAlignmentModeIfLoaded,
  chooseAlignmentModeLazy,
  setAlignmentDistanceLazy,
} = defaultBridge;
