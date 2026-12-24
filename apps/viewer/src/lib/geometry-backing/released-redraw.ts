/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Asks the viewport to draw the released ordinary shapes again (#14942). The scene cannot move them, as their arrays
 * are gone. After a switch of Exploded they are read from the stored copy at their new height.
 */

import { useSyncExternalStore } from 'react';
import type { MeshData } from '@ifc-lite/geometry';
import { isReleasedMesh } from '@/lib/released-mesh-provenance';
import { notifyReleasedGeometryMetadataChanged } from './released-geometry-metadata';

let requests = 0;
const listeners = new Set<() => void>();
const current = () => requests;
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/**
 * Request it if the scene could not move one of the shapes that `moved` names: a released one, or, once the scene drew
 * released shapes again, any (`sceneReleased`: it then keeps no arrays, not even of shapes that are in memory).
 */
export function redrawReleasedShapes(lists: readonly (readonly MeshData[])[], moved: (globalId: number) => boolean, sceneReleased: boolean): void {
  if (!lists.some((meshes) => meshes.some((mesh) => isReleasedMesh(mesh) && (sceneReleased || moved(mesh.expressId))))) return;
  if (!lists.some((meshes) => meshes.some((mesh) => moved(mesh.expressId)))) return;
  requests += 1;
  for (const listener of listeners) listener();
  notifyReleasedGeometryMetadataChanged(); // panels show their boxes at the new height
}

/** Changes with every request. */
export function useReleasedRedraws(): number { return useSyncExternalStore(subscribe, current, current); }
