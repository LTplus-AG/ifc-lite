/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { DrawingPolygon } from './types.js';
import type { LikeCutKey, OutlineRun } from './cut-join-types.js';

const KIND_OF_CLASS: Readonly<Record<string, string>> = {
  IFCWALL: 'wall', IFCWALLSTANDARDCASE: 'wall', IFCWALLELEMENTEDCASE: 'wall',
  IFCSLAB: 'slab', IFCSLABSTANDARDCASE: 'slab', IFCSLABELEMENTEDCASE: 'slab',
  IFCROOF: 'roof',
  IFCCOLUMN: 'column', IFCCOLUMNSTANDARDCASE: 'column',
};

/**
 * The default {@link LikeCutKey}: the element's kind (wall, slab, roof,
 * column), its model, and the `IfcMaterial` its cut is made of
 * (`DrawingPolygon.materialId`, the same entity, not a material of the same
 * name). A polygon without a `materialId` never joins: the geometry carries
 * one only for the layers of an `IfcMaterialLayerSet` of two or more layers,
 * so a host that knows the material of other elements passes its own key.
 */
export function sameMaterialCutKey(polygon: DrawingPolygon): string | null {
  const kind = KIND_OF_CLASS[polygon.ifcType.toUpperCase()];
  if (!kind || polygon.materialId === undefined) return null;
  return `${kind}|${polygon.modelIndex}|${polygon.materialId}`;
}

/**
 * The lines a renderer strokes for a cut polygon: its `outline` when it joins
 * a like neighbour, else its rings, each closed.
 */
export function cutOutlineRuns(polygon: Pick<DrawingPolygon, 'polygon' | 'outline'>): OutlineRun[] {
  if (polygon.outline) return polygon.outline;
  return [polygon.polygon.outer, ...polygon.polygon.holes].filter((ring) => ring.length > 0).map((points) => ({ points, closed: true }));
}
