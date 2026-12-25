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
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { describe, it } from 'node:test';
import { IFC_ENTITY_NAMES } from '@ifc-lite/data';
import {
  createSyntheticDataStore,
  getInheritanceChainAcrossSchemas,
  getSchemaRegistryForVersion,
} from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { fixtureModel } from '@/test/store-fixture';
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

  it('hydrates remaining .lazy facades (level-targets, authored-grid-meshes, mutationRuntimeBridge) cleanly', async () => {
    const lazyBridge = await importOptionalLazy<{
      isMutationRuntimeBridgeLoaded: () => boolean;
      hydrateMutationRuntimeBridge: () => Promise<void>;
      onMutationRuntimeBridgeHydrated?: (listener: () => void) => () => void;
    }>('../../store/slices/mutationRuntimeBridge.lazy.js');
    if (lazyBridge) {
      let notified = 0;
      lazyBridge.onMutationRuntimeBridgeHydrated?.(() => { notified += 1; });
      await lazyBridge.hydrateMutationRuntimeBridge();
      assert.equal(lazyBridge.isMutationRuntimeBridgeLoaded(), true);
      if (lazyBridge.onMutationRuntimeBridgeHydrated) {
        assert.equal(notified, 1, 'hydration listener must fire when mutationRuntimeBridge.lazy hydrates');
        lazyBridge.onMutationRuntimeBridgeHydrated(() => { notified += 1; });
        assert.equal(notified, 2, 'subscribing after hydration must fire immediately');
      }
    }

    const lazyLevel = await importOptionalLazy<{
      ensureLevelTargetsLoaded: () => void;
      getLevelTargetsLoadError?: () => unknown;
    }>('../level-targets.lazy.js');
    if (lazyLevel) {
      assert.equal(typeof lazyLevel.ensureLevelTargetsLoaded, 'function');
      if (lazyLevel.getLevelTargetsLoadError) assert.equal(lazyLevel.getLevelTargetsLoadError(), null);
    }

    const lazyGrids = await importOptionalLazy<{
      ensureAuthoredGridModuleLoaded: () => void;
      getAuthoredGridLoadError?: () => unknown;
    }>('../grids/authored-grid-meshes.lazy.js');
    if (lazyGrids) {
      assert.equal(typeof lazyGrids.ensureAuthoredGridModuleLoaded, 'function');
      if (lazyGrids.getAuthoredGridLoadError) assert.equal(lazyGrids.getAuthoredGridLoadError(), null);
    }
  });
});
