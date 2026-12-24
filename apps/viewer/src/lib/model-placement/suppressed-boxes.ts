/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readOccurrenceOrigin } from '@/lib/clash/clash-interval-bounds';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { localIdInParseRange } from '@/store/globalId';
import type { InstancedEntityBox, InstancedModelRange } from '@/utils/instancedExport';

/**
 * World boxes of the instanced occurrences an appearance preview replaces (#14770). The scene lists them nowhere
 * else while the replacement is drawn, but the element is still in the model, and its replacement has the same shape:
 * an index built meanwhile would miss it, and keep missing it once the preview is cancelled.
 */
export function suppressedInstanceBoxes({ idOffset, maxExpressId, rendererModelIndex }: InstancedModelRange): InstancedEntityBox[] {
  const scene = getGlobalRenderer()?.getScene();
  const snapshot = typeof scene?.getInstancedClashSnapshot === 'function' ? scene.getInstancedClashSnapshot() : null;
  const boxes: InstancedEntityBox[] = [];
  if (!snapshot) return boxes;
  for (const [expressId, occurrences] of snapshot.entityMap) {
    if (!snapshot.isSuppressed(expressId) || localIdInParseRange({ idOffset, maxExpressId }, expressId) === null) continue;
    for (const { templateIndex, byteOffset } of occurrences) {
      const template = snapshot.templates[templateIndex];
      if (!template || (rendererModelIndex !== undefined && template.modelIndex !== rendererModelIndex)) continue;
      const data = new DataView(template.instanceData), { positions } = template;
      const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
      // In f64 like the scene's own boxes: far from the origin an f32 cannot tell the two sides of a thin element apart.
      readOccurrenceOrigin(template, byteOffset, data).forEach((origin, row) => {
        const [x, y, z] = [0, 16, 32].map((column) => data.getFloat32(byteOffset + column + row * 4, true));
        for (let i = 0; i + 2 < positions.length; i += 3) {
          const at = x * positions[i] + y * positions[i + 1] + z * positions[i + 2] + origin;
          if (at < min[row]) min[row] = at;
          if (at > max[row]) max[row] = at;
        }
      });
      if ([...min, ...max].every(Number.isFinite)) boxes.push({ expressId, bounds: { min, max } });
    }
  }
  return boxes;
}
