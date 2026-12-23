/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { exactInstancedBoundsScan, readOccurrenceOrigin } from '@/lib/clash/clash-interval-bounds';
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
  const boxes: InstancedEntityBox[] = [], box = new Float64Array(6), linear = new Float32Array(9);
  if (!snapshot) return boxes;
  for (const [expressId, occurrences] of snapshot.entityMap) {
    if (!snapshot.isSuppressed(expressId) || localIdInParseRange({ idOffset, maxExpressId }, expressId) === null) continue;
    for (const { templateIndex, byteOffset } of occurrences) {
      const template = snapshot.templates[templateIndex];
      if (!template || (rendererModelIndex !== undefined && template.modelIndex !== rendererModelIndex)) continue;
      const data = new DataView(template.instanceData);
      for (let i = 0; i < 9; i++) linear[i] = data.getFloat32(byteOffset + Math.floor(i / 3) * 16 + (i % 3) * 4, true);
      if (!exactInstancedBoundsScan(template.positions, linear, readOccurrenceOrigin(template, byteOffset, data), box, 0)) continue;
      boxes.push({ expressId, bounds: { min: [box[0], box[1], box[2]], max: [box[3], box[4], box[5]] } });
    }
  }
  return boxes;
}
