/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Additive (Shift / checkbox) toggle of a search result, writing both
 * selection channels (apps/viewer AGENTS.md, "Selection has two channels"):
 * the `EntityRef` set drives the property panel, `selectedEntityIds` and
 * `selectedEntityId` drive the renderer highlight. Toggling only the
 * `EntityRef` set left a removed result highlighted and an added one dark.
 */

import { useViewerStore, toGlobalIdForRef, type EntityRef } from '@/store';

export function toggleSearchResultSelection(ref: EntityRef): void {
  useViewerStore.getState().toggleEntitySelection(ref);
  const state = useViewerStore.getState();
  const globalId = toGlobalIdForRef(state.models, ref);
  const nowSelected = state.isEntitySelected(ref);
  if (nowSelected && !state.selectedEntityIds.has(globalId)) {
    state.addToSelection(globalId);
  } else if (!nowSelected && state.selectedEntityIds.has(globalId)) {
    state.removeFromSelection(globalId);
  }
  const primary = state.selectedEntity;
  state.setSelectedEntityId(primary ? toGlobalIdForRef(state.models, primary) : null);
}
