/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useViewerStore } from '@/store';
import { resolveEntityRef } from '@/store/resolveEntityRef';

/** Select and frame elements by global id, on both selection channels (`apps/viewer/AGENTS.md`). */
export function selectLcaElements(globalIds: readonly number[]): void {
  if (!globalIds.length) return;
  const s = useViewerStore.getState();
  const ids = [...globalIds];
  const refs = ids.map(resolveEntityRef);
  s.clearEntitySelection(); s.setSelectedEntityIds(ids); s.setSelectedEntityId(ids[0]);
  s.addEntitiesToSelection(refs); s.setSelectedEntities(refs);
  if (s.cameraCallbacks.frameSelection) window.setTimeout(() => useViewerStore.getState().cameraCallbacks.frameSelection?.(), 50);
}
