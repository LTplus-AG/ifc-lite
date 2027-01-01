/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The compare page with models far from zero, where every model has a shift of its own (#16103). */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import { renderFrameWorldOffset } from '@ifc-lite/geometry/world-frame';
import { FAR, makeHall, type HallOptions } from '../../../packages/create-ifc-lite/test/support/hall.js';
import { installNodeWorkers } from '../../../packages/create-ifc-lite/test/support/node-worker.js';
import { moveToFrame, sameGeometry } from '../src/compare-geometry.js';
import { createGeometryProcessor, streamModelMeshes } from '../src/model-meshes.js';

const workers = installNodeWorkers();
const geometry = createGeometryProcessor();
before(() => geometry.init());
after(async () => { geometry.dispose(); await workers.stop(); });

interface Model { frame: CoordinateInfo; parts: Map<string, MeshData[]> }

async function load(options: HallOptions, shared?: CoordinateInfo): Promise<Model> {
  const hall = makeHall(options);
  const all: MeshData[] = [];
  let frame: CoordinateInfo | undefined;
  for await (const meshes of streamModelMeshes(geometry, hall.bytes, { onCoordinateInfo: (info) => { frame = info; } })) all.push(...meshes);
  assert.ok(frame);
  if (shared) moveToFrame(all, frame, shared);
  return { frame, parts: new Map([...hall.ids].map(([name, id]) => [name, all.filter((mesh) => mesh.expressId === id)])) };
}

function changed(before: Model, after: Model): string[] {
  return [...before.parts.keys()].filter((name) => !sameGeometry(before.parts.get(name)!, after.parts.get(name) ?? []));
}

test('the same hall, moved by 10 m: every element has changed', async () => {
  const before = await load({ at: FAR });
  const after = await load({ at: { x: FAR.x + 10, y: FAR.y } }, before.frame);
  assert.equal(renderFrameWorldOffset(after.frame).x - renderFrameWorldOffset(before.frame).x, 10, 'each model has a shift of its own');
  assert.equal(changed(before, after).length, 213);
});

test('new posts give the model another shift: the hall itself has not changed', async () => {
  const before = await load({ at: FAR });
  const after = await load({ at: FAR, annexPosts: 60 }, before.frame);
  assert.ok(Math.abs(renderFrameWorldOffset(after.frame).x - renderFrameWorldOffset(before.frame).x) > 400, 'the shift has to differ');
  assert.deepEqual(changed(before, after), []);
  assert.equal(after.parts.size - before.parts.size, 60);
});
