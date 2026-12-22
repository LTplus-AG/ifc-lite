/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Re-picking a section on the same face keeps the plane's normal, distance and
 * in-plane axes and moves only the pick point. The drawing takes its 2D origin
 * from that point, so the scan overlay must be projected again too.
 */
import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act, useState } from 'react';
import type { PointCloudAsset } from '@ifc-lite/geometry';
import type { FederatedModel, SectionPlane } from '@/store/types';
import { cleanup, render } from '@/test/render.js';
import { useScanSectionLayer, type UseScanSectionLayerResult } from './useScanSectionLayer.js';

afterEach(cleanup);

type Plane = Pick<SectionPlane, 'axis' | 'position' | 'flipped' | 'custom'>;

const NO_MODELS: ReadonlyMap<string, FederatedModel> = new Map();
/** One scan point at x = 3 m, y = 1 m on the picked face z = 0. */
const CLOUD: PointCloudAsset[] = [{ expressId: 1, chunk: { pointCount: 1,
  positions: new Float32Array([3, 1, 0]), bbox: { min: [3, 1, 0], max: [3, 1, 0] } } }];

function pickedAt(x: number): Plane {
  return { axis: 'front', position: 50, flipped: false,
    custom: { normal: [0, 0, 1], distance: 0, pickedAt: [x, 0, 0], tangent: [1, 0, 0], bitangent: [0, 1, 0] } };
}

let layer: UseScanSectionLayerResult;
let pick: (plane: Plane) => void;
function Harness() {
  const [sectionPlane, setSectionPlane] = useState(() => pickedAt(0));
  pick = setSectionPlane;
  layer = useScanSectionLayer({ enabled: true, sectionPlane, coordinateInfo: undefined, thickness: 1,
    models: NO_MODELS, legacyPointClouds: CLOUD });
  return null;
}

/** Longer than the hook's 120 ms recompute debounce. */
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 250)); });

it('projects the scan from the new pick point when the same face is picked again', async () => {
  render(<Harness />);
  await settle();
  const drawnAt = () => layer.points.map(({ point }) => point.x);
  assert.deepEqual(drawnAt(), [3], 'first pick: 3 m from the origin');

  act(() => pick(pickedAt(2)));
  await settle();
  assert.deepEqual(drawnAt(), [1], 're-pick 2 m along the face: the point is now 1 m from the origin');
});
