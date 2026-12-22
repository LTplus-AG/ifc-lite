/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ScheduleExtraction, ScheduleTaskInfo } from '@ifc-lite/parser';
import * as scheduleSelection from './schedule-selection.js';
import {
  collectProductLocalIdsForTasks,
  findTaskForProductGlobalId,
  findTaskForProductGlobalIdWithLocal,
} from './schedule-selection.js';
import { localIdInOverlay, localIdInParseRange, type OwnershipModel } from '@/store/globalId';

function task(over: Partial<ScheduleTaskInfo>): ScheduleTaskInfo {
  return {
    expressId: 0,
    globalId: 'T',
    name: 'Task',
    isMilestone: false,
    childGlobalIds: [],
    productExpressIds: [],
    productGlobalIds: [],
    controllingScheduleGlobalIds: [],
    ...over,
  };
}

function schedule(tasks: ScheduleTaskInfo[]): ScheduleExtraction {
  return { hasSchedule: true, workCalendars: [], workSchedules: [], sequences: [], tasks };
}

describe('collectProductLocalIdsForTasks', () => {
  it('returns empty set for null data', () => {
    const out = collectProductLocalIdsForTasks(null, ['x']);
    assert.equal(out.size, 0);
  });

  it('returns the task own products for a leaf selection', () => {
    const data = schedule([task({ globalId: 'leaf', productExpressIds: [1, 2, 3] })]);
    const out = collectProductLocalIdsForTasks(data, ['leaf']);
    assert.deepEqual(Array.from(out).sort((a, b) => a - b), [1, 2, 3]);
  });

  it('unions descendant products when a parent is selected', () => {
    const data = schedule([
      task({ globalId: 'parent', childGlobalIds: ['childA', 'childB'], productExpressIds: [10] }),
      task({ globalId: 'childA', productExpressIds: [20, 21] }),
      task({ globalId: 'childB', productExpressIds: [30], childGlobalIds: ['leaf'] }),
      task({ globalId: 'leaf', productExpressIds: [40] }),
    ]);
    const out = collectProductLocalIdsForTasks(data, ['parent']);
    assert.deepEqual(Array.from(out).sort((a, b) => a - b), [10, 20, 21, 30, 40]);
  });

  it('is idempotent when multiple selected tasks overlap via children', () => {
    const data = schedule([
      task({ globalId: 'A', childGlobalIds: ['shared'], productExpressIds: [1] }),
      task({ globalId: 'B', childGlobalIds: ['shared'], productExpressIds: [2] }),
      task({ globalId: 'shared', productExpressIds: [99] }),
    ]);
    const out = collectProductLocalIdsForTasks(data, ['A', 'B']);
    assert.deepEqual(Array.from(out).sort((a, b) => a - b), [1, 2, 99]);
  });

  it('defends against cyclic childGlobalIds', () => {
    const data = schedule([
      task({ globalId: 'A', childGlobalIds: ['B'], productExpressIds: [1] }),
      task({ globalId: 'B', childGlobalIds: ['A'], productExpressIds: [2] }),
    ]);
    const out = collectProductLocalIdsForTasks(data, ['A']);
    // Cycle must not hang and must visit each task exactly once.
    assert.deepEqual(Array.from(out).sort((a, b) => a - b), [1, 2]);
  });

  it('skips unknown globalIds without throwing', () => {
    const data = schedule([task({ globalId: 'A', productExpressIds: [1] })]);
    const out = collectProductLocalIdsForTasks(data, ['A', 'does-not-exist']);
    assert.deepEqual(Array.from(out), [1]);
  });

  it('scopes descendant collection to the active work schedule while keeping inherited subtasks and excluding other-schedule subtrees', () => {
    const data = schedule([
      task({
        globalId: 'R',
        childGlobalIds: ['A', 'B', 'C'],
        controllingScheduleGlobalIds: ['ws-1'],
        productExpressIds: [10],
      }),
      task({
        globalId: 'A',
        parentGlobalId: 'R',
        childGlobalIds: ['A1', 'A2'],
        controllingScheduleGlobalIds: [],
        productExpressIds: [20],
      }),
      task({
        globalId: 'A1',
        parentGlobalId: 'A',
        controllingScheduleGlobalIds: [],
        outputProductExpressIds: [21],
      }),
      task({
        globalId: 'A2',
        parentGlobalId: 'A',
        controllingScheduleGlobalIds: ['ws-2'],
        productExpressIds: [22],
      }),
      task({
        globalId: 'B',
        parentGlobalId: 'R',
        controllingScheduleGlobalIds: ['ws-1'],
        productExpressIds: [30],
      }),
      task({
        globalId: 'C',
        parentGlobalId: 'R',
        childGlobalIds: ['C1'],
        controllingScheduleGlobalIds: ['ws-2'],
        productExpressIds: [40],
      }),
      task({
        globalId: 'C1',
        parentGlobalId: 'C',
        controllingScheduleGlobalIds: [],
        productExpressIds: [41],
      }),
    ]);

    // Selecting root R under ws-1 includes R, inherited A/A1, and ws-1 B, excluding ws-2 A2/C/C1.
    assert.deepEqual(
      Array.from(collectProductLocalIdsForTasks(data, ['R'], 'ws-1')).sort((a, b) => a - b),
      [10, 20, 21, 30],
    );
    // Directly selecting inherited subtask A under ws-1 retains A and A1 while excluding ws-2 child A2.
    assert.deepEqual(
      Array.from(collectProductLocalIdsForTasks(data, ['A'], 'ws-1')).sort((a, b) => a - b),
      [20, 21],
    );
    // Stale selection of hidden ws-2 tasks yields no products under ws-1.
    assert.deepEqual(Array.from(collectProductLocalIdsForTasks(data, ['C', 'C1'], 'ws-1')), []);
    // Switching to ws-2 scopes cleanly to ws-2 tasks and their inherited children.
    assert.deepEqual(
      Array.from(collectProductLocalIdsForTasks(data, ['R'], 'ws-2')).sort((a, b) => a - b),
      [22, 40, 41],
    );
  });

  it('traverses ancestor bridges to reach in-scope descendants without leaking bridge or hidden sibling products', () => {
    const data = schedule([
      task({
        globalId: 'R',
        childGlobalIds: ['Bridge', 'UnassignedSibling'],
        controllingScheduleGlobalIds: [],
        productExpressIds: [1],
      }),
      task({
        globalId: 'Bridge',
        parentGlobalId: 'R',
        childGlobalIds: ['HiddenChild', 'InScopeLeaf'],
        controllingScheduleGlobalIds: ['ws-2'],
        productExpressIds: [2],
      }),
      task({
        globalId: 'HiddenChild',
        parentGlobalId: 'Bridge',
        controllingScheduleGlobalIds: [],
        productExpressIds: [3],
      }),
      task({
        globalId: 'InScopeLeaf',
        parentGlobalId: 'Bridge',
        childGlobalIds: ['LeafInherited'],
        controllingScheduleGlobalIds: ['ws-1'],
        productExpressIds: [4],
      }),
      task({
        globalId: 'LeafInherited',
        parentGlobalId: 'InScopeLeaf',
        controllingScheduleGlobalIds: [],
        outputProductExpressIds: [5],
      }),
      task({
        globalId: 'UnassignedSibling',
        parentGlobalId: 'R',
        controllingScheduleGlobalIds: [],
        productExpressIds: [6],
      }),
    ]);

    assert.deepEqual(
      Array.from(collectProductLocalIdsForTasks(data, ['R'], 'ws-1')).sort((a, b) => a - b),
      [4, 5],
    );
    assert.deepEqual(
      Array.from(collectProductLocalIdsForTasks(data, ['Bridge'], 'ws-1')).sort((a, b) => a - b),
      [4, 5],
    );
  });

  it('stays bounded on cyclic task graphs under a schedule filter', () => {
    const data = schedule([
      task({ globalId: 'A', childGlobalIds: ['B'], controllingScheduleGlobalIds: ['ws-1'], productExpressIds: [1] }),
      task({ globalId: 'B', parentGlobalId: 'A', childGlobalIds: ['A'], controllingScheduleGlobalIds: [], productExpressIds: [2] }),
    ]);
    assert.deepEqual(
      Array.from(collectProductLocalIdsForTasks(data, ['A'], 'ws-1')).sort((a, b) => a - b),
      [1, 2],
    );
    assert.deepEqual(
      Array.from(collectProductLocalIdsForTasks(data, ['B'], 'ws-1')).sort((a, b) => a - b),
      [1, 2],
    );
    assert.deepEqual(Array.from(collectProductLocalIdsForTasks(data, ['A'], 'ws-2')), []);
  });
});

describe('findTaskForProductGlobalId', () => {
  const data = schedule([
    task({ globalId: 'root', childGlobalIds: ['parent'] }),
    task({
      globalId: 'parent',
      parentGlobalId: 'root',
      childGlobalIds: ['hit', 'other'],
    }),
    task({
      globalId: 'hit',
      parentGlobalId: 'parent',
      productExpressIds: [42],
      productGlobalIds: ['42', '43'],
    }),
    task({
      globalId: 'other',
      parentGlobalId: 'parent',
      productExpressIds: [99],
      productGlobalIds: ['99'],
    }),
  ]);

  it('returns the owning task and its ancestor chain (fast path via productGlobalIds)', () => {
    const result = findTaskForProductGlobalId(data, 42);
    assert.ok(result);
    assert.equal(result.taskGlobalId, 'hit');
    assert.deepEqual(result.ancestorGlobalIds, ['root', 'parent']);
  });

  it('returns null when no task owns the product', () => {
    const result = findTaskForProductGlobalId(data, 777);
    assert.equal(result, null);
  });

  it('returns null for null schedule data', () => {
    const result = findTaskForProductGlobalId(null, 42);
    assert.equal(result, null);
  });
});

describe('findTaskForProductGlobalIdWithLocal', () => {
  // Extracted (non-generated) schedules have empty productGlobalIds — we
  // must be able to translate a global → local and still find the owner.
  const data = schedule([
    task({ globalId: 'only', productExpressIds: [42], productGlobalIds: [] }),
  ]);

  it('falls back to the local-id scan when productGlobalIds is empty', () => {
    const result = findTaskForProductGlobalIdWithLocal(
      data,
      1042, // global
      (g) => g - 1000, // idOffset = 1000
    );
    assert.ok(result);
    assert.equal(result.taskGlobalId, 'only');
    assert.deepEqual(result.ancestorGlobalIds, []);
  });

  it('returns null when the local translator yields nothing or the scan misses', () => {
    const result = findTaskForProductGlobalIdWithLocal(
      data,
      9999,
      () => undefined,
    );
    assert.equal(result, null);
  });
});

// #6749: IfcRelAssignsToProduct outputs take part in Gantt ↔ 3D sync.
describe('schedule selection — IfcRelAssignsToProduct outputs (#6749)', () => {
  const data = schedule([
    task({ globalId: 'parent', childGlobalIds: ['leaf'] }),
    task({
      globalId: 'leaf', parentGlobalId: 'parent',
      productExpressIds: [1], productGlobalIds: ['in-1'],
      outputProductExpressIds: [5], outputProductGlobalIds: ['out-5'],
    }),
  ]);

  it('selecting a row isolates its output products', () => {
    assert.deepEqual([...collectProductLocalIdsForTasks(data, ['parent'])].sort(), [1, 5]);
  });

  it('clicking an output product finds the task that builds it', () => {
    const hit = findTaskForProductGlobalIdWithLocal(data, 1_000_005, g => g - 1_000_000);
    assert.deepEqual(hit, { taskGlobalId: 'leaf', ancestorGlobalIds: ['parent'] });
  });
});

function makeResolutionState(opts: {
  models: Array<[string, OwnershipModel]>;
  activeModelId?: string | null;
  scheduleSourceModelId?: string | null;
  activeWorkScheduleId?: string | null;
  overlayEntities?: Record<string, Set<number>>;
  deletedEntities?: Record<string, Set<number>>;
}): Parameters<typeof scheduleSelection.resolveTaskProductTargets>[0] {
  const models = new Map(opts.models);
  const mutationViews = new Map<string, { getNewEntity(id: number): unknown; isDeleted(id: number): boolean }>();
  const allViewIds = new Set([
    ...Object.keys(opts.overlayEntities ?? {}),
    ...Object.keys(opts.deletedEntities ?? {}),
  ]);
  for (const id of allViewIds) {
    const created = opts.overlayEntities?.[id] ?? new Set<number>();
    const deleted = opts.deletedEntities?.[id] ?? new Set<number>();
    mutationViews.set(id, {
      getNewEntity: (expressId: number) => (created.has(expressId) && !deleted.has(expressId) ? { expressId } : null),
      isDeleted: (expressId: number) => deleted.has(expressId),
    });
  }
  return {
    models,
    activeModelId: opts.activeModelId ?? null,
    scheduleSourceModelId: opts.scheduleSourceModelId ?? null,
    activeWorkScheduleId: opts.activeWorkScheduleId,
    mutationViews,
    resolveGlobalIdInModel: (modelId: string, globalId: number) => {
      const model = models.get(modelId);
      if (!model) return null;
      const parsed = localIdInParseRange(model, globalId);
      if (parsed !== null) return { modelId, expressId: parsed };
      const overlay = localIdInOverlay(model, globalId, mutationViews.get(modelId));
      if (overlay !== null) return { modelId, expressId: overlay };
      return null;
    },
  };
}

describe('resolveTaskProductTargets', () => {
  const data = schedule([
    task({ globalId: 'root', childGlobalIds: ['leaf'] }),
    task({
      globalId: 'leaf',
      parentGlobalId: 'root',
      productExpressIds: [10, 105, 500],
      outputProductExpressIds: [11],
    }),
  ]);

  it('honors legacy single-store fallback (models.size === 0) and skips tombstones', () => {
    const state = makeResolutionState({
      models: [],
      deletedEntities: { __legacy__: new Set([11]) },
    });
    assert.equal(typeof scheduleSelection.resolveTaskProductTargets, 'function');
    assert.deepEqual(scheduleSelection.resolveTaskProductTargets(state, data, ['root']), [
      { modelId: 'legacy', expressId: 10, globalId: 10 },
      { modelId: 'legacy', expressId: 105, globalId: 105 },
      { modelId: 'legacy', expressId: 500, globalId: 500 },
    ]);
  });

  it('resolves single-model parse-range + overlay ids and drops unowned/deleted ids', () => {
    const state = makeResolutionState({
      models: [['a', { idOffset: 0, maxExpressId: 100 }]],
      activeModelId: 'a',
      scheduleSourceModelId: 'a',
      overlayEntities: { a: new Set([105]) },
      deletedEntities: { a: new Set([11]) },
    });
    assert.equal(typeof scheduleSelection.resolveTaskProductTargets, 'function');
    assert.deepEqual(scheduleSelection.resolveTaskProductTargets(state, data, ['root']), [
      { modelId: 'a', expressId: 10, globalId: 10 },
      { modelId: 'a', expressId: 105, globalId: 105 },
    ]);
  });

  it('pins to scheduleSourceModelId even when activeModelId points at another federated model', () => {
    const state = makeResolutionState({
      models: [
        ['a', { idOffset: 0, maxExpressId: 100 }],
        ['b', { idOffset: 1000, maxExpressId: 100 }],
      ],
      activeModelId: 'a',
      scheduleSourceModelId: 'b',
      overlayEntities: { b: new Set([105]) },
    });
    assert.equal(typeof scheduleSelection.resolveTaskProductTargets, 'function');
    assert.deepEqual(scheduleSelection.resolveTaskProductTargets(state, data, ['root']), [
      { modelId: 'b', expressId: 10, globalId: 1010 },
      { modelId: 'b', expressId: 105, globalId: 1105 },
      { modelId: 'b', expressId: 11, globalId: 1011 },
    ]);
  });

  it('fails closed when scheduleSourceModelId is not loaded or multi-model source is unknown', () => {
    const removedSource = makeResolutionState({
      models: [['a', { idOffset: 0, maxExpressId: 100 }]],
      activeModelId: 'a',
      scheduleSourceModelId: 'removed',
    });
    assert.equal(typeof scheduleSelection.resolveTaskProductTargets, 'function');
    assert.deepEqual(scheduleSelection.resolveTaskProductTargets(removedSource, data, ['root']), []);

    const lastModelRemoved = makeResolutionState({ models: [], scheduleSourceModelId: 'removed' });
    assert.deepEqual(scheduleSelection.resolveTaskProductTargets(lastModelRemoved, data, ['root']), []);

    const ambiguousMulti = makeResolutionState({
      models: [
        ['a', { idOffset: 0, maxExpressId: 100 }],
        ['b', { idOffset: 1000, maxExpressId: 100 }],
      ],
      activeModelId: null,
      scheduleSourceModelId: null,
    });
    assert.deepEqual(scheduleSelection.resolveTaskProductTargets(ambiguousMulti, data, ['root']), []);

    // Switching activeModelId in a multi-model session must never guess the owner
    // of an unpinned schedule (`scheduleSourceModelId === null`).
    const activeAUnpinned = makeResolutionState({
      models: [
        ['a', { idOffset: 0, maxExpressId: 100 }],
        ['b', { idOffset: 1000, maxExpressId: 100 }],
      ],
      activeModelId: 'a',
      scheduleSourceModelId: null,
    });
    assert.deepEqual(scheduleSelection.resolveTaskProductTargets(activeAUnpinned, data, ['root']), []);

    const activeBUnpinned = makeResolutionState({
      models: [
        ['a', { idOffset: 0, maxExpressId: 100 }],
        ['b', { idOffset: 1000, maxExpressId: 100 }],
      ],
      activeModelId: 'b',
      scheduleSourceModelId: null,
    });
    assert.deepEqual(scheduleSelection.resolveTaskProductTargets(activeBUnpinned, data, ['root']), []);
  });

  it('skips tombstones under legacy and default mutation-view aliases when models.size === 0', () => {
    for (const alias of ['default', 'legacy'] as const) {
      const state = makeResolutionState({
        models: [],
        scheduleSourceModelId: alias,
        deletedEntities: { [alias]: new Set([10, 11]) },
      });
      assert.equal(typeof scheduleSelection.resolveTaskProductTargets, 'function');
      assert.deepEqual(scheduleSelection.resolveTaskProductTargets(state, data, ['root']), [
        { modelId: 'legacy', expressId: 105, globalId: 105 },
        { modelId: 'legacy', expressId: 500, globalId: 500 },
      ]);
    }
  });

  it('drops overlay ids that overlap another model parse range or live overlay, while keeping parse-range targets and cleared foreign overlays', () => {
    const overlapSchedule = schedule([
      task({
        globalId: 't-overlap',
        productExpressIds: [10, 1010, 1105, 1106],
      }),
    ]);
    // Model a (offset 0, max 100) has three overlay entities:
    //   • #1010 -> global 1010 collides with model b's parse range [1000, 1100] -> dropped
    //   • #1105 -> global 1105 collides with model b's live overlay #105        -> dropped
    //   • #1106 -> global 1106 had a deleted overlay #106 in model b            -> kept
    const stateA = makeResolutionState({
      models: [
        ['a', { idOffset: 0, maxExpressId: 100 }],
        ['b', { idOffset: 1000, maxExpressId: 100 }],
      ],
      scheduleSourceModelId: 'a',
      overlayEntities: { a: new Set([1010, 1105, 1106]), b: new Set([105, 106]) },
      deletedEntities: { b: new Set([106]) },
    });
    assert.equal(typeof scheduleSelection.resolveTaskProductTargets, 'function');
    assert.deepEqual(scheduleSelection.resolveTaskProductTargets(stateA, overlapSchedule, ['t-overlap']), [
      { modelId: 'a', expressId: 10, globalId: 10 },
      { modelId: 'a', expressId: 1106, globalId: 1106 },
    ]);

    // Parse-range targets of model b (#10 -> global 1010) remain canonical even
    // when model a has an overlapping overlay at global 1010, whereas model b's
    // own overlay #105 (global 1105) is rejected due to live overlay overlap with a:#1105.
    const stateB = makeResolutionState({
      models: [
        ['a', { idOffset: 0, maxExpressId: 100 }],
        ['b', { idOffset: 1000, maxExpressId: 100 }],
      ],
      scheduleSourceModelId: 'b',
      overlayEntities: { a: new Set([1010, 1105]), b: new Set([105, 107]) },
    });
    const scheduleB = schedule([
      task({ globalId: 't-b', productExpressIds: [10, 105, 107] }),
    ]);
    assert.deepEqual(scheduleSelection.resolveTaskProductTargets(stateB, scheduleB, ['t-b']), [
      { modelId: 'b', expressId: 10, globalId: 1010 },
      { modelId: 'b', expressId: 107, globalId: 1107 },
    ]);
  });

  it('honors state.activeWorkScheduleId and explicit filter override so hidden other-schedule tasks never leak into 3D Focus', () => {
    const multiScheduleData = schedule([
      task({
        globalId: 'root',
        childGlobalIds: ['inherited', 'other'],
        controllingScheduleGlobalIds: ['ws-1'],
        productExpressIds: [10],
      }),
      task({
        globalId: 'inherited',
        parentGlobalId: 'root',
        controllingScheduleGlobalIds: [],
        outputProductExpressIds: [11],
      }),
      task({
        globalId: 'other',
        parentGlobalId: 'root',
        childGlobalIds: ['otherChild'],
        controllingScheduleGlobalIds: ['ws-2'],
        productExpressIds: [20],
      }),
      task({
        globalId: 'otherChild',
        parentGlobalId: 'other',
        controllingScheduleGlobalIds: [],
        productExpressIds: [21],
      }),
    ]);

    const stateWs1 = makeResolutionState({
      models: [['a', { idOffset: 0, maxExpressId: 100 }]],
      activeModelId: 'a',
      scheduleSourceModelId: 'a',
      activeWorkScheduleId: 'ws-1',
    });

    assert.equal(typeof scheduleSelection.resolveTaskProductTargets, 'function');
    // Uses state.activeWorkScheduleId ('ws-1'): excludes hidden ws-2 tasks #20/#21.
    assert.deepEqual(scheduleSelection.resolveTaskProductTargets(stateWs1, multiScheduleData, ['root']), [
      { modelId: 'a', expressId: 10, globalId: 10 },
      { modelId: 'a', expressId: 11, globalId: 11 },
    ]);
    // Directly selecting the hidden ws-2 task under ws-1 produces no targets.
    assert.deepEqual(scheduleSelection.resolveTaskProductTargets(stateWs1, multiScheduleData, ['other']), []);
    // Explicit override to '' (all schedules) or 'ws-2' overrides state.activeWorkScheduleId.
    assert.deepEqual(scheduleSelection.resolveTaskProductTargets(stateWs1, multiScheduleData, ['root'], ''), [
      { modelId: 'a', expressId: 10, globalId: 10 },
      { modelId: 'a', expressId: 11, globalId: 11 },
      { modelId: 'a', expressId: 20, globalId: 20 },
      { modelId: 'a', expressId: 21, globalId: 21 },
    ]);
    assert.deepEqual(scheduleSelection.resolveTaskProductTargets(stateWs1, multiScheduleData, ['root'], 'ws-2'), [
      { modelId: 'a', expressId: 20, globalId: 20 },
      { modelId: 'a', expressId: 21, globalId: 21 },
    ]);
  });
});

describe('resolveLiveTaskHighlightIds', () => {
  it('short-circuits empty targets and filters deleted, foreign, and colliding overlay expansions', () => {
    const legacyState = makeResolutionState({
      models: [],
      deletedEntities: { legacy: new Set([11]) },
    });
    assert.equal(typeof scheduleSelection.resolveLiveTaskHighlightIds, 'function');
    assert.deepEqual(
      scheduleSelection.resolveLiveTaskHighlightIds(legacyState, [], () => [99]),
      [],
    );
    assert.deepEqual(
      scheduleSelection.resolveLiveTaskHighlightIds(
        legacyState,
        [{ modelId: 'legacy', expressId: 10, globalId: 10 }],
        () => [99, 11, 0, -5],
      ).sort((a, b) => a - b),
      [10, 99],
    );

    const federatedState = makeResolutionState({
      models: [
        ['a', { idOffset: 0, maxExpressId: 100 }],
        ['b', { idOffset: 1000, maxExpressId: 100 }],
      ],
      scheduleSourceModelId: 'a',
      overlayEntities: { a: new Set([150, 1105]), b: new Set([105]) },
      deletedEntities: { a: new Set([98]) },
    });
    assert.deepEqual(
      scheduleSelection.resolveLiveTaskHighlightIds(
        federatedState,
        [{ modelId: 'a', expressId: 10, globalId: 10 }],
        () => [99, 98, 150, 1010, 1105],
      ).sort((a, b) => a - b),
      [10, 99, 150],
    );
  });
});
