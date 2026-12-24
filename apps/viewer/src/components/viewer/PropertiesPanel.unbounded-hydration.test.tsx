/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * UI integration + revert-oracle coverage for PR 3b (#13165):
 * Verifies that `PropertiesPanel` automatically hydrates entities on stores
 * exposing `hydrateEntityAsync` + `onHydrationChange`, displays hydrated
 * properties when the async fetch completes, re-hydrates when the background
 * index invalidates pre-index cache entries, and does not loop on unhydrated
 * entities when unrelated hydration events fire.
 *
 * Imports ONLY modules that exist on `main` so `check-test-revert-oracle.mjs`
 * observes a clean assertion failure when PR 3b's production changes are reverted.
 */

import '@/test/setup-dom.js';

import { afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  EntityTableBuilder,
  PropertyTableBuilder,
  PropertyValueType,
  QuantityTableBuilder,
  RelationshipGraphBuilder,
  StringTable,
  type PropertySet,
  type QuantitySet,
} from '@ifc-lite/data';
import { EMPTY_SOURCE_BYTES, type IfcDataStore } from '@ifc-lite/parser';
import { cleanup, render, settle } from '@/test/render.js';
import { useViewerStore } from '@/store';
import type { FederatedModel } from '@/store/types.js';
import { PropertiesPanel } from './PropertiesPanel.js';

interface MockHydrationEvent {
  kind: 'hydrated' | 'invalidated';
  expressId?: number;
}

interface MockAsyncStore extends IfcDataStore {
  hydrateEntityAsync: (expressId: number) => Promise<unknown>;
  isEntityUnread: (expressId: number) => boolean;
  isEntitySetsTruncated: (expressId: number) => boolean;
  hasOmittedPredefinedSets: (expressId: number) => boolean;
  onHydrationChange: (listener: (event?: MockHydrationEvent) => void) => () => void;
  setServerState: (ready: boolean) => void;
  setRejectNextHydrate: (reject: boolean) => void;
  setSetsTruncated: (truncated: boolean) => void;
  setPredefinedSetsOmitted: (omitted: boolean) => void;
  emit: (event: MockHydrationEvent) => void;
  hydrateCalls: number[];
}

function createMockAsyncStore(expressId: number): MockAsyncStore {
  const strings = new StringTable();
  const baseEntities = new EntityTableBuilder(0, strings).build();
  const baseProps = new PropertyTableBuilder(strings).build();
  const baseQtys = new QuantityTableBuilder(strings).build();

  let indexReady = false;
  let hydrated = false;
  let rejectNext = false;
  let setsTruncated = false;
  let predefinedSetsOmitted = false;
  let hydratedPsets: PropertySet[] = [];
  const listeners = new Set<(event?: MockHydrationEvent) => void>();
  const hydrateCalls: number[] = [];

  const emit = (event: MockHydrationEvent) => {
    for (const fn of listeners) fn(event);
  };

  return {
    fileSize: 55 * 1024 ** 3,
    schemaVersion: 'IFC4',
    entityCount: 1000,
    parseTime: 10,
    lengthUnitScale: 1,
    source: EMPTY_SOURCE_BYTES,
    entityIndex: { byId: new Map(), byType: new Map() },
    spatialHierarchy: undefined,
    strings,
    relationships: new RelationshipGraphBuilder().build(),
    entities: {
      ...baseEntities,
      getName: (id: number) => (hydrated && id === expressId ? 'Hydrated Wall 52G' : ''),
      getGlobalId: (id: number) => (hydrated && id === expressId ? '1WallAt52GiB0000000001' : ''),
      getDescription: () => '',
      getObjectType: () => '',
      getTypeName: (id: number) => (hydrated && id === expressId ? 'IfcWall' : 'Unknown'),
    },
    properties: {
      ...baseProps,
      getForEntity: (id: number): PropertySet[] => (hydrated && id === expressId ? hydratedPsets : []),
    },
    quantities: {
      ...baseQtys,
      getForEntity: (): QuantitySet[] => [],
    },
    getEntity: (id: number) => (hydrated && id === expressId
      ? { expressId, type: 'IfcWall', attributes: ['1WallAt52GiB0000000001', null, 'Hydrated Wall 52G', null, null] }
      : null),
    getEntitiesByType: () => [],
    getProperties: (id: number): PropertySet[] => (hydrated && id === expressId ? hydratedPsets : []),
    getQuantities: (): QuantitySet[] => [],
    hydrateCalls,
    isEntityUnread: () => rejectNext,
    isEntitySetsTruncated: (id: number) => hydrated && id === expressId && setsTruncated,
    hasOmittedPredefinedSets: (id: number) => hydrated && id === expressId && predefinedSetsOmitted,
    setServerState: (ready: boolean) => {
      indexReady = ready;
      hydrated = false;
      hydratedPsets = [];
      emit({ kind: 'invalidated' });
    },
    setRejectNextHydrate: (reject: boolean) => { rejectNext = reject; },
    setSetsTruncated: (truncated: boolean) => { setsTruncated = truncated; },
    setPredefinedSetsOmitted: (omitted: boolean) => { predefinedSetsOmitted = omitted; },
    emit,
    onHydrationChange: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    hydrateEntityAsync: async (id: number) => {
      hydrateCalls.push(id);
      await Promise.resolve();
      if (rejectNext) throw new Error('injected hydration failure');
      if (id !== expressId) return null;
      hydrated = true;
      hydratedPsets = indexReady
        ? [{
            name: 'Pset_WallCommon',
            globalId: '0PsetWall0000000000001',
            properties: [{ name: 'FireRating', type: PropertyValueType.Label, value: 'REI 90' }],
          }]
        : [];
      emit({ kind: 'hydrated', expressId: id });
      return { expressId: id };
    },
  };
}

function seedFederatedStore(modelId: string, store: IfcDataStore, expressId: number): void {
  const model: FederatedModel = {
    id: modelId,
    name: 'campus-50gb.ifc',
    ifcDataStore: store,
    geometryResult: {
      meshes: [],
      totalTriangles: 0,
      totalVertices: 0,
      coordinateInfo: {
        originShift: { x: 0, y: 0, z: 0 },
        originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
        shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
        hasLargeCoordinates: false,
      },
    },
    visible: true,
    collapsed: false,
    schemaVersion: 'IFC4',
    fileSize: store.fileSize,
    idOffset: 0,
    maxExpressId: expressId,
    loadedAt: 1,
  };
  useViewerStore.setState({
    models: new Map([[modelId, model]]),
    activeModelId: modelId,
    selectedEntity: { modelId, expressId },
    selectedEntityId: expressId,
  });
}

let initialState: ReturnType<typeof useViewerStore.getState>;

describe('PropertiesPanel async unbounded entity hydration (#13165)', () => {
  before(() => {
    initialState = useViewerStore.getState();
  });

  afterEach(() => {
    cleanup();
    useViewerStore.setState(initialState, true);
  });

  it('triggers hydrateEntityAsync on selection and refreshes when index invalidation arrives', async () => {
    const WALL_ID = 9001;
    const store = createMockAsyncStore(WALL_ID);
    seedFederatedStore('unbounded-1', store, WALL_ID);

    const container = render(<PropertiesPanel />);
    await settle();

    assert.deepEqual(store.hydrateCalls, [WALL_ID], 'PropertiesPanel must invoke hydrateEntityAsync for selected entity');
    assert.match(container.textContent ?? '', /Hydrated Wall 52G/);

    // Simulate background scan finishing: index becomes ready and invalidates pre-index cache.
    store.setServerState(true);
    await settle();

    assert.equal(store.hydrateCalls.length, 2, 'invalidation event must trigger a fresh post-index hydration');
    assert.match(container.textContent ?? '', /Pset_WallCommon/);
    assert.match(container.textContent ?? '', /FireRating/);
    assert.match(container.textContent ?? '', /REI 90/);
  });

  it('does not re-trigger hydration in a loop when hydrated events arrive for missing/other entities', async () => {
    const store = createMockAsyncStore(9001);
    seedFederatedStore('unbounded-2', store, 9999);

    render(<PropertiesPanel />);
    await settle();

    assert.deepEqual(store.hydrateCalls, [9999]);
    store.emit({ kind: 'hydrated', expressId: 9001 });
    store.emit({ kind: 'hydrated', expressId: 9999 });
    await settle();
    assert.deepEqual(store.hydrateCalls, [9999], 'hydrated notifications must not loop-retry unhydrated entities');
  });

  it('clears stale displayed properties when invalidation is followed by a rejecting re-hydration and shows truncation notice (#13194)', async () => {
    const WALL_ID = 9001;
    const store = createMockAsyncStore(WALL_ID);
    store.setSetsTruncated(true);
    seedFederatedStore('unbounded-3', store, WALL_ID);

    const container = render(<PropertiesPanel />);
    await settle();
    store.setServerState(true);
    await settle();

    assert.match(container.textContent ?? '', /Pset_WallCommon/);
    assert.match(
      container.textContent ?? '',
      /exceeded the streaming memory limit/i,
      'PropertiesPanel must show the memory-limit notice when setsTruncated is true',
    );
    assert.doesNotMatch(
      container.textContent ?? '',
      /predefined property sets are omitted/i,
      'memory-limit truncation alone must not show the predefined-sets-omitted notice',
    );

    // Invalidate and fail the follow-up hydration: stale memoized Pset_WallCommon must clear rather than linger.
    store.setRejectNextHydrate(true);
    store.setServerState(true);
    await settle();
    assert.doesNotMatch(
      container.textContent ?? '',
      /Pset_WallCommon/,
      'stale memoized properties must clear immediately on invalidation even when re-hydration rejects',
    );
  });

  it('says that the data of an object could not be read (#14661)', async () => {
    const store = createMockAsyncStore(9001);
    seedFederatedStore('unbounded-unread', store, 9001);
    const container = render(<PropertiesPanel />);
    await settle();
    assert.doesNotMatch(container.textContent ?? '', /could not be read/);
    store.setRejectNextHydrate(true);
    store.setServerState(true);
    await settle();
    assert.match(container.textContent ?? '', /The data of this object could not be read/);
  });

  it('refreshes selectedEntityGlobalId and GlobalId-linked ScheduleCard once async hydration completes (#13194)', async () => {
    const WALL_ID = 9001;
    const store = createMockAsyncStore(WALL_ID);
    let releaseHydration!: () => void;
    const hydrationGate = new Promise<void>((res) => { releaseHydration = res; });
    const origHydrate = store.hydrateEntityAsync;
    store.hydrateEntityAsync = async (id: number) => {
      await hydrationGate;
      return origHydrate(id);
    };

    seedFederatedStore('unbounded-4', store, WALL_ID);
    useViewerStore.setState({
      scheduleData: {
        hasSchedule: true,
        workSchedules: [{
          expressId: 0,
          globalId: '0Sched0000000000000001',
          kind: 'WorkSchedule',
          name: 'Master Schedule',
          taskGlobalIds: ['0Task00000000000000001'],
        }],
        tasks: [{
          expressId: 0,
          globalId: '0Task00000000000000001',
          name: 'Pour Wall 52G',
          isMilestone: false,
          childGlobalIds: [],
          productExpressIds: [],
          productGlobalIds: ['1WallAt52GiB0000000001'],
          controllingScheduleGlobalIds: ['0Sched0000000000000001'],
        }],
        sequences: [],
      },
    });

    const container = render(<PropertiesPanel />);
    await settle();
    assert.doesNotMatch(
      container.textContent ?? '',
      /Pour Wall 52G/,
      'GlobalId-only schedule task must not match before the entity GlobalId hydrates',
    );

    // Complete async hydration without changing selection: selectedEntityGlobalId and ScheduleCard must update immediately.
    releaseHydration();
    await settle();
    assert.match(
      container.textContent ?? '',
      /Pour Wall 52G/,
      'GlobalId-linked schedule task must appear as soon as async hydration delivers the GlobalId',
    );
  });

  it('distinguishes omitted predefined sets from streaming memory-limit truncation in PropertiesPanel (#13194)', async () => {
    const DOOR_TYPE_ID = 9221;
    const store = createMockAsyncStore(DOOR_TYPE_ID);
    store.setPredefinedSetsOmitted(true);
    seedFederatedStore('unbounded-5', store, DOOR_TYPE_ID);

    const container = render(<PropertiesPanel />);
    await settle();
    store.setServerState(true);
    await settle();

    assert.match(container.textContent ?? '', /Pset_WallCommon/);
    assert.match(
      container.textContent ?? '',
      /predefined property sets are omitted/i,
      'PropertiesPanel must show the predefined-sets-omitted notice when predefinedSetsOmitted is true',
    );
    assert.doesNotMatch(
      container.textContent ?? '',
      /exceeded the streaming memory limit/i,
      'omitting an unsupported predefined set must NOT claim the streaming memory limit was exceeded',
    );
  });
});
