/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Additive (Shift / checkbox) toggle of a search result, writing both
 * selection channels (apps/viewer AGENTS.md, "Selection has two channels"):
 * the `EntityRef` set drives the property panel, `selectedEntityIds` and
 * `selectedEntityId` drive the renderer highlight. Toggling only the
 * `EntityRef` set left a removed result highlighted and an added one dark.
 *
 * Like the row-click `commit`, a result contributes its renderable parts
 * (`cameraCallbacks.resolveHighlightIds`) as well as its own id, so a
 * geometry-less assembly lights up. Removing a result drops its parts too,
 * except those another still-selected result also contributes.
 */

import { useViewerStore, toGlobalIdForRef, stringToEntityRef, entityRefEquals, type EntityRef } from '@/store';

export function toggleSearchResultSelection(ref: EntityRef): void {
  // The first additive toggle keeps the existing single selection (a row
  // click sets only `selectedEntity`), as the viewport's
  // toggleGlobalIdInSelection does, so its parts stay protected on removal.
  // Not after a deselect (it nulls `selectedEntityId` but keeps
  // `selectedEntity`), and not when that selection is the toggled result, or
  // ticking the selected row would seed it and immediately toggle it off.
  const before = useViewerStore.getState();
  const single = before.selectedEntity;
  const seed = before.selectedEntitiesSet.size === 0 && before.selectedEntityId !== null
    && single && !entityRefEquals(single, ref) ? single : null;
  if (seed) before.addEntityToSelection(seed);
  useViewerStore.getState().toggleEntitySelection(ref);
  const state = useViewerStore.getState();
  const highlightIdsFor = (r: EntityRef): number[] => {
    const globalId = toGlobalIdForRef(state.models, r);
    return [...(state.cameraCallbacks.resolveHighlightIds?.([globalId]) ?? []), globalId];
  };
  const next = new Set(state.selectedEntityIds);
  if (seed) for (const id of highlightIdsFor(seed)) next.add(id);
  if (state.isEntitySelected(ref)) {
    for (const id of highlightIdsFor(ref)) next.add(id);
  } else {
    // One batched resolve: each call scans the scene's meshes, so a call per
    // still-selected result made an untick O(selection x meshes).
    const selected = [...state.selectedEntitiesSet].map((key) => toGlobalIdForRef(state.models, stringToEntityRef(key)));
    const stillNeeded = new Set([
      ...(selected.length > 0 ? state.cameraCallbacks.resolveHighlightIds?.(selected) ?? [] : []),
      ...selected,
    ]);
    for (const id of highlightIdsFor(ref)) {
      if (!stillNeeded.has(id)) next.delete(id);
    }
  }
  state.setSelectedEntityIds([...next]);
  const primary = state.selectedEntity;
  state.setSelectedEntityId(primary ? toGlobalIdForRef(state.models, primary) : null);
}
