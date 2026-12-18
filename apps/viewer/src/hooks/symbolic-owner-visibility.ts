/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { useShallow } from 'zustand/react/shallow';
import { gridAxisOwners } from '@/lib/grids/grid-axis-owners';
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
 *  currently hidden or outside isolation? Undefined when neither applies.
 *  A grid axis is also hidden by its IfcGrid's id: the axis owns the drawn
 *  line, but trees, storeys and layers hold the grid (#14108). */
export function makeHiddenOwnerPredicate(
  entry: SymbolicActiveStore,
  sets: HiddenOwnerSets,
  isolated?: ReadonlySet<number> | null,
): ((ownerId: number) => boolean) | undefined {
  if (sets.global.size === 0 && sets.lens.size === 0 && isolated == null) return undefined;
  const { models } = useViewerStore.getState();
  const toGlobal = (id: number) => (entry.idOffset === 0 ? id : toGlobalIdFromModels(models, entry.modelId, id));
  const hidden = (globalId: number) => sets.global.has(globalId) || sets.lens.has(globalId);
  const anyHidden = sets.global.size > 0 || sets.lens.size > 0;
  const gridOf = anyHidden ? gridAxisOwners(entry.store, entry.mutationView).gridOf : null;
  return (ownerId: number): boolean => {
    const globalId = toGlobal(ownerId);
    const gridId = gridOf?.get(ownerId);
    return hidden(globalId) || (gridId !== undefined && hidden(toGlobal(gridId)))
      || (isolated != null && !isolated.has(globalId));
  };
}
