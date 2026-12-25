/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #4857 PR A review — `pushCreateEntityUndo` must key `undoStacks` /
 * `redoStacks` / `dirtyModels` (and the pushed `Mutation.modelId`) under the
 * SAME id `getOrCreateMutationView` registers the `MutablePropertyView`
 * under (`normalizeMutationModelId`'s `__legacy__` alias for a single-model /
 * no-real-id session) — the undo/redo apply path resolves the view via
 * `state.mutationViews.get(modelId)`, so a mismatch here means a legacy-
 * session cost create pushes an undo entry the apply path can never find a
 * view for.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { NewEntity } from '@ifc-lite/mutations';
import type { MeshData } from '@ifc-lite/geometry';
import {
  pushCreateEntityUndo,
  markCostRelationshipMutation,
  mirrorCreateEntityRedo,
  mirrorSourceEntityRestore,
  rememberCostEntityRoomKey,
} from './mutation-cost-undo.js';

type PushFn = typeof pushCreateEntityUndo;
type SetArg = Parameters<PushFn>[0];

function fakeState(models: Map<string, unknown>) {
  return {
    models,
    undoStacks: new Map<string, unknown[]>(),
    redoStacks: new Map<string, unknown[]>(),
    dirtyModels: new Set<string>(),
    mutationVersion: 0,
  };
}

describe('pushCreateEntityUndo normalises modelId', () => {
  it('a single-model ("legacy") session keys undoStacks under the normalised __legacy__ id, not the raw "legacy"/"default" one', () => {
    let state = fakeState(new Map()); // models.size === 0 → the legacy case
    const set: SetArg = (updater) => {
      const partial = typeof updater === 'function' ? updater(state as never) : updater;
      state = { ...state, ...(partial as Partial<typeof state>) };
    };
    pushCreateEntityUndo(set, 'legacy', 42, 'IFCCOSTITEM');

    assert.equal(state.undoStacks.has('legacy'), false);
    const stack = state.undoStacks.get('__legacy__');
    assert.equal(stack?.length, 1);
    assert.equal((stack![0] as { modelId: string }).modelId, '__legacy__');
    assert.equal(state.dirtyModels.has('__legacy__'), true);
  });

  it('a real multi-model session keys undoStacks under the model id unchanged', () => {
    let state = fakeState(new Map([['m1', {}]]));
    const set: SetArg = (updater) => {
      const partial = typeof updater === 'function' ? updater(state as never) : updater;
      state = { ...state, ...(partial as Partial<typeof state>) };
    };
    pushCreateEntityUndo(set, 'm1', 42, 'IFCCOSTITEM');

    const stack = state.undoStacks.get('m1');
    assert.equal(stack?.length, 1);
    assert.equal(state.dirtyModels.has('m1'), true);
  });
});

describe('markCostRelationshipMutation', () => {
  it('marks the model dirty and clears BOTH the undo and redo stacks (never a dangling reference from crossing an untracked write)', () => {
    let state = fakeState(new Map([['m1', {}]]));
    const set: SetArg = (updater) => {
      const partial = typeof updater === 'function' ? updater(state as never) : updater;
      state = { ...state, ...(partial as Partial<typeof state>) };
    };
    pushCreateEntityUndo(set, 'm1', 1, 'IFCCOSTITEM');
    assert.equal(state.undoStacks.get('m1')?.length, 1);

    markCostRelationshipMutation(set, 'm1');

    assert.deepEqual(state.undoStacks.get('m1'), []);
    assert.deepEqual(state.redoStacks.get('m1'), []);
    assert.equal(state.dirtyModels.has('m1'), true);
    assert.equal(state.mutationVersion, 2);
  });
});

describe('cost entity collaboration redo identity', () => {
  it('reuses the original collision-safe room key for a GUID-less entity', () => {
    const entity = { expressId: 42, type: 'IFCCOSTVALUE', attributes: ['Rate'] } as NewEntity;
    rememberCostEntityRoomKey(entity, 'ifc-lite-cost-stable-key');
    const creates: unknown[][] = [];
    mirrorCreateEntityRedo({
      models: new Map([['m1', { ifcDataStore: { schemaVersion: 'IFC4' } }]]), mutationViews: new Map(),
      mirrorEntityRestore: () => false, // the room does not have it any more
      mirrorEntityCreate: (...args: unknown[]) => { creates.push(args); },
      mirrorAttributeEdit: () => {},
    } as unknown as import('../index.js').ViewerState, 'm1', entity);
    assert.equal(creates[0]?.[3], 'ifc-lite-cost-stable-key');
  });

  // #6232: a re-meshed element has one mesh per layer / style; peers got only the first.
  it('passes every stashed mesh when recreating a geometric overlay for peers', () => {
    const entity = { expressId: 42, type: 'IFCWALL', attributes: ['wall-guid'] } as NewEntity;
    const meshes = [{ expressId: 42 }, { expressId: 42 }] as MeshData[];
    const creates: unknown[][] = [];
    const geometry: unknown[][] = [];
    mirrorCreateEntityRedo({
      models: new Map([['m1', { ifcDataStore: { schemaVersion: 'IFC4' } }]]), mutationViews: new Map(),
      mirrorEntityRestore: () => false, // the room does not have it any more
      mirrorEntityCreate: (...args: unknown[]) => { creates.push(args); },
      mirrorEntityGeometry: (...args: unknown[]) => { geometry.push(args); },
      mirrorAttributeEdit: () => {},
    } as unknown as import('../index.js').ViewerState, 'm1', entity, meshes);
    assert.equal(creates.length, 1);
    assert.deepEqual(geometry, [['m1', 42, meshes]]);
  });

  it('re-publishes a restored source entity with its attributes and mesh', () => {
    const creates: unknown[][] = [];
    const edits: unknown[][] = [];
    const geometry: unknown[][] = [];
    const meshes = [{ expressId: 7 }, { expressId: 7 }] as MeshData[];
    const dataStore = {
      schemaVersion: 'IFC4',
      entities: { getGlobalId: () => 'wall-guid' },
      getEntity: () => ({ expressId: 7, type: 'IFCWALL', attributes: ['wall-guid', null, 'Wall'] }),
    };
    mirrorSourceEntityRestore({
      models: new Map([['m1', { ifcDataStore: dataStore }]]), mutationViews: new Map(),
      mirrorEntityRestore: () => false, // the room does not have it any more
      mirrorEntityCreate: (...args: unknown[]) => { creates.push(args); },
      mirrorEntityGeometry: (...args: unknown[]) => { geometry.push(args); },
      mirrorAttributeEdit: (...args: unknown[]) => { edits.push(args); },
    } as unknown as import('../index.js').ViewerState, 'm1', 7, meshes);
    assert.deepEqual(creates[0], ['m1', 7, 'IFCWALL', 'wall-guid', null,
      { 'bsi::ifc::class': { code: 'IfcWall', uri: 'https://identifier.buildingsmart.org/uri/buildingsmart/ifc/5/class/IfcWall' } }]);
    assert.deepEqual(geometry, [['m1', 7, meshes]]);
    assert.deepEqual(edits, [['m1', 7, 'bsi::ifc::prop::Name', 'Wall']], 'under the name readers look for');
  });

  it('forwards stashed meshes to mirrorEntityRestore so geometry-less deletes still re-upload them', () => {
    const entity = { expressId: 42, type: 'IFCWALL', attributes: ['wall-guid'] } as NewEntity;
    const meshes = [{ expressId: 42 }] as MeshData[];
    const restores: unknown[][] = [];
    const baseState = {
      models: new Map([['m1', { ifcDataStore: { schemaVersion: 'IFC4' } }]]), mutationViews: new Map(),
      mirrorEntityRestore: (...args: unknown[]) => { restores.push(args); return true; },
      mirrorEntityCreate: () => { throw new Error('should not fall back to create'); },
      mirrorEntityGeometry: () => { throw new Error('restore handles missing geometry'); },
      mirrorAttributeEdit: () => {},
    } as unknown as import('../index.js').ViewerState;
    mirrorCreateEntityRedo(baseState, 'm1', entity, meshes);
    mirrorSourceEntityRestore(baseState, 'm1', 42, meshes);
    assert.deepEqual(restores, [['m1', 42, meshes], ['m1', 42, meshes]]);
  });
});
