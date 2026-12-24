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

/** Request it if any released shape among `lists` is one `moved` names. */
export function redrawReleasedShapes(lists: Iterable<readonly MeshData[]>, moved: (globalId: number) => boolean): void {
  for (const meshes of lists) {
    if (!meshes.some((mesh) => isReleasedMesh(mesh) && moved(mesh.expressId))) continue;
    requests += 1;
    for (const listener of listeners) listener();
    notifyReleasedGeometryMetadataChanged(); // panels show their boxes at the new height
    return;
  }
}

/** Changes with every request. */
export function useReleasedRedraws(): number { return useSyncExternalStore(subscribe, current, current); }
