/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Remaining case of #14667: server-parsed stores carry no STEP source bytes, so
 * `configureMutationView` connects `dataStore.quantities.getForEntity` as the
 * view's quantity base. Covers the #14667 undo bug, every downstream caller
 * that branches on `hasQuantityBase()` / `getQuantitiesForEntity()`, and the
 * non-regression guardrails for local STEP, local IFCX, and streamed models.
 */

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { QuantityType } from '@ifc-lite/data';
import { Ifc5Exporter, StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, type Mutation } from '@ifc-lite/mutations';
import { buildIfcxDataStore, declareProjectUnits, IfcParser, parseIfcx, type IfcDataStore } from '@ifc-lite/parser';
import { IfcQuery } from '@ifc-lite/query';
import { quantitySetsFor as ruleQuantitySetsFor } from '@ifc-lite/rules';
import { ServerEntityIndex, type DataModel } from '@ifc-lite/server-client';
import type { ElementFieldBinding } from '@ifc-lite/charts';
import { useViewerStore } from '@/store/index.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { effectiveQuantitySets } from '@/components/viewer/properties/effectiveSets.js';
import { effectiveElementData } from '@/components/viewer/properties/effectiveElementData.js';
import { quantitySetsFor as measureQuantitySetsFor } from '@/components/viewer/tools/measure-modes/quantity-source.js';
import { overlayQuantities } from '@/sdk/adapters/query-adapter-overlay.js';
import { currentValue } from '@/lib/actions/model-change-values.js';
import { contextFor, quantitySetsWithStatusFor } from '@/hooks/zoneFacts.js';
import { effectiveOccurrenceQuantitySets } from '@/lib/lists/effective-provider-entities.js';
import { createListDataProvider } from '@/lib/lists/adapter.js';
import { createElementFieldReader } from '@/lib/charts/element-field-reader.js';
import { resolveElementTagLabel } from '@/lib/drawing/element-tags.js';
import { EntityBlockIndex } from '@/lib/unbounded/entity-block-index.js';
import { UnboundedDataStore } from '@/lib/unbounded/unbounded-data-store.js';
import { convertServerDataModel, type ServerParseResult } from './serverDataModel.js';
import { configureMutationView } from './configureMutationView.js';

const { Length, Area } = QuantityType;
const PROJECT = 1;
const STOREY = 10;
const WALL = 101;
const WALL_TYPE = 200;
const SPACE = 301;

const PARSE_RESULT: ServerParseResult = {
  cache_key: 'server-qto-test',
  metadata: { schema_version: 'IFC4' },
  stats: { total_time_ms: 1, parse_time_ms: 1, geometry_time_ms: 0, total_vertices: 0, total_triangles: 0 },
};

const initialStoreState = useViewerStore.getState();
afterEach(() => useViewerStore.setState(initialStoreState));

function buildServerStore(): IfcDataStore {
  const dataModel: DataModel = {
    entities: ServerEntityIndex.fromRows([
      { entity_id: PROJECT, type_name: 'IFCPROJECT', global_id: '0SrvProj00000000000001', name: 'Server Project', has_geometry: false },
      { entity_id: STOREY, type_name: 'IFCBUILDINGSTOREY', global_id: '0SrvSt0000000000000010', name: 'L1', has_geometry: false },
      { entity_id: WALL, type_name: 'IFCWALL', global_id: '0SrvWall00000000000101', name: 'W1', has_geometry: true },
      { entity_id: WALL_TYPE, type_name: 'IFCWALLTYPE', global_id: '0SrvType00000000000200', name: 'WT1', has_geometry: false },
      { entity_id: SPACE, type_name: 'IFCSPACE', global_id: '0SrvSpc000000000000301', name: 'Room 101', has_geometry: true },
    ]),
    propertySets: new Map(),
    quantitySets: new Map([
      [501, {
        qset_id: 501,
        qset_name: 'Qto_WallBaseQuantities',
        quantities: [
          { quantity_name: 'Width', quantity_value: 0.3, quantity_type: 'length' },
          { quantity_name: 'Height', quantity_value: 3.0, quantity_type: 'length' },
        ],
      }],
      [502, {
        qset_id: 502,
        qset_name: 'Qto_Extra',
        quantities: [
          { quantity_name: 'GrossVolume', quantity_value: 10.0, quantity_type: 'volume' },
        ],
      }],
      [503, {
        qset_id: 503,
        qset_name: 'Qto_TypeBase',
        quantities: [
          { quantity_name: 'NetSideArea', quantity_value: 12.0, quantity_type: 'area' },
          { quantity_name: 'Length', quantity_value: 4.0, quantity_type: 'length' },
        ],
      }],
      [504, {
        qset_id: 504,
        qset_name: 'Qto_SpaceBaseQuantities',
        quantities: [
          { quantity_name: 'NetFloorArea', quantity_value: 25.0, quantity_type: 'area' },
        ],
      }],
    ]),
    relationships: [
      { rel_type: 'IFCRELAGGREGATES', relating_id: PROJECT, related_id: STOREY, rel_id: 901 },
      { rel_type: 'IFCRELCONTAINEDINSPATIALSTRUCTURE', relating_id: STOREY, related_id: WALL, rel_id: 902 },
      { rel_type: 'IFCRELAGGREGATES', relating_id: STOREY, related_id: SPACE, rel_id: 903 },
      { rel_type: 'IFCRELDEFINESBYTYPE', relating_id: WALL_TYPE, related_id: WALL, rel_id: 904 },
      { rel_type: 'IFCRELDEFINESBYPROPERTIES', relating_id: 501, related_id: WALL, rel_id: 905 },
      { rel_type: 'IFCRELDEFINESBYPROPERTIES', relating_id: 502, related_id: WALL, rel_id: 906 },
      { rel_type: 'TYPEHASPROPERTYSETS', relating_id: 503, related_id: WALL_TYPE, rel_id: 907 },
      { rel_type: 'IFCRELDEFINESBYPROPERTIES', relating_id: 504, related_id: SPACE, rel_id: 908 },
    ],
    classifications: [],
    materials: [],
    documents: [],
    spatialHierarchy: {
      nodes: [
        { entity_id: PROJECT, parent_id: 0, level: 0, path: 'P', type_name: 'IFCPROJECT', name: 'Server Project', children_ids: [STOREY], element_ids: [] },
        { entity_id: STOREY, parent_id: PROJECT, level: 1, path: 'P/L1', type_name: 'IFCBUILDINGSTOREY', name: 'L1', children_ids: [SPACE], element_ids: [WALL] },
        { entity_id: SPACE, parent_id: STOREY, level: 2, path: 'P/L1/Room 101', type_name: 'IFCSPACE', name: 'Room 101', children_ids: [], element_ids: [] },
      ],
      project_id: PROJECT,
      element_to_storey: new Map([[WALL, STOREY], [SPACE, STOREY]]),
      element_to_building: new Map(),
      element_to_site: new Map(),
      element_to_space: new Map(),
    },
  };
  return convertServerDataModel(dataModel, PARSE_RESULT, { size: 1024 }, []);
}

/** Rules quantity rows are `CollectedQuantity` (no `unit`); overlay rows may carry `unit`. */
function quantityUnitLabel(quantity: { explicitUnit?: string }): string | null {
  if ('unit' in quantity && typeof quantity.unit === 'string') return quantity.unit;
  return quantity.explicitUnit ?? null;
}

function mountServerSession(modelId = 'srv') {
  const store = buildServerStore();
  const view = new MutablePropertyView(store.properties ?? null, modelId);
  configureMutationView(view, store);
  useViewerStore.setState({
    ...fixtureModels({ ...fixtureModel(modelId), ifcDataStore: store }),
    activeModelId: modelId,
    mutationViews: new Map([[modelId, view]]),
    undoStacks: new Map(),
    redoStacks: new Map(),
    mutationBatchTags: new Map(),
    dirtyModels: new Set(),
    editEnabled: true,
    collabRoomId: null,
  });
  const record = (fn: () => Mutation | null) => {
    const m = fn();
    assert.ok(m);
    useViewerStore.getState().recordMutationBatch(modelId, [m]);
    return m;
  };
  return { store, view, record };
}

describe('configureMutationView quantity base on server-parsed models (#14667)', () => {
  it('server-parsed model: replacing a session quantity set, re-adding a dropped member, and undoing does not bring back the old value (#14667)', () => {
    const { view, record } = mountServerSession('srv-undo');
    assert.equal(view.hasQuantityBase(), true);

    const newSetRows = () => {
      const set = view.getQuantitiesForEntity(WALL).find((s) => s.name === 'New');
      return set ? set.quantities.map((q) => [q.name, q.value, q.unit ?? null]) : [];
    };

    // Exact #14667 steps: session set `New` with `A=1`, replace by `New` with `C=3`, add `A=2`, undo.
    record(() => view.createQuantitySet(WALL, 'New', [{ name: 'A', value: 1, quantityType: Length }]));
    assert.deepEqual(newSetRows(), [['A', 1, null]]);

    record(() => view.createQuantitySet(WALL, 'New', [{ name: 'C', value: 3, quantityType: Length }]));
    assert.deepEqual(newSetRows(), [['C', 3, null]]);

    record(() => view.setQuantity(WALL, 'New', 'A', 2, Length));
    assert.deepEqual(newSetRows(), [['C', 3, null], ['A', 2, null]]);

    const { undo, redo } = useViewerStore.getState();
    undo('srv-undo');
    assert.deepEqual(newSetRows(), [['C', 3, null]], 'undoing re-added A must remove A, never restore old A=1');

    // Undoing the replacement itself brings the old set `New: [A=1]` back; redoing twice restores `[C=3, A=2]`.
    undo('srv-undo');
    assert.deepEqual(newSetRows(), [['A', 1, null]]);
    redo('srv-undo');
    redo('srv-undo');
    assert.deepEqual(newSetRows(), [['C', 3, null], ['A', 2, null]]);

    // Replacing a session set that shadowed a DELETED server base set also never resurrects old or base values.
    record(() => view.deleteQuantitySet(WALL, 'Qto_WallBaseQuantities'));
    record(() => view.createQuantitySet(WALL, 'Qto_WallBaseQuantities', [{ name: 'Width', value: 9, quantityType: Length }]));
    record(() => view.createQuantitySet(WALL, 'Qto_WallBaseQuantities', [{ name: 'Depth', value: 2, quantityType: Length }]));
    record(() => view.setQuantity(WALL, 'Qto_WallBaseQuantities', 'Width', 5, Length));
    undo('srv-undo');
    const wallQto = view.getQuantitiesForEntity(WALL).find((s) => s.name === 'Qto_WallBaseQuantities');
    assert.deepEqual(wallQto?.quantities.map((q) => [q.name, q.value]), [['Depth', 2]]);
  });

  it('server-parsed model: panel, SDK query adapter, change-values, zone facts and effective changes preserve sibling quantities and units without doubling or loss', () => {
    const { store, view, record } = mountServerSession('srv-panel');
    const query = new IfcQuery(store);

    // Edit Width (no unit named), edit Height with explicit unit 'mm' and undo Height.
    record(() => view.setQuantity(WALL, 'Qto_WallBaseQuantities', 'Width', 0.5, Length));
    record(() => view.setQuantity(WALL, 'Qto_WallBaseQuantities', 'Height', 3000, Length, 'mm'));
    useViewerStore.getState().undo('srv-panel');

    const summarize = (sets: ReadonlyArray<{ name: string; quantities: ReadonlyArray<{ name: string; value: number; unit?: string }> }>) =>
      sets.map((s) => [s.name, s.quantities.map((q) => [q.name, q.value, q.unit ?? null])]);
    const expected = [
      ['Qto_WallBaseQuantities', [['Width', 0.5, null], ['Height', 3, null]]],
      ['Qto_Extra', [['GrossVolume', 10, null]]],
    ];

    // 1. Properties panel (`effectiveQuantitySets`).
    const panelSets = effectiveQuantitySets(view, WALL, (id) => query.entity(id).quantities());
    assert.deepEqual(summarize(panelSets), expected);

    // 2. Multi-selection summary & assistant evidence (`effectiveElementData`).
    assert.deepEqual(summarize(effectiveElementData(WALL, query, view).qsets), expected);

    // 3. Measure selection quantity summary (`measureQuantitySetsFor`).
    assert.deepEqual(summarize(measureQuantitySetsFor(store, WALL, new Map(), view)), expected);

    // 4. Viewer SDK / scripts (`overlayQuantities` -> `bim.quantities`).
    const sdkSets = overlayQuantities(view, { modelId: 'srv-panel', expressId: WALL });
    assert.ok(sdkSets);
    assert.deepEqual(
      sdkSets.map((s) => [s.name, s.quantities.map((q) => [q.name, q.value])]),
      [['Qto_WallBaseQuantities', [['Width', 0.5], ['Height', 3]]], ['Qto_Extra', [['GrossVolume', 10]]]],
    );

    // 5. Reviewed change-values (`currentValue` for `quantity.set`).
    const reader = { dataStore: store, view };
    assert.equal(currentValue(reader, WALL, { op: 'quantity.set', target: { globalId: '0SrvWall00000000000101' }, qset: 'Qto_WallBaseQuantities', name: 'Width', expected: 0.3, value: 0.5 }), 0.5);
    assert.equal(currentValue(reader, WALL, { op: 'quantity.set', target: { globalId: '0SrvWall00000000000101' }, qset: 'Qto_WallBaseQuantities', name: 'Height', expected: 3, value: 4 }), 3);
    assert.equal(currentValue(reader, WALL, { op: 'quantity.set', target: { globalId: '0SrvWall00000000000101' }, qset: 'Qto_Extra', name: 'GrossVolume', expected: 10, value: 11 }), 10);

    // 6. Zone facts (`quantitySetsWithStatusFor`).
    const zoneCtx = contextFor('srv-panel', new Map());
    assert.ok(zoneCtx);
    const zoneRead = quantitySetsWithStatusFor(zoneCtx, WALL);
    assert.equal(zoneRead.ownUnavailable, false);
    assert.deepEqual(summarize(zoneRead.quantitySets), expected);

    // 7. Changes drawer / effective changes (`getEffectiveChanges`): real base diff + no-op collapse.
    const changes = view.getEffectiveChanges(WALL);
    assert.deepEqual(changes, [{
      entityId: WALL,
      kind: 'quantity',
      setName: 'Qto_WallBaseQuantities',
      name: 'Width',
      previousValue: '0.3',
      newValue: '0.5',
      deleted: undefined,
    }]);
    view.setQuantity(WALL, 'Qto_WallBaseQuantities', 'Width', 0.3, Length);
    assert.deepEqual(view.getEffectiveChanges(WALL), [], 'restoring base value collapses no-op quantity change');
  });

  it('server-parsed model: lists, charts, filter rules and 2D room tags reflect base, edited and deleted quantities without doubling, loss or unit drift', () => {
    const { store, view } = mountServerSession('srv-views');
    declareProjectUnits(store.entityIndex, new Map([
      ['LENGTHUNIT', { symbol: 'm', siScale: 1 }],
      ['AREAUNIT', { symbol: 'm²', siScale: 1 }],
    ]));

    // Edit Width, delete single member Height from base Qto_WallBaseQuantities, edit space NetFloorArea.
    view.setQuantity(WALL, 'Qto_WallBaseQuantities', 'Width', 0.5, Length);
    view.deleteQuantity(WALL, 'Qto_WallBaseQuantities', 'Height');
    view.setQuantity(SPACE, 'Qto_SpaceBaseQuantities', 'NetFloorArea', 30, Area);

    // 1. Lists (`effectiveOccurrenceQuantitySets` and `createListDataProvider`).
    const listSets = effectiveOccurrenceQuantitySets(store, WALL, view);
    assert.deepEqual(
      listSets.map((s) => [s.name, s.quantities.map((q) => [q.name, q.value, q.unit ?? null])]),
      [['Qto_WallBaseQuantities', [['Width', 0.5, null]]], ['Qto_Extra', [['GrossVolume', 10, null]]]],
    );
    const listProvider = createListDataProvider(store, 'srv-views', undefined, view);
    assert.deepEqual(
      listProvider.getTypeQuantitySets?.(WALL)?.map((s) => [s.name, s.quantities.map((q) => [q.name, q.value])]),
      [['Qto_TypeBase', [['NetSideArea', 12], ['Length', 4]]]],
    );

    // 2. Rules / Filter / Search / Lens (`ruleQuantitySetsFor`): single-member deletion is NOT resurrected.
    const ruleSets = ruleQuantitySetsFor(store, WALL, view);
    assert.deepEqual(
      ruleSets.map((s) => [s.name, s.quantities.map((q) => [q.name, q.value, quantityUnitLabel(q)])]),
      [['Qto_WallBaseQuantities', [['Width', 0.5, null]]], ['Qto_Extra', [['GrossVolume', 10, null]]]],
    );

    // 3. Charts (`createElementFieldReader`): edited Width, deleted Height stays missing, inherited type area preserved.
    const reader = createElementFieldReader(store, view);
    const widthBinding: ElementFieldBinding = { kind: 'quantity', qsetName: 'Qto_WallBaseQuantities', quantityName: 'Width', valueKind: 'number', dataType: 'IFCLENGTHMEASURE' };
    const heightBinding: ElementFieldBinding = { kind: 'quantity', qsetName: 'Qto_WallBaseQuantities', quantityName: 'Height', valueKind: 'number', dataType: 'IFCLENGTHMEASURE' };
    const typeAreaBinding: ElementFieldBinding = { kind: 'quantity', qsetName: 'Qto_TypeBase', quantityName: 'NetSideArea', valueKind: 'number', dataType: 'IFCAREAMEASURE' };
    const widthRead = reader.readResolved(WALL, widthBinding);
    assert.equal(widthRead.status, 'value');
    assert.equal(widthRead.value, 0.5);
    assert.equal(widthRead.unitSiScale, undefined);
    assert.equal(reader.readResolved(WALL, heightBinding).status, 'missing');
    const typeAreaRead = reader.readResolved(WALL, typeAreaBinding);
    assert.equal(typeAreaRead.status, 'value');
    assert.equal(typeAreaRead.value, 12);

    // 4. 2D Drawing room tags (`resolveElementTagLabel`): reads edited space area cleanly.
    const label = resolveElementTagLabel({
      id: 'tag-1',
      modelId: 'srv-views',
      entityId: SPACE,
      anchor: { x: 0, y: 0 },
      offset: { x: 0, y: 0 },
      template: 'auto',
    });
    assert.equal(label, 'IfcSpace · ≈ 30 m²');
  });

  it('server-parsed model: view keeps type siblings after STEP export, IFC5 export reflects edits and deletions, and unreadable recorded units refuse', () => {
    const { store, view } = mountServerSession('srv-export');

    // Edit one occurrence quantity, delete a sibling, and edit one type quantity.
    view.setQuantity(WALL, 'Qto_WallBaseQuantities', 'Width', 0.5, Length);
    view.deleteQuantity(WALL, 'Qto_WallBaseQuantities', 'Height');
    view.setQuantity(WALL_TYPE, 'Qto_TypeBase', 'NetSideArea', 15, Area);

    // 1. STEP export of a server model currently refuses when a TYPE quantity was
    // edited (older fault on main: current type records have no readable
    // HasPropertySets). The view must still show the edited quantity and its sibling.
    assert.throws(
      () => new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }),
      /Current type quantity references are unreadable or exceed the limit/,
    );
    assert.deepEqual(
      view.getQuantitiesForEntity(WALL_TYPE).map((s) => [s.name, s.quantities.map((q) => [q.name, q.value])]),
      [['Qto_TypeBase', [['NetSideArea', 15], ['Length', 4]]]],
    );

    // 2. Ifc5Exporter writes edited occurrence and type quantities once each with siblings kept,
    // and keeps the deleted occurrence quantity out of the exported file.
    const ifc5 = new Ifc5Exporter(store, null, view).export({ onlyTreeEntities: false, onlyKnownProperties: false });
    assert.equal(ifc5.stats.quantitiesLeftOut.filter((q) => q.reason === 'unreadable' || q.reason === 'name-taken').length, 0);
    const parsed = JSON.parse(ifc5.content) as { data: Array<{ attributes?: Record<string, unknown> }> };
    const nodeOfClass = (code: string) => parsed.data.find(
      (n) => (n.attributes?.['bsi::ifc::class'] as { code?: string } | undefined)?.code === code,
    );
    const wallNode = nodeOfClass('IfcWall');
    assert.ok(wallNode, 'exported IFC5 document should include the wall node');
    assert.equal(wallNode.attributes?.['bsi::ifc::prop::Width'], 0.5);
    assert.equal(wallNode.attributes?.['bsi::ifc::prop::Height'], undefined, 'deleted quantity must stay out of IFC5 export');
    assert.equal(wallNode.attributes?.['bsi::ifc::v5a::Qto_WallBaseQuantities::Height'], undefined);
    assert.deepEqual(wallNode.attributes?.['bsi::ifc::v5a::Qto_Extra::GrossVolume'], { type: 'IfcQuantityVolume', value: 10, unit: 'm³' });

    const typeNode = nodeOfClass('IfcWallType');
    assert.ok(typeNode, 'exported IFC5 document should include the type node');
    assert.equal(typeNode.attributes?.['bsi::ifc::prop::NetSideArea'], 15);
    assert.equal(typeNode.attributes?.['bsi::ifc::prop::Length'], 4);
    assert.deepEqual(typeNode.attributes?.['bsi::ifc::v5a::Qto_TypeBase::NetSideArea'], { type: 'IfcQuantityArea', value: 15, unit: 'm²' });
    assert.deepEqual(typeNode.attributes?.['bsi::ifc::v5a::Qto_TypeBase::Length'], { type: 'IfcQuantityLength', value: 4, unit: 'm' });

    // 3. Recorded file-unit safety: a server store carries no explicit file-unit metadata, so replaying
    // a recorded unreadable file unit (`symbol: null`) must throw immediately rather than defer or reinterpret.
    assert.throws(
      () => view.setQuantityInFileUnit(WALL, 'Qto_WallBaseQuantities', 'Width', 0.5, Length, { symbol: null }),
      /Cannot restore the unit/,
    );
  });

  it('server-parsed model: STEP export of an occurrence-only quantity edit leaves the view quantities intact', () => {
    const { store, view } = mountServerSession('srv-export-occurrence');
    view.setQuantity(WALL, 'Qto_WallBaseQuantities', 'Width', 0.5, Length);
    new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
    assert.deepEqual(
      view.getQuantitiesForEntity(WALL).map((s) => [s.name, s.quantities.map((q) => [q.name, q.value])]),
      [['Qto_WallBaseQuantities', [['Width', 0.5], ['Height', 3]]], ['Qto_Extra', [['GrossVolume', 10]]]],
    );
  });

  it('server-parsed model: importing a whole journal with an unreadable recorded unit fails atomically and leaves the view unchanged', () => {
    const { view } = mountServerSession('srv-journal');
    view.setQuantity(WALL, 'Qto_WallBaseQuantities', 'Width', 0.5, Length);
    const beforeQuantities = view.getQuantitiesForEntity(WALL);
    const beforeMutationCount = view.getMutationCount();

    const journal = JSON.stringify({
      modelId: 'srv-journal',
      mutations: [
        {
          id: 'mut-valid-1',
          type: 'UPDATE_QUANTITY',
          timestamp: 1,
          modelId: 'srv-journal',
          entityId: WALL,
          psetName: 'Qto_Extra',
          propName: 'GrossVolume',
          oldValue: 10,
          newValue: 99,
          quantityType: QuantityType.Volume,
        },
        {
          id: 'mut-unreadable-unit',
          type: 'UPDATE_QUANTITY',
          timestamp: 2,
          modelId: 'srv-journal',
          entityId: WALL,
          psetName: 'Qto_WallBaseQuantities',
          propName: 'Width',
          oldValue: 0.3,
          newValue: 0.8,
          quantityType: Length,
          unitFromFile: true,
        },
        {
          id: 'mut-valid-2',
          type: 'UPDATE_ATTRIBUTE',
          timestamp: 3,
          modelId: 'srv-journal',
          entityId: WALL,
          attributeName: 'Name',
          oldValue: 'W1',
          newValue: 'Renamed Wall',
        },
      ],
    });

    assert.throws(() => view.importMutations(journal), /Cannot restore the unit/);
    assert.deepEqual(view.getQuantitiesForEntity(WALL), beforeQuantities, 'failed journal import must not apply earlier quantity edits');
    assert.equal(view.getAttributeMutationsForEntity(WALL).length, 0, 'failed journal import must not apply later edits');
    assert.equal(view.getMutationCount(), beforeMutationCount);
  });

  it('local STEP, local IFCX and streamed (UnboundedDataStore) models keep their exact existing quantity-reader behaviour', async () => {
    // 1. Local STEP file: source-backed branch preserves explicit STEP units (`mm`, `explicitUnitSiScale: 0.001`).
    const step = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('local.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0LocProj00000000000001',$,'P',$,$,$,$,$,#5);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#5=IFCUNITASSIGNMENT((#2));
#10=IFCWALL('0LocWall00000000000010',$,'W',$,$,$,$,$,$);
#11=IFCQUANTITYLENGTH('Width',$,#3,300.,$);
#12=IFCELEMENTQUANTITY('0LocQto000000000000012',$,'Qto_WallBaseQuantities',$,$,(#11));
#13=IFCRELDEFINESBYPROPERTIES('0LocRel000000000000013',$,$,$,(#10),#12);
ENDSEC;
END-ISO-10303-21;
`;
    const stepStore = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer as ArrayBuffer, { disableWorkerScan: true });
    const stepView = new MutablePropertyView(stepStore.properties ?? null, 'local-step');
    configureMutationView(stepView, stepStore);
    assert.equal(stepView.hasQuantityBase(), true);
    const stepQty = stepView.getQuantitiesForEntity(10)[0]?.quantities[0];
    assert.equal(stepQty?.value, 300);
    assert.equal(stepQty?.explicitUnit, 'mm');
    assert.equal(stepQty?.explicitUnitSiScale, 0.001);

    // 2. Local IFCX file: non-empty source buffer still takes the source-backed branch.
    const ifcxBuf = new TextEncoder().encode(JSON.stringify({
      header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: 't' },
      imports: [],
      schemas: {},
      data: [{ path: 'w', attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: '' } } }],
    })).buffer as ArrayBuffer;
    const ifcxStore = buildIfcxDataStore(await parseIfcx(ifcxBuf), ifcxBuf);
    const ifcxView = new MutablePropertyView(ifcxStore.properties ?? null, 'local-ifcx');
    configureMutationView(ifcxView, ifcxStore);
    assert.equal(ifcxView.hasQuantityBase(), true);

    // 3. Streamed model (`UnboundedDataStore`): keeps `hasQuantityBase() === false` so an uncached LRU
    // miss (`quantities.getForEntity(id) === []`) never masks caller-supplied hydrated sets.
    const streamedStore = new UnboundedDataStore(new Blob(['x']), new EntityBlockIndex(64), {
      lookupGuid: async () => [],
      lookupEntityRels: async () => ({ psetIds: [], typeIds: [] }),
    });
    const streamedView = new MutablePropertyView(streamedStore.properties ?? null, 'streamed');
    configureMutationView(streamedView, streamedStore);
    assert.equal(streamedView.hasQuantityBase(), false);
    const hydratedSets = effectiveQuantitySets(streamedView, 42, () => [{
      name: 'Qto_WallBaseQuantities',
      quantities: [{ name: 'Width', type: Length, value: 0.25 }],
    }]);
    assert.deepEqual(hydratedSets.map((s) => [s.name, s.quantities.map((q) => [q.name, q.value])]), [['Qto_WallBaseQuantities', [['Width', 0.25]]]]);
  });
});
