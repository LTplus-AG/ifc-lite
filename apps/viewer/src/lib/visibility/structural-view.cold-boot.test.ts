/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cold-boot correctness & schema-parity tests for synchronous IFC class-role
 * classification (`structural-view.ts`, `physical-objects.ts`, `object-count.ts`)
 * and the remaining `.lazy` Vite-aliased modules (`mutationRuntimeBridge.lazy`,
 * `level-targets.lazy`, `authored-grid-meshes.lazy`).
 *
 * Imports only pre-existing modules at top level for revert-oracle compatibility.
 */
import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks, type ResolveHookSync } from 'node:module';
import { describe, it } from 'node:test';
import { act, createElement } from 'react';
import { IFC_ENTITY_NAMES } from '@ifc-lite/data';
import type { MeshData } from '@ifc-lite/geometry';
import {
  createSyntheticDataStore,
  getInheritanceChainAcrossSchemas,
  getSchemaRegistryForVersion,
  type EffectiveRelationshipOverlay,
  type IfcDataStore,
} from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import {
  FIXTURE_REL_CONTAINED_1,
  FIXTURE_REL_CONTAINED_2,
  FIXTURE_STOREY_1,
  FIXTURE_STOREY_2,
  FIXTURE_WALL_A,
  FIXTURE_WALL_B,
  FIXTURE_WALL_C,
  parseFixtureModel,
} from '@/components/viewer/anonymized-export/anonymized-export-fixture.test-support';
import { fixtureModel } from '@/test/store-fixture';
import { cleanup, render } from '@/test/render.js';
import { toGlobalIdFromModels } from '@/store/globalId';
import { resolveEntityRefGlobalIdFromState } from '@/store/resolveEntityRef';
import { isPhysicalObjectType } from '@/lib/physical-objects';
import { countObjects } from '@/lib/object-count';
import { isAnalyticalProduct, resolveViewHiddenEntities, structuralViewHidden } from './structural-view';

function importOptionalLazy<T>(specifier: string): Promise<T | null> {
  const sourcePath = new URL(specifier.replace(/\.js$/, '.ts'), import.meta.url);
  if (!existsSync(sourcePath)) return Promise.resolve(null);
  return import(specifier) as Promise<T>;
}

/**
 * Mirror Vite's production alias (`vite-aliases.ts`) so `level-targets.ts` and
 * `effective-spatial-groups.ts` bind to `mutationRuntimeBridge.lazy.ts` instead
 * of the eager Node test entry. Kept at module root for `check-loader-hook-specifier-match`.
 */
function resolve(
  specifier: string,
  context: Parameters<ResolveHookSync>[1],
  nextResolve: Parameters<ResolveHookSync>[2],
) {
  const resolved = nextResolve(specifier, context);
  if (resolved.url.endsWith('/mutationRuntimeBridge.entry.ts')) {
    return nextResolve(new URL('./mutationRuntimeBridge.lazy.js', resolved.url).href, context);
  }
  return resolved;
}

describe('cold-boot analytical visibility, physical-object counts, and .lazy bridge invariants', () => {
  it('masks every physical product in Analytical mode on the first synchronous call without mutation-bridge hydration', async () => {
    const lazyBridge = await importOptionalLazy<{
      isMutationRuntimeBridgeLoaded?: () => boolean;
      checkIsProductClass?: (ifcType: string) => boolean;
      hydrateMutationRuntimeBridge?: () => Promise<void>;
    }>('../../store/slices/mutationRuntimeBridge.lazy.js');

    if (lazyBridge) {
      assert.equal(
        lazyBridge.isMutationRuntimeBridgeLoaded?.(),
        false,
        'cold-boot test must run before mutationRuntimeBridge.lazy is hydrated',
      );
      assert.equal(
        'checkIsProductClass' in lazyBridge,
        false,
        'structural-view must not depend on an async mutationRuntimeBridge.lazy checkIsProductClass that returns false on cold boot',
      );
    }

    const store = createSyntheticDataStore({
      schemaVersion: 'IFC4X3',
      fileSize: 0,
      entities: [
        { expressId: 10, type: 'IfcWall', globalId: '0aaaTW4LLX4xv5uCqZZ010', hasGeometry: true },
        { expressId: 11, type: 'IfcColumn', globalId: '0aaaTW4LLX4xv5uCqZZ011', hasGeometry: true },
        { expressId: 12, type: 'IfcRail', globalId: '0aaaTW4LLX4xv5uCqZZ012', hasGeometry: true },
        { expressId: 13, type: 'IfcSolidStratum', globalId: '0aaaTW4LLX4xv5uCqZZ013', hasGeometry: true },
        { expressId: 20, type: 'IfcStructuralCurveMember', globalId: '0aaaTW4LLX4xv5uCqZZ020', hasGeometry: true },
        { expressId: 21, type: 'IfcStructuralPointConnection', globalId: '0aaaTW4LLX4xv5uCqZZ021', hasGeometry: true },
        { expressId: 22, type: 'IfcStructuralLinearAction', globalId: '0aaaTW4LLX4xv5uCqZZ022', hasGeometry: true },
        { expressId: 30, type: 'IfcGroup', globalId: '0aaaTW4LLX4xv5uCqZZ030', hasGeometry: false },
      ],
    });
    const models = new Map([['m1', { ...fixtureModel('m1', { idOffset: 0 }), ifcDataStore: store }]]);
    const views = new Map<string, MutablePropertyView>();
    const toGlobalId = (modelId: string, id: number) => toGlobalIdFromModels(models, modelId, id);

    // Single synchronous call — no prior edits, no hydration, no second toggle.
    const hidden = resolveViewHiddenEntities({
      models,
      ifcDataStore: store,
      mutationViews: views,
      hiddenEntities: new Set<number>(),
      structuralViewMode: 'analytical',
      toGlobalId,
    });

    for (const physicalId of [10, 11, 12, 13]) {
      assert.equal(hidden.has(physicalId), true, `physical product #${physicalId} must be hidden on first Analytical call`);
    }
    for (const analyticalId of [20, 21, 22]) {
      assert.equal(hidden.has(analyticalId), false, `analytical product #${analyticalId} must stay visible in Analytical mode`);
    }
    assert.equal(hidden.has(30), false, 'non-product IfcGroup must not be masked by Analytical mode');

    // Cold-boot physical object counting must also be exact on the first synchronous call.
    const counted = countObjects([10, 11, 12, 13, 20, 21, 22, 30], {
      getTypeName: (id) => store.entities.getTypeName(id),
      meshedIds: new Set([10, 11, 12, 13, 20, 21, 22]),
      geometryReady: true,
    });
    assert.equal(counted, 4, 'countObjects must count all 4 physical elements synchronously on cold boot');

    // Unedited inspection MutablePropertyView must resolve GlobalId without needing bridge hydration.
    const uneditedView = new MutablePropertyView(store.properties, 'm1');
    views.set('m1', uneditedView);
    assert.equal(
      resolveEntityRefGlobalIdFromState({ models, ifcDataStore: store, mutationViews: views }, { modelId: 'm1', expressId: 10 }),
      '0aaaTW4LLX4xv5uCqZZ010',
    );
  });

  it('matches getInheritanceChainAcrossSchemas across every entity in IFC2X3, IFC4, IFC4X3, and aliases', () => {
    const allUpper = new Set<string>([
      ...Object.keys(IFC_ENTITY_NAMES),
      'IFCSOLIDSTRATUM',
      'IFCVOIDSTRATUM',
      'IFCWATERSTRATUM',
    ]);
    for (const version of ['IFC2X3', 'IFC4', 'IFC4X3'] as const) {
      const registry = getSchemaRegistryForVersion(version);
      for (const name of Object.keys(registry.entities)) allUpper.add(name.toUpperCase());
    }

    const sorted = [...allUpper].sort();
    const entities = sorted.map((upper, index) => ({
      expressId: index + 1,
      type: IFC_ENTITY_NAMES[upper] ?? upper,
      hasGeometry: true,
    }));
    const store = createSyntheticDataStore({ schemaVersion: 'IFC4X3', fileSize: 0, entities });
    const models = new Map([['m1', { ...fixtureModel('m1', { idOffset: 0 }), ifcDataStore: store }]]);
    const hiddenAnalytical = structuralViewHidden(
      'analytical',
      models,
      store,
      new Map(),
      new Set(),
      (modelId, id) => toGlobalIdFromModels(models, modelId, id),
    );

    const productMismatches: string[] = [];
    const physicalMismatches: string[] = [];
    for (let i = 0; i < sorted.length; i++) {
      const upper = sorted[i];
      const expressId = i + 1;
      const chainUpper = getInheritanceChainAcrossSchemas(upper).map((name) => name.toUpperCase());
      const expectedProduct = chainUpper.includes('IFCPRODUCT');
      const expectedAnalytical = isAnalyticalProduct(entities[i].type);
      const expectedMasked = expectedProduct && !expectedAnalytical;
      if (hiddenAnalytical.has(expressId) !== expectedMasked) {
        productMismatches.push(`${upper} (got=${hiddenAnalytical.has(expressId)}, expected=${expectedMasked})`);
      }

      const expectedPhysical = chainUpper.includes('IFCELEMENT')
        && !chainUpper.includes('IFCFEATUREELEMENT')
        && !chainUpper.includes('IFCVIRTUALELEMENT');
      if (isPhysicalObjectType(upper) !== expectedPhysical) {
        physicalMismatches.push(`${upper} (got=${isPhysicalObjectType(upper)}, expected=${expectedPhysical})`);
      }
    }

    assert.deepEqual(productMismatches, [], 'Analytical product masking drifted from schema inheritance');
    assert.deepEqual(physicalMismatches, [], 'Physical object classification drifted from schema inheritance');
  });

  it('hydrates remaining .lazy facades (level-targets, authored-grid-meshes, mutationRuntimeBridge) and invalidates levelTargetOf cache on bridge hydration', async () => {
    const store = await parseFixtureModel();
    const view = new MutablePropertyView(store.properties ?? null, 'm');
    // Move Wall A from Storey 1 (#4, z=0) to Storey 2 (#5, z=3).
    view.setPositionalAttribute(FIXTURE_REL_CONTAINED_1, 4, []);
    view.setPositionalAttribute(FIXTURE_REL_CONTAINED_2, 4, [FIXTURE_WALL_A, FIXTURE_WALL_B, FIXTURE_WALL_C]);
    const revision = view.getMutationRevision();

    const makeMesh = (expressId: number): MeshData => ({
      expressId,
      ifcType: 'IfcWall',
      positions: new Float32Array(9),
      normals: new Float32Array(9),
      indices: new Uint32Array([0, 1, 2]),
      color: [1, 1, 1, 1],
    });
    const zeroBounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
    const model = {
      ...fixtureModel('m', { idOffset: 0 }),
      ifcDataStore: store,
      maxExpressId: 88,
      geometryResult: {
        meshes: [makeMesh(FIXTURE_WALL_A), makeMesh(FIXTURE_WALL_B)],
        totalTriangles: 2,
        totalVertices: 6,
        coordinateInfo: {
          originShift: { x: 0, y: 0, z: 0 },
          originalBounds: zeroBounds,
          shiftedBounds: zeroBounds,
          hasLargeCoordinates: false,
        },
      },
    };
    const models = new Map([['m', model]]);

    const lazyBridge = await importOptionalLazy<{
      isMutationRuntimeBridgeLoaded: () => boolean;
      hydrateMutationRuntimeBridge: () => Promise<void>;
      onMutationRuntimeBridgeHydrated?: (listener: () => void) => () => void;
      readEffectiveMutationRelationships: (dataStore: IfcDataStore, mv: MutablePropertyView) => EffectiveRelationshipOverlay;
    }>('../../store/slices/mutationRuntimeBridge.lazy.js');
    if (lazyBridge) {
      const alias = registerHooks({ resolve });
      const [{ levelTargetOf }, { effectiveSpatialProject }] = await Promise.all([
        import('@/lib/level-targets'),
        import('@/components/viewer/hierarchy/effectiveStoreyNodes'),
      ]).finally(() => alias.deregister());

      assert.equal(lazyBridge.isMutationRuntimeBridgeLoaded(), false, 'bridge starts unloaded on cold boot');
      let notified = 0;
      lazyBridge.onMutationRuntimeBridgeHydrated?.(() => { notified += 1; });

      const before = lazyBridge.readEffectiveMutationRelationships(store, view);
      assert.equal(before.relationships.length, 0, 'cold read returns empty overlay before hydration');

      // Populate levelTargetOf's WeakMap cache BEFORE hydration with the exact model, view, revision, and gap.
      const coldTarget = levelTargetOf('m', models, 5, view, undefined);
      assert.equal(lazyBridge.isMutationRuntimeBridgeLoaded(), false, 'cold levelTargetOf call must complete before bridge hydration');
      assert.equal(coldTarget?.entry?.offsets.get(FIXTURE_WALL_A), undefined, 'pre-hydration read keeps Wall A on Storey 1 (zero-lift omitted)');
      assert.equal(coldTarget?.entry?.offsets.get(FIXTURE_WALL_B), 2, 'Wall B lifts on Storey 2 (gap 5 - elevation 3 = 2)');

      // Cold effectiveSpatialProject must preserve parsed storeys without poisoning derivedState's cache (#15338).
      const coldProject = effectiveSpatialProject(store, view);
      assert.equal(coldProject, store.spatialHierarchy?.project, 'pre-hydration effectiveSpatialProject returns parsed project');

      await lazyBridge.hydrateMutationRuntimeBridge();
      assert.equal(lazyBridge.isMutationRuntimeBridgeLoaded(), true);
      if (lazyBridge.onMutationRuntimeBridgeHydrated) {
        assert.equal(notified, 1, 'hydration listener must fire when mutationRuntimeBridge.lazy hydrates');
        lazyBridge.onMutationRuntimeBridgeHydrated(() => { notified += 1; });
        assert.equal(notified, 2, 'subscribing after hydration must fire immediately');
      }

      const after = lazyBridge.readEffectiveMutationRelationships(store, view);
      assert.ok(after.supersededSourceIds.has(FIXTURE_REL_CONTAINED_1), 'old storey 1 containment is superseded');
      assert.ok(after.supersededSourceIds.has(FIXTURE_REL_CONTAINED_2), 'old storey 2 containment is superseded');
      const storey2Rel = after.relationships.find(
        (rel) => rel.relationshipType === 'IfcRelContainedInSpatialStructure' && rel.relating.includes(FIXTURE_STOREY_2),
      );
      assert.ok(storey2Rel?.related.includes(FIXTURE_WALL_A), 'moved wall appears under Storey 2 after bridge hydration');

      // Re-query levelTargetOf with the EXACT same model, view, mutation revision, and gap.
      // Without `isMutationRuntimeBridgeLoaded()` in the cache key, this returns the stale `coldTarget`.
      assert.equal(view.getMutationRevision(), revision, 'mutation revision did not change across hydration');
      const hydratedTarget = levelTargetOf('m', models, 5, view, coldTarget?.entry);
      assert.notEqual(hydratedTarget, coldTarget, 'bridge hydration must invalidate the pre-hydration levelTargetOf cache entry');
      assert.equal(hydratedTarget?.entry?.offsets.get(FIXTURE_WALL_A), 2, 'moved Wall A adopts Storey 2 Exploded lift (2) after bridge hydration');
      assert.equal(hydratedTarget?.entry?.offsets.get(FIXTURE_WALL_B), 2, 'Wall B keeps Storey 2 Exploded lift (2)');
      assert.equal(
        levelTargetOf('m', models, 5, undefined, undefined)?.entry?.offsets.get(FIXTURE_WALL_A),
        undefined,
        'unmoved Wall A stays on Storey 1 (zero-lift omitted)',
      );

      // Re-query effectiveSpatialProject with the EXACT same mutation revision (no edit in between):
      // it must now rebuild live storeys rather than returning a stale pre-hydration derivedState entry.
      const hydratedProject = effectiveSpatialProject(store, view);
      assert.notEqual(hydratedProject, coldProject, 'bridge hydration must recompute effectiveSpatialProject without a new edit');
      const findNode = (node: typeof hydratedProject, id: number): typeof hydratedProject => {
        if (!node) return undefined;
        if (node.expressId === id) return node;
        for (const child of node.children) {
          const hit = findNode(child, id);
          if (hit) return hit;
        }
        return undefined;
      };
      assert.equal(findNode(hydratedProject, FIXTURE_STOREY_1)?.elements.includes(FIXTURE_WALL_A), false, 'moved Wall A leaves Storey 1 after bridge hydration');
      assert.equal(findNode(hydratedProject, FIXTURE_STOREY_2)?.elements.includes(FIXTURE_WALL_A), true, 'moved Wall A appears under Storey 2 after bridge hydration');
    } else {
      const { levelTargetOf } = await import('@/lib/level-targets');
      const movedOffsets = levelTargetOf('m', models, 5, view, undefined)!.entry!.offsets;
      assert.equal(movedOffsets.get(FIXTURE_WALL_A), 2, 'moved Wall A adopts Storey 2 Exploded lift (2)');
    }

    // Call both .lazy loaders and wait for their subscribed hooks to return non-null modules.
    const HYDRATION_TIMEOUT_MS = 15_000;
    const waitForValue = async <T,>(
      read: () => T | null,
      getError: () => unknown,
      label: string,
    ): Promise<T> => {
      const deadline = Date.now() + HYDRATION_TIMEOUT_MS;
      while (Date.now() < deadline) {
        const err = getError();
        if (err !== null && err !== undefined) throw new Error(`${label} failed to load: ${String(err)}`);
        const value = read();
        if (value !== null) return value;
        await act(async () => {
          await new Promise((done) => setTimeout(done, 10));
        });
      }
      assert.fail(`${label} did not hydrate within ${HYDRATION_TIMEOUT_MS}ms`);
    };

    const lazyLevel = await importOptionalLazy<{
      ensureLevelTargetsLoaded: () => void;
      useLevelTargetsModule: () => { levelTargetOf?: unknown; sameLevelEntry?: unknown } | null;
      getLevelTargetsLoadError?: () => unknown;
    }>('../level-targets.lazy.js');
    if (lazyLevel) {
      let currentLevel: { levelTargetOf?: unknown; sameLevelEntry?: unknown } | null = null;
      const LevelProbe = () => {
        currentLevel = lazyLevel.useLevelTargetsModule();
        return null;
      };
      render(createElement(LevelProbe));
      try {
        assert.equal(
          currentLevel,
          null,
          'level-targets.lazy must start unloaded before ensureLevelTargetsLoaded()',
        );
        lazyLevel.ensureLevelTargetsLoaded();
        const hydratedLevel = await waitForValue(
          () => currentLevel,
          () => lazyLevel.getLevelTargetsLoadError?.() ?? null,
          'level-targets.lazy',
        );
        assert.equal(typeof hydratedLevel.levelTargetOf, 'function');
        assert.equal(typeof hydratedLevel.sameLevelEntry, 'function');
      } finally {
        cleanup();
      }
    }

    const lazyGrids = await importOptionalLazy<{
      ensureAuthoredGridModuleLoaded: () => void;
      useAuthoredGridModule: () => { authoredGridMeshes?: unknown; gridMeshesKey?: unknown } | null;
      getAuthoredGridLoadError?: () => unknown;
    }>('../grids/authored-grid-meshes.lazy.js');
    if (lazyGrids) {
      // Pre-warm the target module only after all cold-boot assertions have completed so
      // `tsx` compilation of `authored-grid-meshes.ts` (and `@ifc-lite/create`) does not
      // count against the hydration wait on slow runners. `authored-grid-meshes.lazy.ts`
      // still starts with `state.mod === null` until `ensureAuthoredGridModuleLoaded()` resolves.
      await import('../grids/authored-grid-meshes.js');
      let currentGrids: { authoredGridMeshes?: unknown; gridMeshesKey?: unknown } | null = null;
      const GridProbe = () => {
        currentGrids = lazyGrids.useAuthoredGridModule();
        return null;
      };
      render(createElement(GridProbe));
      try {
        assert.equal(
          currentGrids,
          null,
          'authored-grid-meshes.lazy must start unloaded before ensureAuthoredGridModuleLoaded()',
        );
        lazyGrids.ensureAuthoredGridModuleLoaded();
        const hydratedGrids = await waitForValue(
          () => currentGrids,
          () => lazyGrids.getAuthoredGridLoadError?.() ?? null,
          'authored-grid-meshes.lazy',
        );
        assert.equal(typeof hydratedGrids.authoredGridMeshes, 'function');
        assert.equal(typeof hydratedGrids.gridMeshesKey, 'function');
      } finally {
        cleanup();
      }
    }
  });

  it('hydrating mutationSlice.lazy after loading an unedited model keeps mutationVersion at 0 (#15338)', async () => {
    const { createStore } = await import('zustand/vanilla');
    const { clashReportRevision } = await import('@/lib/clash/saved-report-revision');
    const lazySlice = await importOptionalLazy<{
      createMutationSlice: typeof import('@/store/slices/mutationSlice.js').createMutationSlice;
      ensureMutationAuthoringRuntime: () => Promise<void>;
    }>('../../store/slices/mutationSlice.lazy.js');
    if (!lazySlice) return;

    const loaded = { ...fixtureModel('m1', { idOffset: 0 }), name: 'building.ifc', sourceContentHash: 'sha256:same' };
    const uneditedStore = createStore<Record<string, unknown>>()((set, get, api) => ({
      models: new Map([['m1', loaded]]),
      ifcDataStore: loaded.ifcDataStore ?? null,
      ...lazySlice.createMutationSlice(set as never, get as never, api as never),
    }));

    const clearedUneditedStore = createStore<Record<string, unknown>>()((set, get, api) => ({
      models: new Map([['m1', loaded]]),
      ifcDataStore: loaded.ifcDataStore ?? null,
      clearGeneratedSchedule: () => undefined,
      ...lazySlice.createMutationSlice(set as never, get as never, api as never),
    }));
    (clearedUneditedStore.getState().clearAllMutations as () => void)();
    assert.equal(clearedUneditedStore.getState().mutationVersion, 1, 'clearAllMutations advances mutationVersion to 1 with zero pending edits');

    const editedView = new MutablePropertyView(null, 'm1');
    editedView.setAttribute(10, 'Name', 'Edited Wall');
    const editedStore = createStore<Record<string, unknown>>()((set, get, api) => ({
      models: new Map([['m1', loaded]]),
      ifcDataStore: loaded.ifcDataStore ?? null,
      ...lazySlice.createMutationSlice(set as never, get as never, api as never),
      mutationViews: new Map([['m1', editedView]]),
    }));

    await lazySlice.ensureMutationAuthoringRuntime();

    assert.equal(
      uneditedStore.getState().mutationVersion,
      0,
      'hydrating the authoring runtime on an unedited loaded model must not bump mutationVersion',
    );
    assert.equal(
      clearedUneditedStore.getState().mutationVersion,
      1,
      'hydrating after clearAllMutations on an unedited model must not spuriously bump mutationVersion and stale active Compare/Clash results',
    );
    const report = {
      models: [{ id: 'm1', name: 'building.ifc', sourceContentHash: 'sha256:same' }],
      run: {
        settings: { tolerance: 0.002, excludeVoidsAndHosts: true },
        rules: [],
        mutationRevision: uneditedStore.getState().mutationVersion as number,
      },
    };
    assert.equal(
      clashReportRevision(report, [loaded], uneditedStore.getState().mutationVersion as number),
      'same',
      'saved clash report recorded after lazy runtime hydration on an unedited model must verify as same revision',
    );
    assert.equal(
      editedStore.getState().mutationVersion,
      1,
      'hydrating when a registered mutation view has pending changes must still bump mutationVersion to invalidate memos',
    );
  });
});
