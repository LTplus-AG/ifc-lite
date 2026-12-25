/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * PR #15323: an action that edits many elements updates the store once, not
 * once per element. Counts store notifications, no clock. Also compares the resulting
 * state, undo, redo and exported file with the same edits made one by one.
 */

import '@/test/setup-dom.js';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import React, { act } from 'react';
import { render, cleanup, click, type as typeInto, advance } from '@/test/render.js';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView, type Mutation } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import type { ModelChange, ModelChangeBatch } from '@ifc-lite/ai/artifacts';
import type { SemanticDocument } from '@ifc-lite/semantic';
import type { IDSEntityResult, IDSRequirement, IDSSpecificationResult } from '@ifc-lite/ids';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { previewModelChanges } from '@/lib/actions/model-change-preview';
import { commitModelChanges } from '@/lib/actions/model-change-commit';
import { IDSCorrectionDialog } from '@/components/viewer/IDSCorrectionDialog';
import { MultiSelectionInspector } from '@/components/viewer/model-inspector/MultiSelectionInspector';
import { applyProjections, previewProjection } from '@/lib/semantic/projection';
import { applySemanticProjections, previewSemanticProjection, type ProjectionRow } from '@/lib/semantic/assist/projection-review';
import { useSemanticSession } from '@/lib/semantic/session';
import { changeOperations } from '@/lib/changes/change-operations';
import { inverseMutationTargets } from '@/store/slices/mutation-inverse-registry';
import { replayWorkspaceHistory } from '@/lib/model-placement/history';
import { editedModelBytes } from '@/lib/export/edited-model-bytes';
import { LocalBackendCore } from '@/sdk/local-backend-core';

const MODEL_ID = 'bulk-test-model';
const OTHER_ID = 'bulk-other-model';
const initial = useViewerStore.getState();
const initialSemantic = useSemanticSession.getState();

afterEach(() => {
  cleanup();
  useViewerStore.setState(initial, true);
  useSemanticSession.setState(initialSemantic, true);
});

function makeGuid(index: number): string {
  return `0Wall${String(index).padStart(17, '0')}`;
}

async function buildSyntheticStore(count: number): Promise<{
  dataStore: IfcDataStore;
  entities: Array<{ expressId: number; name: string; globalId: string }>;
}> {
  const lines: string[] = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('bulk-test.ifc','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    "#1=IFCPROJECT('0Project0000000000000a',$,'P',$,$,$,$,$,#2);",
    '#2=IFCUNITASSIGNMENT((#3));',
    '#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  ];
  const entities: Array<{ expressId: number; name: string; globalId: string }> = [];
  for (let i = 1; i <= count; i++) {
    const id = 100 + i;
    const guid = makeGuid(i);
    const name = `Wall ${i}`;
    lines.push(`#${id}=IFCWALL('${guid}',$,'${name}',$,$,$,$,'T${i}',$);`);
    entities.push({ expressId: id, name, globalId: guid });
  }
  lines.push('ENDSEC;', 'END-ISO-10303-21;');
  const bytes = new TextEncoder().encode(lines.join('\n'));
  const dataStore = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  Object.assign(dataStore, {
    properties: {
      getForEntity: (id: number) => [{
        name: 'Pset_WallCommon',
        properties: [
          { name: 'FireRating', value: 'EI30', type: PropertyValueType.Label, dataType: 'IfcLabel' },
          { name: 'IsExternal', value: id % 2 === 0, type: PropertyValueType.Boolean, dataType: 'IfcBoolean' },
          ...(id % 5 === 0 ? [{ name: 'AcousticRating', value: 42, type: PropertyValueType.Real, dataType: 'IfcReal' }] : []),
        ],
      }],
    },
    quantities: {
      getForEntity: () => [{
        name: 'Qto_WallBaseQuantities',
        quantities: [{ name: 'NetVolume', value: 10, type: QuantityType.Volume }],
      }],
    },
  });
  return { dataStore, entities };
}

function installStore(
  dataStore: IfcDataStore,
  modelId = MODEL_ID,
  options: { selectedIds?: number[]; editEnabled?: boolean; quantityExtractor?: boolean } = {},
): MutablePropertyView {
  const view = new MutablePropertyView(dataStore.properties || null, modelId);
  if (options.quantityExtractor !== false && dataStore.quantities) {
    view.setQuantityExtractor((id) => dataStore.quantities!.getForEntity(id));
  }
  const maxExpressId = dataStore.entities.count > 0
    ? Math.max(...Array.from(dataStore.entities.expressId))
    : 0;
  const model = { ...fixtureModel(modelId), maxExpressId, ifcDataStore: dataStore };
  const sel = options.selectedIds ?? [];
  useViewerStore.setState({
    ...fixtureModels(model),
    ifcDataStore: dataStore,
    mutationViews: new Map([[modelId, view]]),
    storeEditors: new Map(),
    undoStacks: new Map(),
    redoStacks: new Map(),
    mutationBatchTags: new Map(),
    mutationMeshTranslations: new Map(),
    changeSets: new Map(),
    activeChangeSetId: null,
    dirtyModels: new Set(),
    mutationVersion: 0,
    editEnabled: options.editEnabled ?? true,
    collabRole: null,
    collabRoomId: null,
    selectedEntityIds: new Set(sel),
    selectedEntityId: sel[0] ?? null,
    selectedEntitiesSet: new Set(sel.map((id) => `${modelId}:${id}`)),
    selectedEntities: sel.map((id) => ({ modelId, expressId: id })),
  });
  return view;
}

/** Two models over the same walls, so a plan can target either. */
function installTwoModels(dataStore: IfcDataStore): void {
  const first = installStore(dataStore, MODEL_ID);
  const model = useViewerStore.getState().models.get(MODEL_ID)!;
  const second = installStore(dataStore, OTHER_ID);
  const other = useViewerStore.getState().models.get(OTHER_ID)!;
  useViewerStore.setState({ ...fixtureModels(model, other), mutationViews: new Map([[MODEL_ID, first], [OTHER_ID, second]]) });
}

/** The review of an assistant proposal that projects a declared U-value onto each wall. */
function previewWallProjections(walls: Array<{ expressId: number; name: string; globalId: string; modelId: string }>) {
  const revisionOf = (modelId: string) => `https://example.org/rev/${modelId}`;
  const revisions = new Map([MODEL_ID, OTHER_ID].map((id) => [revisionOf(id), id]));
  const product = { id: 'https://example.org/prod/1', type: 'Product', label: 'Wall', thermalTransmittance: 300 };
  const resources = walls.map((e) => ({ id: `https://example.org/inst/${e.expressId}`, type: 'Installation', label: e.name, GlobalId: e.globalId, productId: product.id, modelRevision: revisionOf(e.modelId) }));
  const profile = useSemanticSession.getState().profile;
  const rows = previewSemanticProjection({ version: 1, kind: 'semantic.projection', title: 'U-values',
    projections: resources.map((r) => ({ resource: r.id, field: 'thermalTransmittance', policy: 'overwrite' as const })) },
  { document: { source: 'https://example.org/src', resources: [...resources, product] } as unknown as SemanticDocument,
    profile: { ...profile, fields: { ...profile.fields, thermalTransmittance: { ...profile.fields.thermalTransmittance, unit: 'mW/(m2.K)' } } },
    revisions, retrievedAt: '2026-10-01T00:00:00Z' });
  return { rows, revisions };
}

function applyRows(rows: readonly ProjectionRow[], revisions: ReadonlyMap<string, string>): void {
  const plans = rows.map((row) => { if (row.status !== 'ready') throw new Error(row.reason); return row.plan; });
  for (const { error } of applySemanticProjections(plans, revisions)) assert.equal(error, undefined);
}

/** An IDS result in which every wall fails `Pset_WallCommon.<property>`. */
function failedOn(property: string, walls: Array<{ expressId: number; name: string }>): IDSSpecificationResult {
  const requirement: IDSRequirement = { id: `req-${property}`, optionality: 'required', facet: { type: 'property',
    propertySet: { type: 'simpleValue', value: 'Pset_WallCommon' }, baseName: { type: 'simpleValue', value: property } } };
  const label = `Pset_WallCommon.${property}`;
  return {
    specification: { id: `s-${property}`, name: 'Walls', ifcVersions: ['IFC4'], applicability: { facets: [] }, requirements: [requirement] },
    status: 'fail', applicableCount: walls.length, passedCount: 0, failedCount: walls.length, passRate: 0,
    entityResults: walls.map((e): IDSEntityResult => ({
      expressId: e.expressId, modelId: MODEL_ID, entityType: 'IfcWall', entityName: e.name, passed: false,
      requirementResults: [{ requirement: { ...requirement, label }, status: 'fail', facetType: 'property', checkedDescription: label }],
    })),
  };
}

/** Normalize dynamic ids/timestamps so batched and one-by-one states compare structurally. */
function snapshotState(modelId = MODEL_ID) {
  const s = useViewerStore.getState();
  const batchIndex = new Map<string, number>();
  const batchGroupOf = (mutationId: string): number | null => {
    const tag = s.mutationBatchTags.get(mutationId);
    if (tag === undefined) return null;
    let idx = batchIndex.get(tag);
    if (idx === undefined) batchIndex.set(tag, idx = batchIndex.size);
    return idx;
  };
  const normMutation = (m: Mutation) => ({
    type: m.type,
    modelId: m.modelId,
    entityId: m.entityId,
    psetName: m.psetName,
    propName: m.propName,
    attributeName: m.attributeName,
    oldValue: m.oldValue,
    newValue: m.newValue,
    valueType: m.valueType,
    dataType: m.dataType,
    unit: m.unit,
    batchGroup: batchGroupOf(m.id),
  });
  const undo = (s.undoStacks.get(modelId) ?? []).map(normMutation);
  const redo = (s.redoStacks.get(modelId) ?? []).map(normMutation);
  const changeSets = [...s.changeSets.values()].map((cs) => ({
    name: cs.name,
    active: cs.id === s.activeChangeSetId,
    mutations: cs.mutations.map(normMutation),
  }));
  const view = s.mutationViews.get(modelId);
  const effective = view ? view.getEffectiveChanges() : [];
  const ops = changeOperations(s.undoStacks, s.mutationBatchTags, inverseMutationTargets(useViewerStore)).map((op) => ({
    isTop: op.isTop,
    modelIds: op.modelIds,
    entities: op.entities,
    count: op.mutations.length,
    batched: op.id.startsWith('batch:'),
  }));
  return {
    dirty: s.dirtyModels.has(modelId),
    undo,
    redo,
    changeSets,
    effective,
    ops,
  };
}

/** Normalize non-deterministic STEP header timestamp and freshly-generated pset/rel GUIDs before hashing. */
function normalizedStepHash(bytes: Uint8Array): string {
  const text = new TextDecoder().decode(bytes)
    .replace(/(FILE_NAME\([^,]+,)'[^']*'/g, "$1'<TS>'")
    .replace(/(=\s*(?:IFCPROPERTYSET|IFCRELDEFINESBYPROPERTIES|IFCELEMENTQUANTITY)\()'[^']{22}'/g, "$1'<GUID>'");
  return createHash('sha256').update(text).digest('hex');
}

function countNotifications<T>(run: () => T): { result: T; notifications: number; mutationEvents: number } {
  let notifications = 0;
  let mutationEvents = 0;
  const backend = new LocalBackendCore(useViewerStore, {} as never);
  const offSub = useViewerStore.subscribe(() => { notifications++; });
  const offEvent = backend.subscribe('mutation:changed', () => { mutationEvents++; });
  try {
    return { result: run(), notifications, mutationEvents };
  } finally {
    offSub();
    offEvent();
  }
}

/** The store's `editTogether`, as an assertion that it is there. */
function editTogether(action: () => void): void {
  const run = useViewerStore.getState().editTogether;
  assert.equal(typeof run, 'function', 'the store can hold the history of one action');
  run(action);
}

/**
 * Runs `act` twice from the same start, as it is and with one store update per
 * edit, and compares history, change sets and exported file after it, after
 * undoing every step and after redoing every step.
 */
function assertSameAsOneByOne(start: () => IfcDataStore, act: () => void, modelIds = [MODEL_ID]): void {
  const run = (oneByOne: boolean) => {
    const dataStore = start();
    const held = useViewerStore.getState().editTogether;
    if (oneByOne) useViewerStore.setState({ editTogether: (action) => action() });
    let notifications: number;
    try {
      ({ notifications } = countNotifications(act));
    } finally {
      useViewerStore.setState({ editTogether: held });
    }
    const look = () => modelIds.map((id) => ({ ...snapshotState(id),
      file: normalizedStepHash(editedModelBytes(dataStore, useViewerStore.getState().mutationViews.get(id)!)) }));
    const replay = (direction: 'undo' | 'redo') => {
      for (const id of modelIds) {
        const { undoStacks, redoStacks } = useViewerStore.getState();
        for (let left = (direction === 'undo' ? undoStacks : redoStacks).get(id)?.length ?? 0; left > 0; left--) useViewerStore.getState()[direction](id);
      }
      return look();
    };
    const result = { applied: look(), undone: replay('undo'), redone: replay('redo') };
    cleanup();
    return { notifications, result };
  };
  const together = run(false);
  const oneByOne = run(true);
  assert.ok(together.result.applied[0].undo.length > 1, 'the action edits several elements');
  assert.ok(oneByOne.notifications > together.notifications, 'the reference updates the store more often');
  assert.deepEqual(together.result, oneByOne.result);
}

describe('bulk edit store notification regression (no wall clock)', () => {
  it('commitModelChanges updates the store once for 50 mixed changes', async () => {
    const { dataStore, entities } = await buildSyntheticStore(50);
    installStore(dataStore);
    const changes: ModelChange[] = entities.map((e, i) => {
      if (i % 4 === 0) return { op: 'property.set', target: { globalId: e.globalId, modelId: MODEL_ID }, pset: 'Pset_WallCommon', name: 'FireRating', expected: 'EI30', value: 'EI60' };
      if (i % 4 === 1) return { op: 'attribute.set', target: { globalId: e.globalId, modelId: MODEL_ID }, name: 'Name', expected: e.name, value: `Renamed ${e.expressId}` };
      if (i % 4 === 2) return { op: 'quantity.set', target: { globalId: e.globalId, modelId: MODEL_ID }, qset: 'Qto_WallBaseQuantities', name: 'NetVolume', expected: 10, value: 12.5 };
      return { op: 'property.delete', target: { globalId: e.globalId, modelId: MODEL_ID }, pset: 'Pset_WallCommon', name: 'FireRating', expected: 'EI30' };
    });
    const batch: ModelChangeBatch = { version: 1, kind: 'model.changes', title: 'Mixed 50', changes };
    const preview = previewModelChanges(useViewerStore.getState(), batch);
    const approved = new Set(preview.rows.map((r) => r.index));

    const { result, notifications, mutationEvents } = countNotifications(() =>
      commitModelChanges(useViewerStore, preview, approved, 'test'),
    );
    assert.ok(result.ok);
    assert.equal(notifications, 2, `expected one update for the edits and one for their undo step, for 50 changes, got ${notifications}`);
    assert.equal(mutationEvents, 1, `expected 1 mutation:changed event, got ${mutationEvents}`);
    assert.equal(useViewerStore.getState().undoStacks.get(MODEL_ID)?.length, 50);
  });

  it('IDSCorrectionDialog notifies once for 50 entities while keeping 50 individual undo steps', async () => {
    const { dataStore, entities } = await buildSyntheticStore(50);
    installStore(dataStore);
    const specResult = failedOn('FireRating', entities);
    render(<IDSCorrectionDialog open onOpenChange={() => {}} specResult={specResult} modelId={MODEL_ID} onRevalidate={async () => {}} />);
    await advance(0);
    const input = [...document.body.querySelectorAll('input')].find((i) => i.placeholder && i.type !== 'checkbox') as HTMLInputElement;
    typeInto(input, 'EI90');
    const btn = [...document.body.querySelectorAll('button')].find((b) => b.textContent?.includes('Apply to')) as HTMLButtonElement;

    const { notifications, mutationEvents } = countNotifications(() => { click(btn); });
    await advance(10);

    assert.equal(notifications, 1, `expected 1 store notification for 50 IDS corrections, got ${notifications}`);
    assert.equal(mutationEvents, 1);
    const snap = snapshotState();
    assert.equal(snap.undo.length, 50);
    assert.equal(snap.ops.length, 50, 'each IDS correction remains its own undo step');
    assert.ok(snap.undo.every((m) => m.batchGroup === null), 'IDS corrections stay untagged');
  });

  it('MultiSelectionInspector rename notifies once for 50 selected elements as one undo step', async () => {
    const { dataStore, entities } = await buildSyntheticStore(50);
    installStore(dataStore, MODEL_ID, { selectedIds: entities.map((e) => e.expressId) });
    render(<MultiSelectionInspector />);
    const input = document.body.querySelector<HTMLInputElement>('[data-multi-selection-inspector] input')!;
    act(() => { input.focus(); });
    typeInto(input, 'Batch Renamed');

    const { notifications, mutationEvents } = countNotifications(() => {
      act(() => { input.blur(); });
    });

    assert.equal(notifications, 2, `expected one update for the edits and one for their undo step, for 50 renames, got ${notifications}`);
    assert.equal(mutationEvents, 1);
    const snap = snapshotState();
    assert.equal(snap.undo.length, 50);
    assert.equal(snap.ops.length, 1, 'all 50 renames collapse into one undo step');
  });

  it('applyProjections notifies once for 10 elements (170 property writes) as one undo step', async () => {
    const { dataStore, entities } = await buildSyntheticStore(10);
    installStore(dataStore);
    const revisions = new Map([['https://example.org/rev/1', MODEL_ID]]);
    const product = { id: 'https://example.org/prod/1', type: 'Product', label: 'Wall', thermalTransmittance: 300 };
    const plans = entities.map((e) => previewProjection({
      mappingId: 'wall-thermal-transmittance',
      unit: 'mW/(m2.K)',
      resource: { id: `https://example.org/inst/${e.expressId}`, type: 'Installation', label: e.name, GlobalId: e.globalId, productId: product.id, modelRevision: 'https://example.org/rev/1' },
      product,
      revisions,
      source: 'https://example.org/src',
      profile: 'https://example.org/prof',
      profileVersion: '1',
      retrievedAt: '2026-10-01T00:00:00Z',
    }));

    const { notifications, mutationEvents } = countNotifications(() => applyProjections(plans, revisions));

    assert.equal(notifications, 2, `expected one update for the edits and one for their undo step, for 170 projection writes, got ${notifications}`);
    assert.equal(mutationEvents, 1);
    const snap = snapshotState();
    assert.equal(snap.undo.length, 170);
    assert.equal(snap.ops.length, 1);
  });

  it('reads the model once to preview and once to apply 10 projections', async () => {
    const { dataStore, entities } = await buildSyntheticStore(11);
    installStore(dataStore);
    // Only reading all elements reads the one that no projection targets.
    const bystander = entities[10].expressId;
    const readGlobalId = dataStore.entities.getGlobalId.bind(dataStore.entities);
    let reads = 0;
    dataStore.entities.getGlobalId = (id: number) => { if (id === bystander) reads++; return readGlobalId(id); };

    const { rows, revisions } = previewWallProjections(entities.slice(0, 10).map((e) => ({ ...e, modelId: MODEL_ID })));
    assert.equal(reads, 1, `preview read the model ${reads} times`);
    reads = 0;
    applyRows(rows, revisions);
    assert.equal(reads, 1, `apply read the model ${reads} times`);
  });
});

describe('same result as one store update per edit', () => {
  it('rename of a selection', async () => {
    const { dataStore, entities } = await buildSyntheticStore(5);
    assertSameAsOneByOne(() => {
      installStore(dataStore, MODEL_ID, { selectedIds: entities.map((e) => e.expressId) });
      render(<MultiSelectionInspector />);
      return dataStore;
    }, () => {
      const input = document.body.querySelector<HTMLInputElement>('[data-multi-selection-inspector] input')!;
      act(() => { input.focus(); });
      typeInto(input, 'Batch Renamed');
      act(() => { input.blur(); });
    });
  });

  it('IDS corrections', async () => {
    const { dataStore, entities } = await buildSyntheticStore(5);
    assertSameAsOneByOne(() => {
      installStore(dataStore);
      render(<IDSCorrectionDialog open onOpenChange={() => {}} specResult={failedOn('FireRating', entities)} modelId={MODEL_ID} onRevalidate={async () => {}} />);
      return dataStore;
    }, () => {
      typeInto([...document.body.querySelectorAll('input')].find((i) => i.placeholder && i.type !== 'checkbox') as HTMLInputElement, 'EI90');
      click([...document.body.querySelectorAll('button')].find((b) => b.textContent?.includes('Apply to'))!);
    });
  });

  it('projections that alternate between two models', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-01T00:00:00Z') });
    const { dataStore, entities } = await buildSyntheticStore(5);
    // Both models hold the same walls; plans target them as A, B, A, B, A.
    const targets = entities.map((e, i) => ({ ...e, modelId: i % 2 === 0 ? MODEL_ID : OTHER_ID }));
    assertSameAsOneByOne(() => {
      installTwoModels(dataStore);
      return dataStore;
    }, () => {
      const { rows, revisions } = previewWallProjections(targets);
      applyRows(rows, revisions);
      const filed = [...useViewerStore.getState().changeSets.values()].flatMap((set) => set.mutations.map((m) => m.modelId));
      const runs = filed.filter((id, i) => id !== filed[i - 1]);
      assert.deepEqual(runs, targets.map((target) => target.modelId), 'the change set lists the edits in the order they were made');
    }, [MODEL_ID, OTHER_ID]);
  });

  /** Runs `act` while every store update must find each visible edit in history, and a transaction must be able to run. */
  function assertCompleteAtEveryUpdate(act: () => void): number {
    let updates = 0;
    const off = useViewerStore.subscribe((state) => {
      updates++;
      for (const [id, view] of state.mutationViews) {
        if (view.getEffectiveChanges().length > 0) assert.ok(state.undoStacks.get(id)?.length && state.dirtyModels.has(id), `${id} shows an edit without history`);
      }
      // Throws while edits are held.
      editTogether(() => {});
    });
    try {
      act();
    } finally {
      off();
    }
    return updates;
  }

  it('actions on models without a view yet update the store only with a complete history', async () => {
    const { dataStore, entities } = await buildSyntheticStore(4);
    const withoutViews = () => useViewerStore.setState({ mutationViews: new Map() });

    installTwoModels(dataStore);
    withoutViews();
    const { rows, revisions } = previewWallProjections(entities.map((e, i) => ({ ...e, modelId: i % 2 === 0 ? MODEL_ID : OTHER_ID })));
    assert.equal(useViewerStore.getState().mutationViews.size, 0, 'the preview registers no view');
    assert.ok(assertCompleteAtEveryUpdate(() => applyRows(rows, revisions)) > 0);
    assert.equal(useViewerStore.getState().mutationViews.size, 2);

    installStore(dataStore);
    withoutViews();
    const changes = entities.map((e): ModelChange => ({ op: 'attribute.set', target: { globalId: e.globalId, modelId: MODEL_ID }, name: 'Name', expected: e.name, value: 'New' }));
    const preview = previewModelChanges(useViewerStore.getState(), { version: 1, kind: 'model.changes', title: 'First', changes });
    assert.ok(assertCompleteAtEveryUpdate(() => {
      assert.ok(commitModelChanges(useViewerStore, preview, new Set([0, 1, 2, 3]), 'test').ok);
    }) > 0);
  });

  it('projections refused by the permission check register no view and update nothing', async () => {
    const { dataStore, entities } = await buildSyntheticStore(2);
    installTwoModels(dataStore);
    useViewerStore.setState({ mutationViews: new Map() });
    const { rows, revisions } = previewWallProjections(entities.map((e, i) => ({ ...e, modelId: i % 2 === 0 ? MODEL_ID : OTHER_ID })));
    useViewerStore.setState({ serverPropertiesRuns: new Map([[MODEL_ID, { kind: 'running' }]]) as never });
    const plans = rows.map((row) => { if (row.status !== 'ready') throw new Error(row.reason); return row.plan; });
    const { notifications } = countNotifications(() => { assert.ok(applySemanticProjections(plans, revisions).every(({ error }) => error)); });
    assert.equal(useViewerStore.getState().mutationViews.size, 0);
    assert.equal(useViewerStore.getState().undoStacks.size, 0);
    assert.ok(notifications <= 1, `a refusal updated the store ${notifications} times`);
  });

  it('reviewed changes and projections refuse to run inside a held action, before they write', async () => {
    const { dataStore, entities } = await buildSyntheticStore(3);
    const view = installStore(dataStore);
    const changes = entities.map((e): ModelChange => ({ op: 'property.set', target: { globalId: e.globalId, modelId: MODEL_ID }, pset: 'Pset_WallCommon', name: 'FireRating', expected: 'EI30', value: 'EI60' }));
    const preview = previewModelChanges(useViewerStore.getState(), { version: 1, kind: 'model.changes', title: 'Nested', changes });
    const { rows, revisions } = previewWallProjections(entities.map((e) => ({ ...e, modelId: MODEL_ID })));
    const plans = rows.map((row) => { if (row.status !== 'ready') throw new Error(row.reason); return row.plan; });

    editTogether(() => {
      useViewerStore.getState().setProperty(MODEL_ID, entities[0].expressId, 'Pset_Own', 'Outer', 'x', PropertyValueType.Label);
      assert.throws(() => commitModelChanges(useViewerStore, preview, new Set([0, 1, 2]), 'test'), /cannot run inside editTogether/);
      assert.throws(() => applyProjections(plans, revisions), /cannot run inside editTogether/);
    });

    const { undo, ops } = snapshotState();
    assert.deepEqual(undo.map((m) => `${m.psetName}.${m.propName}`), ['Pset_Own.Outer'], 'only the outer edit is written');
    assert.equal(undo[0].batchGroup, null, 'and it belongs to no other step');
    assert.equal(ops.length, 1);
    assert.equal(view.getPropertyValue(entities[0].expressId, 'Pset_WallCommon', 'FireRating'), 'EI30');
    assert.ok(commitModelChanges(useViewerStore, previewModelChanges(useViewerStore.getState(), preview.batch), new Set([0, 1, 2]), 'test').ok, 'after the held action it runs');
  });

  it('an error in a subscriber or in the action leaves every written edit undoable', async () => {
    const { dataStore, entities } = await buildSyntheticStore(2);
    installTwoModels(dataStore);
    const edit = (modelId: string, name: string) => useViewerStore.getState().setProperty(modelId, entities[0].expressId, 'Pset_Own', name, 'x', PropertyValueType.Label);
    const off = useViewerStore.subscribe(() => { throw new Error('subscriber'); });
    try {
      assert.throws(() => editTogether(() => { edit(MODEL_ID, 'A'); edit(OTHER_ID, 'B'); }), /subscriber/);
    } finally {
      off();
    }
    assert.throws(() => editTogether(() => { edit(OTHER_ID, 'C'); throw new Error('action'); }), /action/);
    assert.deepEqual(snapshotState(MODEL_ID).undo.map((m) => m.propName), ['A']);
    assert.deepEqual(snapshotState(OTHER_ID).undo.map((m) => m.propName), ['B', 'C']);
    assert.ok(snapshotState(OTHER_ID).dirty);
  });
});

describe('edge cases: mixed changes, failures halfway, undo order', () => {
  it('randomised mix of ops, repeated elements, undo and redo matches one-by-one reference bit-for-bit', async () => {
    const { dataStore, entities } = await buildSyntheticStore(40);
    // Deterministic seeded PRNG covering every op kind + repeated entities + boolean/number/string/delete/unset attribute
    let seed = 0x5eed1234;
    const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 0x100000000; };
    const changes: ModelChange[] = [];
    const seen = new Set<string>();
    for (let step = 0; step < 80; step++) {
      const e = entities[Math.floor(rand() * entities.length)];
      const kind = step % 6;
      let change: ModelChange;
      if (kind === 0) change = { op: 'property.set', target: { globalId: e.globalId, modelId: MODEL_ID }, pset: 'Pset_WallCommon', name: 'FireRating', expected: 'EI30', value: `EI${30 + (step % 3) * 30}`, dataType: 'IfcLabel' };
      else if (kind === 1) change = { op: 'property.set', target: { globalId: e.globalId, modelId: MODEL_ID }, pset: 'Pset_WallCommon', name: 'IsExternal', expected: e.expressId % 2 === 0, value: e.expressId % 2 !== 0, dataType: 'IfcBoolean' };
      else if (kind === 2) change = { op: 'attribute.set', target: { globalId: e.globalId, modelId: MODEL_ID }, name: 'Name', expected: e.name, value: `Updated ${step}` };
      else if (kind === 3) change = { op: 'attribute.set', target: { globalId: e.globalId, modelId: MODEL_ID }, name: 'Description', expected: '', value: `Desc ${step}` };
      else if (kind === 4) change = { op: 'quantity.set', target: { globalId: e.globalId, modelId: MODEL_ID }, qset: 'Qto_WallBaseQuantities', name: 'NetVolume', expected: 10, value: 10 + step * 0.25 };
      else change = { op: 'property.delete', target: { globalId: e.globalId, modelId: MODEL_ID }, pset: 'Pset_WallCommon', name: 'FireRating', expected: 'EI30' };
      const key = `${e.expressId}:${change.op === 'attribute.set' ? change.name : change.op === 'quantity.set' ? `${change.qset}.${change.name}` : `${change.pset}.${change.name}`}`;
      if (seen.has(key)) continue;
      seen.add(key);
      changes.push(change);
    }

    // 1. Batched run via commitModelChanges
    const batchView = installStore(dataStore);
    // Seed a prior redo stack to verify redo clearing matches
    useViewerStore.getState().setProperty(MODEL_ID, 101, 'Pset_Pre', 'Old', 'X', PropertyValueType.Label);
    useViewerStore.getState().undo(MODEL_ID);
    const preview = previewModelChanges(useViewerStore.getState(), { version: 1, kind: 'model.changes', title: 'Mixed', changes });
    const approved = new Set(preview.rows.map((r) => r.index));
    const outcome = commitModelChanges(useViewerStore, preview, approved, 'test');
    assert.ok(outcome.ok);
    const batchAfter = snapshotState();
    const batchBytesHash = normalizedStepHash(editedModelBytes(dataStore, batchView));
    useViewerStore.getState().undo(MODEL_ID);
    const batchUndone = snapshotState();
    const batchUndoneHash = normalizedStepHash(editedModelBytes(dataStore, batchView));
    useViewerStore.getState().redo(MODEL_ID);
    const batchRedone = snapshotState();
    const batchRedoneHash = normalizedStepHash(editedModelBytes(dataStore, batchView));

    // 2. Independent one-by-one reference run using individual store setters
    const refView = installStore(dataStore);
    useViewerStore.getState().setProperty(MODEL_ID, 101, 'Pset_Pre', 'Old', 'X', PropertyValueType.Label);
    useViewerStore.getState().undo(MODEL_ID);
    const refPreview = previewModelChanges(useViewerStore.getState(), { version: 1, kind: 'model.changes', title: 'Mixed', changes });
    const ids: string[] = [];
    for (const row of refPreview.rows) {
      if (row.status !== 'ready') continue;
      const st = useViewerStore.getState();
      const c = row.change;
      let m: Mutation | null = null;
      if (c.op === 'property.set') {
        const vt = typeof c.value === 'boolean' ? PropertyValueType.Boolean : typeof c.value === 'number' ? (Number.isInteger(c.value) ? PropertyValueType.Integer : PropertyValueType.Real) : PropertyValueType.Label;
        m = st.setProperty(MODEL_ID, row.expressId!, c.pset, c.name, c.value, vt, c.dataType);
      } else if (c.op === 'property.delete') {
        m = st.deleteProperty(MODEL_ID, row.expressId!, c.pset, c.name);
      } else if (c.op === 'quantity.set') {
        m = st.setQuantity(MODEL_ID, row.expressId!, c.qset, c.name, c.value, QuantityType.Volume, undefined);
      } else if (c.op === 'attribute.set') {
        m = st.setAttribute(MODEL_ID, row.expressId!, c.name, c.value, c.name === 'Name' ? (dataStore.entities.getName(row.expressId!) ?? null) : null);
      }
      assert.ok(m);
      ids.push(m.id);
    }
    useViewerStore.getState().tagMutationBatch(ids, 'ref-batch');
    const refAfter = snapshotState();
    const refBytesHash = normalizedStepHash(editedModelBytes(dataStore, refView));
    useViewerStore.getState().undo(MODEL_ID);
    const refUndone = snapshotState();
    const refUndoneHash = normalizedStepHash(editedModelBytes(dataStore, refView));
    useViewerStore.getState().redo(MODEL_ID);
    const refRedone = snapshotState();
    const refRedoneHash = normalizedStepHash(editedModelBytes(dataStore, refView));

    assert.deepEqual(batchAfter, refAfter, 'post-commit state must match one-by-one reference');
    assert.equal(batchBytesHash, refBytesHash, 'exported STEP bytes must match one-by-one reference');
    assert.deepEqual(batchUndone, refUndone, 'post-undo state must match one-by-one reference');
    assert.equal(batchUndoneHash, refUndoneHash, 'post-undo STEP bytes must match');
    assert.deepEqual(batchRedone, refRedone, 'post-redo state must match one-by-one reference');
    assert.equal(batchRedoneHash, refRedoneHash, 'post-redo STEP bytes must match');
  });

  it('failure in the middle of commitModelChanges rolls back cleanly, and restores the redo stack', async () => {
    const { dataStore, entities } = await buildSyntheticStore(6);
    const view = installStore(dataStore);
    // Establish a prior undo + redo history entry
    useViewerStore.getState().setProperty(MODEL_ID, 101, 'Pset_Pre', 'Keep', 'A', PropertyValueType.Label);
    useViewerStore.getState().setProperty(MODEL_ID, 101, 'Pset_Pre', 'RedoMe', 'B', PropertyValueType.Label);
    useViewerStore.getState().undo(MODEL_ID);
    const beforeRedo = snapshotState().redo;

    const changes: ModelChange[] = [
      { op: 'property.set', target: { globalId: entities[0].globalId, modelId: MODEL_ID }, pset: 'Pset_WallCommon', name: 'FireRating', expected: 'EI30', value: 'EI60' },
      { op: 'property.set', target: { globalId: entities[1].globalId, modelId: MODEL_ID }, pset: 'Pset_WallCommon', name: 'FireRating', expected: 'EI30', value: 'EI60' },
      // Quantity exists at preview time, then we remove it before commit triggers write so row 2 throws mid-batch!
      { op: 'quantity.set', target: { globalId: entities[2].globalId, modelId: MODEL_ID }, qset: 'Qto_WallBaseQuantities', name: 'NetVolume', expected: 10, value: 99 },
      { op: 'property.set', target: { globalId: entities[3].globalId, modelId: MODEL_ID }, pset: 'Pset_WallCommon', name: 'FireRating', expected: 'EI30', value: 'EI60' },
    ];
    const preview = previewModelChanges(useViewerStore.getState(), { version: 1, kind: 'model.changes', title: 'Fail mid', changes });
    // Keep preview valid during commit's re-preview, then make row 2's quantity disappear on the 2nd getQuantitiesForEntity call
    let qCalls = 0;
    const origGetQ = view.getQuantitiesForEntity.bind(view);
    view.getQuantitiesForEntity = (id: number) => (++qCalls > 1 ? [] : origGetQ(id));

    const outcome = commitModelChanges(useViewerStore, preview, new Set([0, 1, 2, 3]), 'test');
    assert.equal(outcome.ok, false);
    assert.equal(outcome.reason, 'refused');
    assert.match(outcome.detail ?? '', /NetVolume no longer exists/);
    assert.equal(view.getPropertyValue(entities[0].expressId, 'Pset_WallCommon', 'FireRating'), 'EI30', 'earlier row rolled back');
    assert.equal(view.getPropertyValue(entities[1].expressId, 'Pset_WallCommon', 'FireRating'), 'EI30', 'earlier row rolled back');
    assert.equal(view.getPropertyValue(entities[3].expressId, 'Pset_WallCommon', 'FireRating'), 'EI30', 'later row never written');
    assert.deepEqual(snapshotState().redo, beforeRedo, 'prior redo stack preserved on rollback');
  });

  it('failure in the middle of IDSCorrectionDialog applies valid entities and reports invalid ones, matching one-by-one', async () => {
    const { dataStore, entities } = await buildSyntheticStore(6);
    // Entity #105 (id % 5 === 0) has AcousticRating as IfcReal; others lack it (defaults to String).
    // Passing "NOT_A_NUMBER" fails parse on #105 while succeeding on the other 5 entities!
    const specResult = failedOn('AcousticRating', entities);

    const view = installStore(dataStore);
    render(<IDSCorrectionDialog open onOpenChange={() => {}} specResult={specResult} modelId={MODEL_ID} onRevalidate={async () => {}} />);
    await advance(0);
    const input = [...document.body.querySelectorAll('input')].find((i) => i.placeholder && i.type !== 'checkbox') as HTMLInputElement;
    typeInto(input, 'NOT_A_NUMBER');
    const btn = [...document.body.querySelectorAll('button')].find((b) => b.textContent?.includes('Apply to')) as HTMLButtonElement;
    const { notifications } = countNotifications(() => { click(btn); });
    await advance(10);

    assert.equal(notifications, 1);
    assert.equal(view.getPropertyValue(101, 'Pset_WallCommon', 'AcousticRating'), 'NOT_A_NUMBER');
    assert.equal(view.getPropertyValue(105, 'Pset_WallCommon', 'AcousticRating'), 42, 'failing entity in the middle is untouched');
    assert.equal(view.getPropertyValue(106, 'Pset_WallCommon', 'AcousticRating'), 'NOT_A_NUMBER', 'entities after the failure still apply');
    const snap = snapshotState();
    assert.equal(snap.undo.length, 5, 'only the 5 succeeded entities enter history');
    assert.equal(snap.ops.length, 5, '5 individual undo steps');
    assert.match(document.body.textContent ?? '', /#105/, 'failure message names the failed entity');

    // Verify one-by-one undo restores entity #106 first, then #104, leaving #101..#103 intact
    useViewerStore.getState().undo(MODEL_ID);
    assert.equal(view.getPropertyValue(106, 'Pset_WallCommon', 'AcousticRating'), null);
    assert.equal(view.getPropertyValue(104, 'Pset_WallCommon', 'AcousticRating'), 'NOT_A_NUMBER');
    useViewerStore.getState().redo(MODEL_ID);
    assert.equal(view.getPropertyValue(106, 'Pset_WallCommon', 'AcousticRating'), 'NOT_A_NUMBER');
  });

  it('untagged multi-mutation commit preserves workspace placement-history undo order', async () => {
    const { dataStore, entities } = await buildSyntheticStore(4);
    const view = installStore(dataStore);
    // 1. First, a workspace model translation
    useViewerStore.getState().openReposition([MODEL_ID]);
    useViewerStore.getState().previewModelTranslation([1, 0, 0]);
    useViewerStore.getState().applyModelTranslation();
    // 2. Then, 4 untagged IDS corrections committed in ONE store update
    const specResult = failedOn('FireRating', entities);
    render(<IDSCorrectionDialog open onOpenChange={() => {}} specResult={specResult} modelId={MODEL_ID} onRevalidate={async () => {}} />);
    await advance(0);
    const input = [...document.body.querySelectorAll('input')].find((i) => i.placeholder && i.type !== 'checkbox') as HTMLInputElement;
    typeInto(input, 'EI120');
    click([...document.body.querySelectorAll('button')].find((b) => b.textContent?.includes('Apply to'))!);
    await advance(10);

    // Every single one of the 4 untagged edits must undo BEFORE the earlier placement move!
    for (let i = 3; i >= 0; i--) {
      replayWorkspaceHistory(useViewerStore.getState(), 'undo');
      assert.equal(view.getPropertyValue(entities[i].expressId, 'Pset_WallCommon', 'FireRating'), 'EI30');
      assert.equal(useViewerStore.getState().modelPlacement.undo.length, 1, `placement move stays until edit #${i} is undone`);
    }
    // 5th undo reverts the placement move
    replayWorkspaceHistory(useViewerStore.getState(), 'undo');
    assert.equal(useViewerStore.getState().modelPlacement.undo.length, 0);
  });

});
