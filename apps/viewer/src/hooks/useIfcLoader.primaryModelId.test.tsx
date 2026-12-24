/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14917: what the embedded viewer's answer to a load relies on. A primary load keeps its model under
 * the id it was given, and one that a newer load replaced leaves no model behind.
 *
 * Real STEP files through the real `loadFile`, geometry engine and parser.
 */
import { beforeEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { IfcCreator } from '@ifc-lite/create';
import { useViewerStore } from '@/store';
import { hook, skip } from '@/test/blank-ifc-loader-harness.js';

beforeEach(() => { for (const level of ['log', 'warn'] as const) mock.method(console, level, () => undefined); });

function source(name: string, walls: number): File {
  const creator = new IfcCreator({ Name: name });
  const level = creator.addIfcBuildingStorey({ Name: 'Level', Elevation: 0 });
  for (let i = 0; i < walls; i++) creator.addIfcWall(level, { Start: [0, i, 0], End: [3, i, 0], Thickness: 0.2, Height: 3, Name: `${name}-${i}` });
  return new File([creator.toIfc().content], `${name}.ifc`);
}
const load = (modelId: string, walls: number) => hook!.loadFile(source(modelId, walls), { kind: 'primary', modelId });
const triangles = (modelId: string) => useViewerStore.getState().models.get(modelId)?.geometryResult?.totalTriangles;

it('#14917: a primary load keeps its model under the id it was given', { skip, timeout: 30_000 }, async () => {
  await act(() => load('a', 1));
  assert.equal(triangles('a'), 12);
});

it('#14917: a primary load that a newer one replaced leaves no model under its id', { skip, timeout: 30_000 }, async () => {
  let left: boolean | undefined;
  await act(async () => {
    const a = load('a', 1).then(() => { left = useViewerStore.getState().models.has('a'); });
    await Promise.all([a, load('b', 5)]);
  });
  assert.equal(left, false);
  assert.equal(triangles('b'), 60);
});
