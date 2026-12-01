/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12219: assign/unassign resolve renderer ids against the schedule's source
 * model. An IfcTask can only reference entities in its own file, so a product
 * of another federated model is refused and counted, never translated with the
 * source model's idOffset into one of its own express ids.
 */

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MutablePropertyView } from '@ifc-lite/mutations';
import type { ScheduleExtraction, ScheduleTaskInfo } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import type { FederatedModel } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';

function model(id: string, idOffset: number): FederatedModel {
  return { ...fixtureModel(id, { idOffset }), maxExpressId: 100 };
}

function task(over: Partial<ScheduleTaskInfo> = {}): ScheduleTaskInfo {
  return {
    globalId: 't', expressId: 1, name: 'T', isMilestone: false, childGlobalIds: [],
    productExpressIds: [], productGlobalIds: [], controllingScheduleGlobalIds: [], ...over,
  };
}

function schedule(t: ScheduleTaskInfo): ScheduleExtraction {
  return { hasSchedule: true, workSchedules: [], tasks: [t], sequences: [] };
}

/**
 * Schedule source `a` (offset 0, max 100) with one overlay-allocated entity
 * above its parse range. Returns that entity's local id.
 */
function boot(models: FederatedModel[], t = task()): number {
  const view = new MutablePropertyView(null, 'a');
  view.setExpressIdWatermark(100);
  const overlay = view.createEntity('IfcWall', ['0abcdefghijklmnopqrstu', null, 'Added wall', null, null, null, null, null]);
  useViewerStore.setState({ ...fixtureModels(...models), mutationViews: new Map([['a', view]]) });
  useViewerStore.getState().setScheduleData(schedule(t));
  assert.equal(useViewerStore.getState().scheduleSourceModelId, 'a');
  assert.ok(overlay.expressId > 100, 'the overlay entity sits above a\'s parse range');
  return overlay.expressId;
}

const products = () => {
  const t = useViewerStore.getState().scheduleData!.tasks[0];
  return { local: t.productExpressIds, global: t.productGlobalIds };
};

afterEach(() => {
  useViewerStore.setState({ scheduleData: null, scheduleSourceModelId: null, models: new Map(), mutationViews: new Map() });
});

for (const [label, models] of [
  ['models.size 1', () => [model('a', 0)]],
  ['models.size N', () => [model('a', 0), model('b', 1000)]],
] as const) {
  describe(`scheduleSlice product assignment, ${label} (#12219)`, () => {
    it('assigns the source model\'s own parse-range and overlay ids', () => {
      const overlayId = boot(models());
      const result = useViewerStore.getState().assignProductsToTask('t', [5, overlayId]);
      assert.deepEqual(products(), { local: [5, overlayId], global: ['5', String(overlayId)] });
      assert.deepEqual(result, { skippedForeign: 0 });
    });

    it('refuses an id the source model does not own and reports it', () => {
      boot(models());
      const result = useViewerStore.getState().assignProductsToTask('t', [5, 1005]);
      assert.deepEqual(products(), { local: [5], global: ['5'] });
      assert.deepEqual(result, { skippedForeign: 1 });
    });

    it('unassign of a foreign id leaves the source model\'s product in place', () => {
      boot(models(), task({ productExpressIds: [5], productGlobalIds: ['5'] }));
      const result = useViewerStore.getState().unassignProductsFromTask('t', [1005]);
      assert.deepEqual(products(), { local: [5], global: ['5'] });
      assert.deepEqual(result, { skippedForeign: 1 });
      assert.equal(useViewerStore.getState().scheduleUndoStack.length, 0, 'a refused edit pushes no undo step');
    });

    it('unassign of an own id drops it', () => {
      boot(models(), task({ productExpressIds: [5, 6], productGlobalIds: ['5', '6'] }));
      const result = useViewerStore.getState().unassignProductsFromTask('t', [6]);
      assert.deepEqual(products(), { local: [5], global: ['5'] });
      assert.deepEqual(result, { skippedForeign: 0 });
    });
  });
}

describe('scheduleSlice product assignment across models (#12219)', () => {
  it('model b\'s #5 (renderer id 1005) is never stored as a\'s #1005 or #5', () => {
    boot([model('a', 0), model('b', 1000)]);
    const result = useViewerStore.getState().assignProductsToTask('t', [1005]);
    assert.deepEqual(products(), { local: [], global: [] });
    assert.deepEqual(result, { skippedForeign: 1 });
    assert.equal(useViewerStore.getState().scheduleUndoStack.length, 0, 'a refused edit pushes no undo step');
  });

  it('resolves against a source model that is not at offset 0', () => {
    boot([model('a', 0), model('b', 1000)]);
    useViewerStore.setState({ scheduleSourceModelId: 'b' });
    const result = useViewerStore.getState().assignProductsToTask('t', [1005, 5]);
    assert.deepEqual(products(), { local: [5], global: ['1005'] });
    assert.deepEqual(result, { skippedForeign: 1 });
  });
});

describe('a schedule the user creates with addTask (#12219 review)', () => {
  /** No schedule yet; `addTask` creates one. Returns the new task's globalId. */
  function addFirstTask(models: FederatedModel[], activeModelId: string | null): string {
    useViewerStore.setState({ ...fixtureModels(...models), activeModelId, mutationViews: new Map(), scheduleData: null, scheduleSourceModelId: null });
    useViewerStore.getState().addTask();
    return useViewerStore.getState().scheduleData!.tasks[0].globalId;
  }
  const productsOf = (taskId: string) => {
    const t = useViewerStore.getState().scheduleData!.tasks.find(x => x.globalId === taskId)!;
    return { local: t.productExpressIds, global: t.productGlobalIds };
  };

  it('pins the active model, so its own products are assigned and b\'s are refused', () => {
    const id = addFirstTask([model('a', 0), model('b', 1000)], 'a');
    const result = useViewerStore.getState().assignProductsToTask(id, [5, 1005]);
    assert.deepEqual(productsOf(id), { local: [5], global: ['5'] });
    assert.deepEqual(result, { skippedForeign: 1 });
    assert.equal(useViewerStore.getState().scheduleSourceModelId, 'a');
  });

  it('keeps the pinned model when the active model changes afterwards', () => {
    const id = addFirstTask([model('a', 0), model('b', 1000)], 'a');
    useViewerStore.setState({ activeModelId: 'b' });
    useViewerStore.getState().addTask();
    const result = useViewerStore.getState().assignProductsToTask(id, [1005, 5]);
    assert.deepEqual(productsOf(id), { local: [5], global: ['5'] });
    assert.deepEqual(result, { skippedForeign: 1 });
    assert.equal(useViewerStore.getState().scheduleSourceModelId, 'a');
  });

  it('single model: pins it and assigns its products', () => {
    const id = addFirstTask([model('a', 0)], 'a');
    assert.deepEqual(useViewerStore.getState().assignProductsToTask(id, [5]), { skippedForeign: 0 });
    assert.deepEqual(productsOf(id), { local: [5], global: ['5'] });
    assert.equal(useViewerStore.getState().scheduleSourceModelId, 'a');
  });

  it('no models loaded (legacy single store): nothing to pin, global === express', () => {
    const id = addFirstTask([], null);
    assert.equal(useViewerStore.getState().scheduleSourceModelId, null);
    assert.deepEqual(useViewerStore.getState().assignProductsToTask(id, [5]), { skippedForeign: 0 });
    assert.deepEqual(productsOf(id), { local: [5], global: ['5'] });
  });
});
