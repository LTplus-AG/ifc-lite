/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { EntityFlags, IfcTypeEnum } from '@ifc-lite/data';
import type { ColumnDefinition, ListDefinition } from '@ifc-lite/lists';
import {
  attachDataStoreAccessors, EntityExtractor, extractPropertiesOnDemand, extractQuantitiesOnDemand,
  extractTypePropertiesOnDemand, extractTypeQuantitiesOnDemand, IfcParser, type IfcDataStore,
} from '@ifc-lite/parser';
import { Rule } from '@ifc-lite/rules';
import { createElementFieldReader } from '@/lib/charts/element-field-reader';
import { buildElementsDataset } from '@/lib/charts/datasets/elements';
import { createLensDataProvider } from '@/lib/lens/adapter';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { createModelMutationView } from '@/utils/model-mutation-view';
import type { MutablePropertyView } from '@ifc-lite/mutations';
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
  return (columns: ColumnDefinition[], groups: ListDefinition['groups'] = []) => runListFederated({
    id: 'x', name: 'Wall quantities', createdAt: 0, updatedAt: 0, columns, entityTypes: [IfcTypeEnum.IfcWall], groups,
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

async function repeatedFieldsStore() {
  return parse([
    "#20=IFCPROPERTYSINGLEVALUE('First',$,IFCLABEL('A'),$);",
    "#21=IFCPROPERTYSINGLEVALUE('Second',$,IFCLABEL('B'),$);",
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
