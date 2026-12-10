/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Behavioral tests for PR 5 cold-boot deferrals (modeling commands/HUD and
 * `mutationSlice.lazy`). Imports only pre-existing modules at top level for
 * revert-oracle compatibility.
 */
import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { create } from 'zustand';
import { cleanup } from '@/test/render.js';
import { useViewerStore, type ViewerState } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { createMutationSlice } from '@/store/slices/mutationSlice.js';
import { getModelingCommand } from '@/lib/commands/modeling/registry.js';
import * as lazyEditCommands from '@/lib/commands/modeling/lazy-edit-commands.js';
import * as toolHudRegistry from '@/lib/viewport-ui/tool-hud-registry.js';

type LazyRegistry = typeof toolHudRegistry & { loadCommandHud?: () => Promise<void> };
type LazyEditApi = typeof lazyEditCommands & {
  loadBuiltinCommands?: () => Promise<void>;
  BUILTIN_COMMAND_IDS?: ReadonlySet<string>;
};

function importLazyMutationSlice() {
  const lazyPath = '../../store/slices/mutationSlice.lazy.js';
  return import(lazyPath).then(
    (loaded) => loaded as typeof import('@/store/slices/mutationSlice.lazy.js'),
    () => null,
  );
}

afterEach(() => {
  cleanup();
});

describe('PR 5 deferred modeling commands and mutationSlice.lazy', () => {
  it('keeps known built-in modeling commands lazy until loaded and ignores unknown IDs', async () => {
    const editApi = lazyEditCommands as LazyEditApi;
    const reg = toolHudRegistry as LazyRegistry;
    assert.equal(typeof reg.loadCommandHud, 'function', 'tool-hud-registry exports loadCommandHud');
    assert.equal(typeof editApi.loadBuiltinCommands, 'function', 'lazy-edit-commands exports loadBuiltinCommands');
    assert.ok(editApi.BUILTIN_COMMAND_IDS instanceof Set && editApi.BUILTIN_COMMAND_IDS.size >= 25);
    assert.equal(editApi.isLazyEditCommand('wall.place'), true, 'built-in commands start unloaded on cold boot');
    assert.equal(getModelingCommand('wall.place'), undefined, 'built-in wall.place is not registered before loadCommandHud');
    assert.equal(editApi.isLazyEditCommand('unknown.command.id'), false, 'unknown command IDs are not treated as lazy commands');
    await reg.loadCommandHud!();
    assert.equal(editApi.isLazyEditCommand('wall.place'), false, 'loading command HUD registers built-in commands');
    for (const id of editApi.BUILTIN_COMMAND_IDS) {
      assert.ok(getModelingCommand(id), `built-in command ${id} registered after load`);
    }
  });

  it('#13037 clearing a mutation view drops its georeference edits unless keepGeoref is set', async () => {
    const lazy = await importLazyMutationSlice();
    assert.ok(lazy, 'mutationSlice.lazy module must be present to defer authoring runtime off cold boot');
    assert.equal(lazy.isMutationAuthoringRuntimeLoaded(), false);
    const georef = { mapConversion: { eastings: 1 } };

    for (const [mode, createSlice] of [['cold', lazy.createMutationSlice], ['eager', createMutationSlice]] as const) {
      const store = create<ViewerState>()((set, get, api) => ({
        ...useViewerStore.getState(),
        ...fixtureModels(fixtureModel('m1'), fixtureModel('m2')),
        ...createSlice(set, get, api),
        dirtyModels: new Set(['m1', 'm2']),
        georefMutations: new Map([['m1', georef], ['m2', georef]]),
      }));
      const actions = store.getState();
      assert.equal(actions.getModifiedEntityCount(), 2, mode);
      actions.clearMutationView('m1', { keepGeoref: true });
      assert.deepEqual(actions.getGeorefMutations('m1'), georef, mode);
      assert.equal(actions.hasChanges('m1'), true, mode);

      actions.clearMutationView('m1');
      assert.equal(actions.getGeorefMutations('m1'), undefined, mode);
      assert.equal(actions.hasChanges('m1'), false, mode);
      assert.equal(actions.hasChanges('m2'), true, mode);
      assert.equal(actions.getModifiedEntityCount(), 1, mode);

      actions.clearMutationView('m2', { keepGeoref: false });
      assert.equal(actions.getGeorefMutations('m2'), undefined, mode);
      assert.equal(actions.hasChanges('m2'), false, mode);
      assert.equal(actions.getModifiedEntityCount(), 0, mode);
    }
  });

  it('mutationSlice.lazy handles cold reads/clears, refuses pre-load writes, preserves state, and hydrates once', async () => {
    const mod = await importLazyMutationSlice();
    assert.ok(mod, 'mutationSlice.lazy module must be present to defer authoring runtime off cold boot');
    const store = create<ViewerState>()((set, get, api) => ({
      ...useViewerStore.getState(),
      models: new Map([['m1', { id: 'm1' } as never]]), ifcDataStore: null, scheduleSourceModelId: null,
      scheduleIsEdited: false, scheduleData: null, clearGeneratedSchedule: () => 0,
      ...mod.createMutationSlice(set, get, api),
    }));
    assert.equal(mod.isMutationAuthoringRuntimeLoaded(), false);
    assert.equal(store.getState().getMutationView('m1'), null);
    let cleared = 0;
    const stubView = { clear: () => { cleared += 1; }, getMutations: () => [], getModifiedEntityCount: () => 0 };
    store.getState().registerMutationView('m1', stubView as never);
    assert.equal(store.getState().mutationVersion, 0, 'registerMutationView does not bump mutationVersion');
    store.setState({
      removedMeshes: new Map([['m1:10', {} as never], ['m2:20', {} as never]]),
      removedNewEntities: new Map([['m1:11', {} as never], ['m2:21', {} as never]]),
    });
    store.getState().clearMutations('m1');
    assert.equal(cleared, 1, 'clearMutations clears the registered mutation view');
    assert.deepEqual([...store.getState().removedMeshes.keys()], ['m2:20'], 'clearMutations prunes m1 removedMeshes only');
    assert.deepEqual([...store.getState().removedNewEntities.keys()], ['m2:21'], 'clearMutations prunes m1 removedNewEntities only');
    const georefStep = { id: 'g1', type: 'UPDATE_ATTRIBUTE', modelId: 'm1', entityId: 0, attributeName: 'georef.eastings', timestamp: 1 };
    const propStep = { id: 'p1', type: 'UPDATE_PROPERTY', modelId: 'm1', entityId: 10, timestamp: 2 };
    store.setState({
      undoStacks: new Map([['m1', [georefStep as never, propStep as never]]]),
      redoStacks: new Map([['m1', [propStep as never]]]),
      georefMutations: new Map([['m1', { mapConversion: { eastings: 1 } } as never]]),
    });
    store.getState().clearMutationView('m1', { keepGeoref: true });
    assert.deepEqual(
      store.getState().undoStacks.get('m1')?.map((m) => m.id),
      ['g1'],
      'clearMutationView({ keepGeoref: true }) retains only georef steps and drops discarded non-georef history',
    );
    assert.deepEqual(store.getState().redoStacks.get('m1'), []);
    store.getState().markModelsDirty(['m1']);
    const vBefore = store.getState().mutationVersion;
    assert.throws(
      () => store.getState().readWallEndpoints('m1', 1),
      /Mutation authoring runtime is not loaded yet/,
      'cold geometry readers fail loudly instead of returning misleading null',
    );
    assert.throws(
      () => store.getState().addWall('m1', 1, { Start: [0, 0, 0], End: [1, 0, 0], Height: 3, Thickness: 0.2 }),
      /Mutation authoring runtime is not loaded yet/,
    );
    await mod.ensureMutationAuthoringRuntime();
    assert.equal(mod.isMutationAuthoringRuntimeLoaded(), true);
    assert.equal(store.getState().readWallEndpoints('m1', 1), null, 'hydrated geometry readers run cleanly');
    assert.equal(store.getState().hasChanges('m1'), true);
    assert.equal(store.getState().mutationVersion, vBefore + 1, 'hydration bumps mutationVersion when a model is loaded');
    const firstAddWall = store.getState().addWall;
    await mod.ensureMutationAuthoringRuntime();
    assert.equal(store.getState().addWall, firstAddWall, 'repeat ensureMutationAuthoringRuntime does not re-swap actions');
    assert.ok('error' in firstAddWall('m1', 1, { Start: [0, 0, 0], End: [1, 0, 0], Height: 3, Thickness: 0.2 }));
  });
});
