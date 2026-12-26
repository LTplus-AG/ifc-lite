/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ServerEntityIndex, type DataModel } from '@ifc-lite/server-client';
import {
  EntityTableBuilder, PropertyTableBuilder, QuantityTableBuilder, QuantityType,
  RelationshipGraphBuilder, StringTable,
} from '@ifc-lite/data';
import { buildIfcxDataStore, buildTabularDataStore, parseIfcx, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { Ifc5Exporter, StepExporter } from '@ifc-lite/export';
import { createDataAccessor } from '@ifc-lite/ids/bridge';
import { checkPropertyFacet } from '@ifc-lite/ids';
import { effectiveStoreyOption } from '@/lib/search/filter-schema-effective';
import { ifcxElementNotes, quantityNotes } from '@/lib/export/changed-model-export';
import { stepRecordsUnavailableReason } from '@/lib/export/step-records-reason';
import { exportFailureMessage, exportModelStep } from '@/lib/export/model-step-export';
import { StepRecordsUnavailableError } from '@/lib/export/step-records';
import { registerLocale, resolve, setLocale } from '@/i18n/registry';
import { convertServerDataModel, type ServerParseResult } from './serverDataModel';

function makeServerResult(
  metadata: Partial<ServerParseResult['metadata']> = {},
): ServerParseResult {
  return {
    cache_key: 'server-export-test',
    metadata: {
      schema_version: 'IFC4',
      ...metadata,
    },
    stats: {
      total_time_ms: 1,
      parse_time_ms: 1,
      geometry_time_ms: 0,
      total_vertices: 0,
      total_triangles: 0,
    },
  };
}

function makeServerModel(lengthValue = 3000): DataModel {
  return {
    entities: ServerEntityIndex.fromRows([
      { entity_id: 1, type_name: 'IFCPROJECT', global_id: '0000000000000000000001', name: 'Server Project', has_geometry: false },
      { entity_id: 2, type_name: 'IFCBUILDINGSTOREY', global_id: '0000000000000000000002', name: 'Level 1', has_geometry: false },
      { entity_id: 10, type_name: 'IFCWALL', global_id: '0000000000000000000010', name: 'Wall MM', has_geometry: true },
      { entity_id: 20, type_name: 'IFCWALLTYPE', global_id: '0000000000000000000020', name: 'Wall Type MM', has_geometry: false },
    ]),
    propertySets: new Map([
      [30, {
        pset_id: 30,
        pset_name: 'Pset_WallCommon',
        properties: [
          { property_name: 'Width', property_value: String(lengthValue), property_type: 'real', data_type: 'IFCLENGTHMEASURE' },
          { property_name: 'GrossArea', property_value: '25', property_type: 'real', data_type: 'IFCAREAMEASURE' },
          { property_name: 'GrossVolume', property_value: '10', property_type: 'real', data_type: 'IFCVOLUMEMEASURE' },
        ],
      }],
    ]),
    quantitySets: new Map([
      [40, {
        qset_id: 40,
        qset_name: 'Qto_WallBaseQuantities',
        quantities: [
          { quantity_name: 'Height', quantity_value: lengthValue, quantity_type: 'length' },
          { quantity_name: 'Length', quantity_value: lengthValue * 2, quantity_type: 'length' },
          { quantity_name: 'NetSideArea', quantity_value: 25, quantity_type: 'area' },
          { quantity_name: 'GrossVolume', quantity_value: 10, quantity_type: 'volume' },
        ],
      }],
      [41, {
        qset_id: 41,
        qset_name: 'Qto_WallBaseQuantities',
        quantities: [
          { quantity_name: 'Width', quantity_value: 200, quantity_type: 'length' },
        ],
      }],
    ]),
    relationships: [
      { rel_type: 'IFCRELAGGREGATES', relating_id: 1, related_id: 2 },
      { rel_type: 'IFCRELCONTAINEDINSPATIALSTRUCTURE', relating_id: 2, related_id: 10 },
      { rel_type: 'IFCRELDEFINESBYTYPE', relating_id: 20, related_id: 10 },
      { rel_type: 'IFCRELDEFINESBYPROPERTIES', relating_id: 30, related_id: 10 },
      { rel_type: 'IFCRELDEFINESBYPROPERTIES', relating_id: 40, related_id: 10 },
      { rel_type: 'TYPEHASPROPERTYSETS', relating_id: 41, related_id: 20 },
    ],
    classifications: [],
    materials: [],
    documents: [],
    spatialHierarchy: {
      nodes: [
        { entity_id: 1, parent_id: 0, level: 0, path: 'Server Project', type_name: 'IFCPROJECT', name: 'Server Project', children_ids: [2], element_ids: [] },
        // Server spatial_elevation.rs already scales storey elevation to metres (3000 mm -> 3.0 m).
        { entity_id: 2, parent_id: 1, level: 1, path: 'Server Project/Level 1', type_name: 'IFCBUILDINGSTOREY', name: 'Level 1', elevation: 3.0, children_ids: [], element_ids: [10] },
      ],
      project_id: 1,
      element_to_storey: new Map([[10, 2]]),
      element_to_building: new Map(),
      element_to_site: new Map(),
      element_to_space: new Map(),
    },
  };
}

async function readIfcx(content: string): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(content).buffer as ArrayBuffer;
  return buildIfcxDataStore(await parseIfcx(bytes), bytes);
}

function wallQuantitiesByName(store: IfcDataStore, name = 'Wall MM'): Map<string, { value: number; unit?: string }> {
  const wallId = Array.from(store.entities.expressId).find((id) => store.entities.getName(id) === name);
  assert.ok(wallId !== undefined, `reopened IFCX must contain ${name}`);
  return new Map(
    store.quantities.getForEntity(wallId)
      .flatMap((qset) => qset.quantities)
      .map((q) => [q.name, { value: q.value, unit: q.unit }]),
  );
}

describe('convertServerDataModel export units and STEP refusal (#15311)', () => {
  it('carries positive finite length_unit_scale and marks refused or missing/invalid scales as lengthUnitUnknown', () => {
    const model = makeServerModel();

    const mmStore = convertServerDataModel(model, makeServerResult({ length_unit_scale: 0.001 }), { size: 1 }, []);
    assert.equal(mmStore.lengthUnitScale, 0.001);
    assert.equal(mmStore.lengthUnitUnknown, undefined);

    const refusedStore = convertServerDataModel(
      model,
      makeServerResult({ length_unit_scale: 0.001, length_unit_refused: 42 }),
      { size: 1 },
      [],
    );
    assert.equal(refusedStore.lengthUnitScale, undefined, 'length_unit_refused must suppress lengthUnitScale even if a scale is present');
    assert.equal(refusedStore.lengthUnitUnknown, true);

    for (const invalid of [undefined, 0, -0.001, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const store = convertServerDataModel(model, makeServerResult({ length_unit_scale: invalid }), { size: 1 }, []);
      assert.equal(store.lengthUnitScale, undefined, `invalid scale ${String(invalid)} must be ignored`);
      assert.equal(store.lengthUnitUnknown, true, `invalid scale ${String(invalid)} must mark lengthUnitUnknown`);
    }
  });

  it('mm server model exports 3000 mm as 3 m in IFC5, emits one own-unit note, and leaves out area 25 / volume 10 with a notice', async () => {
    const store = convertServerDataModel(
      makeServerModel(3000),
      makeServerResult({ length_unit_scale: 0.001 }),
      { size: 1 },
      [],
    );
    const { content, stats } = new Ifc5Exporter(store).export({ onlyKnownProperties: false, onlyTreeEntities: false });
    const qByName = wallQuantitiesByName(await readIfcx(content));

    assert.deepEqual(qByName.get('Height'), { value: 3, unit: 'm' });
    assert.deepEqual(qByName.get('Length'), { value: 6, unit: 'm' });
    assert.equal(qByName.has('NetSideArea'), false, 'file area 25 on mm server model must not be guessed as 0.000025 m²');
    assert.equal(qByName.has('GrossVolume'), false, 'file volume 10 on mm server model must not be guessed as 1e-8 m³');
    assert.deepEqual(stats.quantitiesLeftOut, [
      { entityId: 10, setName: 'Qto_WallBaseQuantities', quantityName: 'NetSideArea', reason: 'unknown-unit' },
      { entityId: 10, setName: 'Qto_WallBaseQuantities', quantityName: 'GrossVolume', reason: 'unknown-unit' },
    ]);
    assert.match(stats.serverLengthUnitNote ?? '', /single values.*unit of its own.*directly/i);

    setLocale('en');
    const elementNotes = ifcxElementNotes(stats, false);
    const ownUnitNotes = elementNotes.filter((note) => /single values/i.test(note));
    assert.equal(ownUnitNotes.length, 1, 'own-unit length note must appear once even when multiple lengths were converted');
    const qNote = quantityNotes(stats.quantitiesLeftOut).join(' ');
    assert.match(qNote, /NetSideArea/);
    assert.match(qNote, /GrossVolume/);
  });

  it('two projects in mm and m treat length unit as unknown in IFC5 and IDS so nothing converts wrongly', async () => {
    const multiProjectModel: DataModel = {
      entities: ServerEntityIndex.fromRows([
        { entity_id: 1, type_name: 'IFCPROJECT', global_id: '0000000000000000000001', name: 'Project MM', has_geometry: false },
        { entity_id: 2, type_name: 'IFCPROJECT', global_id: '0000000000000000000002', name: 'Project M', has_geometry: false },
        { entity_id: 10, type_name: 'IFCWALL', global_id: '0000000000000000000010', name: 'Wall MM', has_geometry: true },
        { entity_id: 11, type_name: 'IFCWALL', global_id: '0000000000000000000011', name: 'Wall M', has_geometry: true },
      ]),
      propertySets: new Map([
        [30, { pset_id: 30, pset_name: 'Pset_WallCommon', properties: [{ property_name: 'Width', property_value: '3000', property_type: 'real', data_type: 'IFCLENGTHMEASURE' }] }],
        [31, { pset_id: 31, pset_name: 'Pset_WallCommon', properties: [{ property_name: 'Width', property_value: '3', property_type: 'real', data_type: 'IFCLENGTHMEASURE' }] }],
      ]),
      quantitySets: new Map([
        [40, { qset_id: 40, qset_name: 'Qto_WallBaseQuantities', quantities: [{ quantity_name: 'Height', quantity_value: 3000, quantity_type: 'length' }, { quantity_name: 'NetSideArea', quantity_value: 25, quantity_type: 'area' }] }],
        [41, { qset_id: 41, qset_name: 'Qto_WallBaseQuantities', quantities: [{ quantity_name: 'Height', quantity_value: 3, quantity_type: 'length' }] }],
      ]),
      relationships: [
        { rel_type: 'IFCRELDEFINESBYPROPERTIES', relating_id: 30, related_id: 10 },
        { rel_type: 'IFCRELDEFINESBYPROPERTIES', relating_id: 31, related_id: 11 },
        { rel_type: 'IFCRELDEFINESBYPROPERTIES', relating_id: 40, related_id: 10 },
        { rel_type: 'IFCRELDEFINESBYPROPERTIES', relating_id: 41, related_id: 11 },
      ],
      classifications: [],
      materials: [],
      documents: [],
      spatialHierarchy: {
        nodes: [{ entity_id: 1, parent_id: 0, level: 0, path: 'Project MM', type_name: 'IFCPROJECT', name: 'Project MM', children_ids: [], element_ids: [10, 11] }],
        project_id: 1,
        element_to_storey: new Map(),
        element_to_building: new Map(),
        element_to_site: new Map(),
        element_to_space: new Map(),
      },
    };

    const store = convertServerDataModel(multiProjectModel, makeServerResult({ length_unit_scale: 0.001 }), { size: 1 }, []);
    assert.equal(store.lengthUnitScale, undefined);
    assert.equal(store.lengthUnitUnknown, true);

    const { content, stats } = new Ifc5Exporter(store).export({ onlyKnownProperties: false, onlyTreeEntities: false });
    const reopened = await readIfcx(content);
    assert.equal(wallQuantitiesByName(reopened, 'Wall MM').size, 0);
    assert.equal(wallQuantitiesByName(reopened, 'Wall M').size, 0, 'metre wall in second project must not be written as 0.003 m');
    assert.equal(stats.serverLengthUnitNote, undefined);
    assert.deepEqual(stats.quantitiesLeftOut.map(({ entityId, quantityName, reason }) => [entityId, quantityName, reason]), [
      [10, 'Height', 'unknown-unit'],
      [10, 'NetSideArea', 'unknown-unit'],
      [11, 'Height', 'unknown-unit'],
    ]);
    setLocale('en');
    const note = quantityNotes(stats.quantitiesLeftOut).join(' ');
    assert.match(note, /Height/);
    assert.match(note, /NetSideArea/);

    const accessor = createDataAccessor(store);
    const widthFacet = (expected: string) => ({
      type: 'property' as const,
      propertySet: { type: 'simpleValue' as const, value: 'Pset_WallCommon' },
      baseName: { type: 'simpleValue' as const, value: 'Width' },
      value: { type: 'simpleValue' as const, value: expected },
      dataType: { type: 'simpleValue' as const, value: 'IFCLENGTHMEASURE' },
    });
    assert.equal(checkPropertyFacet(widthFacet('3'), 11, accessor).passed, true);
    const wrongMulti = checkPropertyFacet(widthFacet('0.003'), 11, accessor);
    assert.equal(wrongMulti.passed, false);
    assert.equal(wrongMulti.failure?.type, 'PROPERTY_VALUE_MISMATCH');
  });

  it('metre server model still writes area 25 and volume 10 without the own-unit note; refused/missing scale leaves out lengths too; IFCX and .3dm stay unchanged', async () => {
    // Metres server model: area 25 and volume 10 still written as 25 m² / 10 m³, no own-unit note.
    const metreStore = convertServerDataModel(
      makeServerModel(3),
      makeServerResult({ length_unit_scale: 1 }),
      { size: 1 },
      [],
    );
    const metreOut = new Ifc5Exporter(metreStore).export({ onlyKnownProperties: false, onlyTreeEntities: false });
    assert.deepEqual(metreOut.stats.quantitiesLeftOut, []);
    assert.equal(metreOut.stats.serverLengthUnitNote, undefined);
    setLocale('en');
    assert.deepEqual(ifcxElementNotes(metreOut.stats, false).filter((n) => /single values/i.test(n)), []);
    const metreQ = wallQuantitiesByName(await readIfcx(metreOut.content));
    assert.deepEqual(metreQ.get('Height'), { value: 3, unit: 'm' });
    assert.deepEqual(metreQ.get('NetSideArea'), { value: 25, unit: 'm²' });
    assert.deepEqual(metreQ.get('GrossVolume'), { value: 10, unit: 'm³' });

    // Refused length unit and missing scale: lengths, areas and volumes are all left out and named.
    for (const meta of [
      { length_unit_scale: 0.001, length_unit_refused: 42 },
      {},
    ]) {
      const store = convertServerDataModel(makeServerModel(3000), makeServerResult(meta), { size: 1 }, []);
      const out = new Ifc5Exporter(store).export({ onlyKnownProperties: false, onlyTreeEntities: false });
      const q = wallQuantitiesByName(await readIfcx(out.content));
      assert.equal(q.size, 0, 'unknown/refused length unit must not emit file quantities as metres');
      assert.equal(out.stats.serverLengthUnitNote, undefined);
      // Includes entity #20's type-owned Qto_WallBaseQuantities.Width (length with unknown unit).
      assert.deepEqual(out.stats.quantitiesLeftOut.map(({ entityId, quantityName, reason }) => [entityId, quantityName, reason]), [
        [10, 'Height', 'unknown-unit'],
        [10, 'Length', 'unknown-unit'],
        [10, 'NetSideArea', 'unknown-unit'],
        [10, 'GrossVolume', 'unknown-unit'],
        [20, 'Width', 'unknown-unit'],
      ]);
      setLocale('en');
      const note = quantityNotes(out.stats.quantitiesLeftOut).join(' ');
      assert.match(note, /Height/);
      assert.match(note, /NetSideArea/);
      assert.match(note, /GrossVolume/);
      assert.match(note, /Width/);
    }

    // .3dm-shaped tabular SI store: unchanged.
    const strings = new StringTable();
    const entities = new EntityTableBuilder(1, strings);
    entities.add(10, 'IFCWALL', '0000000000000000000010', 'Wall MM', '', '');
    const qBuilder = new QuantityTableBuilder(strings);
    qBuilder.add({ entityId: 10, qsetName: 'Qto_WallBaseQuantities', quantityName: 'Height', quantityType: QuantityType.Length, value: 3 });
    qBuilder.add({ entityId: 10, qsetName: 'Qto_WallBaseQuantities', quantityName: 'NetSideArea', quantityType: QuantityType.Area, value: 25 });
    qBuilder.add({ entityId: 10, qsetName: 'Qto_WallBaseQuantities', quantityName: 'GrossVolume', quantityType: QuantityType.Volume, value: 10 });
    const rhinoBuf = new TextEncoder().encode('3D Geometry File Format').buffer as ArrayBuffer;
    const rhinoStore = buildTabularDataStore({
      strings,
      entities: entities.build(),
      properties: new PropertyTableBuilder(strings).build(),
      quantities: qBuilder.build(),
      relationships: new RelationshipGraphBuilder().build(),
    }, {
      schemaVersion: 'IFC4',
      source: rhinoBuf,
      fileSize: rhinoBuf.byteLength,
      parseTime: 0,
      lengthUnitScale: 1,
      lengthUnitSource: 'declared',
    });
    const rhinoOut = new Ifc5Exporter(rhinoStore).export({ onlyKnownProperties: false, onlyTreeEntities: false });
    assert.deepEqual(rhinoOut.stats.quantitiesLeftOut, []);
    assert.deepEqual(wallQuantitiesByName(await readIfcx(rhinoOut.content)).get('NetSideArea'), { value: 25, unit: 'm²' });

    // IFCX store: unchanged.
    const ifcxStore = await readIfcx(JSON.stringify({
      header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: 't' },
      imports: [],
      schemas: {},
      data: [{
        path: 'w',
        attributes: {
          'bsi::ifc::class': { code: 'IfcWall', uri: '' },
          'bsi::ifc::prop::Name': 'Wall MM',
          'bsi::ifc::v5a::Qto_WallBaseQuantities::Height': { type: 'IfcQuantityLength', value: 3, unit: 'm' },
          'bsi::ifc::v5a::Qto_WallBaseQuantities::NetSideArea': { type: 'IfcQuantityArea', value: 25, unit: 'm²' },
          'bsi::ifc::v5a::Qto_WallBaseQuantities::GrossVolume': { type: 'IfcQuantityVolume', value: 10, unit: 'm³' },
        },
      }],
    }));
    const ifcxOut = new Ifc5Exporter(ifcxStore).export({ onlyKnownProperties: false, onlyTreeEntities: false });
    assert.deepEqual(ifcxOut.stats.quantitiesLeftOut, []);
    assert.deepEqual(wallQuantitiesByName(await readIfcx(ifcxOut.content)).get('NetSideArea'), { value: 25, unit: 'm²' });
  });

  it('does not double-convert lengths or square/cube areas and volumes in IDS, and keeps server storey elevations intact', () => {
    const store = convertServerDataModel(
      makeServerModel(3000),
      makeServerResult({ length_unit_scale: 0.001 }),
      { size: 1 },
      [],
    );

    // IDS converts raw server length 3000 mm once to 3 m SI, while keeping area 25 and volume 10 unconverted
    // (never squaring/cubing length_unit_scale into 0.000025 or 1e-8).
    const accessor = createDataAccessor(store);
    const facet = (pset: string, name: string, dataType: string, expected: string) => ({
      type: 'property' as const,
      propertySet: { type: 'simpleValue' as const, value: pset },
      baseName: { type: 'simpleValue' as const, value: name },
      value: { type: 'simpleValue' as const, value: expected },
      dataType: { type: 'simpleValue' as const, value: dataType },
    });
    const expectMismatch = (res: ReturnType<typeof checkPropertyFacet>) => {
      assert.equal(res.passed, false);
      assert.equal(res.failure?.type, 'PROPERTY_VALUE_MISMATCH');
    };
    assert.equal(checkPropertyFacet(facet('Pset_WallCommon', 'Width', 'IFCLENGTHMEASURE', '3'), 10, accessor).passed, true);
    expectMismatch(checkPropertyFacet(facet('Pset_WallCommon', 'Width', 'IFCLENGTHMEASURE', '3000'), 10, accessor));
    expectMismatch(checkPropertyFacet(facet('Pset_WallCommon', 'Width', 'IFCLENGTHMEASURE', '0.003'), 10, accessor));
    assert.equal(checkPropertyFacet(facet('Pset_WallCommon', 'GrossArea', 'IFCAREAMEASURE', '25'), 10, accessor).passed, true);
    expectMismatch(checkPropertyFacet(facet('Pset_WallCommon', 'GrossArea', 'IFCAREAMEASURE', '0.000025'), 10, accessor));
    assert.equal(checkPropertyFacet(facet('Qto_WallBaseQuantities', 'NetSideArea', 'IFCAREAMEASURE', '25'), 10, accessor).passed, true);
    expectMismatch(checkPropertyFacet(facet('Qto_WallBaseQuantities', 'NetSideArea', 'IFCAREAMEASURE', '0.000025'), 10, accessor));
    assert.equal(checkPropertyFacet(facet('Qto_WallBaseQuantities', 'GrossVolume', 'IFCVOLUMEMEASURE', '10'), 10, accessor).passed, true);
    expectMismatch(checkPropertyFacet(facet('Qto_WallBaseQuantities', 'GrossVolume', 'IFCVOLUMEMEASURE', '0.00000001'), 10, accessor));

    // Unchanged server storey elevation is already in metres (3.0 m) and must not be multiplied again.
    assert.deepEqual(effectiveStoreyOption(store, null, 2), ['Level 1', 3]);

    // An edited storey elevation enters in model units (mm) and scales once to metres.
    const view = new MutablePropertyView(store.properties, 'server-m');
    view.setAttribute(2, 'Elevation', '6000', '3');
    assert.deepEqual(effectiveStoreyOption(store, view, 2), ['Level 1', 6]);
  });

  it('marks server-opened stores tabular so viewer and package STEP exports refuse occurrence and type-quantity edits clearly', async () => {
    const store = convertServerDataModel(
      makeServerModel(3000),
      makeServerResult({ length_unit_scale: 0.001 }),
      { size: 1 },
      [],
    );
    assert.equal(store.sourceKind, 'tabular');
    assert.equal(stepRecordsUnavailableReason(store), 'noRecords');

    // Fault 1: occurrence quantity edit refused in viewer + package instead of empty STEP.
    const occView = new MutablePropertyView(store.properties, 'server-occ');
    occView.setQuantity(10, 'Qto_WallBaseQuantities', 'Height', 3500, QuantityType.Length);
    await assert.rejects(
      () => exportModelStep({
        modelId: 'server-occ',
        dataStore: store,
        mutationView: occView,
        options: { schema: 'IFC4', applyMutations: true },
        scheduleState: null,
      }),
      (err: unknown) => err instanceof StepRecordsUnavailableError && err.reason === 'noRecords',
    );
    assert.throws(
      () => new StepExporter(store, occView).export({ schema: 'IFC4', applyMutations: true }),
      /no IFC STEP source records/i,
    );

    // Fault 3: type-owned quantity edit refused cleanly instead of throwing type-quantity reference error.
    const typeView = new MutablePropertyView(store.properties, 'server-type');
    typeView.setQuantity(20, 'Qto_WallBaseQuantities', 'Width', 250, QuantityType.Length);
    await assert.rejects(
      () => exportModelStep({
        modelId: 'server-type',
        dataStore: store,
        mutationView: typeView,
        options: { schema: 'IFC4', applyMutations: true },
        scheduleState: null,
      }),
      (err: unknown) => err instanceof StepRecordsUnavailableError && err.reason === 'noRecords',
    );
    assert.throws(
      () => new StepExporter(store, typeView).export({ schema: 'IFC4', applyMutations: true }),
      (err: unknown) => err instanceof Error && /no IFC STEP source records/i.test(err.message) && !/Current type quantity/i.test(err.message),
    );
  });

  it('formats the STEP refusal and the server length-unit note in all five viewer languages', async () => {
    const err = new StepRecordsUnavailableError('noRecords');
    const mmStore = convertServerDataModel(
      makeServerModel(3000),
      makeServerResult({ length_unit_scale: 0.001 }),
      { size: 1 },
      [],
    );
    const { stats } = new Ifc5Exporter(mmStore).export({ onlyKnownProperties: false, onlyTreeEntities: false });
    const locales = [
      { code: 'en' as const, load: null, step: /"Bridge\.ifc".*IFC STEP.*IFC5 \(IFCX\)/, unit: /single values.*unit of its own.*directly/i },
      { code: 'de' as const, load: () => import('@/i18n/locales/de'), step: /„Bridge\.ifc“.*IFC-STEP.*IFC5 \(IFCX\)/, unit: /einzelner Werte.*eigener Einheit.*Öffnen/ },
      { code: 'fr' as const, load: () => import('@/i18n/locales/fr'), step: /« Bridge\.ifc ».*IFC STEP.*IFC5 \(IFCX\)/, unit: /valeurs individuelles.*propre unité.*directement/ },
      { code: 'it' as const, load: () => import('@/i18n/locales/it'), step: /“Bridge\.ifc”.*IFC STEP.*IFC5 \(IFCX\)/, unit: /singoli valori.*propria unità.*direttamente/ },
      { code: 'ru' as const, load: () => import('@/i18n/locales/ru'), step: /«Bridge\.ifc».*IFC STEP.*IFC5 \(IFCX\)/, unit: /отдельных значений.*собственной единицей.*открытие/ },
    ];
    try {
      for (const { code, load, step, unit } of locales) {
        if (load) {
          const mod = await load();
          registerLocale(code, mod.default);
        }
        setLocale(code);
        const message = exportFailureMessage(err, resolve, 'Bridge.ifc');
        assert.match(message, step, `locale ${code} must produce a translated STEP refusal mentioning the model and IFC5`);
        const unitNotes = ifcxElementNotes(stats, false).filter((note) => unit.test(note));
        assert.equal(unitNotes.length, 1, `locale ${code} must emit the translated server length-unit note once`);
      }
    } finally {
      setLocale('en');
    }
  });
});
