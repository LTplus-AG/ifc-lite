/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15115:
 * 1. IFCX export from a STEP model preserves Description, ObjectType, Tag, and LongName
 *    (from source, after session edits/creates, and cleared via null in changesOnly).
 * 2. IFCX export includes property sets owned by a type via IfcTypeObject.HasPropertySets
 *    (with session edits/deletions, deduplication with IfcRelDefinesByProperties, SI unit
 *    conversion through the type's elements' project, and changesOnly removals).
 */

import { describe, expect, it } from 'vitest';
import { PropertyValueType, stepString } from '@ifc-lite/data';
import { composeIfcx, parseFederatedIfcx, type IfcxFile } from '@ifc-lite/ifcx';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import {
  buildIfcxDataStore, extractPropertiesOnDemand, extractQuantitiesOnDemand, IfcParser, parseIfcx, type IfcDataStore,
} from '@ifc-lite/parser';
import { Ifc5Exporter } from './ifc5-exporter.js';
import { validateIfcxFile } from './__fixtures__/ifc5-official-schemas.js';

const guid = (n: number): string => `0${String(n).padStart(21, '0')}`;
const bytesOf = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer as ArrayBuffer;
const readIfcx = async (text: string): Promise<IfcDataStore> => buildIfcxDataStore(await parseIfcx(bytesOf(text)), bytesOf(text));

/** Public federated open: parse the stack, then build the store from layer 0. */
const readFederatedIfcx = async (layers: Array<{ name: string; text: string }>): Promise<IfcDataStore> => {
  const files = layers.map((layer) => ({ name: layer.name, buffer: bytesOf(layer.text) }));
  return buildIfcxDataStore(await parseFederatedIfcx(files), files[0].buffer);
};

const overlayIfcx = (path: string, attributes: Record<string, unknown>): string => JSON.stringify({
  header: { id: '', ifcxVersion: 'ifcx_alpha', dataVersion: '', author: '', timestamp: '' },
  imports: [],
  schemas: {},
  data: [{ path, attributes }],
});

interface ParsedIfcxNode {
  path: string;
  attributes?: Record<string, unknown>;
}

const nodeByPath = (content: string, path: string): ParsedIfcxNode | undefined =>
  (JSON.parse(content) as { data: ParsedIfcxNode[] }).data.find((node) => node.path === path);

const ROOT_ATTRS_STEP = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('root-attrs.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project','Project description','Project type','Project long name',$,$,$);
#10=IFCBUILDINGSTOREY('${guid(10)}',$,'Level 1','First floor','Storey type',$,$,'Ground Floor',.ELEMENT.,0.);
#11=IFCRELAGGREGATES('${guid(11)}',$,$,$,#1,(#10));
#20=IFCWALL('${guid(20)}',$,'Wall 1','An external wall','WallTypeA',$,$,'W-01',.STANDARD.);
#21=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(21)}',$,$,$,(#20),#10);
ENDSEC;
END-ISO-10303-21;`;

const TYPE_PSETS_STEP = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('type-psets.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#10=IFCBUILDINGSTOREY('${guid(10)}',$,'Level 1',$,$,$,$,$,.ELEMENT.,0.);
#11=IFCRELAGGREGATES('${guid(11)}',$,$,$,#1,(#10));
#20=IFCWALL('${guid(20)}',$,'Wall 1',$,$,$,$,$,$);
#21=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(21)}',$,$,$,(#20),#10);
#50=IFCWALLTYPE('${guid(50)}',$,'Basic Wall 200','Type description',$,(#51,#53),$,'WT-200',$,.STANDARD.);
#51=IFCELEMENTQUANTITY('${guid(51)}',$,'Qto_WallBaseQuantities',$,$,(#52));
#52=IFCQUANTITYLENGTH('Width',$,$,0.2,$);
#53=IFCPROPERTYSET('${guid(53)}',$,'Pset_WallCommon',$,(#54));
#54=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('EI60'),$);
#55=IFCRELDEFINESBYTYPE('${guid(55)}',$,$,$,(#20),#50);
ENDSEC;
END-ISO-10303-21;`;

function makeView(store: IfcDataStore, mode: 'bare' | '2arg' | '3arg'): MutablePropertyView {
  const view = new MutablePropertyView(mode === 'bare' ? null : (store.properties ?? null), 'm');
  if (mode === '2arg') {
    view.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
  } else if (mode === '3arg') {
    view.setOnDemandExtractor((id, current = view, occurrence = id) => extractPropertiesOnDemand(store, id, current, occurrence));
    view.setQuantityExtractor((id, current) => (store.onDemandQuantityMap ? extractQuantitiesOnDemand(store, id, current) : store.quantities.getForEntity(id)));
  }
  return view;
}

describe('#15115: IFCX export preserves Description, ObjectType, Tag, and LongName from STEP', () => {
  it.each([
    ['default (onlyKnownProperties: true)', { includeGeometry: false }],
    ['onlyKnownProperties: false', { includeGeometry: false, onlyKnownProperties: false }],
    ['includeProperties: false', { includeGeometry: false, includeProperties: false }],
  ])('exports all four root attributes from STEP and passes schema validation (%s)', async (_label, options) => {
    const store = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const { content } = new Ifc5Exporter(store).export(options);
    const file = JSON.parse(content) as IfcxFile;

    expect(validateIfcxFile(file)).toEqual([]);

    const project = nodeByPath(content, guid(1))?.attributes ?? {};
    expect(project['bsi::ifc::prop::Description']).toBe('Project description');
    expect(project['bsi::ifc::prop::ObjectType']).toBe('Project type');
    expect(project['bsi::ifc::prop::LongName']).toBe('Project long name');
    expect(project['bsi::ifc::prop::Tag']).toBeUndefined();

    const storey = nodeByPath(content, guid(10))?.attributes ?? {};
    expect(storey['bsi::ifc::prop::Description']).toBe('First floor');
    expect(storey['bsi::ifc::prop::ObjectType']).toBe('Storey type');
    expect(storey['bsi::ifc::prop::LongName']).toBe('Ground Floor');
    expect(storey['bsi::ifc::prop::Tag']).toBeUndefined();

    const wall = nodeByPath(content, guid(20))?.attributes ?? {};
    expect(wall['bsi::ifc::prop::Description']).toBe('An external wall');
    expect(wall['bsi::ifc::prop::ObjectType']).toBe('WallTypeA');
    expect(wall['bsi::ifc::prop::Tag']).toBe('W-01');
    expect(wall['bsi::ifc::prop::LongName']).toBeUndefined();

    // Round-trip through IFCX parser preserves Description/ObjectType in entity table and Tag/LongName on nodes
    const roundTrip = await readIfcx(content);
    const wallId = Array.from(roundTrip.entities.expressId).find((id) => roundTrip.entities.getGlobalId(id) === guid(20))!;
    const storeyId = Array.from(roundTrip.entities.expressId).find((id) => roundTrip.entities.getGlobalId(id) === guid(10))!;
    expect(roundTrip.entities.getDescription(wallId)).toBe('An external wall');
    expect(roundTrip.entities.getObjectType(wallId)).toBe('WallTypeA');
    expect(roundTrip.entities.getDescription(storeyId)).toBe('First floor');
    expect(roundTrip.entities.getObjectType(storeyId)).toBe('Storey type');
  });

  it('does not leak LongName into Tag on IFC4X3 spatial classes (IfcFacility)', async () => {
    const step4x3 = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('fac.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Infra',$,$,$,$,$,$);
#10=IFCFACILITY('${guid(10)}',$,'F1','Main facility','Highway',$,$,'North Corridor',.ELEMENT.,.USERDEFINED.);
#11=IFCRELAGGREGATES('${guid(11)}',$,$,$,#1,(#10));
ENDSEC;
END-ISO-10303-21;`;
    const store = await new IfcParser().parseColumnar(bytesOf(step4x3), { disableWorkerScan: true });
    const { content } = new Ifc5Exporter(store).export({ includeGeometry: false });
    const facility = nodeByPath(content, guid(10))?.attributes ?? {};
    expect(facility['bsi::ifc::prop::Description']).toBe('Main facility');
    expect(facility['bsi::ifc::prop::ObjectType']).toBe('Highway');
    expect(facility['bsi::ifc::prop::LongName']).toBe('North Corridor');
    expect(facility['bsi::ifc::prop::Tag']).toBeUndefined();
    expect(validateIfcxFile(JSON.parse(content))).toEqual([]);
  });

  it('writes edited values (named and positional) and created entity root attributes, and respects applyMutations: false', async () => {
    const store = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const view = makeView(store, '3arg');
    const editor = new StoreEditor(store, view);

    view.setAttribute(20, 'Description', 'Updated wall desc');
    view.setAttribute(20, 'ObjectType', 'WallTypeB');
    view.setPositionalAttribute(20, 7, 'W-02');
    view.setAttribute(10, 'LongName', 'First Floor Edited');
    const created = editor.addEntity('IfcWall', [guid(30), null, 'New Wall', 'Created desc', 'CreatedType', null, null, 'W-NEW', '.STANDARD.']);
    editor.addEntity('IfcRelContainedInSpatialStructure', [guid(31), null, null, null, [`#${created.expressId}`], '#10']);

    const { content } = new Ifc5Exporter(store, null, view).export({ includeGeometry: false });
    expect(validateIfcxFile(JSON.parse(content))).toEqual([]);

    const wall = nodeByPath(content, guid(20))?.attributes ?? {};
    expect(wall['bsi::ifc::prop::Description']).toBe('Updated wall desc');
    expect(wall['bsi::ifc::prop::ObjectType']).toBe('WallTypeB');
    expect(wall['bsi::ifc::prop::Tag']).toBe('W-02');

    const storey = nodeByPath(content, guid(10))?.attributes ?? {};
    expect(storey['bsi::ifc::prop::LongName']).toBe('First Floor Edited');

    const added = nodeByPath(content, guid(30))?.attributes ?? {};
    expect(added['bsi::ifc::prop::Description']).toBe('Created desc');
    expect(added['bsi::ifc::prop::ObjectType']).toBe('CreatedType');
    expect(added['bsi::ifc::prop::Tag']).toBe('W-NEW');

    const unedited = new Ifc5Exporter(store, null, view).export({ includeGeometry: false, applyMutations: false }).content;
    const origWall = nodeByPath(unedited, guid(20))?.attributes ?? {};
    expect(origWall['bsi::ifc::prop::Description']).toBe('An external wall');
    expect(origWall['bsi::ifc::prop::ObjectType']).toBe('WallTypeA');
    expect(origWall['bsi::ifc::prop::Tag']).toBe('W-01');
  });

  it.each(['STEP', 'IFCX'] as const)('%s: a created entity keeps Tag stepString("$") and apostrophes, and a raw "$" stays unset', async (sourceKind) => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const baseIfcx = new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const store = sourceKind === 'STEP' ? stepStore : await readIfcx(baseIfcx);
    const view = makeView(store, '3arg');
    const editor = new StoreEditor(store, view);
    const storeyId = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(10))!;

    const dollar = editor.addEntity('IfcWall', [guid(40), null, 'Dollar wall', null, null, null, null, stepString('$'), '.STANDARD.']);
    const apostrophe = editor.addEntity('IfcWall', [guid(41), null, 'Quote wall', null, null, null, null, "O'Brien", '.STANDARD.']);
    const quoted = editor.addEntity('IfcWall', [guid(42), null, 'Quoted wall', null, null, null, null, "'W-quoted'", '.STANDARD.']);
    const unset = editor.addEntity('IfcWall', [guid(43), null, 'Unset wall', null, null, null, null, '$', '.STANDARD.']);
    editor.addEntity('IfcRelContainedInSpatialStructure', [guid(44), null, null, null,
      [`#${dollar.expressId}`, `#${apostrophe.expressId}`, `#${quoted.expressId}`, `#${unset.expressId}`], `#${storeyId}`]);

    const { content } = new Ifc5Exporter(store, null, view).export({ includeGeometry: false, onlyKnownProperties: false });
    expect(validateIfcxFile(JSON.parse(content))).toEqual([]);
    expect(nodeByPath(content, guid(40))?.attributes?.['bsi::ifc::prop::Tag']).toBe('$');
    expect(nodeByPath(content, guid(41))?.attributes?.['bsi::ifc::prop::Tag']).toBe("O'Brien");
    expect(nodeByPath(content, guid(42))?.attributes?.['bsi::ifc::prop::Tag']).toBe("'W-quoted'");
    expect(nodeByPath(content, guid(43))?.attributes?.['bsi::ifc::prop::Tag']).toBeUndefined();
  });

  it.each(['STEP', 'IFCX'] as const)('%s: a positional stepString edit keeps Tag "$" and other literal text on an existing entity', async (sourceKind) => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const baseIfcx = new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const store = sourceKind === 'STEP' ? stepStore : await readIfcx(baseIfcx);
    const wallId = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(20))!;
    const view = makeView(store, '3arg');
    view.setPositionalAttribute(wallId, 7, stepString('$'));
    const kept = new Ifc5Exporter(store, null, view).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    expect(nodeByPath(kept, guid(20))?.attributes?.['bsi::ifc::prop::Tag']).toBe('$');

    view.setPositionalAttribute(wallId, 7, stepString("O'Brien"));
    const apostrophe = new Ifc5Exporter(store, null, view).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    expect(nodeByPath(apostrophe, guid(20))?.attributes?.['bsi::ifc::prop::Tag']).toBe("O'Brien");
  });

  it('IFCX: deleting or editing projected IFC Properties Tag, ObjectType, LongName, or Description writes the root attribute', async () => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const baseIfcx = new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const store = await readIfcx(baseIfcx);
    const idOf = (g: string): number => Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === g)!;
    const wallId = idOf(guid(20));
    const storeyId = idOf(guid(10));
    const composed = composeIfcx(JSON.parse(baseIfcx) as IfcxFile);
    expect(composed.get(guid(20))!.attributes.get('bsi::ifc::prop::Tag')).toBe('W-01');
    expect(composed.get(guid(20))!.attributes.has('bsi::ifc::v5a::IFC Properties::Tag')).toBe(false);

    const fields = [
      { id: wallId, path: guid(20), name: 'Name', next: 'Renamed' },
      { id: wallId, path: guid(20), name: 'Description', next: 'Desc X' },
      { id: wallId, path: guid(20), name: 'ObjectType', next: 'Type X' },
      { id: wallId, path: guid(20), name: 'Tag', next: 'W-X' },
      { id: storeyId, path: guid(10), name: 'LongName', next: 'Level X' },
    ] as const;

    for (const field of fields) {
      const key = `bsi::ifc::prop::${field.name}`;
      const deleted = makeView(store, '3arg');
      expect(deleted.deleteProperty(field.id, 'IFC Properties', field.name)).not.toBeNull();
      const fullDeleted = new Ifc5Exporter(store, null, deleted).export({ includeGeometry: false }).content;
      expect(nodeByPath(fullDeleted, field.path)?.attributes?.[key]).toBe(field.name === 'Name' ? '' : undefined);
      const deltaDeleted = new Ifc5Exporter(store, null, deleted).export({
        includeGeometry: false, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([field.id]),
      }).content;
      expect(nodeByPath(deltaDeleted, field.path)?.attributes?.[key]).toBe(field.name === 'Name' ? '' : null);

      const edited = makeView(store, '3arg');
      edited.setProperty(field.id, 'IFC Properties', field.name, field.next, PropertyValueType.Label);
      const fullEdited = new Ifc5Exporter(store, null, edited).export({ includeGeometry: false }).content;
      expect(nodeByPath(fullEdited, field.path)?.attributes?.[key]).toBe(field.next);
      expect(nodeByPath(fullEdited, field.path)?.attributes?.[`bsi::ifc::v5a::IFC Properties::${field.name}`]).toBeUndefined();
      const fullEditedAll = new Ifc5Exporter(store, null, edited).export({ includeGeometry: false, onlyKnownProperties: false }).content;
      expect(nodeByPath(fullEditedAll, field.path)?.attributes?.[key]).toBe(field.next);
      expect(nodeByPath(fullEditedAll, field.path)?.attributes?.[`bsi::ifc::v5a::IFC Properties::${field.name}`]).toBeUndefined();
      const deltaEdited = new Ifc5Exporter(store, null, edited).export({
        includeGeometry: false, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([field.id]),
      }).content;
      expect(nodeByPath(deltaEdited, field.path)?.attributes?.[key]).toBe(field.next);
    }
  });

  it('IFCX: a separate overlay buffer wins for Tag, and a null overlay does not resurrect the base Tag', async () => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const baseIfcx = new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const overTag = overlayIfcx(guid(20), { 'bsi::ifc::prop::Tag': 'W-B' });
    const store = await readFederatedIfcx([{ name: 'base.ifcx', text: baseIfcx }, { name: 'over.ifcx', text: overTag }]);
    expect(store.source.byteLength).toBe(bytesOf(baseIfcx).byteLength);
    expect(composeIfcx({
      ...(JSON.parse(baseIfcx) as IfcxFile),
      data: [...(JSON.parse(baseIfcx) as IfcxFile).data, ...(JSON.parse(overTag) as IfcxFile).data],
    }).get(guid(20))!.attributes.get('bsi::ifc::prop::Tag')).toBe('W-B');

    const full = new Ifc5Exporter(store).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    expect(nodeByPath(full, guid(20))?.attributes?.['bsi::ifc::prop::Tag']).toBe('W-B');

    const nullOver = overlayIfcx(guid(20), { 'bsi::ifc::prop::Tag': null });
    const cleared = await readFederatedIfcx([{ name: 'base.ifcx', text: baseIfcx }, { name: 'null.ifcx', text: nullOver }]);
    const fullCleared = new Ifc5Exporter(cleared).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    expect(nodeByPath(fullCleared, guid(20))?.attributes?.['bsi::ifc::prop::Tag']).toBeUndefined();
  });

  it('IFCX: a separate overlay buffer updates authored Properties::Tag from 42 mm to 50 mm', async () => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const baseDoc = JSON.parse(new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content) as IfcxFile;
    const wall = baseDoc.data.find((n) => n.path === guid(20))!;
    wall.attributes = {
      ...wall.attributes,
      'bsi::ifc::v5a::IFC Properties::Tag': { type: 'IfcLengthMeasure', value: 42, unit: 'mm' },
    };
    const baseIfcx = JSON.stringify(baseDoc);
    const overTag = overlayIfcx(guid(20), {
      'bsi::ifc::v5a::IFC Properties::Tag': { type: 'IfcLengthMeasure', value: 50, unit: 'mm' },
    });
    const store = await readFederatedIfcx([{ name: 'base.ifcx', text: baseIfcx }, { name: 'over.ifcx', text: overTag }]);
    const full = new Ifc5Exporter(store).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    expect(nodeByPath(full, guid(20))?.attributes?.['bsi::ifc::v5a::IFC Properties::Tag']).toEqual({
      type: 'IfcLengthMeasure', value: 50, unit: 'mm',
    });
  });

  it.each(['STEP', 'IFCX'] as const)('%s: clearing Description, ObjectType, Tag, or LongName omits them in full export and emits null in changesOnly', async (sourceKind) => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const baseIfcx = new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const store = sourceKind === 'STEP' ? stepStore : await readIfcx(baseIfcx);
    const idOf = (g: string): number => Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === g)!;
    const storeyId = idOf(guid(10));
    const wallId = idOf(guid(20));

    const view = makeView(store, '3arg');
    view.setAttribute(wallId, 'Description', '');
    view.setAttribute(wallId, 'ObjectType', '$');
    view.setPositionalAttribute(wallId, 7, null);
    view.setAttribute(storeyId, 'LongName', '');

    const full = new Ifc5Exporter(store, null, view).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const fullWall = nodeByPath(full, guid(20))?.attributes ?? {};
    expect(fullWall['bsi::ifc::prop::Description']).toBeUndefined();
    expect(fullWall['bsi::ifc::prop::ObjectType']).toBeUndefined();
    expect(fullWall['bsi::ifc::prop::Tag']).toBeUndefined();
    const fullStorey = nodeByPath(full, guid(10))?.attributes ?? {};
    expect(fullStorey['bsi::ifc::prop::LongName']).toBeUndefined();
    expect(fullStorey['bsi::ifc::prop::Description']).toBe('First floor');

    const changes = new Ifc5Exporter(store, null, view).export({
      includeGeometry: false,
      onlyKnownProperties: false,
      changesOnly: true,
      visibleOnly: true,
      isolatedEntityIds: new Set([storeyId, wallId]),
    }).content;
    const changesFile = JSON.parse(changes) as IfcxFile;
    expect(changesFile.schemas).toMatchObject({
      'bsi::ifc::prop::ObjectType': { value: { dataType: 'String', optional: true } },
      'bsi::ifc::prop::Tag': { value: { dataType: 'String', optional: true } },
      'bsi::ifc::prop::LongName': { value: { dataType: 'String', optional: true } },
    });

    const deltaWall = nodeByPath(changes, guid(20))?.attributes ?? {};
    expect(deltaWall['bsi::ifc::prop::Description']).toBeNull();
    expect(deltaWall['bsi::ifc::prop::ObjectType']).toBeNull();
    expect(deltaWall['bsi::ifc::prop::Tag']).toBeNull();
    const deltaStorey = nodeByPath(changes, guid(10))?.attributes ?? {};
    expect(deltaStorey['bsi::ifc::prop::LongName']).toBeNull();
    expect(deltaStorey['bsi::ifc::prop::Description']).toBe('First floor');

    // Composing changes over base IFCX removes every cleared attribute and leaves untouched ones
    const [under, over] = [baseIfcx, changes].map((text) => JSON.parse(text) as IfcxFile);
    const composed = composeIfcx({ ...under, data: [...under.data, ...over.data] });
    const composedWall = composed.get(guid(20))!.attributes;
    expect(composedWall.has('bsi::ifc::prop::Description')).toBe(false);
    expect(composedWall.has('bsi::ifc::prop::ObjectType')).toBe(false);
    expect(composedWall.has('bsi::ifc::prop::Tag')).toBe(false);
    expect(composedWall.get('bsi::ifc::prop::Name')).toBe('Wall 1');
    const composedStorey = composed.get(guid(10))!.attributes;
    expect(composedStorey.has('bsi::ifc::prop::LongName')).toBe(false);
    expect(composedStorey.get('bsi::ifc::prop::Description')).toBe('First floor');
    expect(composedStorey.get('bsi::ifc::prop::ObjectType')).toBe('Storey type');

    const federated = await parseFederatedIfcx([
      { name: 'base.ifcx', buffer: bytesOf(baseIfcx) },
      { name: 'changes.ifcx', buffer: bytesOf(changes) },
    ]);
    const fedWall = Array.from(federated.entities.expressId).find((id) => federated.entities.getGlobalId(id) === guid(20))!;
    expect(federated.entities.getDescription(fedWall)).toBe('');
    expect(federated.entities.getObjectType(fedWall)).toBe('');
  });

  it('reopening IFCX and clearing or editing all five root fields never leaks stale v5a IFC Properties, while preserving independently authored sets', async () => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const baseIfcx = new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const reopened = await readIfcx(baseIfcx);
    const idOf = (store: Pick<IfcDataStore, 'entities'>, g: string): number =>
      Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === g)!;
    const propMap = (store: Pick<IfcDataStore, 'entities' | 'properties'>, g: string): Map<string, unknown> => {
      const id = idOf(store, g);
      return new Map(store.properties.getForEntity(id).flatMap(({ name, properties }) => properties.map((p) => [`${name}.${p.name}`, p.value])));
    };

    // 1. Clear all five root fields across wall (Name, Description, ObjectType, Tag) and storey (LongName)
    const clearView = makeView(reopened, '3arg');
    const wallId = idOf(reopened, guid(20));
    const storeyId = idOf(reopened, guid(10));
    clearView.setAttribute(wallId, 'Name', '');
    clearView.setAttribute(wallId, 'Description', '');
    clearView.setAttribute(wallId, 'ObjectType', '');
    clearView.setAttribute(wallId, 'Tag', '');
    clearView.setAttribute(storeyId, 'LongName', '');

    const fullCleared = new Ifc5Exporter(reopened, null, clearView).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const fullWallAttrs = nodeByPath(fullCleared, guid(20))?.attributes ?? {};
    const fullStoreyAttrs = nodeByPath(fullCleared, guid(10))?.attributes ?? {};
    for (const field of ['Name', 'Description', 'ObjectType', 'Tag']) {
      expect(fullWallAttrs[`bsi::ifc::prop::${field}`]).toBe(field === 'Name' ? '' : undefined);
      expect(fullWallAttrs[`bsi::ifc::v5a::IFC Properties::${field}`]).toBeUndefined();
    }
    expect(fullStoreyAttrs['bsi::ifc::prop::LongName']).toBeUndefined();
    expect(fullStoreyAttrs['bsi::ifc::v5a::IFC Properties::LongName']).toBeUndefined();

    // Reopen full export: cleared fields do not reappear in entity table or IFC Properties
    const reopenedFull = await readIfcx(fullCleared);
    const fullWallProps = propMap(reopenedFull, guid(20));
    expect(reopenedFull.entities.getName(idOf(reopenedFull, guid(20)))).toBe('');
    expect(reopenedFull.entities.getDescription(idOf(reopenedFull, guid(20)))).toBe('');
    expect(reopenedFull.entities.getObjectType(idOf(reopenedFull, guid(20)))).toBe('');
    for (const field of ['Description', 'ObjectType', 'Tag']) {
      expect(fullWallProps.has(`IFC Properties.${field}`)).toBe(false);
    }
    expect(propMap(reopenedFull, guid(10)).has('IFC Properties.LongName')).toBe(false);

    // changesOnly export + reopen via parseFederatedIfcx: no stale v5a IFC Properties leak either
    const deltaCleared = new Ifc5Exporter(reopened, null, clearView).export({
      includeGeometry: false,
      onlyKnownProperties: false,
      changesOnly: true,
      visibleOnly: true,
      isolatedEntityIds: new Set([wallId, storeyId]),
    }).content;
    const deltaWallAttrs = nodeByPath(deltaCleared, guid(20))?.attributes ?? {};
    for (const field of ['Name', 'Description', 'ObjectType', 'Tag']) {
      expect(deltaWallAttrs[`bsi::ifc::v5a::IFC Properties::${field}`]).toBeUndefined();
    }
    expect((nodeByPath(deltaCleared, guid(10))?.attributes ?? {})['bsi::ifc::v5a::IFC Properties::LongName']).toBeUndefined();
    const reopenedFed = await parseFederatedIfcx([
      { name: 'base.ifcx', buffer: bytesOf(baseIfcx) },
      { name: 'changes.ifcx', buffer: bytesOf(deltaCleared) },
    ]);
    const fedWallProps = propMap(reopenedFed, guid(20));
    expect(reopenedFed.entities.getName(idOf(reopenedFed, guid(20)))).toBe('');
    expect(reopenedFed.entities.getDescription(idOf(reopenedFed, guid(20)))).toBe('');
    expect(reopenedFed.entities.getObjectType(idOf(reopenedFed, guid(20)))).toBe('');
    for (const field of ['Description', 'ObjectType', 'Tag']) {
      expect(fedWallProps.has(`IFC Properties.${field}`)).toBe(false);
    }
    expect(propMap(reopenedFed, guid(10)).has('IFC Properties.LongName')).toBe(false);

    // 1b. Editing all five root fields on reopened IFCX exports only the new values (no stale v5a IFC Properties)
    const editView = makeView(reopened, '3arg');
    editView.setAttribute(wallId, 'Name', 'Wall 1B');
    editView.setAttribute(wallId, 'Description', 'Desc B');
    editView.setAttribute(wallId, 'ObjectType', 'Type B');
    editView.setAttribute(wallId, 'Tag', 'W-02');
    editView.setAttribute(storeyId, 'LongName', 'Level B');
    const fullEdited = new Ifc5Exporter(reopened, null, editView).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    for (const field of ['Name', 'Description', 'ObjectType', 'Tag']) {
      expect((nodeByPath(fullEdited, guid(20))?.attributes ?? {})[`bsi::ifc::v5a::IFC Properties::${field}`]).toBeUndefined();
    }
    expect((nodeByPath(fullEdited, guid(10))?.attributes ?? {})['bsi::ifc::v5a::IFC Properties::LongName']).toBeUndefined();
    const reopenedEdited = await readIfcx(fullEdited);
    const editedWallProps = propMap(reopenedEdited, guid(20));
    expect(editedWallProps.get('IFC Properties.Name')).toBe('Wall 1B');
    expect(editedWallProps.get('IFC Properties.Description')).toBe('Desc B');
    expect(editedWallProps.get('IFC Properties.ObjectType')).toBe('Type B');
    expect(editedWallProps.get('IFC Properties.Tag')).toBe('W-02');
    expect(propMap(reopenedEdited, guid(10)).get('IFC Properties.LongName')).toBe('Level B');

    // 2. Independently authored `bsi::ifc::v5a::IFC Properties::Tag` in an IFCX file is preserved when flat Tag is cleared
    const authoredDoc = JSON.parse(baseIfcx) as IfcxFile;
    const wallNode = authoredDoc.data.find((n) => n.path === guid(20))!;
    wallNode.attributes = {
      ...wallNode.attributes,
      'bsi::ifc::v5a::IFC Properties::Tag': { type: 'IfcText', value: 'authored-tag-prop' },
      'bsi::ifc::prop::IsExternal': true,
    };
    const authoredText = JSON.stringify(authoredDoc);
    const authoredStore = await readIfcx(authoredText);
    const authoredWallId = idOf(authoredStore, guid(20));
    const authoredView = makeView(authoredStore, '3arg');
    authoredView.setAttribute(authoredWallId, 'Tag', '');
    const authoredOut = new Ifc5Exporter(authoredStore, null, authoredView).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const authoredOutWall = nodeByPath(authoredOut, guid(20))?.attributes ?? {};
    expect(authoredOutWall['bsi::ifc::prop::Tag']).toBeUndefined();
    expect(authoredOutWall['bsi::ifc::v5a::IFC Properties::Tag']).toEqual({ type: 'IfcText', value: 'authored-tag-prop' });
    expect(authoredOutWall['bsi::ifc::prop::IsExternal']).toBe(true);
    const reopenedAuthored = await readIfcx(authoredOut);
    expect(propMap(reopenedAuthored, guid(20)).get('IFC Properties.Tag')).toBe('authored-tag-prop');
    expect(propMap(reopenedAuthored, guid(20)).get('IFC Properties.IsExternal')).toBe(true);

    // 3. Real STEP IfcPropertySet literally named 'IFC Properties' is preserved when wall Tag is cleared
    const stepWithNamedSet = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('named-set.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);
#20=IFCWALL('${guid(20)}',$,'Wall 1',$,$,$,$,'W-01',.STANDARD.);
#30=IFCPROPERTYSINGLEVALUE('Tag',$,IFCLABEL('step-pset-tag'),$);
#31=IFCPROPERTYSET('${guid(31)}',$,'IFC Properties',$,(#30));
#32=IFCRELDEFINESBYPROPERTIES('${guid(32)}',$,$,$,(#20),#31);
ENDSEC;
END-ISO-10303-21;`;
    const namedSetStore = await new IfcParser().parseColumnar(bytesOf(stepWithNamedSet), { disableWorkerScan: true });
    const namedSetView = makeView(namedSetStore, '3arg');
    namedSetView.setAttribute(20, 'Tag', '');
    const namedSetOut = new Ifc5Exporter(namedSetStore, null, namedSetView).export({
      onlyTreeEntities: false, includeGeometry: false, onlyKnownProperties: false,
    }).content;
    const reopenedNamedSet = await readIfcx(namedSetOut);
    expect(propMap(reopenedNamedSet, guid(20)).get('IFC Properties.Tag')).toBe('step-pset-tag');
  });

  it.each(['STEP', 'IFCX'] as const)('%s: literal "$" is preserved across all five root fields and produces removal masks when cleared', async (sourceKind) => {
    const dollarStep = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('dollar.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'$','$','$','$',$,$,$);
#10=IFCBUILDINGSTOREY('${guid(10)}',$,'$','$','$',$,$,'$',.ELEMENT.,0.);
#11=IFCRELAGGREGATES('${guid(11)}',$,$,$,#1,(#10));
#20=IFCWALL('${guid(20)}',$,'$','$','$',$,$,'$',.STANDARD.);
#21=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(21)}',$,$,$,(#20),#10);
ENDSEC;
END-ISO-10303-21;`;
    const stepStore = await new IfcParser().parseColumnar(bytesOf(dollarStep), { disableWorkerScan: true });
    const baseIfcx = new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const store = sourceKind === 'STEP' ? stepStore : await readIfcx(baseIfcx);
    const idOf = (s: Pick<IfcDataStore, 'entities'>, g: string): number =>
      Array.from(s.entities.expressId).find((id) => s.entities.getGlobalId(id) === g)!;

    // 1. Full export preserves literal "$" across all five fields and survives reopening
    const preserved = new Ifc5Exporter(store).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const preservedWall = nodeByPath(preserved, guid(20))?.attributes ?? {};
    expect(preservedWall['bsi::ifc::prop::Name']).toBe('$');
    expect(preservedWall['bsi::ifc::prop::Description']).toBe('$');
    expect(preservedWall['bsi::ifc::prop::ObjectType']).toBe('$');
    expect(preservedWall['bsi::ifc::prop::Tag']).toBe('$');
    const preservedStorey = nodeByPath(preserved, guid(10))?.attributes ?? {};
    expect(preservedStorey['bsi::ifc::prop::LongName']).toBe('$');

    const reopenedPreserved = await readIfcx(preserved);
    expect(reopenedPreserved.entities.getName(idOf(reopenedPreserved, guid(20)))).toBe('$');
    expect(reopenedPreserved.entities.getDescription(idOf(reopenedPreserved, guid(20)))).toBe('$');
    expect(reopenedPreserved.entities.getObjectType(idOf(reopenedPreserved, guid(20)))).toBe('$');
    const composedPreserved = composeIfcx(JSON.parse(preserved) as IfcxFile);
    expect(composedPreserved.get(guid(20))!.attributes.get('bsi::ifc::prop::Tag')).toBe('$');
    expect(composedPreserved.get(guid(10))!.attributes.get('bsi::ifc::prop::LongName')).toBe('$');

    // 2. Clearing all five literal "$" fields (using both "" and raw edit sentinel "$") emits removal masks and clears after reopen
    const wallId = idOf(store, guid(20));
    const storeyId = idOf(store, guid(10));
    const view = makeView(store, '3arg');
    view.setAttribute(wallId, 'Name', '');
    view.setAttribute(wallId, 'Description', '');
    view.setAttribute(wallId, 'ObjectType', '$');
    view.setPositionalAttribute(wallId, 7, '$');
    view.setAttribute(storeyId, 'LongName', '');

    const fullCleared = new Ifc5Exporter(store, null, view).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const reopenedFullCleared = await readIfcx(fullCleared);
    expect(reopenedFullCleared.entities.getDescription(idOf(reopenedFullCleared, guid(20)))).toBe('');
    expect(reopenedFullCleared.entities.getObjectType(idOf(reopenedFullCleared, guid(20)))).toBe('');
    expect(composeIfcx(JSON.parse(fullCleared) as IfcxFile).get(guid(20))!.attributes.has('bsi::ifc::prop::Tag')).toBe(false);
    expect(composeIfcx(JSON.parse(fullCleared) as IfcxFile).get(guid(10))!.attributes.has('bsi::ifc::prop::LongName')).toBe(false);

    const delta = new Ifc5Exporter(store, null, view).export({
      includeGeometry: false,
      onlyKnownProperties: false,
      changesOnly: true,
      visibleOnly: true,
      isolatedEntityIds: new Set([wallId, storeyId]),
    }).content;
    const deltaWall = nodeByPath(delta, guid(20))?.attributes ?? {};
    expect(deltaWall['bsi::ifc::prop::Name']).toBe('');
    expect(deltaWall['bsi::ifc::prop::Description']).toBeNull();
    expect(deltaWall['bsi::ifc::prop::ObjectType']).toBeNull();
    expect(deltaWall['bsi::ifc::prop::Tag']).toBeNull();
    expect((nodeByPath(delta, guid(10))?.attributes ?? {})['bsi::ifc::prop::LongName']).toBeNull();

    const reopenedFed = await parseFederatedIfcx([
      { name: 'base.ifcx', buffer: bytesOf(baseIfcx) },
      { name: 'changes.ifcx', buffer: bytesOf(delta) },
    ]);
    expect(reopenedFed.entities.getName(idOf(reopenedFed, guid(20)))).toBe('');
    expect(reopenedFed.entities.getDescription(idOf(reopenedFed, guid(20)))).toBe('');
    expect(reopenedFed.entities.getObjectType(idOf(reopenedFed, guid(20)))).toBe('');
    const [under, over] = [baseIfcx, delta].map((text) => JSON.parse(text) as IfcxFile);
    const composed = composeIfcx({ ...under, data: [...under.data, ...over.data] });
    expect(composed.get(guid(20))!.attributes.has('bsi::ifc::prop::Tag')).toBe(false);
    expect(composed.get(guid(10))!.attributes.has('bsi::ifc::prop::LongName')).toBe(false);
  });

  it.each(['STEP', 'IFCX'] as const)('%s: changesOnly clearing delta validates with allowNullRemovals, composed result validates strictly, and full null is still refused', async (sourceKind) => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const baseIfcx = new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: true }).content;
    const store = sourceKind === 'STEP' ? stepStore : await readIfcx(baseIfcx);
    const idOf = (s: Pick<IfcDataStore, 'entities'>, g: string): number =>
      Array.from(s.entities.expressId).find((id) => s.entities.getGlobalId(id) === g)!;
    const wallId = idOf(store, guid(20));
    const storeyId = idOf(store, guid(10));

    const view = makeView(store, '3arg');
    view.setAttribute(wallId, 'Name', '');
    view.setAttribute(wallId, 'Description', '');
    view.setAttribute(wallId, 'ObjectType', '');
    view.setAttribute(wallId, 'Tag', '');
    view.setAttribute(storeyId, 'LongName', '');

    const deltaText = new Ifc5Exporter(store, null, view).export({
      includeGeometry: false,
      onlyKnownProperties: true,
      changesOnly: true,
      visibleOnly: true,
      isolatedEntityIds: new Set([wallId, storeyId]),
    }).content;
    const deltaFile = JSON.parse(deltaText) as IfcxFile;

    // Official Description schema is NOT redefined locally in the delta file
    expect(deltaFile.schemas['bsi::ifc::prop::Description']).toBeUndefined();
    // Raw delta validates with allowNullRemovals: true, while strict validation without the option refuses Description: null
    expect(validateIfcxFile(deltaFile, { allowNullRemovals: true })).toEqual([]);
    expect(validateIfcxFile(deltaFile).some((e) => e.includes('bsi::ifc::prop::Description') && e.includes('null'))).toBe(true);
    // allowNullRemovals still rejects unknown keys even when their value is null
    const badDelta = structuredClone(deltaFile);
    badDelta.data[0].attributes = { ...badDelta.data[0].attributes, 'bsi::ifc::prop::NotInAnySchema': null };
    expect(validateIfcxFile(badDelta, { allowNullRemovals: true }).some((e) => e.includes('Missing schema'))).toBe(true);

    // Composed base + delta has no null masks and passes strict validateIfcxFile WITHOUT allowNullRemovals
    const baseFile = JSON.parse(baseIfcx) as IfcxFile;
    const composedMap = composeIfcx({ ...baseFile, data: [...baseFile.data, ...deltaFile.data] });
    const composedFile: IfcxFile = {
      header: baseFile.header,
      imports: baseFile.imports,
      schemas: baseFile.schemas,
      data: [...composedMap.values()].map((node) => ({
        path: node.path,
        ...(node.children.size > 0 ? { children: Object.fromEntries([...node.children].map(([k, child]) => [k, child.path])) } : {}),
        ...(node.attributes.size > 0 ? { attributes: Object.fromEntries(node.attributes) } : {}),
      })),
    };
    expect(validateIfcxFile(composedFile)).toEqual([]);

    // Reopen composed file: cleared fields are gone and untouched fields remain intact
    const reopened = await readIfcx(JSON.stringify(composedFile));
    const rw = idOf(reopened, guid(20));
    const rs = idOf(reopened, guid(10));
    expect(reopened.entities.getName(rw)).toBe('');
    expect(reopened.entities.getDescription(rw)).toBe('');
    expect(reopened.entities.getObjectType(rw)).toBe('');
    expect(composedMap.get(guid(20))!.attributes.has('bsi::ifc::prop::Description')).toBe(false);
    expect(composedMap.get(guid(20))!.attributes.has('bsi::ifc::prop::ObjectType')).toBe(false);
    expect(composedMap.get(guid(20))!.attributes.has('bsi::ifc::prop::Tag')).toBe(false);
    expect(composedMap.get(guid(10))!.attributes.has('bsi::ifc::prop::LongName')).toBe(false);
    expect(reopened.entities.getDescription(rs)).toBe('First floor');
    expect(reopened.entities.getObjectType(rs)).toBe('Storey type');

    // A full export tampered to contain a null official field is still refused by strict validateIfcxFile
    const tamperedFull = structuredClone(baseFile);
    tamperedFull.data.find((n) => n.path === guid(20))!.attributes!['bsi::ifc::prop::Description'] = null;
    expect(validateIfcxFile(tamperedFull).some((e) => e.includes('bsi::ifc::prop::Description') && e.includes('null'))).toBe(true);
  });

  it.each(['authored-first', 'flat-first', 'later-layer-flat'] as const)(
    'authored v5a IFC Properties keep their value, type, and unit across all five fields regardless of key/layer order (%s)',
    async (order) => {
      const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
      const baseDoc = JSON.parse(new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content) as IfcxFile;

      const authoredWall: Record<string, { type: string; value: string | number; unit?: string }> = {
        Name: { type: 'IfcLabel', value: 'authored-name' },
        Description: { type: 'IfcText', value: 'authored-desc' },
        ObjectType: { type: 'IfcIdentifier', value: 'authored-objtype' },
        Tag: { type: 'IfcLengthMeasure', value: 42, unit: 'mm' },
      };
      const authoredStorey: Record<string, { type: string; value: string | number; unit?: string }> = {
        LongName: { type: 'IfcReal', value: 7.5, unit: 'cm' },
      };

      const v5aEntries = (fields: Record<string, { type: string; value: string | number; unit?: string }>) =>
        Object.fromEntries(Object.entries(fields).map(([field, val]) => [`bsi::ifc::v5a::IFC Properties::${field}`, val]));

      const applyOrder = (path: string, fields: Record<string, { type: string; value: string | number; unit?: string }>): void => {
        const node = baseDoc.data.find((n) => n.path === path)!;
        const orig = node.attributes ?? {};
        const v5a = v5aEntries(fields);
        if (order === 'authored-first') {
          node.attributes = { ...v5a, ...orig };
        } else if (order === 'flat-first') {
          node.attributes = { ...orig, ...v5a };
        } else {
          // Layer 1 has authored qualified keys; Layer 2 adds the flat root keys on top
          const flatOnly: Record<string, unknown> = {};
          const nonFlat: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(orig)) {
            if (Object.keys(fields).some((f) => k === `bsi::ifc::prop::${f}`)) flatOnly[k] = v;
            else nonFlat[k] = v;
          }
          node.attributes = { ...nonFlat, ...v5a };
          baseDoc.data.push({ path, attributes: flatOnly });
        }
      };

      applyOrder(guid(20), authoredWall);
      applyOrder(guid(10), authoredStorey);

      const sourceText = JSON.stringify(baseDoc);
      const store = await readIfcx(sourceText);
      const idOf = (s: Pick<IfcDataStore, 'entities'>, g: string): number =>
        Array.from(s.entities.expressId).find((id) => s.entities.getGlobalId(id) === g)!;
      const wallId = idOf(store, guid(20));
      const storeyId = idOf(store, guid(10));

      // 1. Untouched authored properties + cleared flat root fields (full & changesOnly, reopened)
      const clearFlatView = makeView(store, '3arg');
      for (const f of ['Name', 'Description', 'ObjectType', 'Tag']) clearFlatView.setAttribute(wallId, f, '');
      clearFlatView.setAttribute(storeyId, 'LongName', '');

      const fullUntouched = new Ifc5Exporter(store, null, clearFlatView).export({ includeGeometry: false, onlyKnownProperties: false }).content;
      const fullWall = nodeByPath(fullUntouched, guid(20))?.attributes ?? {};
      const fullStorey = nodeByPath(fullUntouched, guid(10))?.attributes ?? {};
      for (const [field, expected] of Object.entries(authoredWall)) {
        expect(fullWall[`bsi::ifc::prop::${field}`]).toBe(field === 'Name' ? '' : undefined);
        expect(fullWall[`bsi::ifc::v5a::IFC Properties::${field}`]).toEqual(expected);
      }
      expect(fullStorey['bsi::ifc::prop::LongName']).toBeUndefined();
      expect(fullStorey['bsi::ifc::v5a::IFC Properties::LongName']).toEqual(authoredStorey.LongName);

      const reopenedFull = await readIfcx(fullUntouched);
      const reopenedWallProps = new Map(
        reopenedFull.properties.getForEntity(idOf(reopenedFull, guid(20))).flatMap(({ name, properties }) => properties.map((p) => [`${name}.${p.name}`, p])),
      );
      expect(reopenedWallProps.get('IFC Properties.Name')?.value).toBe('authored-name');
      expect(reopenedWallProps.get('IFC Properties.Description')?.value).toBe('authored-desc');
      expect(reopenedWallProps.get('IFC Properties.ObjectType')?.value).toBe('authored-objtype');
      expect(reopenedWallProps.get('IFC Properties.Tag')).toMatchObject({ value: 42, dataType: 'IFCLENGTHMEASURE', unit: 'mm' });
      const reopenedStoreyProps = new Map(
        reopenedFull.properties.getForEntity(idOf(reopenedFull, guid(10))).flatMap(({ name, properties }) => properties.map((p) => [`${name}.${p.name}`, p])),
      );
      expect(reopenedStoreyProps.get('IFC Properties.LongName')).toMatchObject({ value: 7.5, dataType: 'IFCREAL', unit: 'cm' });

      const deltaUntouched = new Ifc5Exporter(store, null, clearFlatView).export({
        includeGeometry: false,
        onlyKnownProperties: false,
        changesOnly: true,
        visibleOnly: true,
        isolatedEntityIds: new Set([wallId, storeyId]),
      }).content;
      const deltaUntouchedWall = nodeByPath(deltaUntouched, guid(20))?.attributes ?? {};
      for (const [field, expected] of Object.entries(authoredWall)) {
        expect(deltaUntouchedWall[`bsi::ifc::v5a::IFC Properties::${field}`]).toEqual(expected);
      }
      expect((nodeByPath(deltaUntouched, guid(10))?.attributes ?? {})['bsi::ifc::v5a::IFC Properties::LongName']).toEqual(authoredStorey.LongName);
      const fedUntouched = await parseFederatedIfcx([
        { name: 'base.ifcx', buffer: bytesOf(sourceText) },
        { name: 'changes.ifcx', buffer: bytesOf(deltaUntouched) },
      ]);
      const fedUntouchedWall = new Map(
        fedUntouched.properties.getForEntity(idOf(fedUntouched, guid(20))).flatMap(({ name, properties }) => properties.map((p) => [`${name}.${p.name}`, p])),
      );
      expect(fedUntouchedWall.get('IFC Properties.Tag')).toMatchObject({ value: 42, dataType: 'IFCLENGTHMEASURE', unit: 'mm' });

      // 2. Edited authored properties in session (unit-only change on Tag inherits IfcLengthMeasure; value-only edit on LongName inherits cm)
      const editView = makeView(store, '3arg');
      editView.setProperty(wallId, 'IFC Properties', 'Name', 'edited-name', PropertyValueType.Label);
      editView.setProperty(wallId, 'IFC Properties', 'Description', 'edited-desc', PropertyValueType.Text);
      editView.setProperty(wallId, 'IFC Properties', 'ObjectType', 'edited-objtype', PropertyValueType.Identifier);
      editView.setProperty(wallId, 'IFC Properties', 'Tag', 5, PropertyValueType.Real, 'm');
      editView.setProperty(storeyId, 'IFC Properties', 'LongName', 12.5, PropertyValueType.Real);

      const fullEdited = new Ifc5Exporter(store, null, editView).export({ includeGeometry: false, onlyKnownProperties: false }).content;
      const editedWall = nodeByPath(fullEdited, guid(20))?.attributes ?? {};
      expect(editedWall['bsi::ifc::v5a::IFC Properties::Name']).toEqual({ type: 'IfcLabel', value: 'edited-name' });
      expect(editedWall['bsi::ifc::v5a::IFC Properties::Description']).toEqual({ type: 'IfcText', value: 'edited-desc' });
      expect(editedWall['bsi::ifc::v5a::IFC Properties::ObjectType']).toEqual({ type: 'IfcIdentifier', value: 'edited-objtype' });
      expect(editedWall['bsi::ifc::v5a::IFC Properties::Tag']).toEqual({ type: 'IfcLengthMeasure', value: 5, unit: 'm' });
      expect((nodeByPath(fullEdited, guid(10))?.attributes ?? {})['bsi::ifc::v5a::IFC Properties::LongName']).toEqual({ type: 'IfcReal', value: 12.5, unit: 'cm' });
      // Flat root keys remain untouched
      expect(editedWall['bsi::ifc::prop::Tag']).toBe('W-01');
      expect((nodeByPath(fullEdited, guid(10))?.attributes ?? {})['bsi::ifc::prop::LongName']).toBe('Ground Floor');

      const reopenedEdited = await readIfcx(fullEdited);
      const reopenedEditedTag = reopenedEdited.properties.getForEntity(idOf(reopenedEdited, guid(20)))
        .find((s) => s.name === 'IFC Properties')?.properties.find((p) => p.name === 'Tag');
      expect(reopenedEditedTag).toMatchObject({ value: 5, dataType: 'IFCLENGTHMEASURE', unit: 'm' });

      const deltaEdited = new Ifc5Exporter(store, null, editView).export({
        includeGeometry: false,
        onlyKnownProperties: false,
        changesOnly: true,
        visibleOnly: true,
        isolatedEntityIds: new Set([wallId, storeyId]),
      }).content;
      const [underE, overE] = [sourceText, deltaEdited].map((t) => JSON.parse(t) as IfcxFile);
      const composedEdited = composeIfcx({ ...underE, data: [...underE.data, ...overE.data] });
      expect(composedEdited.get(guid(20))!.attributes.get('bsi::ifc::v5a::IFC Properties::Tag')).toEqual({ type: 'IfcLengthMeasure', value: 5, unit: 'm' });
      expect(composedEdited.get(guid(20))!.attributes.get('bsi::ifc::prop::Tag')).toBe('W-01');
      expect(composedEdited.get(guid(10))!.attributes.get('bsi::ifc::v5a::IFC Properties::LongName')).toEqual({ type: 'IfcReal', value: 12.5, unit: 'cm' });

      // 3. Deleted authored properties in session (full & changesOnly, reopened)
      const deleteView = makeView(store, '3arg');
      for (const f of ['Name', 'Description', 'ObjectType', 'Tag']) {
        expect(deleteView.deleteProperty(wallId, 'IFC Properties', f)).not.toBeNull();
      }
      expect(deleteView.deleteProperty(storeyId, 'IFC Properties', 'LongName')).not.toBeNull();

      const fullDeleted = new Ifc5Exporter(store, null, deleteView).export({ includeGeometry: false, onlyKnownProperties: false }).content;
      const delWall = nodeByPath(fullDeleted, guid(20))?.attributes ?? {};
      for (const f of ['Name', 'Description', 'ObjectType', 'Tag']) {
        expect(delWall[`bsi::ifc::v5a::IFC Properties::${f}`]).toBeUndefined();
      }
      expect(delWall['bsi::ifc::prop::Tag']).toBe('W-01');
      expect((nodeByPath(fullDeleted, guid(10))?.attributes ?? {})['bsi::ifc::v5a::IFC Properties::LongName']).toBeUndefined();
      expect((nodeByPath(fullDeleted, guid(10))?.attributes ?? {})['bsi::ifc::prop::LongName']).toBe('Ground Floor');

      const deltaDeleted = new Ifc5Exporter(store, null, deleteView).export({
        includeGeometry: false,
        onlyKnownProperties: false,
        changesOnly: true,
        visibleOnly: true,
        isolatedEntityIds: new Set([wallId, storeyId]),
      }).content;
      const deltaDelWall = nodeByPath(deltaDeleted, guid(20))?.attributes ?? {};
      for (const f of ['Name', 'Description', 'ObjectType', 'Tag']) {
        expect(deltaDelWall[`bsi::ifc::v5a::IFC Properties::${f}`]).toBeNull();
      }
      expect((nodeByPath(deltaDeleted, guid(10))?.attributes ?? {})['bsi::ifc::v5a::IFC Properties::LongName']).toBeNull();
      const [underD, overD] = [sourceText, deltaDeleted].map((t) => JSON.parse(t) as IfcxFile);
      const composedDeleted = composeIfcx({ ...underD, data: [...underD.data, ...overD.data] });
      for (const f of ['Name', 'Description', 'ObjectType', 'Tag']) {
        expect(composedDeleted.get(guid(20))!.attributes.has(`bsi::ifc::v5a::IFC Properties::${f}`)).toBe(false);
      }
      expect(composedDeleted.get(guid(20))!.attributes.get('bsi::ifc::prop::Tag')).toBe('W-01');
      expect(composedDeleted.get(guid(10))!.attributes.has('bsi::ifc::v5a::IFC Properties::LongName')).toBe(false);
      expect(composedDeleted.get(guid(10))!.attributes.get('bsi::ifc::prop::LongName')).toBe('Ground Floor');
    },
  );

  it.each(['authored-first', 'flat-first', 'later-layer-flat'] as const)(
    'untouched IfcLogical/IfcBoolean with null, false, or text "false" under v5a IFC Properties never coerces silently (%s)',
    async (order) => {
      const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
      const baseDoc = JSON.parse(new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content) as IfcxFile;

      const authored: Record<string, { type: string; value: boolean | string | null }> = {
        Name: { type: 'IfcLogical', value: null },
        Description: { type: 'IfcLogical', value: false },
        ObjectType: { type: 'IfcBoolean', value: null },
        Tag: { type: 'IfcBoolean', value: 'false' },
      };
      const v5a = Object.fromEntries(Object.entries(authored).map(([f, v]) => [`bsi::ifc::v5a::IFC Properties::${f}`, v]));
      const wallNode = baseDoc.data.find((n) => n.path === guid(20))!;
      const orig = wallNode.attributes ?? {};
      if (order === 'authored-first') {
        wallNode.attributes = { ...v5a, ...orig };
      } else if (order === 'flat-first') {
        wallNode.attributes = { ...orig, ...v5a };
      } else {
        const flatOnly: Record<string, unknown> = {};
        const nonFlat: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(orig)) {
          if (Object.keys(authored).some((f) => k === `bsi::ifc::prop::${f}`)) flatOnly[k] = v;
          else nonFlat[k] = v;
        }
        wallNode.attributes = { ...nonFlat, ...v5a };
        baseDoc.data.push({ path: guid(20), attributes: flatOnly });
      }

      const sourceText = JSON.stringify(baseDoc);
      const store = await readIfcx(sourceText);
      const wallId = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(20))!;

      // Full export (no edit)
      const fullOut = new Ifc5Exporter(store).export({ includeGeometry: false, onlyKnownProperties: false }).content;
      const fullAttrs = nodeByPath(fullOut, guid(20))?.attributes ?? {};
      expect(fullAttrs['bsi::ifc::v5a::IFC Properties::Name']).toEqual({ type: 'IfcLogical', value: null });
      expect(fullAttrs['bsi::ifc::v5a::IFC Properties::Description']).toEqual({ type: 'IfcLogical', value: false });
      expect(fullAttrs['bsi::ifc::v5a::IFC Properties::ObjectType']).toEqual({ type: 'IfcBoolean', value: null });
      // Text "false" under IfcBoolean must not coerce to boolean true
      expect(fullAttrs['bsi::ifc::v5a::IFC Properties::Tag']).toEqual({ type: 'IfcText', value: 'false' });

      // Reopen full export: composed node preserves null/false/"false"
      const reopenedFull = composeIfcx(JSON.parse(fullOut) as IfcxFile).get(guid(20))!.attributes;
      expect(reopenedFull.get('bsi::ifc::v5a::IFC Properties::Name')).toEqual({ type: 'IfcLogical', value: null });
      expect(reopenedFull.get('bsi::ifc::v5a::IFC Properties::Description')).toEqual({ type: 'IfcLogical', value: false });
      expect(reopenedFull.get('bsi::ifc::v5a::IFC Properties::ObjectType')).toEqual({ type: 'IfcBoolean', value: null });
      expect(reopenedFull.get('bsi::ifc::v5a::IFC Properties::Tag')).toEqual({ type: 'IfcText', value: 'false' });

      // changesOnly export (clearing flat Tag only; untouched v5a entries keep null/false/"false")
      const view = makeView(store, '3arg');
      view.setAttribute(wallId, 'Tag', '');
      const deltaOut = new Ifc5Exporter(store, null, view).export({
        includeGeometry: false,
        onlyKnownProperties: false,
        changesOnly: true,
        visibleOnly: true,
        isolatedEntityIds: new Set([wallId]),
      }).content;
      const deltaAttrs = nodeByPath(deltaOut, guid(20))?.attributes ?? {};
      expect(deltaAttrs['bsi::ifc::v5a::IFC Properties::Name']).toEqual({ type: 'IfcLogical', value: null });
      expect(deltaAttrs['bsi::ifc::v5a::IFC Properties::Description']).toEqual({ type: 'IfcLogical', value: false });
      expect(deltaAttrs['bsi::ifc::v5a::IFC Properties::ObjectType']).toEqual({ type: 'IfcBoolean', value: null });
      expect(deltaAttrs['bsi::ifc::v5a::IFC Properties::Tag']).toEqual({ type: 'IfcText', value: 'false' });

      const [under, over] = [sourceText, deltaOut].map((t) => JSON.parse(t) as IfcxFile);
      const composed = composeIfcx({ ...under, data: [...under.data, ...over.data] }).get(guid(20))!.attributes;
      expect(composed.get('bsi::ifc::v5a::IFC Properties::Name')).toEqual({ type: 'IfcLogical', value: null });
      expect(composed.get('bsi::ifc::v5a::IFC Properties::Description')).toEqual({ type: 'IfcLogical', value: false });
      expect(composed.get('bsi::ifc::v5a::IFC Properties::ObjectType')).toEqual({ type: 'IfcBoolean', value: null });
      expect(composed.get('bsi::ifc::v5a::IFC Properties::Tag')).toEqual({ type: 'IfcText', value: 'false' });
    },
  );

  it('bare number under v5a IFC Properties::Tag beside flat Tag survives as a quantity on reopen without leaking W-01 as a property', async () => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const baseDoc = JSON.parse(new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content) as IfcxFile;
    const wallNode = baseDoc.data.find((n) => n.path === guid(20))!;
    wallNode.attributes = { 'bsi::ifc::v5a::IFC Properties::Tag': 42, ...wallNode.attributes };

    const store = await readIfcx(JSON.stringify(baseDoc));
    const wallId = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(20))!;
    const view = makeView(store, '3arg');
    view.setAttribute(wallId, 'Tag', '');

    const out = new Ifc5Exporter(store, null, view).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const outWall = nodeByPath(out, guid(20))?.attributes ?? {};
    expect(outWall['bsi::ifc::prop::Tag']).toBeUndefined();
    const reopened = await readIfcx(out);
    const rw = Array.from(reopened.entities.expressId).find((id) => reopened.entities.getGlobalId(id) === guid(20))!;
    const propNames = reopened.properties.getForEntity(rw).flatMap(({ name, properties }) => properties.map((p) => `${name}.${p.name}`));
    expect(propNames).not.toContain('IFC Properties.Tag');
    const qty = reopened.quantities.getForEntity(rw).flatMap(({ name, quantities }) => quantities.map((q) => [`${name}.${q.name}`, q.value]));
    expect(qty).toContainEqual(['IFC Properties.Tag', 42]);
  });

  it('IFCX: a later Tag attribute edit wins over an earlier projected IFC Properties delete', async () => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const store = await readIfcx(new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content);
    const wallId = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(20))!;
    const view = makeView(store, '3arg');
    expect(view.deleteProperty(wallId, 'IFC Properties', 'Tag')).not.toBeNull();
    view.setAttribute(wallId, 'Tag', 'W-02');

    const full = new Ifc5Exporter(store, null, view).export({ includeGeometry: false }).content;
    expect(nodeByPath(full, guid(20))?.attributes?.['bsi::ifc::prop::Tag']).toBe('W-02');
    const delta = new Ifc5Exporter(store, null, view).export({
      includeGeometry: false, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([wallId]),
    }).content;
    expect(nodeByPath(delta, guid(20))?.attributes?.['bsi::ifc::prop::Tag']).toBe('W-02');
  });

  it('IFCX: deleting projected IFC Properties Tag leaves a quantity under the qualified Tag key and clears the flat Tag', async () => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const baseDoc = JSON.parse(new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content) as IfcxFile;
    const wallNode = baseDoc.data.find((n) => n.path === guid(20))!;
    wallNode.attributes = { 'bsi::ifc::v5a::IFC Properties::Tag': 42, ...wallNode.attributes };

    const store = await readIfcx(JSON.stringify(baseDoc));
    const wallId = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(20))!;
    const view = makeView(store, '3arg');
    expect(view.deleteProperty(wallId, 'IFC Properties', 'Tag')).not.toBeNull();

    const out = new Ifc5Exporter(store, null, view).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const outWall = nodeByPath(out, guid(20))?.attributes ?? {};
    expect(outWall['bsi::ifc::prop::Tag']).toBeUndefined();
    const reopened = await readIfcx(out);
    const rw = Array.from(reopened.entities.expressId).find((id) => reopened.entities.getGlobalId(id) === guid(20))!;
    const qty = reopened.quantities.getForEntity(rw).flatMap(({ name, quantities }) => quantities.map((q) => [`${name}.${q.name}`, q.value]));
    expect(qty).toContainEqual(['IFC Properties.Tag', 42]);
  });

  it('IFCX: setting projected IFC Properties Tag writes the flat Tag and leaves the qualified quantity 42', async () => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const baseDoc = JSON.parse(new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content) as IfcxFile;
    const wallNode = baseDoc.data.find((n) => n.path === guid(20))!;
    wallNode.attributes = { 'bsi::ifc::v5a::IFC Properties::Tag': 42, ...wallNode.attributes };

    const store = await readIfcx(JSON.stringify(baseDoc));
    const wallId = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(20))!;
    const view = makeView(store, '3arg');
    view.setProperty(wallId, 'IFC Properties', 'Tag', 'W-02', PropertyValueType.Label);

    const out = new Ifc5Exporter(store, null, view).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const outWall = nodeByPath(out, guid(20))?.attributes ?? {};
    expect(outWall['bsi::ifc::prop::Tag']).toBe('W-02');
    const qualified = outWall['bsi::ifc::v5a::IFC Properties::Tag'];
    expect(qualified === 42 || (typeof qualified === 'object' && qualified !== null && 'value' in qualified && qualified.value === 42)).toBe(true);
    const reopened = await readIfcx(out);
    const rw = Array.from(reopened.entities.expressId).find((id) => reopened.entities.getGlobalId(id) === guid(20))!;
    const qty = reopened.quantities.getForEntity(rw).flatMap(({ name, quantities }) => quantities.map((q) => [`${name}.${q.name}`, q.value]));
    expect(qty).toContainEqual(['IFC Properties.Tag', 42]);
  });

  it('IFCX: editing projected IFC Properties Name writes the root Name', async () => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const store = await readIfcx(new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content);
    const wallId = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(20))!;

    const edited = makeView(store, '3arg');
    edited.setProperty(wallId, 'IFC Properties', 'Name', 'Renamed', PropertyValueType.Label);
    const fullEdited = new Ifc5Exporter(store, null, edited).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    expect(nodeByPath(fullEdited, guid(20))?.attributes?.['bsi::ifc::prop::Name']).toBe('Renamed');
    expect(nodeByPath(fullEdited, guid(20))?.attributes?.['bsi::ifc::v5a::IFC Properties::Name']).toBeUndefined();

    const deleted = makeView(store, '3arg');
    expect(deleted.deleteProperty(wallId, 'IFC Properties', 'Name')).not.toBeNull();
    const fullDeleted = new Ifc5Exporter(store, null, deleted).export({ includeGeometry: false }).content;
    expect(nodeByPath(fullDeleted, guid(20))?.attributes?.['bsi::ifc::prop::Name']).toBe('');
    const deltaDeleted = new Ifc5Exporter(store, null, deleted).export({
      includeGeometry: false, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([wallId]),
    }).content;
    expect(nodeByPath(deltaDeleted, guid(20))?.attributes?.['bsi::ifc::prop::Name']).toBe('');
  });

  it('IFCX: three-layer stack carries a projected IFC Properties Name edit or deletion into the root Name', async () => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const base = new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const mid = overlayIfcx(guid(20), {
      'bsi::ifc::prop::Name': 'mid Name',
      'bsi::ifc::prop::Description': 'mid Description',
      'bsi::ifc::prop::ObjectType': 'mid Type',
      'bsi::ifc::prop::Tag': 'mid Tag',
    });
    const top = overlayIfcx(guid(20), { 'bsi::ifc::prop::Tag': 'top Tag', 'bsi::ifc::prop::ObjectType': null });
    const store = await readFederatedIfcx([
      { name: 'base.ifcx', text: base }, { name: 'mid.ifcx', text: mid }, { name: 'top.ifcx', text: top },
    ]);
    const wallId = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(20))!;
    expect(store.entities.getName(wallId)).toBe('mid Name');

    const edited = makeView(store, '3arg');
    expect(edited.getForEntity(wallId).find((set) => set.name === 'IFC Properties')?.properties.find((prop) => prop.name === 'Name')?.value).toBe('mid Name');
    edited.setProperty(wallId, 'IFC Properties', 'Name', 'edited Name', PropertyValueType.Label);
    const fullEdited = new Ifc5Exporter(store, null, edited).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    expect(nodeByPath(fullEdited, guid(20))?.attributes?.['bsi::ifc::prop::Name']).toBe('edited Name');
    const deltaEdited = new Ifc5Exporter(store, null, edited).export({
      includeGeometry: false, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([wallId]),
    }).content;
    expect(nodeByPath(deltaEdited, guid(20))?.attributes?.['bsi::ifc::prop::Name']).toBe('edited Name');
    const stacked = [base, mid, top].map((text) => JSON.parse(text) as IfcxFile);
    expect(composeIfcx({ ...stacked[0], data: [...stacked.flatMap((file) => file.data), ...(JSON.parse(deltaEdited) as IfcxFile).data] })
      .get(guid(20))?.attributes.get('bsi::ifc::prop::Name')).toBe('edited Name');

    const deleted = makeView(store, '3arg');
    expect(deleted.deleteProperty(wallId, 'IFC Properties', 'Name')).not.toBeNull();
    const fullDeleted = new Ifc5Exporter(store, null, deleted).export({ includeGeometry: false }).content;
    expect(nodeByPath(fullDeleted, guid(20))?.attributes?.['bsi::ifc::prop::Name']).toBe('');
    const deltaDeleted = new Ifc5Exporter(store, null, deleted).export({
      includeGeometry: false, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([wallId]),
    }).content;
    expect(nodeByPath(deltaDeleted, guid(20))?.attributes?.['bsi::ifc::prop::Name']).toBe('');
    const reopenedDeleted = await parseFederatedIfcx([
      { name: 'base.ifcx', buffer: bytesOf(base) }, { name: 'mid.ifcx', buffer: bytesOf(mid) },
      { name: 'top.ifcx', buffer: bytesOf(top) }, { name: 'changes.ifcx', buffer: bytesOf(deltaDeleted) },
    ]);
    const deletedWall = Array.from(reopenedDeleted.entities.expressId).find((id) => reopenedDeleted.entities.getGlobalId(id) === guid(20))!;
    expect(reopenedDeleted.entities.getName(deletedWall)).toBe('');
  });

  it('IFCX: three-layer stack lets the newest Tag edit win, whether it is a property or an attribute', async () => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const base = new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const mid = overlayIfcx(guid(20), {
      'bsi::ifc::prop::Name': 'mid Name',
      'bsi::ifc::prop::Description': 'mid Description',
      'bsi::ifc::prop::ObjectType': 'mid Type',
      'bsi::ifc::prop::Tag': 'mid Tag',
    });
    const top = overlayIfcx(guid(20), { 'bsi::ifc::prop::Tag': 'top Tag', 'bsi::ifc::prop::ObjectType': null });
    const store = await readFederatedIfcx([
      { name: 'base.ifcx', text: base }, { name: 'mid.ifcx', text: mid }, { name: 'top.ifcx', text: top },
    ]);
    const wallId = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(20))!;

    const propertyThenAttribute = makeView(store, '3arg');
    propertyThenAttribute.setProperty(wallId, 'IFC Properties', 'Tag', 'first', PropertyValueType.Label);
    propertyThenAttribute.setAttribute(wallId, 'Tag', 'second');
    expect(nodeByPath(new Ifc5Exporter(store, null, propertyThenAttribute).export({ includeGeometry: false }).content, guid(20))
      ?.attributes?.['bsi::ifc::prop::Tag']).toBe('second');

    const attributeThenProperty = makeView(store, '3arg');
    attributeThenProperty.setAttribute(wallId, 'Tag', 'second');
    attributeThenProperty.setProperty(wallId, 'IFC Properties', 'Tag', 'first', PropertyValueType.Label);
    expect(nodeByPath(new Ifc5Exporter(store, null, attributeThenProperty).export({ includeGeometry: false }).content, guid(20))
      ?.attributes?.['bsi::ifc::prop::Tag']).toBe('first');
  });

  it('IFCX: undoing a later Tag attribute edit restores the earlier projected IFC Properties Tag', async () => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const store = await readIfcx(new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content);
    const wallId = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(20))!;
    const view = makeView(store, '3arg');
    view.setProperty(wallId, 'IFC Properties', 'Tag', 'A', PropertyValueType.Label);
    view.setAttribute(wallId, 'Tag', 'B');
    const attributeEdit = view.getMutationsForEntity(wallId).find((row) => row.type === 'UPDATE_ATTRIBUTE' && row.attributeName === 'Tag' && !row.undone)!;
    view.replayRecord(attributeEdit, 'undo', () => {
      if (attributeEdit.oldValue == null) view.removeAttributeMutation(wallId, 'Tag');
      else view.setAttribute(wallId, 'Tag', String(attributeEdit.oldValue), undefined, true);
    });
    expect(view.getMutationsForEntity(wallId).some((row) => row.id === attributeEdit.id && row.undone)).toBe(true);
    expect(nodeByPath(new Ifc5Exporter(store, null, view).export({ includeGeometry: false }).content, guid(20))
      ?.attributes?.['bsi::ifc::prop::Tag']).toBe('A');
  });

  it('IFCX: deleting the projected IFC Properties set clears the projected root fields', async () => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const exported = new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const store = await readIfcx(exported);
    const wallId = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(20))!;
    const view = makeView(store, '3arg');
    view.deletePropertySet(wallId, 'IFC Properties');

    const full = new Ifc5Exporter(store, null, view).export({ includeGeometry: false }).content;
    const fullWall = nodeByPath(full, guid(20))?.attributes ?? {};
    expect(fullWall['bsi::ifc::prop::Name']).toBe('');
    expect(fullWall['bsi::ifc::prop::Description']).toBeUndefined();
    expect(fullWall['bsi::ifc::prop::ObjectType']).toBeUndefined();
    expect(fullWall['bsi::ifc::prop::Tag']).toBeUndefined();

    const delta = new Ifc5Exporter(store, null, view).export({
      includeGeometry: false, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([wallId]),
    }).content;
    const deltaWall = nodeByPath(delta, guid(20))?.attributes ?? {};
    expect(deltaWall['bsi::ifc::prop::Name']).toBe('');
    expect(deltaWall['bsi::ifc::prop::Description']).toBeNull();
    expect(deltaWall['bsi::ifc::prop::ObjectType']).toBeNull();
    expect(deltaWall['bsi::ifc::prop::Tag']).toBeNull();

    const reopened = await parseFederatedIfcx([
      { name: 'base.ifcx', buffer: bytesOf(exported) }, { name: 'changes.ifcx', buffer: bytesOf(delta) },
    ]);
    const reopenedWall = Array.from(reopened.entities.expressId).find((id) => reopened.entities.getGlobalId(id) === guid(20))!;
    expect(reopened.entities.getName(reopenedWall)).toBe('');
    expect(reopened.entities.getDescription(reopenedWall) || '').toBe('');
    expect(reopened.entities.getObjectType(reopenedWall) || '').toBe('');
  });

  it('IFCX: deleting projected IFC Properties after a Tag member edit drops both the edit and the source Tag', async () => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const store = await readIfcx(new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content);
    const wallId = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(20))!;
    const view = makeView(store, '3arg');
    view.setProperty(wallId, 'IFC Properties', 'Tag', 'edited Tag', PropertyValueType.Label);
    view.deletePropertySet(wallId, 'IFC Properties');
    const full = new Ifc5Exporter(store, null, view).export({ includeGeometry: false }).content;
    expect(nodeByPath(full, guid(20))?.attributes?.['bsi::ifc::prop::Tag']).toBeUndefined();
    const delta = new Ifc5Exporter(store, null, view).export({
      includeGeometry: false, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([wallId]),
    }).content;
    expect(nodeByPath(delta, guid(20))?.attributes?.['bsi::ifc::prop::Tag']).toBeNull();
  });

  it('IFCX: undoing a projected IFC Properties set deletion still lets a later Name deletion clear the root Name', async () => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const store = await readIfcx(new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content);
    const wallId = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(20))!;
    const view = makeView(store, '3arg');
    const deletion = view.deletePropertySet(wallId, 'IFC Properties');
    view.replayRecord(deletion, 'undo', () => view.restoreSetOverlay(deletion.setOverlay!.before));
    expect(view.getMutationsForEntity(wallId).some((row) => row.id === deletion.id && row.undone)).toBe(true);
    expect(view.deleteProperty(wallId, 'IFC Properties', 'Name')).not.toBeNull();
    expect(nodeByPath(new Ifc5Exporter(store, null, view).export({ includeGeometry: false }).content, guid(20))
      ?.attributes?.['bsi::ifc::prop::Name']).toBe('');
  });

  it('IFCX: a changes-only move of a layer-1 wall nulls the old parent child entry', async () => {
    const twoStoreys = ROOT_ATTRS_STEP
      .replace("#10=IFCBUILDINGSTOREY('" + guid(10) + "',$,'Level 1','First floor','Storey type',$,$,'Ground Floor',.ELEMENT.,0.);",
        "#10=IFCBUILDINGSTOREY('" + guid(10) + "',$,'Level 1','First floor','Storey type',$,$,'Ground Floor',.ELEMENT.,0.);\n#12=IFCBUILDINGSTOREY('" + guid(12) + "',$,'Level 2',$,$,$,$,$,.ELEMENT.,0.);")
      .replace("#11=IFCRELAGGREGATES('" + guid(11) + "',$,$,$,#1,(#10));",
        "#11=IFCRELAGGREGATES('" + guid(11) + "',$,$,$,#1,(#10,#12));")
      .replace("#20=IFCWALL('" + guid(20) + "',$,'Wall 1','An external wall','WallTypeA',$,$,'W-01',.STANDARD.);\n#21=IFCRELCONTAINEDINSPATIALSTRUCTURE('" + guid(21) + "',$,$,$,(#20),#10);", '');
    const layer0 = new Ifc5Exporter(await new IfcParser().parseColumnar(bytesOf(twoStoreys), { disableWorkerScan: true }))
      .export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const layer0Doc = JSON.parse(layer0) as IfcxFile;
    const storeyA = layer0Doc.data.find((n) => n.path === guid(10))!;
    const layer1 = JSON.stringify({
      header: layer0Doc.header, imports: [], schemas: {},
      data: [
        { path: guid(10), children: { ...storeyA.children, [`Wall_${guid(20)}`]: guid(20) } },
        {
          path: guid(20),
          attributes: {
            'bsi::ifc::class': { code: 'IfcWall', uri: 'https://identifier.buildingsmart.org/uri/buildingsmart/ifc/5/class/IfcWall' },
            'bsi::ifc::prop::Name': 'Wall 1',
            'bsi::ifc::prop::Tag': 'W-01',
          },
        },
      ],
    });
    const store = await readFederatedIfcx([{ name: 'base.ifcx', text: layer0 }, { name: 'wall.ifcx', text: layer1 }]);
    const wallId = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(20));
    const storeyB = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(12));
    expect(wallId, `wall missing; ids=${[...store.entities.expressId].join(',')}`).toBeDefined();
    expect(storeyB).toBeDefined();
    if (wallId === undefined || storeyB === undefined) throw new Error('federated wall or storey missing');
    const view = makeView(store, '3arg');
    view.setExpressIdWatermark(100);
    view.createEntity('IFCRELCONTAINEDINSPATIALSTRUCTURE', [guid(90), null, null, null, [`#${wallId}`], `#${storeyB}`]);

    const delta = new Ifc5Exporter(store, null, view).export({
      includeGeometry: false, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([wallId]),
    }).content;
    const deltaDoc = JSON.parse(delta) as IfcxFile;
    expect(deltaDoc.data.find((node) => node.path === guid(10))?.children?.[`Wall_${guid(20)}`]).toBeNull();
    const composed = composeIfcx({
      ...layer0Doc,
      data: [...layer0Doc.data, ...(JSON.parse(layer1) as IfcxFile).data, ...deltaDoc.data],
    });
    const childPaths = (path: string): string[] => [...(composed.get(path)?.children.values() ?? [])].map((child) => child.path);
    expect(childPaths(guid(10))).not.toContain(guid(20));
    expect(childPaths(guid(12))).toContain(guid(20));
  });
});

describe('#15115: IFCX export includes type-owned property sets (IfcTypeObject.HasPropertySets)', () => {
  it.each(['none', 'bare', '2arg', '3arg'] as const)('exports HasPropertySets on IfcWallType with view mode = %s', async (mode) => {
    const store = await new IfcParser().parseColumnar(bytesOf(TYPE_PSETS_STEP), { disableWorkerScan: true });
    const view = mode === 'none' ? undefined : makeView(store, mode);
    const result = new Ifc5Exporter(store, null, view).export({
      onlyTreeEntities: false,
      onlyKnownProperties: false,
      includeGeometry: false,
    });

    const typeAttrs = nodeByPath(result.content, guid(50))?.attributes ?? {};
    expect(typeAttrs['bsi::ifc::prop::Description']).toBe('Type description');
    expect(typeAttrs['bsi::ifc::prop::Tag']).toBe('WT-200');
    expect(typeAttrs['bsi::ifc::v5a::Pset_WallCommon::FireRating']).toEqual({ type: 'IfcText', value: 'EI60' });
    expect(typeAttrs['bsi::ifc::v5a::Qto_WallBaseQuantities::Width']).toEqual({ type: 'IfcQuantityLength', value: 0.2, unit: 'm' });
    expect(result.stats.propertyCount).toBe(1);
  });

  it.each([false, true])('refuses a blind rename of an IfcWallType property, late reader = %s (#14977)', async (lateReader) => {
    const store = await new IfcParser().parseColumnar(bytesOf(TYPE_PSETS_STEP), { disableWorkerScan: true });
    const view = makeView(store, 'bare');
    const psetName = 'Pset_WallCommon';
    view.setProperty(50, psetName, 'FireRating', 'EI90', PropertyValueType.Label);
    view.renameProperty([50], { psetName, propName: 'FireRating' }, { psetName, propName: 'Rating' });
    if (lateReader) view.setOnDemandExtractor((id, current = view, occurrence = id) => extractPropertiesOnDemand(store, id, current, occurrence));
    const exporter = new Ifc5Exporter(store, null, view);
    expect(() => exporter.export({ onlyTreeEntities: false, onlyKnownProperties: false, includeGeometry: false }))
      .toThrow('Cannot export the rename of "Pset_WallCommon.FireRating" on #50');
  });

  it('honors session property edits, deletions, creates, and raw HasPropertySets edits on a type', async () => {
    const store = await new IfcParser().parseColumnar(bytesOf(TYPE_PSETS_STEP), { disableWorkerScan: true });
    const opts = { onlyTreeEntities: false, onlyKnownProperties: false, includeGeometry: false };

    // 1. Edit property + create new pset
    const editedView = makeView(store, '2arg');
    editedView.setProperty(50, 'Pset_WallCommon', 'FireRating', 'EI90', PropertyValueType.Label);
    editedView.createPropertySet(50, 'Pset_CustomType', [{ name: 'Acoustic', value: '52 dB', type: PropertyValueType.Label }]);
    const edited = new Ifc5Exporter(store, null, editedView).export(opts);
    const editedAttrs = nodeByPath(edited.content, guid(50))?.attributes ?? {};
    expect(editedAttrs['bsi::ifc::v5a::Pset_WallCommon::FireRating']).toEqual({ type: 'IfcLabel', value: 'EI90' });
    expect(editedAttrs['bsi::ifc::v5a::Pset_CustomType::Acoustic']).toEqual({ type: 'IfcLabel', value: '52 dB' });

    // applyMutations: false restores original value and omits created pset
    const raw = new Ifc5Exporter(store, null, editedView).export({ ...opts, applyMutations: false });
    const rawAttrs = nodeByPath(raw.content, guid(50))?.attributes ?? {};
    expect(rawAttrs['bsi::ifc::v5a::Pset_WallCommon::FireRating']).toEqual({ type: 'IfcText', value: 'EI60' });
    expect(rawAttrs['bsi::ifc::v5a::Pset_CustomType::Acoustic']).toBeUndefined();

    // 2. Delete property (must not reappear)
    const delPropView = makeView(store, '3arg');
    expect(delPropView.deleteProperty(50, 'Pset_WallCommon', 'FireRating')).not.toBeNull();
    const delPropAttrs = nodeByPath(new Ifc5Exporter(store, null, delPropView).export(opts).content, guid(50))?.attributes ?? {};
    expect(delPropAttrs['bsi::ifc::v5a::Pset_WallCommon::FireRating']).toBeUndefined();

    // 3. Delete entire property set (must not reappear)
    const delSetView = makeView(store, '3arg');
    delSetView.deletePropertySet(50, 'Pset_WallCommon');
    const delSetAttrs = nodeByPath(new Ifc5Exporter(store, null, delSetView).export(opts).content, guid(50))?.attributes ?? {};
    expect(delSetAttrs['bsi::ifc::v5a::Pset_WallCommon::FireRating']).toBeUndefined();

    // 4. Clear HasPropertySets slot 5 directly via positional mutation
    const slotView = makeView(store, '3arg');
    slotView.setPositionalAttribute(50, 5, null);
    const slotAttrs = nodeByPath(new Ifc5Exporter(store, null, slotView).export(opts).content, guid(50))?.attributes ?? {};
    expect(slotAttrs['bsi::ifc::v5a::Pset_WallCommon::FireRating']).toBeUndefined();

    // 5. Tombstone the property set entity itself
    const tombView = makeView(store, '3arg');
    tombView.deleteEntity(53);
    const tombAttrs = nodeByPath(new Ifc5Exporter(store, null, tombView).export(opts).content, guid(50))?.attributes ?? {};
    expect(tombAttrs['bsi::ifc::v5a::Pset_WallCommon::FireRating']).toBeUndefined();
  });

  it('deduplicates a set reached via both HasPropertySets and IfcRelDefinesByProperties while keeping distinct sets', async () => {
    const step = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('dedup.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#20=IFCWALL('${guid(20)}',$,'Wall 1',$,$,$,$,$,$);
#50=IFCWALLTYPE('${guid(50)}',$,'Basic Wall',$,$,(#53,#61),$,$,$,.STANDARD.);
#53=IFCPROPERTYSET('${guid(53)}',$,'Pset_WallCommon',$,(#54,#55));
#54=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('EI60'),$);
#55=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.T.),$);
#56=IFCRELDEFINESBYPROPERTIES('${guid(56)}',$,$,$,(#50),#53);
#57=IFCPROPERTYSET('${guid(57)}',$,'Pset_Extra',$,(#58));
#58=IFCPROPERTYSINGLEVALUE('Code',$,IFCLABEL('A1'),$);
#59=IFCRELDEFINESBYPROPERTIES('${guid(59)}',$,$,$,(#50),#57);
#60=IFCRELDEFINESBYTYPE('${guid(60)}',$,$,$,(#20),#50);
#61=IFCPROPERTYSET('${guid(61)}',$,'Pset_OwnOnly',$,(#62));
#62=IFCPROPERTYSINGLEVALUE('Series',$,IFCLABEL('S1'),$);
ENDSEC;
END-ISO-10303-21;`;
    const store = await new IfcParser().parseColumnar(bytesOf(step), { disableWorkerScan: true });
    for (const view of [undefined, makeView(store, '2arg'), makeView(store, '3arg')]) {
      const result = new Ifc5Exporter(store, null, view).export({
        onlyTreeEntities: false,
        onlyKnownProperties: false,
        includeGeometry: false,
      });
      const attrs = nodeByPath(result.content, guid(50))?.attributes ?? {};
      expect(attrs['bsi::ifc::v5a::Pset_WallCommon::FireRating']).toEqual({ type: 'IfcText', value: 'EI60' });
      expect(attrs['bsi::ifc::prop::IsExternal']).toBe(true);
      expect(attrs['bsi::ifc::v5a::Pset_Extra::Code']).toEqual({ type: 'IfcText', value: 'A1' });
      expect(attrs['bsi::ifc::v5a::Pset_OwnOnly::Series']).toEqual({ type: 'IfcText', value: 'S1' });
      expect(result.stats.propertyCount).toBe(4);
      expect(result.stats.propertyCollisions).toEqual([]);
    }
  });

  it.each(['IFC4', 'IFC5', 'IFC5_DEV'])('#15115 converts STEP type properties and quantities from millimetres (%s)', async schema => {
    const step = TYPE_PSETS_STEP.replace("FILE_SCHEMA(('IFC4'))", `FILE_SCHEMA(('${schema}'))`)
      .replace('.LENGTHUNIT.,$,.METRE.', '.LENGTHUNIT.,.MILLI.,.METRE.')
      .replace("'FireRating',$,IFCLABEL('EI60')", "'Height',$,IFCLENGTHMEASURE(500.)")
      .replace("'Width',$,$,0.2", "'Width',$,$,200.");
    const store = await new IfcParser().parseColumnar(bytesOf(step), { disableWorkerScan: true });
    const full = new Ifc5Exporter(store).export({ onlyTreeEntities: false, onlyKnownProperties: false, includeGeometry: false });
    const attrs = nodeByPath(full.content, guid(50))?.attributes;
    expect(attrs).toMatchObject({
      'bsi::ifc::v5a::Pset_WallCommon::Height': { type: 'IfcLengthMeasure', value: 0.5, unit: 'm' },
      'bsi::ifc::prop::Height': 0.5,
      'bsi::ifc::v5a::Qto_WallBaseQuantities::Width': { type: 'IfcQuantityLength', value: 0.2, unit: 'm' },
    });
  });

  it('#15115 preserves empty STEP root text, distinguishes $ and clears only edited fields', async () => {
    const step = ROOT_ATTRS_STEP.replace('An external wall', '').replace('WallTypeA', '').replace('W-01', '')
      .replace('Ground Floor', '').replace("'First floor'", '$');
    const store = await new IfcParser().parseColumnar(bytesOf(step), { disableWorkerScan: true });
    const options = { includeGeometry: false, onlyKnownProperties: false };
    const view = makeView(store, '3arg');
    const full = new Ifc5Exporter(store).export(options).content;
    expect(nodeByPath(full, guid(20))?.attributes).toMatchObject({
      'bsi::ifc::prop::Description': '', 'bsi::ifc::prop::ObjectType': '', 'bsi::ifc::prop::Tag': '',
    });
    const level = nodeByPath(full, guid(10))?.attributes;
    expect(level?.['bsi::ifc::prop::LongName']).toBe('');
    expect(level).not.toHaveProperty('bsi::ifc::prop::Description');
    view.setAttribute(20, 'Description', '');
    view.setPositionalAttribute(20, 7, '$');
    const exporter = new Ifc5Exporter(store, null, view);
    const edited = nodeByPath(exporter.export(options).content, guid(20))?.attributes;
    expect(edited).not.toHaveProperty('bsi::ifc::prop::Description');
    expect(edited).not.toHaveProperty('bsi::ifc::prop::Tag');
    expect(edited?.['bsi::ifc::prop::ObjectType']).toBe('');
    const delta = exporter.export({ ...options, changesOnly: true }).content;
    expect(nodeByPath(delta, guid(20))?.attributes).toMatchObject({
      'bsi::ifc::prop::Description': null, 'bsi::ifc::prop::Tag': null,
    });
  });

  it('converts measure properties on a type to SI via its elements project and reports unreadable units', async () => {
    const stepWithUnits = (unitLine: string): string => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('type-units.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,#3);
#90=${unitLine};
#3=IFCUNITASSIGNMENT((#90));
#10=IFCBUILDINGSTOREY('${guid(10)}',$,'Level 1',$,$,$,$,$,.ELEMENT.,0.);
#11=IFCRELAGGREGATES('${guid(11)}',$,$,$,#1,(#10));
#20=IFCWALL('${guid(20)}',$,'Wall 1',$,$,$,$,$,$);
#21=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(21)}',$,$,$,(#20),#10);
#50=IFCWALLTYPE('${guid(50)}',$,'Basic Wall',$,$,(#53),$,$,$,.STANDARD.);
#53=IFCPROPERTYSET('${guid(53)}',$,'Pset_Mine',$,(#54,#55));
#54=IFCPROPERTYSINGLEVALUE('Thickness',$,IFCLENGTHMEASURE(250.),$);
#55=IFCPROPERTYSINGLEVALUE('Height',$,IFCLENGTHMEASURE(3000.),$);
#56=IFCRELDEFINESBYTYPE('${guid(56)}',$,$,$,(#20),#50);
ENDSEC;
END-ISO-10303-21;`;

    const mmStore = await new IfcParser().parseColumnar(bytesOf(stepWithUnits('IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)')), { disableWorkerScan: true });
    const full = new Ifc5Exporter(mmStore).export({ onlyTreeEntities: false, onlyKnownProperties: false, includeGeometry: false });
    const attrs = nodeByPath(full.content, guid(50))?.attributes ?? {};
    expect(attrs['bsi::ifc::v5a::Pset_Mine::Thickness']).toEqual({ type: 'IfcLengthMeasure', value: 0.25, unit: 'm' });
    expect(attrs['bsi::ifc::v5a::Pset_Mine::Height']).toEqual({ type: 'IfcLengthMeasure', value: 3, unit: 'm' });
    expect(attrs['bsi::ifc::prop::Height']).toBe(3);
    expect(full.stats.propertiesLeftOut).toEqual([]);

    // Editing project length prefix re-reads the type's HasPropertySets records (#14990)
    const editedView = makeView(mmStore, '2arg');
    editedView.setPositionalAttribute(90, 2, '.CENTI.');
    const edited = new Ifc5Exporter(mmStore, null, editedView).export({ onlyTreeEntities: false, onlyKnownProperties: false, includeGeometry: false });
    const editedAttrs = nodeByPath(edited.content, guid(50))?.attributes ?? {};
    expect(editedAttrs['bsi::ifc::v5a::Pset_Mine::Thickness']).toEqual({ type: 'IfcLengthMeasure', value: 2.5, unit: 'm' });
    expect(editedAttrs['bsi::ifc::prop::Height']).toBe(30);

    // Unreadable unit leaves the type's measures out and reports them
    const badStore = await new IfcParser().parseColumnar(bytesOf(stepWithUnits("IFCCONTEXTDEPENDENTUNIT($,.LENGTHUNIT.,'ell')")), { disableWorkerScan: true });
    const bad = new Ifc5Exporter(badStore).export({ onlyTreeEntities: false, onlyKnownProperties: false, includeGeometry: false });
    expect(bad.stats.propertiesLeftOut).toEqual([
      { entityId: 50, setName: 'Pset_Mine', propertyName: 'Thickness', reason: 'unknown-unit' },
      { entityId: 50, setName: 'Pset_Mine', propertyName: 'Height', reason: 'unknown-unit' },
    ]);
  });

  it.each(['bare', '3arg'] as const)('changesOnly emits null for deleted type properties and preserves untouched ones (view = %s)', async (mode) => {
    const store = await new IfcParser().parseColumnar(bytesOf(TYPE_PSETS_STEP), { disableWorkerScan: true });
    const baseIfcx = new Ifc5Exporter(store).export({ onlyTreeEntities: false, onlyKnownProperties: false, includeGeometry: false }).content;
    const view = makeView(store, mode);
    if (mode === 'bare') {
      // Bare view edits HasPropertySets directly (drops #53, keeps #51) and clears Description
      view.setPositionalAttribute(50, 5, ['#51']);
      view.setAttribute(50, 'Description', '');
    } else {
      expect(view.deleteProperty(50, 'Pset_WallCommon', 'FireRating')).not.toBeNull();
    }

    const changes = new Ifc5Exporter(store, null, view).export({
      onlyTreeEntities: false,
      onlyKnownProperties: false,
      includeGeometry: false,
      changesOnly: true,
      visibleOnly: true,
      isolatedEntityIds: new Set([50]),
    }).content;

    const delta = nodeByPath(changes, guid(50))?.attributes ?? {};
    expect(delta['bsi::ifc::v5a::Pset_WallCommon::FireRating']).toBeNull();
    if (mode === 'bare') {
      expect(delta['bsi::ifc::prop::Description']).toBeNull();
    } else {
      expect(delta['bsi::ifc::prop::Description']).toBe('Type description');
    }
    // Untouched quantity from HasPropertySets stays intact
    expect(delta['bsi::ifc::v5a::Qto_WallBaseQuantities::Width']).toEqual({ type: 'IfcQuantityLength', value: 0.2, unit: 'm' });

    const [under, over] = [baseIfcx, changes].map((text) => JSON.parse(text) as IfcxFile);
    const composed = composeIfcx({ ...under, data: [...under.data, ...over.data] });
    expect(composed.get(guid(50))!.attributes.has('bsi::ifc::v5a::Pset_WallCommon::FireRating')).toBe(false);
    expect(composed.get(guid(50))!.attributes.get('bsi::ifc::v5a::Qto_WallBaseQuantities::Width')).toEqual({ type: 'IfcQuantityLength', value: 0.2, unit: 'm' });
  });

  it('IFCX: deleting projected IFC Properties writes an empty Name that a reader keeps', async () => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const exported = new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const store = await readIfcx(exported);
    const wallId = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(20))!;
    expect(store.entities.getName(wallId)).toBe('Wall 1');
    const view = makeView(store, '3arg');
    view.deletePropertySet(wallId, 'IFC Properties');
    const full = new Ifc5Exporter(store, null, view).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    expect(nodeByPath(full, guid(20))?.attributes?.['bsi::ifc::prop::Name']).toBe('');
    const reopened = await readIfcx(full);
    const reopenedWall = Array.from(reopened.entities.expressId).find((id) => reopened.entities.getGlobalId(id) === guid(20))!;
    expect(reopened.entities.getName(reopenedWall)).toBe('');
    const again = new Ifc5Exporter(reopened).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    expect(nodeByPath(again, guid(20))?.attributes?.['bsi::ifc::prop::Name']).toBe('');
    const againStore = await readIfcx(again);
    const againWall = Array.from(againStore.entities.expressId).find((id) => againStore.entities.getGlobalId(id) === guid(20))!;
    expect(againStore.entities.getName(againWall)).toBe('');
  });

  it('IFCX: a new IFC Properties set after a Tag attribute edit writes the set Tag', async () => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const store = await readIfcx(new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content);
    const wallId = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(20))!;
    const view = makeView(store, '3arg');
    view.setAttribute(wallId, 'Tag', 'B');
    view.createPropertySet(wallId, 'IFC Properties', [{ name: 'Tag', value: 'C', type: PropertyValueType.Label }]);
    expect(nodeByPath(new Ifc5Exporter(store, null, view).export({ includeGeometry: false, onlyKnownProperties: false }).content, guid(20))
      ?.attributes?.['bsi::ifc::prop::Tag']).toBe('C');
  });

  it('IFCX: undoing a new IFC Properties set after a Tag attribute edit restores the attribute Tag', async () => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const store = await readIfcx(new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content);
    const wallId = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(20))!;
    const view = makeView(store, '3arg');
    view.setAttribute(wallId, 'Tag', 'B');
    const created = view.createPropertySet(wallId, 'IFC Properties', [{ name: 'Tag', value: 'C', type: PropertyValueType.Label }]);
    view.replayRecord(created, 'undo', () => view.restoreSetOverlay(created.setOverlay!.before));
    expect(view.getMutationsForEntity(wallId).some((row) => row.id === created.id && row.undone)).toBe(true);
    expect(nodeByPath(new Ifc5Exporter(store, null, view).export({ includeGeometry: false, onlyKnownProperties: false }).content, guid(20))
      ?.attributes?.['bsi::ifc::prop::Tag']).toBe('B');
  });

  it('IFCX: a new IFC Properties set after a Name attribute edit writes the set Name', async () => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const store = await readIfcx(new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content);
    const wallId = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(20))!;
    const view = makeView(store, '3arg');
    view.setAttribute(wallId, 'Name', 'B');
    view.createPropertySet(wallId, 'IFC Properties', [{ name: 'Name', value: 'C', type: PropertyValueType.Label }]);
    expect(nodeByPath(new Ifc5Exporter(store, null, view).export({ includeGeometry: false, onlyKnownProperties: false }).content, guid(20))
      ?.attributes?.['bsi::ifc::prop::Name']).toBe('C');
  });

  it('IFCX: the public federated store path exports a top-layer Tag edit and a null Tag', async () => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const baseIfcx = new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const edited = await readFederatedIfcx([
      { name: 'base.ifcx', text: baseIfcx },
      { name: 'over.ifcx', text: overlayIfcx(guid(20), { 'bsi::ifc::prop::Tag': 'W-B' }) },
    ]);
    expect(nodeByPath(new Ifc5Exporter(edited).export({ includeGeometry: false, onlyKnownProperties: false }).content, guid(20))
      ?.attributes?.['bsi::ifc::prop::Tag']).toBe('W-B');
    const cleared = await readFederatedIfcx([
      { name: 'base.ifcx', text: baseIfcx },
      { name: 'null.ifcx', text: overlayIfcx(guid(20), { 'bsi::ifc::prop::Tag': null }) },
    ]);
    expect(nodeByPath(new Ifc5Exporter(cleared).export({ includeGeometry: false, onlyKnownProperties: false }).content, guid(20))
      ?.attributes?.['bsi::ifc::prop::Tag']).toBeUndefined();
  });

  it.each([
    [42, 42],
    [true, true],
    [{ type: 'IfcIdentifier', value: 'W-01' }, 'W-01'],
  ] as const)('IFCX: a flat Tag that is not text stays a property, and deleting it removes it (%j)', async (flat, kept) => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const doc = JSON.parse(new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content) as IfcxFile;
    const wall = doc.data.find((node) => node.path === guid(20))!;
    wall.attributes = { ...wall.attributes, 'bsi::ifc::prop::Tag': flat };
    const source = JSON.stringify(doc);
    const store = await readIfcx(source);
    const wallId = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(20))!;
    const full = new Ifc5Exporter(store).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const fullTag = nodeByPath(full, guid(20))?.attributes ?? {};
    const written = fullTag['bsi::ifc::v5a::IFC Properties::Tag'] ?? fullTag['bsi::ifc::prop::Tag'];
    expect(written === kept || (typeof written === 'object' && written !== null && 'value' in written && written.value === kept)).toBe(true);

    const view = makeView(store, '3arg');
    expect(view.deleteProperty(wallId, 'IFC Properties', 'Tag')).not.toBeNull();
    const delta = new Ifc5Exporter(store, null, view).export({
      includeGeometry: false, onlyKnownProperties: false, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([wallId]),
    }).content;
    const composed = composeIfcx({
      ...(JSON.parse(source) as IfcxFile),
      data: [...(JSON.parse(source) as IfcxFile).data, ...(JSON.parse(delta) as IfcxFile).data],
    });
    expect(composed.get(guid(20))?.attributes.has('bsi::ifc::prop::Tag')).toBe(false);
    expect(composed.get(guid(20))?.attributes.has('bsi::ifc::v5a::IFC Properties::Tag')).toBe(false);
  });

  it.each([
    42,
    true,
    1.5,
    { type: 'IfcIdentifier', value: 'W-01' },
    [['W-01']],
  ] as const)('IFCX: a flat Name that is not text keeps the edited Name in changes-only (%j)', async (flat) => {
    // Once the flat Name becomes non-text the wall takes its name from its parent edge.
    const step = ROOT_ATTRS_STEP.replace('Wall 1', 'OuterWall');
    const stepStore = await new IfcParser().parseColumnar(bytesOf(step), { disableWorkerScan: true });
    const doc = JSON.parse(new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content) as IfcxFile;
    const wall = doc.data.find((node) => node.path === guid(20))!;
    wall.attributes = { ...wall.attributes, 'bsi::ifc::prop::Name': flat };
    const source = JSON.stringify(doc);
    const store = await readIfcx(source);
    const wallId = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(20));
    if (wallId === undefined) throw new Error('wall missing');

    const propertyOnly = makeView(store, '3arg');
    propertyOnly.setProperty(wallId, 'IFC Properties', 'Name', 'P', PropertyValueType.Label);
    const propertyFull = new Ifc5Exporter(store, null, propertyOnly).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const propertyDelta = new Ifc5Exporter(store, null, propertyOnly).export({
      includeGeometry: false, onlyKnownProperties: false, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([wallId]),
    }).content;
    const propertyComposed = composeIfcx({
      ...(JSON.parse(source) as IfcxFile),
      data: [...(JSON.parse(source) as IfcxFile).data, ...(JSON.parse(propertyDelta) as IfcxFile).data],
    });
    const fullAttrs = nodeByPath(propertyFull, guid(20))?.attributes;
    const composedAttrs = propertyComposed.get(guid(20))?.attributes;
    const propertyKey = 'bsi::ifc::v5a::IFC Properties::Name';
    expect(fullAttrs?.[propertyKey]).toMatchObject({ value: 'P' });
    expect(composedAttrs?.get(propertyKey)).toMatchObject({ value: 'P' });
    expect(fullAttrs?.['bsi::ifc::prop::Name']).toBe('OuterWall');
    expect(composedAttrs?.get('bsi::ifc::prop::Name')).toBe('OuterWall');

    const both = makeView(store, '3arg');
    both.setProperty(wallId, 'IFC Properties', 'Name', 'P', PropertyValueType.Label);
    both.setAttribute(wallId, 'Name', 'B');
    const bothFull = new Ifc5Exporter(store, null, both).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const bothDelta = new Ifc5Exporter(store, null, both).export({
      includeGeometry: false, onlyKnownProperties: false, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([wallId]),
    }).content;
    const bothComposed = composeIfcx({
      ...(JSON.parse(source) as IfcxFile),
      data: [...(JSON.parse(source) as IfcxFile).data, ...(JSON.parse(bothDelta) as IfcxFile).data],
    });
    expect(nodeByPath(bothFull, guid(20))?.attributes?.['bsi::ifc::prop::Name']).toBe('B');
    expect(bothComposed.get(guid(20))?.attributes.get('bsi::ifc::prop::Name')).toBe('B');

    const deletedThenNamed = makeView(store, '3arg');
    expect(deletedThenNamed.deleteProperty(wallId, 'IFC Properties', 'Name')).not.toBeNull();
    deletedThenNamed.setAttribute(wallId, 'Name', 'New');
    const namedFull = new Ifc5Exporter(store, null, deletedThenNamed).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const namedDelta = new Ifc5Exporter(store, null, deletedThenNamed).export({
      includeGeometry: false, onlyKnownProperties: false, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([wallId]),
    }).content;
    const namedComposed = composeIfcx({
      ...(JSON.parse(source) as IfcxFile),
      data: [...(JSON.parse(source) as IfcxFile).data, ...(JSON.parse(namedDelta) as IfcxFile).data],
    });
    expect(nodeByPath(namedFull, guid(20))?.attributes?.['bsi::ifc::prop::Name']).toBe('New');
    expect(namedComposed.get(guid(20))?.attributes.get('bsi::ifc::prop::Name')).toBe('New');
  });

  it('IFCX: a boolean flat Name beside a legacy name stays a property', async () => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const doc = JSON.parse(new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content) as IfcxFile;
    const wall = doc.data.find((node) => node.path === guid(20))!;
    wall.attributes = { ...wall.attributes, 'bsi::ifc::name': 'Wall', 'bsi::ifc::prop::Name': true };
    const store = await readIfcx(JSON.stringify(doc));
    const full = new Ifc5Exporter(store).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const attrs = nodeByPath(full, guid(20))?.attributes ?? {};
    const kept = attrs['bsi::ifc::v5a::IFC Properties::Name'] ?? attrs['bsi::ifc::prop::Name'];
    expect(kept === true || (typeof kept === 'object' && kept !== null && 'value' in kept && kept.value === true)).toBe(true);
  });

  it('IFCX: an empty Name stays empty on a second export with no edits', async () => {
    const store = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const first = new Ifc5Exporter(store).export({ includeGeometry: false }).content;
    const opened = await readIfcx(first);
    const wallId = Array.from(opened.entities.expressId).find((id) => opened.entities.getGlobalId(id) === guid(20));
    if (wallId === undefined) throw new Error('wall missing');
    const view = makeView(opened, '3arg');
    view.setAttribute(wallId, 'Name', '');
    const cleared = new Ifc5Exporter(opened, null, view).export({ includeGeometry: false }).content;
    const reopened = await readIfcx(cleared);
    const reopenedId = Array.from(reopened.entities.expressId).find((id) => reopened.entities.getGlobalId(id) === guid(20));
    if (reopenedId === undefined) throw new Error('wall missing after clear');
    expect(reopened.entities.getName(reopenedId)).toBe('');
    const again = new Ifc5Exporter(reopened).export({ includeGeometry: false }).content;
    const againStore = await readIfcx(again);
    const againId = Array.from(againStore.entities.expressId).find((id) => againStore.entities.getGlobalId(id) === guid(20));
    if (againId === undefined) throw new Error('wall missing after second export');
    expect(againStore.entities.getName(againId)).toBe('');
    expect(nodeByPath(again, guid(20))?.attributes?.['bsi::ifc::prop::Name']).toBe('');
  });

  it('IFCX: an empty legacy name stays empty on re-export beside a flat Name', async () => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const doc = JSON.parse(new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content) as IfcxFile;
    const storey = doc.data.find((node) => node.path === guid(10))!;
    storey.attributes = { ...storey.attributes, 'bsi::ifc::name': '', 'bsi::ifc::prop::Name': 'Level 1', 'bsi::ifc::prop::LongName': 'Ground Floor' };
    const opened = await readIfcx(JSON.stringify(doc));
    const storeyId = Array.from(opened.entities.expressId).find((id) => opened.entities.getGlobalId(id) === guid(10));
    if (storeyId === undefined) throw new Error('storey missing');
    expect(opened.entities.getName(storeyId)).toBe('');
    const again = new Ifc5Exporter(opened).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const reopened = await readIfcx(again);
    const reopenedId = Array.from(reopened.entities.expressId).find((id) => reopened.entities.getGlobalId(id) === guid(10));
    if (reopenedId === undefined) throw new Error('storey missing after re-export');
    expect(reopened.entities.getName(reopenedId)).toBe('');
  });

  it('IFCX: an empty legacy name stays empty on re-export beside a non-text flat Name', async () => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const doc = JSON.parse(new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content) as IfcxFile;
    const wall = doc.data.find((node) => node.path === guid(20))!;
    wall.attributes = { ...wall.attributes, 'bsi::ifc::name': '', 'bsi::ifc::prop::Name': true };
    const opened = await readIfcx(JSON.stringify(doc));
    const wallId = Array.from(opened.entities.expressId).find((id) => opened.entities.getGlobalId(id) === guid(20));
    if (wallId === undefined) throw new Error('wall missing');
    expect(opened.entities.getName(wallId)).toBe('');
    const again = new Ifc5Exporter(opened).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const reopened = await readIfcx(again);
    const reopenedId = Array.from(reopened.entities.expressId).find((id) => reopened.entities.getGlobalId(id) === guid(20));
    if (reopenedId === undefined) throw new Error('wall missing after re-export');
    expect(reopened.entities.getName(reopenedId)).toBe('');
  });

  it('IFCX: an untouched empty Description, ObjectType, or Tag stays written', async () => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const doc = JSON.parse(new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content) as IfcxFile;
    const wall = doc.data.find((node) => node.path === guid(20))!;
    wall.attributes = {
      ...wall.attributes,
      'bsi::ifc::prop::Description': '',
      'bsi::ifc::prop::ObjectType': '',
      'bsi::ifc::prop::Tag': '',
    };
    const source = JSON.stringify(doc);
    const store = await readIfcx(source);
    const full = new Ifc5Exporter(store).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const attrs = nodeByPath(full, guid(20))?.attributes ?? {};
    expect(attrs['bsi::ifc::prop::Description']).toBe('');
    expect(attrs['bsi::ifc::prop::ObjectType']).toBe('');
    expect(attrs['bsi::ifc::prop::Tag']).toBe('');
    const wallId = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(20));
    if (wallId === undefined) throw new Error('wall missing');
    const view = makeView(store, '3arg');
    const delta = new Ifc5Exporter(store, null, view).export({
      includeGeometry: false, onlyKnownProperties: false, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([wallId]),
    }).content;
    const composed = composeIfcx({
      ...(JSON.parse(source) as IfcxFile),
      data: [...(JSON.parse(source) as IfcxFile).data, ...(JSON.parse(delta) as IfcxFile).data],
    });
    expect(composed.get(guid(20))?.attributes.get('bsi::ifc::prop::Description')).toBe('');
    expect(composed.get(guid(20))?.attributes.get('bsi::ifc::prop::ObjectType')).toBe('');
    expect(composed.get(guid(20))?.attributes.get('bsi::ifc::prop::Tag')).toBe('');
  });

  it.each([
    ['Description', 'bsi::ifc::prop::Description'],
    ['ObjectType', 'bsi::ifc::prop::ObjectType'],
    ['Tag', 'bsi::ifc::prop::Tag'],
  ] as const)('IFCX: deleting an empty %s property removes it in full and changes-only export', async (field, key) => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const doc = JSON.parse(new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content) as IfcxFile;
    const wall = doc.data.find((node) => node.path === guid(20))!;
    wall.attributes = { ...wall.attributes, [key]: '' };
    const source = JSON.stringify(doc);
    const store = await readIfcx(source);
    const wallId = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(20));
    if (wallId === undefined) throw new Error('wall missing');

    const view = makeView(store, '3arg');
    expect(view.deleteProperty(wallId, 'IFC Properties', field)).not.toBeNull();

    const full = new Ifc5Exporter(store, null, view).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const fullAttrs = nodeByPath(full, guid(20))?.attributes ?? {};
    expect(Object.hasOwn(fullAttrs, key)).toBe(false);

    const delta = new Ifc5Exporter(store, null, view).export({
      includeGeometry: false, onlyKnownProperties: false, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([wallId]),
    }).content;
    expect(nodeByPath(delta, guid(20))?.attributes?.[key]).toBeNull();
    const composed = composeIfcx({
      ...(JSON.parse(source) as IfcxFile),
      data: [...(JSON.parse(source) as IfcxFile).data, ...(JSON.parse(delta) as IfcxFile).data],
    });
    expect(composed.get(guid(20))?.attributes.has(key)).toBe(false);
  });

  it('IFCX: deleting IFC Properties removes empty Description, ObjectType, and Tag in full and changes-only export', async () => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const doc = JSON.parse(new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content) as IfcxFile;
    const wall = doc.data.find((node) => node.path === guid(20))!;
    wall.attributes = {
      ...wall.attributes,
      'bsi::ifc::prop::Description': '',
      'bsi::ifc::prop::ObjectType': '',
      'bsi::ifc::prop::Tag': '',
    };
    const source = JSON.stringify(doc);
    const store = await readIfcx(source);
    const wallId = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(20));
    if (wallId === undefined) throw new Error('wall missing');

    const view = makeView(store, '3arg');
    view.deletePropertySet(wallId, 'IFC Properties');

    const full = new Ifc5Exporter(store, null, view).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const fullAttrs = nodeByPath(full, guid(20))?.attributes ?? {};
    expect(Object.hasOwn(fullAttrs, 'bsi::ifc::prop::Description')).toBe(false);
    expect(Object.hasOwn(fullAttrs, 'bsi::ifc::prop::ObjectType')).toBe(false);
    expect(Object.hasOwn(fullAttrs, 'bsi::ifc::prop::Tag')).toBe(false);

    const delta = new Ifc5Exporter(store, null, view).export({
      includeGeometry: false, onlyKnownProperties: false, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([wallId]),
    }).content;
    const composed = composeIfcx({
      ...(JSON.parse(source) as IfcxFile),
      data: [...(JSON.parse(source) as IfcxFile).data, ...(JSON.parse(delta) as IfcxFile).data],
    });
    expect(composed.get(guid(20))?.attributes.has('bsi::ifc::prop::Description')).toBe(false);
    expect(composed.get(guid(20))?.attributes.has('bsi::ifc::prop::ObjectType')).toBe(false);
    expect(composed.get(guid(20))?.attributes.has('bsi::ifc::prop::Tag')).toBe(false);
  });

  it('IFCX: deleting an empty LongName property removes it in full and changes-only export', async () => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const doc = JSON.parse(new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content) as IfcxFile;
    const storey = doc.data.find((node) => node.path === guid(10))!;
    storey.attributes = { ...storey.attributes, 'bsi::ifc::prop::LongName': '' };
    const source = JSON.stringify(doc);
    const store = await readIfcx(source);
    const storeyId = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(10));
    if (storeyId === undefined) throw new Error('storey missing');

    const view = makeView(store, '3arg');
    expect(view.deleteProperty(storeyId, 'IFC Properties', 'LongName')).not.toBeNull();

    const full = new Ifc5Exporter(store, null, view).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    expect(Object.hasOwn(nodeByPath(full, guid(10))?.attributes ?? {}, 'bsi::ifc::prop::LongName')).toBe(false);

    const delta = new Ifc5Exporter(store, null, view).export({
      includeGeometry: false, onlyKnownProperties: false, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([storeyId]),
    }).content;
    expect(nodeByPath(delta, guid(10))?.attributes?.['bsi::ifc::prop::LongName']).toBeNull();
    const composed = composeIfcx({
      ...(JSON.parse(source) as IfcxFile),
      data: [...(JSON.parse(source) as IfcxFile).data, ...(JSON.parse(delta) as IfcxFile).data],
    });
    expect(composed.get(guid(10))?.attributes.has('bsi::ifc::prop::LongName')).toBe(false);
  });

  it.each([
    ['Description', 'bsi::ifc::prop::Description'],
    ['ObjectType', 'bsi::ifc::prop::ObjectType'],
    ['Tag', 'bsi::ifc::prop::Tag'],
  ] as const)('IFCX: clearing an empty %s attribute removes it in full and changes-only export', async (field, key) => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const doc = JSON.parse(new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content) as IfcxFile;
    const wall = doc.data.find((node) => node.path === guid(20))!;
    wall.attributes = { ...wall.attributes, [key]: '' };
    const source = JSON.stringify(doc);
    const store = await readIfcx(source);
    const wallId = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(20));
    if (wallId === undefined) throw new Error('wall missing');

    const view = makeView(store, '3arg');
    view.setAttribute(wallId, field, '');
    const full = new Ifc5Exporter(store, null, view).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    expect(Object.hasOwn(nodeByPath(full, guid(20))?.attributes ?? {}, key)).toBe(false);

    const delta = new Ifc5Exporter(store, null, view).export({
      includeGeometry: false, onlyKnownProperties: false, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([wallId]),
    }).content;
    expect(nodeByPath(delta, guid(20))?.attributes?.[key]).toBeNull();
    const composed = composeIfcx({
      ...(JSON.parse(source) as IfcxFile),
      data: [...(JSON.parse(source) as IfcxFile).data, ...(JSON.parse(delta) as IfcxFile).data],
    });
    expect(composed.get(guid(20))?.attributes.has(key)).toBe(false);
  });

  it('IFCX: undoing deletion of an empty Tag restores the empty Tag in full and changes-only export', async () => {
    const stepStore = await new IfcParser().parseColumnar(bytesOf(ROOT_ATTRS_STEP), { disableWorkerScan: true });
    const doc = JSON.parse(new Ifc5Exporter(stepStore).export({ includeGeometry: false, onlyKnownProperties: false }).content) as IfcxFile;
    const wall = doc.data.find((node) => node.path === guid(20))!;
    wall.attributes = { ...wall.attributes, 'bsi::ifc::prop::Tag': '' };
    const source = JSON.stringify(doc);
    const store = await readIfcx(source);
    const wallId = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(20));
    if (wallId === undefined) throw new Error('wall missing');

    const view = makeView(store, '3arg');
    const deleted = view.deleteProperty(wallId, 'IFC Properties', 'Tag');
    expect(deleted).not.toBeNull();
    view.removePropertyMutation(wallId, 'IFC Properties', 'Tag');

    const full = new Ifc5Exporter(store, null, view).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    expect(nodeByPath(full, guid(20))?.attributes?.['bsi::ifc::prop::Tag']).toBe('');

    const delta = new Ifc5Exporter(store, null, view).export({
      includeGeometry: false, onlyKnownProperties: false, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([wallId]),
    }).content;
    const composed = composeIfcx({
      ...(JSON.parse(source) as IfcxFile),
      data: [...(JSON.parse(source) as IfcxFile).data, ...(JSON.parse(delta) as IfcxFile).data],
    });
    expect(composed.get(guid(20))?.attributes.get('bsi::ifc::prop::Tag')).toBe('');
  });

  it.each(['IFC5', 'IFC5_DEV'] as const)(
    'STEP with FILE_SCHEMA((%s)) exports Description, ObjectType, Tag, LongName, and HasPropertySets in full and changes-only export',
    async (schemaToken) => {
      const rootStep = ROOT_ATTRS_STEP.replace("FILE_SCHEMA(('IFC4'));", `FILE_SCHEMA(('${schemaToken}'));`);
      const store = await new IfcParser().parseColumnar(bytesOf(rootStep), { disableWorkerScan: true });
      expect(store.schemaVersion).toBe('IFC5');
      expect(store.sourceKind).toBe('step');

      const full = new Ifc5Exporter(store).export({ includeGeometry: false, onlyKnownProperties: false });
      const wall = nodeByPath(full.content, guid(20))?.attributes;
      expect(wall?.['bsi::ifc::prop::Description']).toBe('An external wall');
      expect(wall?.['bsi::ifc::prop::ObjectType']).toBe('WallTypeA');
      expect(wall?.['bsi::ifc::prop::Tag']).toBe('W-01');
      expect(nodeByPath(full.content, guid(10))?.attributes?.['bsi::ifc::prop::LongName']).toBe('Ground Floor');

      const view = makeView(store, '3arg');
      view.setAttribute(20, 'Description', 'Updated exterior wall');
      view.setAttribute(20, 'Tag', 'W-99');
      const delta = new Ifc5Exporter(store, null, view).export({
        includeGeometry: false, onlyKnownProperties: false, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([20]),
      });
      const editedWall = nodeByPath(delta.content, guid(20))?.attributes;
      expect(editedWall?.['bsi::ifc::prop::Description']).toBe('Updated exterior wall');
      expect(editedWall?.['bsi::ifc::prop::Tag']).toBe('W-99');

      view.setAttribute(20, 'Tag', '');
      const cleared = new Ifc5Exporter(store, null, view).export({
        includeGeometry: false, onlyKnownProperties: false, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([20]),
      });
      expect(nodeByPath(cleared.content, guid(20))?.attributes?.['bsi::ifc::prop::Tag']).toBeNull();

      const typeStep = TYPE_PSETS_STEP.replace("FILE_SCHEMA(('IFC4'));", `FILE_SCHEMA(('${schemaToken}'));`);
      const typeStore = await new IfcParser().parseColumnar(bytesOf(typeStep), { disableWorkerScan: true });
      expect(typeStore.schemaVersion).toBe('IFC5');
      expect(typeStore.sourceKind).toBe('step');
      const typeFull = new Ifc5Exporter(typeStore).export({ includeGeometry: false, onlyKnownProperties: false, onlyTreeEntities: false });
      const wallTypeAttrs = nodeByPath(typeFull.content, guid(50))?.attributes;
      expect(wallTypeAttrs?.['bsi::ifc::v5a::Pset_WallCommon::FireRating']).toEqual({ type: 'IfcText', value: 'EI60' });

      // A legacy/cached STEP store without `sourceKind` must still not be parsed as IFCX JSON.
      const legacyStepStore: IfcDataStore = { ...store, sourceKind: undefined };
      const legacyFull = new Ifc5Exporter(legacyStepStore).export({ includeGeometry: false, onlyKnownProperties: false });
      const legacyWall = nodeByPath(legacyFull.content, guid(20))?.attributes;
      expect(legacyWall?.['bsi::ifc::prop::Description']).toBe('An external wall');
      expect(legacyWall?.['bsi::ifc::prop::Tag']).toBe('W-01');
    },
  );

  it('default onlyTreeEntities: true omits type objects and reports edited/isolated types in leftOutElements', async () => {
    const store = await new IfcParser().parseColumnar(bytesOf(TYPE_PSETS_STEP), { disableWorkerScan: true });
    const view = makeView(store, '3arg');
    view.setProperty(50, 'Pset_WallCommon', 'FireRating', 'EI90', PropertyValueType.Label);

    const result = new Ifc5Exporter(store, null, view).export({ includeGeometry: false, onlyKnownProperties: false });
    expect(nodeByPath(result.content, guid(50))).toBeUndefined();
    expect(result.stats.leftOutElements).toContainEqual({
      entityId: 50,
      type: 'IFCWALLTYPE',
      name: 'Basic Wall 200',
      reason: 'changed-type',
    });
  });
});
