/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The renderer's scene as the loaded files have it. While a preview (`lib/mesh-preview`) is drawn, the scene holds its
 * meshes in place of the entity's own. What measures, exports or classifies the geometry of the scene reads it through
 * `fileScene`, so that no result contains a preview.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { SceneContents } from '@ifc-lite/renderer';
import type { MeshPreview } from './mesh-preview';

export interface DrawnPreview {
  preview: MeshPreview;
  /** The entity's own meshes, as the scene had them. */
  file: readonly MeshData[];
  /** The vertices drawn in their place. */
  drawn: ReadonlySet<Float32Array>;
  /** Source vertices the scene may owe after an empty preview or failed upload. */
  owed?: ReadonlySet<Float32Array>;
}

const drawnIn = new WeakMap<object, Map<number, DrawnPreview>>();

/** The previews a scene draws, by global id. `useMeshPreviewDrain` keeps this. */
export function drawnPreviews(scene: object): Map<number, DrawnPreview> {
  let drawn = drawnIn.get(scene);
  if (!drawn) drawnIn.set(scene, drawn = new Map());
  return drawn;
}

type SceneReads = Pick<SceneContents, 'getAllMeshDataExpressIds' | 'getEntityBoundingBox' | 'getMeshDataPieces'>;
type Box = NonNullable<ReturnType<SceneContents['getEntityBoundingBox']>>;

function boxOf(meshes: readonly MeshData[]): Box | null {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const { positions, origin } of meshes) {
    for (let i = 0; i < positions.length; i++) {
      const value = positions[i] + (origin?.[i % 3] ?? 0);
      min[i % 3] = Math.min(min[i % 3], value);
      max[i % 3] = Math.max(max[i % 3], value);
    }
  }
  return min[0] <= max[0] ? { min: { x: min[0], y: min[1], z: min[2] }, max: { x: max[0], y: max[1], z: max[2] } } : null;
}

/** `scene`, answering for a previewed entity with the geometry of its file. */
export function fileScene(scene: SceneReads & Pick<SceneContents, 'placeAppearanceSource'>): SceneReads {
  const previews = drawnPreviews(scene);
  if (previews.size === 0) return scene;
  // The meshes are out of the scene, so a move of their model since then has yet to reach them.
  const pieces = (id: number) => previews.get(id)?.file.map((mesh) => scene.placeAppearanceSource?.(mesh) ?? mesh);
  return {
    getAllMeshDataExpressIds: () => [...new Set([...scene.getAllMeshDataExpressIds(), ...previews.keys()])]
      .filter((id) => previews.get(id)?.file.length !== 0),
    getEntityBoundingBox: (id) => {
      const own = pieces(id);
      return own ? boxOf(own) : scene.getEntityBoundingBox(id);
    },
    getMeshDataPieces: (id, modelIndex) => {
      const own = pieces(id)?.filter((mesh) => modelIndex === undefined || mesh.modelIndex === modelIndex);
      return own ? (own.length > 0 ? own : undefined) : scene.getMeshDataPieces(id, modelIndex);
    },
  };
}

/** The box around everything the files draw. */
export function fileSceneBounds(scene: SceneReads & Pick<SceneContents, 'placeAppearanceSource' | 'getBounds'>): Box | null {
  if (drawnPreviews(scene).size === 0) return scene.getBounds();
  const file = fileScene(scene);
  const corners = file.getAllMeshDataExpressIds().flatMap((id) => file.getEntityBoundingBox(id) ?? []);
  if (corners.length === 0) return null;
  const over = (edge: 'min' | 'max', pick: (a: number, b: number) => number) => corners.map((box) => box[edge])
    .reduce((a, b) => ({ x: pick(a.x, b.x), y: pick(a.y, b.y), z: pick(a.z, b.z) }));
  return { min: over('min', Math.min), max: over('max', Math.max) };
}
