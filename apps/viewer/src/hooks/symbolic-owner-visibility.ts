/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { useShallow } from 'zustand/react/shallow';
import type { SymbolicActiveStore } from './useSymbolicActiveStores.js';

/** Visibility follows meshes, including isolation (#8767). The old #1480
 * exception assumed annotations were absent from the spatial hierarchy.
 * The parser includes every contained element in byStorey, so storey solo
 * keeps its annotations; uncontained annotations drop just like meshes.
 * Grid references honour hides and lenses, but bypass isolation. */
export type SymbolicVisibility = { hidden?: ReadonlySet<number> | null; isolated?: ReadonlySet<number> | null };
const EMPTY_OWNER_IDS: ReadonlySet<number> = new Set();
export const NO_HIDES = { global: EMPTY_OWNER_IDS, lens: EMPTY_OWNER_IDS };

interface HiddenOwnerSets {
  global: ReadonlySet<number>;
  lens: ReadonlySet<number>;
}

export function useHiddenOwnerSets(visibility?: SymbolicVisibility): HiddenOwnerSets {
  return useViewerStore(
    useShallow((s) => ({
      global: visibility?.hidden === undefined ? s.hiddenEntities : visibility.hidden ?? EMPTY_OWNER_IDS,
      lens: s.lensHiddenIds,
    })),
  );
}

/** Build a per-store predicate: is this annotation owner (LOCAL express id)
 *  currently hidden or outside isolation? Undefined when neither applies. */
export function makeHiddenOwnerPredicate(
  entry: SymbolicActiveStore,
  sets: HiddenOwnerSets,
  isolated?: ReadonlySet<number> | null,
): ((ownerId: number) => boolean) | undefined {
  if (sets.global.size === 0 && sets.lens.size === 0 && isolated == null) return undefined;
  const { models } = useViewerStore.getState();
  return (ownerId: number): boolean => {
    const globalId = entry.idOffset === 0 ? ownerId : toGlobalIdFromModels(models, entry.modelId, ownerId);
    return sets.global.has(globalId) || sets.lens.has(globalId) || (isolated != null && !isolated.has(globalId));
  };
}
