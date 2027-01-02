/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Meshes the 3D view draws in place of an entity's own, for a preview.
 *
 * Only the renderer sees them (`useMeshPreviewDrain`). `geometryResult` keeps the geometry of the file, and what reads
 * the scene for a result goes through `lib/file-scene`, so exports, drawings, zones and clash detection never contain
 * a preview. Meshes are in the render frame of their model, with global ids.
 */

import { create } from 'zustand';
import type { MeshData } from '@ifc-lite/geometry';

export interface MeshPreview {
  meshes: readonly MeshData[];
  /** The file has no geometry for the entity, so there is nothing whose visibility the preview could follow. */
  added: boolean;
}

export const useMeshPreviews = create<{ previews: ReadonlyMap<number, MeshPreview> }>(() => ({ previews: new Map() }));

/** Shows `preview` for a global id, or the entity's own geometry again. */
export function setMeshPreview(globalId: number, preview: MeshPreview | null): void {
  useMeshPreviews.setState((state) => {
    if (!preview && !state.previews.has(globalId)) return state;
    const previews = new Map(state.previews);
    if (preview) previews.set(globalId, preview);
    else previews.delete(globalId);
    return { previews };
  });
}
