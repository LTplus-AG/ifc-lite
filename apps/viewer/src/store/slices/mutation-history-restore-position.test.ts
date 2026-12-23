/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14449: undoing a delete used to append the restored records after every
 * other added record, which also reordered the lines of the exported file.
 */

import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { StepExporter } from '@ifc-lite/export';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { useViewerStore } from '@/store';
import { installScriptedMesher, settleRemesh } from '@/test/scripted-mesher';
import { MODEL_ID, STOREY, seedModelingSession } from '@/test/modeling-session-fixture';

describe('undo of a delete keeps the order of added records (#14449)', () => {
  let mesher: ReturnType<typeof installScriptedMesher>;
  let view: MutablePropertyView;
  let walls: number[];
  const store = () => useViewerStore.getState();

  beforeEach(async () => {
    mesher = installScriptedMesher();
    view = await seedModelingSession();
    walls = [0, 1, 2, 3].map(i => {
      const wall = store().addWall(MODEL_ID, STOREY, { Start: [0, i, 0], End: [5, i, 0], Thickness: 0.25, Height: 2.8 });
      assert.ok('expressId' in wall, 'error' in wall ? wall.error : '');
      return wall.expressId;
    });
    await settleRemesh();
  });
  afterEach(() => mesher.restore());

  const records = () => view.getNewEntities().map(row => row.expressId);
  /** Ids of the data lines, in file order. */
  const exportedLines = () => {
    const dataStore = store().models.get(MODEL_ID)!.ifcDataStore!;
    const { content } = new StepExporter(dataStore, view).export({ schema: 'IFC4', applyMutations: true });
    const text = typeof content === 'string' ? content : new TextDecoder().decode(content);
    return [...text.matchAll(/^#(\d+)\s*=/gm)].map(match => Number(match[1]));
  };
  const snapshot = () => ({
    records: records(),
    lines: exportedLines(),
    walls: Array.from(view.getNewEntitiesOfType('IfcWall'), row => row.expressId),
    creationOrder: records().sort((a, b) => view.getNewEntityCreationOrder(a)! - view.getNewEntityCreationOrder(b)!),
  });

  /** Delete the walls as one undo step, the way a batch command records them. */
  function removeInOneStep(ids: readonly number[]): void {
    const before = store().undoStacks.get(MODEL_ID)?.length ?? 0;
    for (const id of ids) assert.equal(store().removeEntity(MODEL_ID, id), true);
    const written = (store().undoStacks.get(MODEL_ID) ?? []).slice(before);
    store().tagMutationBatch(written.map(mutation => mutation.id), 'delete-walls');
  }

  for (const [name, picks] of [
    ['the first wall', [0]],
    ['a wall in the middle', [2]],
    ['neighbouring walls in one step', [0, 1, 2]],
    ['walls in one step, last one first', [3, 1, 0]],
  ] as const) {
    it(`restores ${name} in place, through undo, redo and undo`, () => {
      const before = snapshot();
      assert.deepEqual(before.creationOrder, before.records);
      assert.deepEqual(before.walls, walls);

      removeInOneStep(picks.map(i => walls[i]));
      const deleted = snapshot();
      assert.deepEqual(deleted.walls, walls.filter((_, i) => !(picks as readonly number[]).includes(i)));

      store().undo(MODEL_ID);
      assert.deepEqual(snapshot(), before, 'after undo');
      store().redo(MODEL_ID);
      assert.deepEqual(snapshot(), deleted, 'after redo');
      store().undo(MODEL_ID);
      assert.deepEqual(snapshot(), before, 'after the second undo');
    });
  }

  it('redoing creations rebuilds the original order', () => {
    const before = snapshot();
    let steps = 0;
    while (store().canUndo(MODEL_ID)) { store().undo(MODEL_ID); steps++; }
    assert.equal(steps, walls.length);
    // Undoing a creation removes the wall itself; its placement and shape records stay.
    assert.deepEqual(records(), before.records.filter(id => !walls.includes(id)));
    for (let i = 0; i < steps; i++) store().redo(MODEL_ID);
    assert.deepEqual(snapshot(), before);
  });
});
