/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The picture after a move shows every element where the saved file has it,
 * with what is placed relative to the moved one (#14992). The file is written
 * by the real exporter and read back, so neither side is taken for granted.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { composeWorldPlacement } from '@/lib/compare/worldPlacement';
import { exportModelStep } from '@/lib/export/model-step-export';
import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { WALL_MODEL, WALL_UNITS, seedRectangleWall } from '@/test/rectangle-wall-fixture';
import { NAMES, ON_STOREY, ON_WALL, SHELF, WALL, WINDOW, HANDLE, withHostedElements } from '@/test/hosted-on-wall-fixture';
import { newMutationBatchId } from './mutation-batch-tags.js';

type Vec3 = [number, number, number];
const state = () => useViewerStore.getState();
const original = () => state().models.get(WALL_MODEL)!.ifcDataStore!;
const minus = (a: readonly number[], b: readonly number[]) => a.map((value, i) => value - b[i]) as Vec3;

/** Where a file places an element, metres. */
function at(store: IfcDataStore, id: number, scale: number): Vec3 {
  const world = composeWorldPlacement(store, id);
  assert.ok(world, `${NAMES.get(id)} has no place in the file`);
  return [world[3] / scale, world[7] / scale, world[11] / scale];
}

/** How far each element has moved in the saved file, and in the picture (both in the axes of the file). */
async function moved(scale: number): Promise<{ file: Record<string, Vec3>; picture: Record<string, Vec3> }> {
  const { content } = await exportModelStep({ modelId: WALL_MODEL, dataStore: original(), mutationView: state().mutationViews.get(WALL_MODEL),
    options: { schema: 'IFC4', applyMutations: true, includeGeometry: true } as never, scheduleState: null });
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : new Uint8Array(content);
  const saved = await new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
  const file: Record<string, Vec3> = {}, picture: Record<string, Vec3> = {};
  for (const [id, name] of NAMES) {
    file[name] = round(minus(at(saved, id, scale), at(original(), id, scale)));
    const [x, y, z] = state().pendingMeshTranslations?.get(toGlobalIdFromModels(state().models, WALL_MODEL, id)) ?? [0, 0, 0];
    picture[name] = round([x, -z, y]);
  }
  return { file, picture };
}
const round = (v: Vec3) => v.map((value) => Math.round(value * 1e6) / 1e6 + 0) as Vec3;
/** What is expected of both: `on` moved by `by`, nothing else. */
const expected = (on: readonly number[], by: Vec3) => Object.fromEntries([...NAMES].map(([id, name]) => [name, on.includes(id) ? by : [0, 0, 0]]));

async function seed(scale: number, turned = false): Promise<void> {
  await seedRectangleWall(WALL_UNITS.find((each) => each.scale === scale)!.unit, scale, withHostedElements(scale, turned));
  state().clearPendingMeshTranslations();
}
afterEach(() => state().clearPendingMeshTranslations());

async function bothShow(scale: number, on: readonly number[], by: Vec3, when: string): Promise<void> {
  const { file, picture } = await moved(scale);
  assert.deepEqual(file, expected(on, by), `${when}: the saved file`);
  assert.deepEqual(picture, file, `${when}: the picture against the saved file`);
}

for (const { name, scale } of WALL_UNITS) {
  describe(`what stands on a moved wall, ${name} (#14992)`, () => {
    it('a step takes along what is placed on the wall at every depth, and nothing else', async () => {
      await seed(scale);
      assert.ok(state().translateEntity(WALL_MODEL, WALL, [1, 2, 0.5]).ok);
      await bothShow(scale, [WALL, ...ON_WALL], [1, 2, 0.5], 'after the step');
    });

    it('a typed position does the same', async () => {
      await seed(scale);
      assert.ok(state().setEntityPosition(WALL_MODEL, WALL, [3, 3, 0]).ok); // it stands at 2, 1, 0
      await bothShow(scale, [WALL, ...ON_WALL], [1, 2, 0], 'after the typed position');
    });
  });
}

it('what stands on a turned wall goes the way of the wall, not along its own axes (#14992)', async () => {
  await seed(1, true);
  assert.ok(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok);
  await bothShow(1, [WALL, ...ON_WALL], [1, 0, 0], 'after the step');
});

it('undo and redo take it along, a drag in one step (#14992)', async () => {
  await seed(1);
  const drag = newMutationBatchId();
  for (let frame = 0; frame < 4; frame++) assert.ok(state().translateEntity(WALL_MODEL, WALL, [0.25, 0, 0], drag).ok);
  await bothShow(1, [WALL, ...ON_WALL], [1, 0, 0], 'after the drag');
  state().undo(WALL_MODEL);
  await bothShow(1, [], [0, 0, 0], 'after undo');
  state().redo(WALL_MODEL);
  await bothShow(1, [WALL, ...ON_WALL], [1, 0, 0], 'after redo');
});

it('undo takes back what the move took along, also when it was changed meanwhile (#14992)', async () => {
  await seed(1);
  assert.ok(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok);
  assert.ok(state().translateEntity(WALL_MODEL, WINDOW, [0, 0, 0.5]).ok);
  const { file, picture } = await moved(1);
  assert.deepEqual([file.window, file.handle, file.shelf], [[1, 0, 0.5], [1, 0, 0.5], [1, 0, 0]]);
  assert.deepEqual(picture, file);
  state().undo(WALL_MODEL);
  state().undo(WALL_MODEL);
  await bothShow(1, [], [0, 0, 0], 'after both undos');
});

it('a window moved by itself takes only what stands on it (#14992)', async () => {
  await seed(1);
  assert.ok(state().translateEntity(WALL_MODEL, WINDOW, [0, 0, 0.5]).ok);
  await bothShow(1, [WINDOW, HANDLE], [0, 0, 0.5], 'after the step');
});

it('what nothing stands on moves alone (control)', async () => {
  for (const id of [SHELF, ...ON_STOREY]) {
    await seed(1);
    assert.ok(state().translateEntity(WALL_MODEL, id, [1, 0, 0]).ok);
    await bothShow(1, [id], [1, 0, 0], NAMES.get(id)!);
  }
});
