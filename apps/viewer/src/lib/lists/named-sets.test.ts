/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createStore } from 'zustand/vanilla';
import { EntityFlags, IfcTypeEnum, PropertyValueType, QuantityType } from '@ifc-lite/data';
import type { ColumnDefinition, ListDataProvider, ListDefinition } from '@ifc-lite/lists';
import {
  attachDataStoreAccessors, EntityExtractor, extractPropertiesOnDemand, extractQuantitiesOnDemand,
  extractTypePropertiesOnDemand, extractTypeQuantitiesOnDemand, IfcParser, type IfcDataStore,
} from '@ifc-lite/parser';
import { Rule } from '@ifc-lite/rules';
import { createElementFieldReader } from '@/lib/charts/element-field-reader';
import { buildElementsDataset } from '@/lib/charts/datasets/elements';
import { createLensDataProvider } from '@/lib/lens/adapter';
import { useViewerStore } from '@/store';
import { registerMutationViewStoreBinding } from '@/store/mutation-view-store-binding';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { createModelMutationView } from '@/utils/model-mutation-view';
import { replayPropertyMutation, type MutablePropertyView } from '@ifc-lite/mutations';
import { prepareListProviders } from './prepare-providers';
import { runListFederated } from './run-list';

const wall = 10;
const secondWall = 11;
const propertySet = 'Pset_Wanted';
const quantitySet = 'Qto_Wanted';
const property = (psetName = propertySet, propertyName = 'Value'): ColumnDefinition =>
  ({ id: psetName + propertyName, source: 'property', psetName, propertyName });
const quantity = (psetName = quantitySet, propertyName = 'Length'): ColumnDefinition =>
  ({ id: psetName + propertyName, source: 'quantity', psetName, propertyName });

const base = [
  "#1=IFCPROJECT('Project000000000000001',$,'Project',$,$,$,$,$,#3);",
  '#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
  '#3=IFCUNITASSIGNMENT((#2));',
  "#10=IFCWALL('Wall000000000000000010',$,'Wall',$,$,$,$,$,.NOTDEFINED.);",
  "#11=IFCWALL('Wall000000000000000011',$,'Wall 2',$,$,$,$,$,.NOTDEFINED.);",
];

const records = [
  "#20=IFCPROPERTYSINGLEVALUE('Value',$,IFCLABEL('First'),$);",
  "#21=IFCPROPERTYSINGLEVALUE('Value',$,IFCLABEL('Second'),$);",
  "#22=IFCPROPERTYENUMERATEDVALUE('Choices',$,(IFCLABEL('A'),IFCLABEL('B')),$);",
  "#23=IFCCOMPLEXPROPERTY('Branch',$,'Usage',(#20,#23,#999));",
  "#24=IFCPROPERTYSINGLEVALUE('Value',$,IFCLABEL('Unnamed'),$);",
  "#25=IFCPROPERTYSINGLEVALUE('Value',$,IFCLABEL('Unrelated'),$);",
  "#30=IFCPROPERTYSET('Set0000000000000000030',$,'Pset_Wanted',$,(#20,#22,#23,#999));",
  "#31=IFCPROPERTYSET('Set0000000000000000031',$,'Pset_Wanted',$,(#21));",
  "#32=IFCPROPERTYSET('Set0000000000000000032',$,$,$,(#24));",
  "#33=IFCPROPERTYSET('Set0000000000000000033',$,'Pset_Unrelated',$,(#25));",
  "#34=IFCPROPERTYSET('Set0000000000000000034',$,'Pset_Wanted',$,());",
  "#40=IFCRELDEFINESBYPROPERTIES('Rel0000000000000000040',$,$,$,(#10),#34);",
  "#41=IFCRELDEFINESBYPROPERTIES('Rel0000000000000000041',$,$,$,(#10,#11),#30);",
  "#42=IFCRELDEFINESBYPROPERTIES('Rel0000000000000000042',$,$,$,(#10),#31);",
  "#43=IFCRELDEFINESBYPROPERTIES('Rel0000000000000000043',$,$,$,(#10),#32);",
  "#44=IFCRELDEFINESBYPROPERTIES('Rel0000000000000000044',$,$,$,(#10,#11),#33);",
  "#45=IFCRELDEFINESBYPROPERTIES('Rel0000000000000000045',$,$,$,(#10),#30);",
  "#46=IFCRELDEFINESBYPROPERTIES('Rel0000000000000000046',$,$,$,(#10),#999);",
  "#50=IFCQUANTITYLENGTH('Length',$,#2,7.,$);",
  "#51=IFCQUANTITYLENGTH('Length',$,$,11.,$);",
  "#52=IFCQUANTITYLENGTH('OtherLength',$,$,13.,$);",
  "#53=IFCQUANTITYLENGTH('UnreadableUnit',$,#999,23.,$);",
  "#54=IFCPHYSICALCOMPLEXQUANTITY('Group',$,(#54,#999),'Group',$,$);",
  "#55=IFCQUANTITYLENGTH('Length',$,$,17.,$);",
  "#60=IFCELEMENTQUANTITY('Set0000000000000000060',$,'Qto_Wanted',$,$,(#50,#53,#54,#999));",
  "#61=IFCELEMENTQUANTITY('Set0000000000000000061',$,'Qto_Wanted',$,$,(#51));",
  "#62=IFCELEMENTQUANTITY('Set0000000000000000062',$,'Qto_Unrelated',$,$,(#52));",
  "#63=IFCELEMENTQUANTITY('Set0000000000000000063',$,$,$,$,(#55));",
  "#64=IFCELEMENTQUANTITY('Set0000000000000000064',$,'Qto_Wanted',$,$,());",
  "#70=IFCRELDEFINESBYPROPERTIES('Rel0000000000000000070',$,$,$,(#10),#64);",
  "#71=IFCRELDEFINESBYPROPERTIES('Rel0000000000000000071',$,$,$,(#10,#11),#60);",
  "#72=IFCRELDEFINESBYPROPERTIES('Rel0000000000000000072',$,$,$,(#10),#61);",
  "#73=IFCRELDEFINESBYPROPERTIES('Rel0000000000000000073',$,$,$,(#10,#11),#62);",
  "#74=IFCRELDEFINESBYPROPERTIES('Rel0000000000000000074',$,$,$,(#10),#63);",
  "#80=IFCPROPERTYSINGLEVALUE('Inherited',$,IFCLABEL('By type'),$);",
  "#81=IFCPROPERTYSET('Set0000000000000000081',$,'Pset_Wanted',$,(#21,#80));",
  "#82=IFCWALLTYPE('Wall000000000000000082',$,'Type',$,$,(#81,#61),$,$,$,.STANDARD.);",
  "#83=IFCRELDEFINESBYTYPE('Rel0000000000000000083',$,$,$,(#10,#11),#82);",
  "#90=IFCDOOR('Door000000000000000090',$,'Door',$,$,$,$,$,2100.,900.,$,$,$);",
  "#91=IFCDOORTYPE('Door000000000000000091',$,'Door type',$,$,(#92),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);",
  "#92=IFCDOORLININGPROPERTIES('Door000000000000000092',$,'Door Lining',$,100.,50.,$,$,$,$,$,$,$,$,$,$,$);",
  "#93=IFCRELDEFINESBYTYPE('Rel0000000000000000093',$,$,$,(#90),#91);",
  "#94=IFCWINDOW('Window0000000000000094',$,'Window',$,$,$,$,$,1200.,900.,$,$,$);",
  "#95=IFCWINDOWTYPE('Window0000000000000095',$,'Window type',$,$,(#96),$,$,$,.WINDOW.,.SINGLE_PANEL.,$,$);",
  "#96=IFCWINDOWLININGPROPERTIES('Window0000000000000096',$,'Window Lining',$,60.,30.,$,$,$,$,$,$,$,$,$,$);",
  "#97=IFCRELDEFINESBYTYPE('Rel0000000000000000097',$,$,$,(#94),#95);",
];
const withoutComplex = records.filter(row => !row.startsWith('#23=')).map(row => row.replace('#23,', ''));

async function parse(rows: string[] = records, deferPropertyAtomIndex = false): Promise<IfcDataStore> {
  const text = ['ISO-10303-21;', 'HEADER;', "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;', ...base, ...rows, 'ENDSEC;', 'END-ISO-10303-21;'].join('\n');
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true, deferPropertyAtomIndex });
  // Workers and caches attach these accessors when reconstructing the parsed fields.
  return attachDataStoreAccessors({ ...store });
}

function lens(store: IfcDataStore, view?: MutablePropertyView) {
  const provider = createLensDataProvider(new Map(), store, view ? new Map([['legacy', view]]) : undefined);
  assert.ok(provider.getQuantityValue);
  return { ...provider, getQuantityValue: provider.getQuantityValue };
}

function lists(store: IfcDataStore, view?: MutablePropertyView, full = false) {
  const state = {
    ...useViewerStore.getState(),
    ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }),
    mutationViews: view ? new Map([['m', view]]) : new Map(),
  };
  const prepared = prepareListProviders(state, {}).pairs;
  const pairs = full ? prepared.map(({ modelId, store, provider, mutationView }) => ({ modelId, store, provider, mutationView })) : prepared;
  return (columns: ColumnDefinition[], groups: ListDefinition['groups'] = [], entityTypes = [IfcTypeEnum.IfcWall]) => runListFederated({
    id: 'x', name: 'Wall quantities', createdAt: 0, updatedAt: 0, columns, entityTypes, groups,
  }, pairs, state);
}

function chartValue(store: IfcDataStore, column: ColumnDefinition, id = wall, view?: MutablePropertyView, full = false) {
  const reader = createElementFieldReader(store, view);
  if (full) reader.discover([id]);
  return column.source === 'quantity'
    ? reader.readResolved(id, { kind: 'quantity', qsetName: column.psetName ?? '', quantityName: column.propertyName, valueKind: 'number' })
    : reader.readResolved(id, { kind: 'property', psetName: column.psetName ?? '', propertyName: column.propertyName, valueKind: 'category' });
}

function fullLensValue(store: IfcDataStore, id: number, column: ColumnDefinition) {
  const names = (set: { name: string }) => set.name === column.psetName;
  const members = (member: { name: string }) => member.name === column.propertyName;
  if (column.source === 'quantity') {
    const find = (sets: ReturnType<typeof extractQuantitiesOnDemand>) =>
      sets.filter(names).flatMap(set => set.quantities).find(members)?.value;
    const own = find(extractQuantitiesOnDemand(store, id));
    return own !== undefined ? own : find(extractTypeQuantitiesOnDemand(store, id)?.quantities ?? []);
  }
  const find = (sets: ReturnType<typeof extractPropertiesOnDemand>) =>
    sets.filter(names).flatMap(set => set.properties).find(members)?.value;
  const own = find(extractPropertiesOnDemand(store, id));
  return own !== undefined ? own : find(extractTypePropertiesOnDemand(store, id)?.properties ?? []);
}

const payload = (result: Awaited<ReturnType<ReturnType<typeof lists>>>) => ({ ...result, executionTime: 0 });

test('#15259 a chart with five set names starts with the full read', async (t) => {
  const store = await parse(withoutComplex);
  const fields = [propertySet, 'A', 'B', 'C', 'D'].map(psetName =>
    ({ kind: 'property', psetName, propertyName: 'Value', valueKind: 'category' } as const));
  const decoded = decodedEntityIds(t);
  const reader = createElementFieldReader(store, undefined, fields);
  assert.equal(reader.read(wall, fields[0]), 'First');
  assert.equal(decoded.filter(id => id === 25).length, 1);
  for (const field of fields.slice(1)) assert.equal(reader.read(wall, field), null);
  assert.equal(decoded.filter(id => id === 25).length, 1);
});

test('#12590 charts prefer exact occurrence quantities, then legacy occurrence quantities, then type quantities', async () => {
  const store = await parse([
    "#50=IFCQUANTITYLENGTH('Length',$,$,7.,$);",
    "#51=IFCQUANTITYLENGTH('Width',$,$,9.,$);",
    "#52=IFCQUANTITYLENGTH('Length',$,$,11.,$);",
    "#53=IFCQUANTITYLENGTH('Length',$,$,13.,$);",
    "#60=IFCELEMENTQUANTITY('Set0000000000000000060',$,'BaseQuantities',$,$,(#50));",
    "#61=IFCELEMENTQUANTITY('Set0000000000000000061',$,'Qto_WallBaseQuantities',$,$,(#51));",
    "#62=IFCELEMENTQUANTITY('Set0000000000000000062',$,'Qto_WallBaseQuantities',$,$,(#52));",
    "#63=IFCELEMENTQUANTITY('Set0000000000000000063',$,'Qto_WallBaseQuantities',$,$,(#53));",
    "#70=IFCRELDEFINESBYPROPERTIES('Rel0000000000000000070',$,$,$,(#10,#11),#60);",
    "#71=IFCRELDEFINESBYPROPERTIES('Rel0000000000000000071',$,$,$,(#10),#61);",
    "#72=IFCRELDEFINESBYPROPERTIES('Rel0000000000000000072',$,$,$,(#11),#62);",
    "#82=IFCWALLTYPE('Wall000000000000000082',$,'Type',$,$,(#63),$,$,$,.STANDARD.);",
    "#83=IFCRELDEFINESBYTYPE('Rel0000000000000000083',$,$,$,(#10,#11),#82);",
  ]);
  const name = 'Qto_WallBaseQuantities';
  const binding = { kind: 'quantity', qsetName: name, quantityName: 'Length', valueKind: 'number' } as const;
  const fresh = createElementFieldReader(store);
  const discovered = createElementFieldReader(store);
  discovered.discover([wall, secondWall]);
  for (const [id, value] of [[wall, 7], [secondWall, 11]]) {
    assert.equal(fresh.read(id, binding), value);
    assert.deepEqual(fresh.readResolved(id, binding), discovered.readResolved(id, binding));
  }
  assert.equal(fresh.read(wall, { ...binding, qsetName: 'qto_WallBaseQuantities' }), null);
  // Lens and Lists use exact set names in this path and inherit from the type.
  assert.equal(lens(store).getQuantityValue(wall, name, 'Length'), 13);
  assert.deepEqual((await lists(store)([quantity(name)])).rows[0].values, [13]);
});

function decodedEntityIds(t: TestContext): number[] {
  const decoded: number[] = [];
  const extract = EntityExtractor.prototype.extractEntity;
  t.mock.method(EntityExtractor.prototype, 'extractEntity', function (this: EntityExtractor, ref: Parameters<typeof extract>[0]) {
    decoded.push(ref.expressId);
    return extract.call(this, ref);
  });
  return decoded;
}

test('#15259 named values skip unrelated records in worker stores', async (t) => {
  const store = await parse(withoutComplex);
  const decoded = decodedEntityIds(t);
  const provider = lens(store);
  assert.equal(provider.getPropertyValue(wall, propertySet, 'Value'), 'First');
  assert.equal(provider.getQuantityValue(wall, quantitySet, 'Length'), 7);
  assert.equal(chartValue(store, property()).value, 'First');
  assert.equal(chartValue(store, quantity()).value, 7);
  const run = lists(store);
  const columns = [property(), property(propertySet, 'Choices'), quantity()];
  assert.equal((await run(columns)).rows.length, 2);
  assert.deepEqual(decoded.filter(id => id === 25 || id === 52), []);
  assert.ok(decoded.includes(20) && decoded.includes(50));

  // Both rows share these sets. Within a row, two columns of the same set
  // decode it once. The reader releases that set before the next row.
  decoded.length = 0;
  await run(columns);
  assert.equal(decoded.filter(id => id === 20).length, 2);
  assert.equal(decoded.filter(id => id === 50).length, 2);

  // A mix of a plain name and a pattern still uses the full column path.
  decoded.length = 0;
  await run([...columns, property('/^Pset_Wanted$/')]);
  assert.ok(decoded.includes(25) && decoded.includes(52));

  const catalog = createElementFieldReader(store).discover([wall, secondWall]);
  assert.ok(catalog.properties.has('Pset_Unrelated'));
  assert.ok(catalog.quantities.has('Qto_Unrelated'));
});

test('#15259 selected sets agree with full occurrence and type reads', async () => {
  const columns = [
    property(), property(propertySet, 'Choices'), property(propertySet, 'Branch'), property(propertySet, 'Inherited'),
    property(''), property('Missing'), quantity(), quantity(quantitySet, 'UnreadableUnit'), quantity(''), quantity('Missing'),
  ];
  for (const rows of [withoutComplex, records]) {
    const store = await parse(rows);
    for (const id of [wall, secondWall, 1234]) {
      for (const column of columns) {
        const read = column.source === 'quantity' ? 'getQuantityValue' : 'getPropertyValue';
        assert.deepEqual(lens(store)[read](id, column.psetName ?? '', column.propertyName), fullLensValue(store, id, column));
        assert.deepEqual(chartValue(store, column, id), chartValue(store, column, id, undefined, true));
      }
    }
    for (const [id, name, depth] of [[90, 'Door Lining', 100], [94, 'Window Lining', 60]] as const) {
      assert.equal(lens(store).getPropertyValue(id, name, 'LiningDepth'), depth);
      assert.deepEqual(chartValue(store, property(name, 'LiningDepth'), id), chartValue(store, property(name, 'LiningDepth'), id, undefined, true));
    }
    assert.deepEqual(payload(await lists(store)(columns)), payload(await lists(store, undefined, true)(columns)));
  }
});

test('#15259 lens reads only the named sets and materialize just the requested cache map', async (t) => {
  const store = await parse(withoutComplex);
  const lazy = { ...store };
  const built: string[] = [];
  for (const name of ['onDemandPropertyMap', 'onDemandQuantityMap'] as const) {
    Object.defineProperty(lazy, name, { configurable: true, enumerable: true, get() {
      built.push(name);
      const value = store[name];
      Object.defineProperty(lazy, name, { value, configurable: true, enumerable: true });
      return value;
    } });
  }
  const provider = lens(attachDataStoreAccessors(lazy, { directLazyLookup: true }));
  const decoded = decodedEntityIds(t);
  assert.equal(provider.getEntityType(wall), 'IfcWall');
  assert.deepEqual(built, []);
  assert.equal(provider.getPropertyValue(wall, propertySet, 'Value'), 'First');
  assert.deepEqual(built, ['onDemandPropertyMap']);
  assert.equal(provider.getQuantityValue(wall, quantitySet, 'Length'), 7);
  assert.deepEqual(built, ['onDemandPropertyMap', 'onDemandQuantityMap']);
  assert.deepEqual(decoded.filter(id => id === 25 || id === 52), []);
});

test('#15259 empty occurrence maps still use the defining type', async () => {
  const store = await parse(withoutComplex);
  const empty = attachDataStoreAccessors({ ...store, onDemandPropertyMap: new Map(), onDemandQuantityMap: new Map() });
  assert.equal(lens(empty).getPropertyValue(wall, propertySet, 'Value'), 'Second');
  assert.equal(lens(empty).getQuantityValue(wall, quantitySet, 'Length'), 11);
  assert.equal(chartValue(empty, property()).value, 'Second');
  assert.equal(chartValue(empty, quantity()).value, 11);
  assert.deepEqual((await lists(empty)([property(), quantity()])).rows[0].values, ['Second', 11]);
});

test('#15259 the viewer source path still reads STEP when a host supplies accessors', async () => {
  const store = await parse(withoutComplex);
  const host = {
    ...store,
    getProperties() { throw new Error('host property accessor'); },
    getQuantities() { throw new Error('host quantity accessor'); },
  };
  assert.equal(lens(host).getPropertyValue(wall, propertySet, 'Value'), 'First');
  assert.equal(lens(host).getQuantityValue(wall, quantitySet, 'Length'), 7);
  assert.equal(chartValue(host, property()).value, 'First');
  assert.equal(chartValue(host, quantity()).value, 7);
  assert.deepEqual(payload(await lists(host)([property(), quantity()])), payload(await lists(store, undefined, true)([property(), quantity()])));
});

test('#15259 an unrequested complex property still reports budget truncation', async (t) => {
  const refs = Array<string>(1025).fill('#20').join(',');
  const store = await parse(records.map(row => row.startsWith('#23=')
    ? `#23=IFCCOMPLEXPROPERTY('Branch',$,'Usage',(${refs}));`
    : row.replace('#22,#23,#999', '#22,#999').replace('(#25)', '(#25,#23)')), true);
  const warning = t.mock.method(console, 'warn', () => {});
  assert.equal(lens(store).getPropertyValue(wall, propertySet, 'Value'), 'First');
  assert.ok(warning.mock.calls.some(call => String(call.arguments[0]).includes('cut by the walk budget')));
});

test('#15259 a named Lists condition still rejects an unreadable quantity unit', async () => {
  const store = await parse();
  const groups: ListDefinition['groups'] = [{ combinator: 'AND', rules: [
    Rule.listCondition({ source: 'quantity', psetName: quantitySet, propertyName: 'UnreadableUnit', operator: 'gt', value: '1' }),
  ] }];
  await assert.rejects(lists(store)([], groups), /cannot be checked for Wall: the unit of .* in the model cannot be read/);
});

test('#15259 lens excludes type objects and chart field reader matches with and without a view (#15341)', async () => {
  const store = await parse();
  const view = createModelMutationView(store, 'm');
  assert.equal(view.hasChanges(), false);
  assert.equal(lens(store, view).getPropertyValue(82, propertySet, 'Inherited'), undefined);
  assert.equal(lens(store).getPropertyValue(82, propertySet, 'Inherited'), undefined);
  assert.equal(chartValue(store, property(propertySet, 'Inherited'), 82, view).value, 'By type');
  assert.equal(chartValue(store, property(propertySet, 'Inherited'), 82).value, 'By type');
});

function wideQuantities(count: number, members: number): string[] {
  return [
    "#50=IFCQUANTITYLENGTH('Length',$,$,7.,$);",
    ...Array.from({ length: count }, (_, n) => {
      const id = 100 + n * 2;
      const refs = Array<string>(n === 0 ? members : 1).fill('#50').join(',');
      return [
        `#${id}=IFCELEMENTQUANTITY('Q${String(n).padStart(21, '0')}',$,'${n === 0 ? quantitySet : `Other${n}` }',$,$,(${refs}));`,
        `#${id+1}=IFCRELDEFINESBYPROPERTIES('R${String(n).padStart(21, '0')}',$,$,$,(#10),#${id});`,
      ].join('\n');
    }),
  ];
}

test('#15259 quantities keep the live read limits even in an unedited view', async () => {
  for (const [count, members, error] of [
    [257, 1, /sets exceed the read limit/],
    [1, 4097, /members are unreadable or exceed the read limit/],
  ] as const) {
    const store = await parse(wideQuantities(count, members));
    const view = createModelMutationView(store, 'm');
    assert.equal(view.hasChanges(), false);
    assert.equal(lens(store).getQuantityValue(wall, quantitySet, 'Length'), 7);
    assert.equal(chartValue(store, quantity()).value, 7);
    assert.equal((await lists(store)([quantity()])).rows[0].values[0], 7);
    assert.throws(() => lens(store, view).getQuantityValue(wall, quantitySet, 'Length'), error);
    assert.throws(() => chartValue(store, quantity(), wall, view), error);
    await assert.rejects(lists(store, view)([quantity()]), error);
  }
});

test('#15259 unrelated quantity warnings can be skipped and a requested warning still appears', async (t) => {
  const store = await parse([
    ...wideQuantities(1, 1),
    "#51=IFCQUANTITYLENGTH('BadLength',$,$,1E9999999,$);",
    "#60=IFCELEMENTQUANTITY('Set0000000000000000060',$,'Qto_Bad',$,$,(#51));",
    "#61=IFCRELDEFINESBYPROPERTIES('Rel0000000000000000061',$,$,$,(#10),#60);",
  ]);
  const warning = t.mock.method(console, 'warn', () => {});
  const provider = lens(store);
  assert.equal(provider.getQuantityValue(wall, quantitySet, 'Length'), 7);
  assert.equal(warning.mock.callCount(), 0);
  assert.equal(provider.getQuantityValue(wall, 'Qto_Bad', 'BadLength'), undefined);
  assert.match(String(warning.mock.calls[0]?.arguments[0]), /outside the IEEE-754 double range/);
});

async function repeatedFieldsStore(secondValue = 'B') {
  return parse([
    "#20=IFCPROPERTYSINGLEVALUE('First',$,IFCLABEL('A'),$);",
    `#21=IFCPROPERTYSINGLEVALUE('Second',$,IFCLABEL('${secondValue}'),$);`,
    "#30=IFCPROPERTYSET('Set0000000000000000030',$,'Pset_Wanted',$,(#20,#21));",
    "#41=IFCRELDEFINESBYPROPERTIES('Rel0000000000000000041',$,$,$,(#10,#11),#30);",
    "#50=IFCQUANTITYLENGTH('First',$,$,7.,$);",
    "#51=IFCQUANTITYLENGTH('Second',$,$,11.,$);",
    "#60=IFCELEMENTQUANTITY('Set0000000000000000060',$,'Qto_Wanted',$,$,(#50,#51));",
    "#71=IFCRELDEFINESBYPROPERTIES('Rel0000000000000000071',$,$,$,(#10,#11),#60);",
  ]);
}

const fieldDecodes = (ids: number[]) => ids.filter(id => id === 20 || id === 21 || id === 50 || id === 51);

test('#15259 a chart decodes one set per row for several fields', async (t) => {
  const store = await repeatedFieldsStore();
  store.entities.expressId.forEach((id, index) => {
    if (id === wall || id === secondWall) store.entities.flags[index] |= EntityFlags.HAS_GEOMETRY;
  });
  const state = {
    ...useViewerStore.getState(),
    ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }),
    mutationViews: new Map(),
  };
  const decoded = decodedEntityIds(t);
  const fields = ['First', 'Second'].flatMap(name => [
    { kind: 'property', psetName: propertySet, propertyName: name, valueKind: 'category' } as const,
    { kind: 'quantity', qsetName: quantitySet, quantityName: name, valueKind: 'number', dataType: 'IFCLENGTHMEASURE' } as const,
  ]);
  const dataset = buildElementsDataset({ kind: 'all' }, fields, state);
  assert.deepEqual(dataset.rows.map(row => row.values.slice(-4)), [['A', 7, 'B', 11], ['A', 7, 'B', 11]]);
  assert.deepEqual(fieldDecodes(decoded), [20, 21, 50, 51, 20, 21, 50, 51]);
});

test('#15259 a lens shares a set inside each entity callback', async (t) => {
  const store = await repeatedFieldsStore();
  const provider = lens(store);
  const decoded = decodedEntityIds(t);
  for (let pass = 0; pass < 2; pass++) {
    provider.forEachEntity(id => {
      if (id !== wall) return;
      assert.equal(provider.getPropertyValue(id, propertySet, 'First'), 'A');
      assert.equal(provider.getQuantityValue(id, quantitySet, 'First'), 7);
      assert.equal(provider.getPropertyValue(id, propertySet, 'Second'), 'B');
      assert.equal(provider.getQuantityValue(id, quantitySet, 'Second'), 11);
    });
  }
  assert.deepEqual(fieldDecodes(decoded), [20, 21, 50, 51, 20, 21, 50, 51]);
});

test('#15259 Lists share a set for several conditions and columns of each row', async (t) => {
  const store = await repeatedFieldsStore();
  const columns = ['First', 'Second'].flatMap(name => [property(propertySet, name), quantity(quantitySet, name)]);
  const groups: ListDefinition['groups'] = [{ combinator: 'AND', rules: columns.map(column => Rule.listCondition({
    source: column.source === 'property' ? 'property' : 'quantity',
    psetName: column.psetName, propertyName: column.propertyName, operator: 'exists', value: '',
  })) }];
  const decoded = decodedEntityIds(t);
  const result = await lists(store)(columns, groups);
  assert.deepEqual(result.rows.map(row => row.values), [['A', 7, 'B', 11], ['A', 7, 'B', 11]]);
  assert.deepEqual(fieldDecodes(decoded), [
    20, 21, 50, 51, 20, 21, 50, 51,
    20, 21, 50, 51, 20, 21, 50, 51,
  ]);
});

test('#15259 named consumer reads through a live view skip unrelated property members', async (t) => {
  const decoded = decodedEntityIds(t);
  for (const kind of ['lens', 'list', 'chart'] as const) {
    const store = await parse(withoutComplex);
    const view = createModelMutationView(store, 'm');
    view.setAttribute(wall, 'Name', 'Edited wall');
    decoded.length = 0;
    const value = kind === 'lens' ? lens(store, view).getPropertyValue(wall, propertySet, 'Value')
      : kind === 'list' ? (await lists(store, view)([property()])).rows[0].values[0]
        : chartValue(store, property(), wall, view).value;
    assert.equal(value, 'First', kind);
    assert.equal(decoded.includes(25), false, `${kind} decoded the unrelated property`);
  }
});

test('#15259 named live reads match full reads across generated sets, edits and undo', { timeout: 30_000 }, async () => {
  for (let seed = 1; seed <= 24; seed++) {
    let random = seed;
    const next = () => (random = (Math.imul(random, 1664525) + 1013904223) >>> 0);
    const generated = withoutComplex.map(row => {
      if (row.startsWith('#20=')) return row.replace("IFCLABEL('First')", `IFCLABEL('seed-${next() % 31}')`);
      if (row.startsWith('#21=')) return row.replace("IFCLABEL('Second')", `IFCLABEL('seed-${next() % 31}')`);
      if (row.startsWith('#42=') && next() % 2 === 0) return row.replace('(#10)', '(#11)');
      if (row.startsWith('#44=') && next() % 3 === 0) return row.replace('(#10,#11)', '(#11)');
      return row;
    });
    const store = await parse(generated);
    const view = createModelMutationView(store, 'm');
    const copy = view.createEntity('IfcWall', ['Wall000000000000000012']).expressId;
    view.setEntityAlias(copy, wall);
    if (seed % 2 === 0) view.setAttribute(33, 'Name', propertySet);
    if (seed % 3 === 0) view.setAttribute(31, 'Name', 'Pset_Renamed');
    if (seed % 4 === 0) view.deletePropertySet(wall, propertySet, { globalId: 'Set0000000000000000030' });
    if (seed % 5 === 0) view.deletePropertySet(secondWall, propertySet);
    if (seed % 7 === 0) view.createPropertySet(secondWall, 'Pset_Added', [{ name: 'Value', value: 'Added' }]);
    const editId = [wall, secondWall, copy][next() % 3];
    const previous = view.getForEntity(editId).find(set => set.name === propertySet)?.properties.find(member => member.name === 'Value')?.value;
    const edit = view.setProperty(editId, propertySet, 'Value', `edit-${next() % 29}`);
    const names = [propertySet, 'Pset_Unrelated', 'Pset_Renamed', 'Pset_Added'];
    const columns = names.map(name => property(name));
    const provider = lens(store, view);
    const ids = [wall, secondWall, copy];
    const seen = new Set<number>();
    provider.forEachEntity(id => {
      if (!ids.includes(id)) return;
      seen.add(id);
      const full = view.getForEntity(id);
      for (const name of names) {
        const value = full.filter(set => set.name === name).flatMap(set => set.properties).find(member => member.name === 'Value')?.value;
        const chart = chartValue(store, property(name), id, view);
        const expected = chartValue(store, property(name), id, view, true);
        assert.deepEqual(chart, expected, `chart seed ${seed}, #${id}, ${name}`);
        // Only Pset_Wanted.Value can fall back to the type in this fixture.
        if (value !== undefined || name !== propertySet) {
          assert.equal(provider.getPropertyValue(id, name, 'Value'), value, `lens seed ${seed}, #${id}, ${name}`);
        }
      }
    });
    assert.deepEqual(seen, new Set(ids));
    assert.deepEqual(payload(await lists(store, view)(columns)), payload(await lists(store, view, true)(columns)), `list seed ${seed}`);
    replayPropertyMutation(view, edit, 'undo', true);
    const restored = view.getForEntity(editId).find(set => set.name === propertySet)?.properties.find(member => member.name === 'Value')?.value;
    assert.equal(restored, previous, `undo seed ${seed}`);
    provider.forEachEntity(id => {
      if (id !== editId) return;
      const named = provider.getPropertyValue(id, propertySet, 'Value');
      assert.equal(named ?? null, chartValue(store, property(), id, view, true).value, `lens after undo seed ${seed}`);
    });
  }
});

test('#15259 the same live Lens row sees an edit before its next named field read', async () => {
  const store = await repeatedFieldsStore();
  const view = createModelMutationView(store, 'm');
  const provider = lens(store, view);
  provider.forEachEntity(id => {
    if (id !== wall) return;
    assert.equal(provider.getPropertyValue(id, propertySet, 'First'), 'A');
    view.setProperty(id, propertySet, 'Second', 'Changed');
    assert.equal(provider.getPropertyValue(id, propertySet, 'Second'), 'Changed');
  });
});

test('#15259 live named readers distinguish the same express id in two models', async () => {
  const models = new Map<string, ReturnType<typeof fixtureModel>>();
  const views = new Map<string, MutablePropertyView>();
  for (const [modelId, idOffset] of [['west', 0], ['east', 1_000_000]] as const) {
    const store = await repeatedFieldsStore();
    store.entities.flags[store.entities.expressId.indexOf(wall)] |= EntityFlags.HAS_GEOMETRY;
    models.set(modelId, { ...fixtureModel(modelId, { idOffset }), ifcDataStore: store, maxExpressId: secondWall });
    const view = createModelMutationView(store, modelId);
    view.setProperty(wall, propertySet, 'First', modelId);
    views.set(modelId, view);
  }
  const provider = createLensDataProvider(models, null, views);
  const seen: string[] = [];
  provider.forEachEntity((id, modelId) => {
    if (provider.getEntityAttribute?.(id, 'Name') !== 'Wall') return;
    assert.equal(provider.getPropertyValue(id, propertySet, 'First'), modelId);
    seen.push(modelId);
  });
  assert.deepEqual(seen, ['west', 'east']);
  const state = { ...useViewerStore.getState(), models, mutationViews: views, activeModelId: 'west' };
  const field = { kind: 'property', psetName: propertySet, propertyName: 'First', valueKind: 'category' } as const;
  const chart = buildElementsDataset({ kind: 'all' }, [field], state);
  assert.deepEqual(chart.rows.map(row => row.values.at(-1)), ['west', 'east']);
  const result = await runListFederated({
    id: 'x', name: 'Both models', createdAt: 0, updatedAt: 0, groups: [], columns: [property(propertySet, 'First')],
    entityTypes: [IfcTypeEnum.IfcWall], expressIdsByModel: { west: [wall], east: [wall] },
  }, prepareListProviders(state, {}).pairs, state);
  assert.deepEqual(result.rows.map(row => row.values[0]), ['west', 'east']);
});

test('#15259 a chunked list sees an edit or a replaced set method during its yield', { timeout: 30_000 }, async (t) => {
  const first = 1_000;
  const last = 21_000;
  const store = await parse(Array.from({ length: last - first + 1 }, (_, i) => {
    const id = first + i;
    return `#${id}=IFCWALL('${String(id).padStart(22, '0')}',$,'Wall',$,$,$,$,$,.NOTDEFINED.);`;
  }));
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'scheduler');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'scheduler', previous);
    else Reflect.deleteProperty(globalThis, 'scheduler');
  });
  const text = 'Added after the first chunk';
  const added = { name: propertySet, globalId: 'added', properties: [{ name: 'Value', type: PropertyValueType.String, value: text }] };
  for (const change of ['edit', 'method', 'method of the provider itself'] as const) {
    const view = createModelMutationView(store, 'm');
    const state = {
      ...useViewerStore.getState(),
      ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }),
      mutationViews: new Map([['m', view]]),
    };
    const { pairs } = prepareListProviders(state, {});
    let yields = 0;
    Object.defineProperty(globalThis, 'scheduler', {
      configurable: true,
      value: { yield: async () => {
        if (++yields !== 1) return;
        if (change === 'edit') view.setProperty(last, propertySet, 'Value', text);
        else if (change === 'method') pairs[0].provider.getPropertySets = id => id === last ? [added] : [];
        else pairs[0].provider.getTypePropertySets = function (this: ListDataProvider, id) {
          return this === pairs[0].provider && id === last ? [added] : [];
        };
      } },
    });
    const result = await runListFederated({
      id: 'x', name: 'Chunked list', createdAt: 0, updatedAt: 0, entityTypes: [IfcTypeEnum.IfcWall], columns: [property()],
      groups: [{ combinator: 'AND', rules: [Rule.listCondition({
        source: 'property', psetName: propertySet, propertyName: 'Value', operator: 'exists', value: '',
      })] }],
    }, pairs, state);
    assert.ok(yields > 0);
    // The columns have always read through a copy of the provider.
    const value = change === 'method of the provider itself' ? null : text;
    assert.deepEqual(result.rows.map(row => [row.entityId, ...row.values]), [[last, value]], change);
  }
});

test('#15259 Lists honor replacement provider methods in filters and columns', async () => {
  const store = await repeatedFieldsStore();
  const view = createModelMutationView(store, 'm');
  const state = {
    ...useViewerStore.getState(),
    ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }),
    mutationViews: new Map([['m', view]]),
  };
  const [pair] = prepareListProviders(state, {}).pairs;
  const provider = {
    ...pair.provider,
    getEntityName: () => 'Wrapped wall',
    getPropertySets: () => [{
      name: propertySet, globalId: 'wrapped', properties: [{ name: 'First', type: PropertyValueType.String, value: 'updated' }],
    }],
    getQuantitySets: () => [{ name: quantitySet, quantities: [{ name: 'First', type: QuantityType.Length, value: 99 }] }],
  };
  const groups: ListDefinition['groups'] = [{ combinator: 'AND', rules: [Rule.listCondition({
    source: 'property', psetName: propertySet, propertyName: 'First', operator: 'equals', value: 'updated',
  })] }];
  const result = await runListFederated({
    id: 'x', name: 'Wrapped list', createdAt: 0, updatedAt: 0, groups, entityTypes: [IfcTypeEnum.IfcWall],
    expressIdsByModel: { m: [wall] },
    columns: [{ id: 'name', source: 'attribute', propertyName: 'Name' }, property(propertySet, 'First'), quantity(quantitySet, 'First')],
  }, [{ ...pair, provider }], state);
  assert.deepEqual(result.rows.map(row => row.values), [['Wrapped wall', 'updated', 99]]);
});

test('#15259 Lists use provider methods replaced after the run started', async () => {
  const wrapped = { name: propertySet, globalId: 'wrapped', properties: [{ name: 'Second', type: PropertyValueType.String, value: 'updated' }] };
  const lengths = { name: quantitySet, quantities: [{ name: 'First', type: QuantityType.Length, value: 99 }] };
  for (const live of [true, false]) {
    const store = await repeatedFieldsStore();
    const state = {
      ...useViewerStore.getState(),
      ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }),
      mutationViews: new Map(live ? [['m', createModelMutationView(store, 'm')]] : []),
    };
    const run = (replace: (provider: ListDataProvider) => void, wrap = (provider: ListDataProvider) => provider) => {
      const pairs = prepareListProviders(state, {}).pairs.map(pair => ({ ...pair, provider: wrap(pair.provider) }));
      const result = runListFederated({
        id: 'x', name: 'Wrapped list', createdAt: 0, updatedAt: 0, entityTypes: [IfcTypeEnum.IfcWall], expressIdsByModel: { m: [wall] },
        groups: [{ combinator: 'AND', rules: [Rule.listCondition({
          source: 'property', psetName: propertySet, propertyName: 'First', operator: 'equals', value: 'A',
        })] }],
        columns: [{ id: 'name', source: 'attribute', propertyName: 'Name' }, property(propertySet, 'Second'), quantity(quantitySet, 'First')],
      }, pairs, state);
      replace(pairs[0].provider);
      return result.then(({ rows }) => rows[0].values);
    };
    const [name, second, length] = await run(() => {});
    assert.deepEqual(await run(provider => { provider.getPropertySets = () => [wrapped]; }), [name, 'updated', length]);
    assert.deepEqual(await run(provider => { provider.getPropertySetsByName = () => [wrapped]; }), [name, 'updated', length]);
    assert.deepEqual(await run(provider => { provider.getQuantitySets = () => [lengths]; }), [name, second, 99]);
    assert.deepEqual(await run(provider => { provider.getEntityName = () => 'Wrapped wall'; }), ['Wrapped wall', second, length]);
    const frozen = await run(() => {}, provider => Object.freeze({ ...provider, getPropertySetsByName: undefined }));
    assert.deepEqual(frozen, [name, second, length]);
  }
});

test('#15259 only a set condition of a list pays for the named reads', async (t) => {
  const store = await repeatedFieldsStore();
  const state = {
    ...useViewerStore.getState(),
    ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }),
    mutationViews: new Map(),
  };
  const { pairs } = prepareListProviders(state, {});
  const { provider } = pairs[0];
  const readName = provider.getEntityName;
  // Going through the named reads binds a new function for every element.
  const bound = t.mock.fn(() => readName);
  provider.getEntityName = Object.assign((id: number) => readName.call(provider, id), { bind: bound });
  const result = await runListFederated({
    id: 'x', name: 'By name', createdAt: 0, updatedAt: 0, entityTypes: [IfcTypeEnum.IfcWall], columns: [property()],
    groups: [{ combinator: 'AND', rules: [Rule.listCondition({
      source: 'attribute', propertyName: 'Name', operator: 'exists', value: '',
    })] }],
  }, pairs, state);
  assert.deepEqual(result.rows.map(row => row.entityId), [wall, secondWall]);
  assert.equal(bound.mock.callCount(), 0);
});

test('#15259 a list of types reads the sets the types own, named and in full', async () => {
  const columns = [property(), property(propertySet, 'Inherited'), property('Added'), quantity()];
  const groups: ListDefinition['groups'] = [{ combinator: 'AND', rules: [Rule.listCondition({
    source: 'property', psetName: propertySet, propertyName: 'Inherited', operator: 'equals', value: 'By type',
  })] }];
  for (const change of ['no view', 'clean view', 'edited type', 'wall made a type', 'type made a wall', 'deleted type'] as const) {
    const store = await parse(withoutComplex);
    const view = change === 'no view' ? undefined : createModelMutationView(store, 'm');
    if (change === 'edited type') view?.setProperty(82, 'Added', 'Value', 'on the type', PropertyValueType.String);
    if (change === 'wall made a type') view?.setEntityType(wall, 'IfcWallType');
    if (change === 'type made a wall') view?.setEntityType(82, 'IfcWall');
    if (change === 'deleted type') view?.deleteEntity(82);
    const run = (full: boolean, scope: ListDefinition['groups']) =>
      lists(store, view, full)(columns, scope, [IfcTypeEnum.IfcWallType, IfcTypeEnum.IfcWall]);
    // Quantities of a type made a wall cannot be read: then with the same error.
    const outcome = (full: boolean, scope: ListDefinition['groups']) => run(full, scope).then(payload, String);
    for (const scope of [[], groups]) assert.deepEqual(await outcome(false, scope), await outcome(true, scope), change);
    if (change === 'no view' || change === 'clean view') {
      assert.deepEqual((await run(false, [])).rows.find(row => row.entityId === 82)?.values, ['Second', 'By type', null, 11], change);
    }
  }
});

test('#15259 an inherited condition finds nothing on a deleted parent that keeps its added sets', async () => {
  const store = await parse([
    "#12=IFCWALL('Wall000000000000000012',$,'Parent',$,$,$,$,$,.NOTDEFINED.);",
    "#13=IFCRELAGGREGATES('Rel0000000000000000013',$,$,$,#12,(#10));",
  ]);
  const view = createModelMutationView(store, 'm');
  view.createPropertySet(12, 'P', [{ name: 'Flag', value: 'yes' }]);
  const groups: ListDefinition['groups'] = [{ combinator: 'AND', rules: [Rule.listCondition({
    source: 'property', psetName: 'P', propertyName: 'Flag', operator: 'exists', value: '', inherit: 'aggregation',
  })] }];
  const matches = async (full: boolean) => (await lists(store, view, full)([], groups)).rows.map(row => row.entityId);
  for (const full of [true, false]) assert.deepEqual(await matches(full), [wall, 12]);
  view.deleteEntity(12);
  for (const full of [true, false]) assert.deepEqual(await matches(full), []);
});

test('#15259 a list filter calls provider methods on the provider itself', async () => {
  const store = await repeatedFieldsStore();
  const state = {
    ...useViewerStore.getState(),
    ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }),
    mutationViews: new Map(),
  };
  const flags = [{ name: 'P', globalId: 'p', properties: [{ name: 'Flag', type: PropertyValueType.String, value: 'yes' }] }];
  const { pairs } = prepareListProviders(state, {});
  const { provider } = pairs[0];
  const sets = new WeakMap([[provider, flags]]);
  provider.getTypePropertySets = function (this: ListDataProvider) { return sets.get(this) ?? []; };
  const result = await runListFederated({
    id: 'x', name: 'Own state', createdAt: 0, updatedAt: 0, entityTypes: [IfcTypeEnum.IfcWall], columns: [],
    groups: [{ combinator: 'AND', rules: [Rule.listCondition({
      source: 'property', psetName: 'P', propertyName: 'Flag', operator: 'exists', value: '',
    })] }],
  }, pairs, state);
  assert.deepEqual(result.rows.map(row => row.entityId), [wall, secondWall]);
});

test('#15259 a reused Lens provider reads replacement property and quantity maps', async () => {
  const store = await parse(withoutComplex);
  const provider = lens(store);
  const read = () => {
    const values: unknown[] = [];
    provider.forEachEntity(id => {
      if (id !== wall) return;
      values.push(provider.getPropertyValue(id, propertySet, 'Value'), provider.getQuantityValue(id, quantitySet, 'Length'));
    });
    return values;
  };
  assert.deepEqual(read(), ['First', 7]);
  store.onDemandPropertyMap = new Map([[wall, [31]]]);
  assert.deepEqual(read(), ['Second', 7]);
  store.onDemandQuantityMap = new Map([[wall, [61]]]);
  assert.deepEqual(read(), ['Second', 11]);
});

test('#15259 a list reads the replacement store after its live filter pass', async () => {
  const first = await repeatedFieldsStore('stable2');
  const current = await repeatedFieldsStore('current');
  const view = createModelMutationView(first, 'm');
  const stateFor = (store: IfcDataStore) => ({
    ...useViewerStore.getState(),
    ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }),
    mutationViews: new Map([['m', view]]),
  });
  const state = stateFor(first);
  const viewer = createStore(() => state);
  registerMutationViewStoreBinding(viewer);
  const { pairs } = prepareListProviders(state, {});
  const groups: ListDefinition['groups'] = [{ combinator: 'AND', rules: [Rule.listCondition({
    source: 'property', psetName: propertySet, propertyName: 'First', operator: 'equals', value: 'A',
  })] }];
  const result = runListFederated({
    id: 'x', name: 'Live list', createdAt: 0, updatedAt: 0, groups, entityTypes: [IfcTypeEnum.IfcWall],
    expressIdsByModel: { m: [wall] }, columns: [property(propertySet, 'Second')],
  }, pairs, state);
  viewer.setState(stateFor(current));
  assert.equal(view.getForEntity(wall)[0].properties[1].value, 'current');
  assert.deepEqual((await result).rows.map(row => row.values), [['current']]);
});

test('#15259 a live Lens alias uses the current base set map on each read', async () => {
  const store = await parse(withoutComplex);
  const view = createModelMutationView(store, 'm');
  const alias = view.createEntity('IfcWall', ['Wall000000000000000012']).expressId;
  view.setEntityAlias(alias, wall);
  const provider = lens(store, view);
  const values: unknown[] = [];
  provider.forEachEntity(id => {
    if (id !== alias) return;
    values.push(provider.getPropertyValue(id, propertySet, 'Value'));
    store.onDemandPropertyMap = new Map([[wall, [31]]]);
    values.push(provider.getPropertyValue(id, propertySet, 'Value'));
  });
  assert.deepEqual(values, ['First', 'Second']);
});

test('#15259 source reads of a set name starting with a slash stay named', async (t) => {
  const decoded = decodedEntityIds(t);
  const rows = withoutComplex.map(row => row.replaceAll("'Pset_Wanted'", "'/Pset_Wanted'"));
  for (const kind of ['lens', 'chart'] as const) {
    const store = await parse(rows);
    decoded.length = 0;
    const value = kind === 'lens' ? lens(store).getPropertyValue(wall, '/Pset_Wanted', 'Value')
      : chartValue(store, property('/Pset_Wanted')).value;
    assert.equal(value, 'First', kind);
    assert.equal(decoded.includes(25), false, `${kind} decoded the unrelated property`);
  }
});

test('#15259 a live property read warns about deep STEP attributes in the set it reads', async (t) => {
  const nested = '('.repeat(103) + "IFCLABEL('deep')" + ')'.repeat(103);
  const store = await parse([
    ...withoutComplex,
    `#100=IFCPROPERTYLISTVALUE('Nested',$,${nested},$);`,
    "#101=IFCPROPERTYSET('Set0000000000000000101',$,'Pset_Deep',$,(#100));",
    "#102=IFCRELDEFINESBYPROPERTIES('Rel0000000000000000102',$,$,$,(#10),#101);",
  ], true);
  const provider = lens(store, createModelMutationView(store, 'm'));
  const warning = t.mock.method(console, 'warn', () => {});
  const hasDepthWarning = () => warning.mock.calls.some(call => String(call.arguments[0]).includes('Maximum parse depth exceeded'));
  assert.equal(provider.getPropertyValue(wall, propertySet, 'Value'), 'First');
  assert.equal(hasDepthWarning(), false);
  provider.getPropertyValue(wall, 'Pset_Deep', 'Nested');
  assert.equal(hasDepthWarning(), true);
});

test('#15259 a live chart reads a repeated set once in each synchronous row', async (t) => {
  const store = await repeatedFieldsStore();
  for (const id of [wall, secondWall]) store.entities.flags[store.entities.expressId.indexOf(id)] |= EntityFlags.HAS_GEOMETRY;
  const view = createModelMutationView(store, 'm');
  const state = {
    ...useViewerStore.getState(),
    ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }),
    mutationViews: new Map([['m', view]]),
  };
  const getForEntity = t.mock.method(view, 'getForEntity');
  const first = { kind: 'property', psetName: propertySet, propertyName: 'First', valueKind: 'category' } as const;
  const dataset = buildElementsDataset({ kind: 'all' }, [
    first,
    { kind: 'attribute', attributeName: 'Name', valueKind: 'category' },
    { ...first, propertyName: 'Second' },
    first,
  ], state);
  assert.deepEqual(dataset.rows.map(row => row.values.slice(-3)), [['A', 'Wall', 'B'], ['A', 'Wall 2', 'B']]);
  assert.deepEqual(getForEntity.mock.calls.map(call => call.arguments[0]), [wall, secondWall]);
});
