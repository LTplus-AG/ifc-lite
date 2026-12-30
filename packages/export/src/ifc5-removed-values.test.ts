/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #15040: a changes-only IFCX file, laid over its source, does not bring back what the session removed. */

import { describe, expect, it } from 'vitest';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { composeIfcx, parseFederatedIfcx, type IfcxFile } from '@ifc-lite/ifcx';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { buildIfcxDataStore, extractPropertiesOnDemand, extractQuantitiesOnDemand, IfcParser, parseIfcx, type IfcDataStore } from '@ifc-lite/parser';
import { validateIfcxFile } from './__fixtures__/ifc5-official-schemas.js';
import { Ifc5Exporter } from './ifc5-exporter.js';
import type { Ifc5ExportOptions } from './ifc5-types.js';

const guid = (n: number): string => `0${String(n).padStart(21, '0')}`;
const bytesOf = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer as ArrayBuffer;
const ALL: Ifc5ExportOptions = { onlyKnownProperties: false, onlyTreeEntities: false };

/** `Length` is a quantity of two sets and a property of a third, so its short key stands for one of them only. */
const STEP = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('o','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#20=IFCWALL('${guid(20)}',$,'wall','a wall',$,$,$,$,$);
#21=IFCWALL('${guid(21)}',$,'other','untouched',$,$,$,$,$);
#30=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('old'),$);
#31=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.T.),$);
#32=IFCPROPERTYSET('${guid(32)}',$,'Pset_WallCommon',$,(#30,#31));
#34=IFCPROPERTYSINGLEVALUE('NumberOfStoreys',$,IFCINTEGER(1234567890123456789),$);
#35=IFCPROPERTYSET('${guid(35)}',$,'Numbers',$,(#34));
#36=IFCRELDEFINESBYPROPERTIES('${guid(36)}',$,$,$,(#20,#21),#35);
#33=IFCRELDEFINESBYPROPERTIES('${guid(33)}',$,$,$,(#20,#21),#32);
#40=IFCQUANTITYLENGTH('Length',$,$,8.,$);
#41=IFCQUANTITYLENGTH('Height',$,$,3.,$);
#42=IFCELEMENTQUANTITY('${guid(42)}',$,'Qto_WallBaseQuantities',$,$,(#40,#41));
#43=IFCRELDEFINESBYPROPERTIES('${guid(43)}',$,$,$,(#20,#21),#42);
#50=IFCQUANTITYLENGTH('Length',$,$,9.,$);
#51=IFCELEMENTQUANTITY('${guid(51)}',$,'Mine',$,$,(#50));
#52=IFCRELDEFINESBYPROPERTIES('${guid(52)}',$,$,$,(#20),#51);
ENDSEC;
END-ISO-10303-21;`;

interface Source { text: string; store: IfcDataStore }
const readIfcx = async (text: string): Promise<IfcDataStore> => buildIfcxDataStore(await parseIfcx(bytesOf(text)), bytesOf(text));
async function fromStep(): Promise<Source> {
  const store = await new IfcParser().parseColumnar(bytesOf(STEP), { disableWorkerScan: true });
  return { store, text: new Ifc5Exporter(store).export(ALL).content };
}
async function fromIfcx(): Promise<Source> {
  // Reopen the IFCX export after an explicit Description edit.
  const { store } = await fromStep();
  const view = viewOf(store);
  view.setAttribute(20, 'Description', 'a wall');
  const text = new Ifc5Exporter(store, null, view).export(ALL).content;
  return { text, store: await readIfcx(text) };
}
/** A file that has only the short keys of the official schema. */
async function fromShortKeys(): Promise<Source> {
  const text = JSON.stringify({
    header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: 't' }, imports: [], schemas: {},
    data: [guid(20), guid(21)].map((path, i) => ({ path, attributes: {
      'bsi::ifc::class': { code: 'IfcWall', uri: 'x' }, 'bsi::ifc::prop::Name': i ? 'other' : 'wall', 'bsi::ifc::prop::Description': 'a wall',
      'bsi::ifc::prop::NumberOfStoreys': 'BIG', 'bsi::ifc::prop::IsExternal': true, 'bsi::ifc::prop::Length': 8, 'bsi::ifc::prop::Height': 3,
    } })),
  }).replaceAll('"BIG"', '1234567890123456789');
  return { text, store: await readIfcx(text) };
}
const SOURCES = { STEP: fromStep, IFCX: fromIfcx, 'IFCX with short keys': fromShortKeys };

/** A view that reads the sets of the file as the sessions do, or one that knows only its edits. */
function viewOf(store: IfcDataStore, configured = true): MutablePropertyView {
  const view = new MutablePropertyView(configured ? store.properties : null, 'm');
  if (configured && store.onDemandPropertyMap) view.setOnDemandExtractor((id, current = view, occurrence = id) => extractPropertiesOnDemand(store, id, current, occurrence));
  if (configured) view.setQuantityExtractor((id, current) => (store.onDemandQuantityMap ? extractQuantitiesOnDemand(store, id, current) : store.quantities.getForEntity(id)));
  return view;
}

type Tables = Pick<IfcDataStore, 'entities' | 'properties' | 'quantities'>;
/** What a reader finds on each wall. */
function walls({ entities, properties, quantities }: Tables): Record<string, unknown> {
  return Object.fromEntries([20, 21].map((n) => {
    const id = Array.from(entities.expressId).find((row) => entities.getGlobalId(row) === guid(n))!;
    return [guid(n), {
      name: entities.getName(id), description: entities.getDescription(id),
      values: [
        ...properties.getForEntity(id).flatMap(({ name, properties: rows }) => rows.map((row) => `${name}.${row.name} = ${row.value}`)),
        ...quantities.getForEntity(id).flatMap(({ name, quantities: rows }) => rows.map((row) => `${name}.${row.name} = ${row.value}`)),
      ].sort(),
    }];
  }));
}
const laidOver = async (source: string, changes: string): Promise<Record<string, unknown>> =>
  walls(await parseFederatedIfcx([{ name: 'source.ifcx', buffer: bytesOf(source) }, { name: 'changes.ifcx', buffer: bytesOf(changes) }]));

const wallOf = ({ entities }: IfcDataStore): number => Array.from(entities.expressId).find((id) => entities.getGlobalId(id) === guid(20))!;
const changesOf = (store: IfcDataStore, view: MutablePropertyView, options = ALL) =>
  new Ifc5Exporter(store, null, view).export({ ...options, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([wallOf(store)]) });
const attributesOf = (content: string): Record<string, unknown> =>
  (JSON.parse(content) as { data: { path: string; attributes?: Record<string, unknown> }[] }).data.find(({ path }) => path === guid(20))?.attributes ?? {};

const cases: Record<string, (view: MutablePropertyView, id: number, pset: string) => void> = {
  'nothing is removed': (view, id) => view.setAttribute(id, 'Name', 'renamed'),
  'a property': (view, id, pset) => view.deleteProperty(id, pset, 'IsExternal'),
  'a set of properties': (view, id, pset) => view.deletePropertySet(id, pset),
  // The reader of an IFCX file lists it under both of its keys, with every digit.
  'an integer beyond 2^53': (view, id) => { for (const set of ['Numbers', 'IFC Properties']) view.deleteProperty(id, set, 'NumberOfStoreys'); },
  'a quantity': (view, id) => view.deleteQuantity(id, 'Qto_WallBaseQuantities', 'Height'),
  'a quantity whose short key another set needs too': (view, id) => view.deleteQuantity(id, 'Qto_WallBaseQuantities', 'Length'),
  'a set of quantities': (view, id) => view.deleteQuantitySet(id, 'Qto_WallBaseQuantities'),
  'the name': (view, id) => view.setAttribute(id, 'Name', ''),
  'the description': (view, id) => view.setAttribute(id, 'Description', ''),
  'a property is removed and another one edited': (view, id, pset) => {
    view.deleteProperty(id, pset, pset === 'IFC Properties' ? 'NumberOfStoreys' : 'Note');
    view.setProperty(id, pset, 'IsExternal', false, PropertyValueType.Boolean);
  },
  'a quantity is edited': (view, id) => view.setQuantity(id, 'Qto_WallBaseQuantities', 'Height', 4, QuantityType.Length, 'm'),
  'a quantity is removed and written again': (view, id) => {
    view.deleteQuantity(id, 'Qto_WallBaseQuantities', 'Height');
    view.setQuantity(id, 'Qto_WallBaseQuantities', 'Height', 5, QuantityType.Length, 'm');
  },
};

describe('PredefinedType in changes-only IFCX layers (#15380)', () => {
  const key = 'bsi::ifc::prop::PredefinedType';
  const options = { onlyTreeEntities: false, includeGeometry: false, includeProperties: false };
  const path = guid(20);

  for (const edit of ['named', 'positional', 'untouched', 'absent'] as const) {
    it(`composes PredefinedType over the source with properties disabled (${edit})`, async () => {
      const text = JSON.stringify({
        header: { id: 'base', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: 't' },
        imports: [], schemas: { [key]: { value: { dataType: 'String', optional: true } } },
        data: [{ path, attributes: {
          'bsi::ifc::class': { code: 'IfcSlab', uri: 'x' },
          'bsi::ifc::prop::IsExternal': true,
          [key]: edit === 'absent' ? undefined : 'ROOF',
        } }],
      });
      const base: IfcxFile = JSON.parse(text);
      const store = await readIfcx(text);
      const view = viewOf(store);
      const id = wallOf(store);
      if (edit === 'positional') view.setPositionalAttribute(id, 8, null);
      else if (edit === 'untouched') view.setAttribute(id, 'Name', 'Renamed');
      else view.setAttribute(id, 'PredefinedType', '');

      const exporter = new Ifc5Exporter(store, null, view);
      const full = attributesOf(exporter.export(options).content);
      const { content } = exporter.export({ ...options, changesOnly: true });
      const delta: IfcxFile = JSON.parse(content);
      const attributes = attributesOf(content);
      expect(composeIfcx(base).get(path)?.attributes.get(key)).toBe(edit === 'absent' ? undefined : 'ROOF');
      const composed = composeIfcx({ ...base, data: [...base.data, ...delta.data] }).get(path);
      expect(full['bsi::ifc::class']).toMatchObject({ code: 'IfcSlab' });
      expect(attributes['bsi::ifc::class']).toMatchObject({ code: 'IfcSlab' });
      expect(composed?.attributes.get('bsi::ifc::prop::IsExternal')).toBe(true);
      expect(validateIfcxFile(delta, { allowNullRemovals: true })).toEqual([]);
      if (edit === 'untouched' || edit === 'absent') {
        expect(attributes).not.toHaveProperty(key);
        expect(delta.schemas).not.toHaveProperty(key);
        expect(composed?.attributes.get(key)).toBe(edit === 'untouched' ? 'ROOF' : undefined);
      } else {
        expect(full).not.toHaveProperty(key);
        expect(attributes[key]).toBeNull();
        expect(delta.schemas[key]).toMatchObject({ value: { dataType: 'String', optional: true } });
        expect(composed?.attributes.has(key)).toBe(false);
      }
    });
  }

  it('does not duplicate flat PredefinedType into synthetic IFC Properties and clears invalid source values on class-only retype (#15380)', async () => {
    const text = JSON.stringify({
      header: { id: 'base', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: 't' },
      imports: [], schemas: { [key]: { value: { dataType: 'String', optional: true } } },
      data: [{ path, attributes: {
        'bsi::ifc::class': { code: 'IfcWall', uri: 'x' },
        [key]: 'STANDARD',
      } }],
    });
    const base: IfcxFile = JSON.parse(text);
    const store = await readIfcx(text);
    const view = viewOf(store);
    const id = wallOf(store);

    // Untouched full export with onlyKnownProperties: false must keep PredefinedType only on the root key.
    const untouched = new Ifc5Exporter(store, null, view).export({ onlyTreeEntities: false, includeGeometry: false, includeProperties: true, onlyKnownProperties: false });
    const untouchedAttrs = attributesOf(untouched.content);
    expect(untouchedAttrs[key]).toBe('STANDARD');
    expect(untouchedAttrs).not.toHaveProperty('bsi::ifc::v5a::IFC Properties::PredefinedType');

    // Class-only retype to IfcSlab invalidates STANDARD in both full export and changesOnly composition.
    view.setEntityType(id, 'IfcSlab', null, 'IfcWall');
    const full = new Ifc5Exporter(store, null, view).export({ onlyTreeEntities: false, includeGeometry: false, includeProperties: true, onlyKnownProperties: false });
    expect(attributesOf(full.content)).not.toHaveProperty(key);
    expect(attributesOf(full.content)).not.toHaveProperty('bsi::ifc::v5a::IFC Properties::PredefinedType');
    const delta = new Ifc5Exporter(store, null, view).export({ onlyTreeEntities: false, includeGeometry: false, includeProperties: true, onlyKnownProperties: false, changesOnly: true });
    const deltaFile: IfcxFile = JSON.parse(delta.content);
    expect(attributesOf(delta.content)[key]).toBeNull();
    expect(validateIfcxFile(deltaFile, { allowNullRemovals: true })).toEqual([]);
    const composed = composeIfcx({ ...base, data: [...base.data, ...deltaFile.data] }).get(path);
    expect(composed?.attributes.has(key)).toBe(false);
  });
});

describe('a flat PredefinedType edited as an IFCX property (#15380)', () => {
  const key = 'bsi::ifc::prop::PredefinedType', path = guid(20);
  const set = (value: string) => (view: MutablePropertyView, id: number) => { view.setProperty(id, 'IFC Properties', 'PredefinedType', value, PropertyValueType.String); };
  const remove = (view: MutablePropertyView, id: number) => { view.deleteProperty(id, 'IFC Properties', 'PredefinedType'); };
  const named = (view: MutablePropertyView, id: number) => { view.setAttribute(id, 'PredefinedType', 'FLOOR'); };
  const retype = (view: MutablePropertyView, id: number) => { view.setEntityType(id, 'IfcCovering', 'ROOFING', 'IfcSlab'); };
  const freeText = (view: MutablePropertyView, id: number) => { view.setEntityType(id, 'IfcSlab', 'Deck', 'IfcSlab'); };
  // The value over the source, and what the layer itself has: null masks the source, undefined leaves it.
  for (const [name, edits, expected, inLayer] of [
    ['set', [set('BASESLAB')], 'BASESLAB', 'BASESLAB'],
    ['deleted', [remove], undefined, null],
    ['set to empty', [set('')], undefined, null],
    ['set after an attribute edit', [named, set('BASESLAB')], 'BASESLAB', 'BASESLAB'],
    ['deleted after an attribute edit', [named, remove], undefined, null],
    ['set before an attribute edit', [set('BASESLAB'), named], 'FLOOR', 'FLOOR'],
    ['set before a class choice', [set('BASESLAB'), retype], 'ROOFING', 'ROOFING'],
    ['set after a free text', [freeText, set('BASESLAB')], 'BASESLAB', 'BASESLAB'],
    ['set to a value the class lacks', [set('PILASTER')], 'ROOF', undefined],
  ] as const) {
    it.each([true, false])(`${name}, with only known properties: %s`, async onlyKnownProperties => {
      const text = JSON.stringify({
        header: { id: 'base', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: 't' },
        imports: [], schemas: { [key]: { value: { dataType: 'String', optional: true } } },
        data: [{ path, attributes: { 'bsi::ifc::class': { code: 'IfcSlab', uri: 'x' }, [key]: 'ROOF' } }],
      });
      const base: IfcxFile = JSON.parse(text), store = await readIfcx(text), view = viewOf(store), id = wallOf(store);
      for (const edit of edits) edit(view, id);
      const exporter = new Ifc5Exporter(store, null, view);
      const options = { onlyTreeEntities: false, includeGeometry: false, onlyKnownProperties };
      const full = exporter.export(options), changes = exporter.export({ ...options, changesOnly: true });
      const delta: IfcxFile = JSON.parse(changes.content);
      expect.soft(attributesOf(full.content)[key]).toBe(expected);
      expect.soft(attributesOf(changes.content)[key]).toBe(inLayer);
      expect.soft(composeIfcx({ ...base, data: [...base.data, ...delta.data] }).get(path)?.attributes.get(key)).toBe(expected);
      expect.soft(validateIfcxFile(delta, { allowNullRemovals: true })).toEqual([]);
      for (const content of [full.content, changes.content]) {
        expect.soft(attributesOf(content)).not.toHaveProperty('bsi::ifc::v5a::IFC Properties::PredefinedType');
        expect.soft(attributesOf(content)).not.toHaveProperty('bsi::ifc::prop::ObjectType');
      }
      expect.soft(Reflect.get(changes.stats, 'warnings')?.length ?? 0).toBe(name === 'set to a value the class lacks' ? 1 : 0);
    });
  }
});

describe('a refused PredefinedType leaves the choice to the source (#15380)', () => {
  const key = 'bsi::ifc::prop::PredefinedType', path = guid(20);
  const options = { onlyTreeEntities: false, includeGeometry: false, includeProperties: false };
  const refused = (view: MutablePropertyView, id: number) => view.setAttribute(id, 'PredefinedType', 'ROOF');
  const slot = (view: MutablePropertyView, id: number) => view.setPositionalAttribute(id, 8, '.ROOF.');
  const cleared = (view: MutablePropertyView, id: number) => view.setAttribute(id, 'PredefinedType', '');
  for (const [name, source, edit, expected, warned] of [
    ['a valid source value stays', 'NOTDEFINED', refused, 'NOTDEFINED', true],
    ['a valid source value stays after a slot edit', 'NOTDEFINED', slot, 'NOTDEFINED', true],
    ['an invalid source value goes', 'STANDARD', refused, undefined, true],
    ['a source without a value stays without', undefined, refused, undefined, true],
    ['an explicit clear removes a valid source value', 'NOTDEFINED', cleared, undefined, false],
  ] as const) {
    it(name, async () => {
      const text = JSON.stringify({
        header: { id: 'base', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: 't' },
        imports: [], schemas: { [key]: { value: { dataType: 'String', optional: true } } },
        data: [{ path, attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: 'x' }, [key]: source } }],
      });
      const base: IfcxFile = JSON.parse(text), store = await readIfcx(text), view = viewOf(store), id = wallOf(store);
      edit(view, id);
      view.setEntityType(id, 'IfcColumn', null, 'IfcWall');
      const exporter = new Ifc5Exporter(store, null, view);
      const full = exporter.export(options), changes = exporter.export({ ...options, changesOnly: true });
      const delta: IfcxFile = JSON.parse(changes.content);
      expect.soft(attributesOf(full.content)[key]).toBe(expected);
      const composed = composeIfcx({ ...base, data: [...base.data, ...delta.data] }).get(path);
      expect.soft(composed?.attributes.get(key)).toBe(expected);
      // Only a value that has to go is masked.
      expect.soft(attributesOf(changes.content)[key]).toBe(source !== undefined && expected === undefined ? null : undefined);
      for (const { stats } of [full, changes]) expect.soft(Array.isArray(Reflect.get(stats, 'warnings'))).toBe(warned);
    });
  }
});

describe('a changes-only file over its source has what a full export has (#15040)', () => {
  for (const [from, open] of Object.entries(SOURCES)) {
    const pset = from === 'IFCX with short keys' ? 'IFC Properties' : 'Pset_WallCommon';
    it.each(Object.keys(cases))(`${from}: %s`, async (name) => {
      const { store, text } = await open();
      const view = viewOf(store);
      cases[name](view, wallOf(store), pset);
      const full = walls(await readIfcx(new Ifc5Exporter(store, null, view).export(ALL).content));
      const changesContent = changesOf(store, view).content;
      const composed = await laidOver(text, changesContent);
      expect(composed).toEqual(full);
      if (name === 'the name' || (name === 'a set of properties' && pset === 'IFC Properties')) {
        const fullWall = full[guid(20)] as { name: string; values: string[] };
        const composedWall = composed[guid(20)] as { name: string; values: string[] };
        expect(fullWall.name).toBe('');
        expect(composedWall.name).toBe('');
        if (pset === 'IFC Properties') {
          expect(fullWall.values).toContain('IFC Properties.Name = ');
          expect(composedWall.values).toContain('IFC Properties.Name = ');
        }
      }
      // Independent payload assertions for property/set deletions so the test does not rely solely on the full-export oracle.
      if (name === 'a property' || name === 'a set of properties' || name === 'a property is removed and another one edited') {
        const w20 = composed[guid(20)] as { values: string[] };
        const w21 = composed[guid(21)] as { values: string[] };
        const sibling = pset === 'IFC Properties' ? 'IFC Properties.NumberOfStoreys = 1234567890123456789' : 'Pset_WallCommon.Note = old';
        if (name === 'a property' || name === 'a set of properties') {
          expect(w20.values).not.toContain(`${pset}.IsExternal = true`);
          expect(w21.values).toContain(`${pset}.IsExternal = true`);
        }
        if (name === 'a set of properties' || name === 'a property is removed and another one edited') {
          expect(w20.values).not.toContain(sibling);
          expect(w21.values).toContain(sibling);
        }
        if (name === 'a property is removed and another one edited') {
          expect(w20.values).toContain(`${pset}.IsExternal = false`);
          expect(w21.values).toContain(`${pset}.IsExternal = true`);
        }
      }
    });
  }

  it.each(Object.keys(SOURCES))('%s: an edit without a removal states none', async (from) => {
    const { store } = await SOURCES[from as keyof typeof SOURCES]();
    const view = viewOf(store);
    view.setAttribute(wallOf(store), 'Name', 'renamed');
    expect(Object.values(attributesOf(changesOf(store, view).content))).not.toContain(null);
  });

  it.each(Object.keys(SOURCES))('%s: a view that knows only its edits removes what it was told to, and nothing else', async (from) => {
    const { store, text } = await SOURCES[from as keyof typeof SOURCES]();
    const view = viewOf(store, false);
    view.setAttribute(wallOf(store), 'Description', '');
    const changes = changesOf(store, view).content;
    const over = await laidOver(text, changes);
    const source = walls(await readIfcx(text));
    const wall = source[guid(20)] as { values: string[] };
    // The same IFCX key supplies the entity description and its property row (#14977).
    const descriptionRow = 'IFC Properties.Description = a wall';
    expect(wall.values).toContain(descriptionRow);
    expect(attributesOf(changes)['bsi::ifc::prop::Description']).toBeNull();
    const values = wall.values.filter((value) => value !== descriptionRow);
    expect(over).toEqual({ ...source, [guid(20)]: { ...wall, description: '', values } });
  });

  it('removes a value under each key the source can have for it', async () => {
    const { store } = await fromStep();
    const view = viewOf(store);
    view.deleteQuantity(20, 'Qto_WallBaseQuantities', 'Height');
    for (const onlyKnownProperties of [true, false]) {
      expect(attributesOf(changesOf(store, view, { ...ALL, onlyKnownProperties }).content)).toMatchObject({
        'bsi::ifc::prop::Height': null, 'bsi::ifc::v5a::Qto_WallBaseQuantities::Height': null,
      });
    }
  });

  it('a full export and one without the edits have no removals', async () => {
    const { store } = await fromStep();
    const view = viewOf(store);
    view.deleteQuantitySet(20, 'Qto_WallBaseQuantities');
    view.setAttribute(20, 'Description', '');
    expect(new Ifc5Exporter(store, null, view).export(ALL).content).not.toContain('null');
    expect(Object.values(attributesOf(changesOf(store, view, { ...ALL, applyMutations: false }).content))).not.toContain(null);
  });

  it('a new element has nothing to remove', async () => {
    const { store } = await fromStep();
    const view = viewOf(store);
    view.setExpressIdWatermark(100);
    const { expressId } = view.createEntity('IFCWALL', [guid(90), null, 'new', null, null, null, null, null, null]);
    const { content } = new Ifc5Exporter(store, null, view).export({ ...ALL, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([expressId]) });
    expect(content).toContain(guid(90));
    expect(content).not.toContain('null');
  });

  it('clearing the name of a spatial container overrides the spatial-tree fallback (#15040)', async () => {
    const spatialStep = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('o','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#10=IFCBUILDINGSTOREY('${guid(10)}',$,'Level 1',$,$,$,$,$,.ELEMENT.,0.);
#11=IFCRELAGGREGATES('${guid(11)}',$,$,$,#1,(#10));
#20=IFCWALL('${guid(20)}',$,'wall','a wall',$,$,$,$,$);
#12=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(12)}',$,$,$,(#20),#10);
ENDSEC;
END-ISO-10303-21;`;
    const stepStore = await new IfcParser().parseColumnar(bytesOf(spatialStep), { disableWorkerScan: true });
    const sourceText = new Ifc5Exporter(stepStore).export(ALL).content;
    const ifcxStore = await readIfcx(sourceText);

    for (const store of [stepStore, ifcxStore]) {
      const storeyId = Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === guid(10))!;
      const view = viewOf(store);
      view.setAttribute(storeyId, 'Name', '');
      const { content } = new Ifc5Exporter(store, null, view).export({
        ...ALL, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([storeyId]),
      });
      const nodeAttrs = (JSON.parse(content) as { data: { path: string; attributes?: Record<string, unknown> }[] })
        .data.find(({ path }) => path === guid(10))?.attributes ?? {};
      expect(nodeAttrs['bsi::ifc::prop::Name']).toBe('');
      const composed = await parseFederatedIfcx([
        { name: 'source.ifcx', buffer: bytesOf(sourceText) },
        { name: 'changes.ifcx', buffer: bytesOf(content) },
      ]);
      const composedId = Array.from(composed.entities.expressId).find((id) => composed.entities.getGlobalId(id) === guid(10))!;
      expect(composed.entities.getName(composedId)).toBe('');
    }
  });

  it('clearing or renaming Name removes a source legacy bsi::ifc::name key (#15040)', async () => {
    const legacyText = JSON.stringify({
      header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: 't' },
      imports: [], schemas: {},
      data: [{ path: guid(20), attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: 'x' }, 'bsi::ifc::name': 'wall' } }],
    });
    for (const nextName of ['', 'renamed']) {
      const store = await readIfcx(legacyText);
      const view = viewOf(store);
      view.setAttribute(wallOf(store), 'Name', nextName);
      const { content } = changesOf(store, view);
      expect(attributesOf(content)).toMatchObject({
        'bsi::ifc::prop::Name': nextName,
        'bsi::ifc::name': null,
      });
      const composed = await parseFederatedIfcx([
        { name: 'source.ifcx', buffer: bytesOf(legacyText) },
        { name: 'changes.ifcx', buffer: bytesOf(content) },
      ]);
      const id = Array.from(composed.entities.expressId).find((row) => composed.entities.getGlobalId(row) === guid(20))!;
      expect(composed.entities.getName(id)).toBe(nextName);
    }
  });

  it('includeProperties: false still emits Name/Description and legacy name removals without touching excluded sets (#15040)', async () => {
    const legacyText = JSON.stringify({
      header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: 't' },
      imports: [], schemas: {},
      data: [{ path: guid(20), attributes: {
        'bsi::ifc::class': { code: 'IfcWall', uri: 'x' },
        'bsi::ifc::name': 'wall',
        'bsi::ifc::prop::Description': 'a wall',
        'bsi::ifc::prop::IsExternal': true,
        'bsi::ifc::prop::Height': 3,
      } }],
    });
    const noProps: Ifc5ExportOptions = { ...ALL, includeProperties: false };

    // Confirm the actual loaded set name for flat bsi::ifc::prop::IsExternal before mutating.
    const store1 = await readIfcx(legacyText);
    const id1 = wallOf(store1);
    const loadedSet = store1.properties.getForEntity(id1).find((s) => s.properties.some((p) => p.name === 'IsExternal'))?.name;
    expect(loadedSet).toBe('IFC Properties');

    const view1 = viewOf(store1);
    view1.setAttribute(id1, 'Name', '');
    view1.setAttribute(id1, 'Description', '');
    view1.deleteProperty(id1, 'IFC Properties', 'IsExternal');
    view1.deleteQuantity(id1, 'Qto_WallBaseQuantities', 'Height');

    // Positive control (includeProperties: true) with the same mutation: explicit null emitted, values absent after composition.
    const withPropsContent = changesOf(store1, view1, ALL).content;
    expect(attributesOf(withPropsContent)).toMatchObject({
      'bsi::ifc::prop::Name': '',
      'bsi::ifc::name': null,
      'bsi::ifc::prop::Description': null,
      'bsi::ifc::prop::IsExternal': null,
      'bsi::ifc::prop::Height': null,
    });
    const composedWithProps = await parseFederatedIfcx([
      { name: 'source.ifcx', buffer: bytesOf(legacyText) },
      { name: 'changes.ifcx', buffer: bytesOf(withPropsContent) },
    ]);
    const cidControl = Array.from(composedWithProps.entities.expressId).find((row) => composedWithProps.entities.getGlobalId(row) === guid(20))!;
    expect(composedWithProps.properties.getForEntity(cidControl).flatMap((s) => s.properties.map((p) => p.name))).not.toContain('IsExternal');
    expect(composedWithProps.quantities.getForEntity(cidControl).flatMap((s) => s.quantities.map((q) => q.name))).not.toContain('Height');

    // Negative case (includeProperties: false) with the same mutation: entity removals emit, excluded sets stay untouched.
    const clearedContent = changesOf(store1, view1, noProps).content;
    const clearedAttrs = attributesOf(clearedContent);
    expect(clearedAttrs).toMatchObject({
      'bsi::ifc::prop::Name': '',
      'bsi::ifc::name': null,
      'bsi::ifc::prop::Description': null,
    });
    expect(Object.keys(clearedAttrs).filter((k) => k.endsWith('::IsExternal') || k.endsWith('::Height'))).toEqual([]);
    const composedCleared = await parseFederatedIfcx([
      { name: 'source.ifcx', buffer: bytesOf(legacyText) },
      { name: 'changes.ifcx', buffer: bytesOf(clearedContent) },
    ]);
    const cid1 = Array.from(composedCleared.entities.expressId).find((row) => composedCleared.entities.getGlobalId(row) === guid(20))!;
    expect(composedCleared.entities.getName(cid1)).toBe('');
    expect(composedCleared.entities.getDescription(cid1)).toBe('');
    expect(composedCleared.properties.getForEntity(cid1).flatMap((s) => s.properties.map((p) => `${p.name}=${p.value}`))).toContain('IsExternal=true');
    expect(composedCleared.quantities.getForEntity(cid1).flatMap((s) => s.quantities.map((q) => `${q.name}=${q.value}`))).toContain('Height=3');

    // Rename Name with includeProperties: false removes legacy bsi::ifc::name so composed reload sees the new name.
    const store2 = await readIfcx(legacyText);
    const view2 = viewOf(store2);
    view2.setAttribute(wallOf(store2), 'Name', 'renamed');
    const renamedContent = changesOf(store2, view2, noProps).content;
    expect(attributesOf(renamedContent)).toMatchObject({
      'bsi::ifc::prop::Name': 'renamed',
      'bsi::ifc::name': null,
    });
    const composedRenamed = await parseFederatedIfcx([
      { name: 'source.ifcx', buffer: bytesOf(legacyText) },
      { name: 'changes.ifcx', buffer: bytesOf(renamedContent) },
    ]);
    const cid2 = Array.from(composedRenamed.entities.expressId).find((row) => composedRenamed.entities.getGlobalId(row) === guid(20))!;
    expect(composedRenamed.entities.getName(cid2)).toBe('renamed');

    // applyMutations: false with includeProperties: false emits no removals.
    const unmutated = attributesOf(changesOf(store1, view1, { ...noProps, applyMutations: false }).content);
    expect(Object.values(unmutated)).not.toContain(null);
    expect(unmutated['bsi::ifc::prop::Name']).toBe('wall');
    expect(unmutated['bsi::ifc::prop::Description']).toBe('a wall');
  });
});
