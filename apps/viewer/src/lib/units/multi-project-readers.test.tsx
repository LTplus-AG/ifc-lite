/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14634: a file merged from two models keeps both `IfcProject`s, one in metres and degrees and one in millimetres and
 * radians. Each reader must take an element's numbers in the units of its own project. The same wall is in both
 * projects, written in each one's units, so every converted number has to agree.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { elementFieldColumnId, type ElementFieldBinding } from '@ifc-lite/charts';
import { IfcTypeEnum, QuantityType } from '@ifc-lite/data';
import { StepExporter } from '@ifc-lite/export';
import { executeList, type ListDataProvider, type ListDefinition } from '@ifc-lite/lists';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { extractQuantitiesOnDemand, IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { summarizeSelection } from '@/components/viewer/properties/selectionSummary';
import { PropertiesPanel } from '@/components/viewer/PropertiesPanel';
import { useSelectionQuantitySummary } from '@/components/viewer/tools/measure-modes/use-selection-quantity-summary';
import { measureTools } from '@/lib/agent-tools/measure-tools';
import type { ReadyModel, ToolHost } from '@/lib/agent-tools/types';
import { zoneQuantitySources } from '@/lib/assistant/adapters/zone-volume-bases';
import { buildElementsDataset } from '@/lib/charts/datasets/elements';
import { resolveElementTagLabel } from '@/lib/drawing/element-tags';
import { createProjectUnitListDataProvider, namedListSetReads } from '@/lib/lists/project-unit-quantities';
import { entityUnitContexts } from '@/lib/units/entity-project-units';
import { useViewerStore } from '@/store';
import { entityRefToString } from '@/store/types';
import { seedModel } from '@/test/properties-panel-harness.js';
import { advance, cleanup, render } from '@/test/render.js';

type Units = 'metre' | 'millimetre' | 'undeclared' | 'angle only' | 'unreadable';
const VALUES = {
  metre: { volume: '2.', area: '4.', length: '0.3', angle: '180.', floor: '5.' },
  millimetre: { volume: '2.E+09', area: '4.E+06', length: '300.', angle: '3.14159265358979', floor: '5.E+06' },
};
const WALL = 10, OPENING = 21, SPACE = 27, SECOND = 100;

/** One project with a wall, an opening in it and a space. Its ids start at `o`. */
function project(o: number, units: Units, values: keyof typeof VALUES): string {
  const v = VALUES[values];
  const guid = (n: number) => `'0Multi${String(o + n).padStart(16, '0')}'`;
  return `
#${o + 1}=IFCPROJECT(${guid(1)},$,'P',$,$,$,$,$,${units === 'undeclared' ? '$' : `#${o + (units === 'unreadable' ? 99 : 2)}`});
#${o + 2}=IFCUNITASSIGNMENT((${units === 'angle only' ? '' : `#${o + 3},`}#${o + (units === 'metre' ? 4 : 5)}));
#${o + 3}=IFCSIUNIT(*,.LENGTHUNIT.,${units === 'metre' ? '$' : '.MILLI.'},.METRE.);
#${o + 4}=IFCCONVERSIONBASEDUNIT(#${o + 7},.PLANEANGLEUNIT.,'DEGREE',#${o + 6});
#${o + 5}=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#${o + 6}=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.0174532925199433),#${o + 5});
#${o + 7}=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);
#${o + 8}=IFCSITE(${guid(8)},$,'S',$,$,$,$,$,$,$,$,$,$,$);
#${o + 9}=IFCRELAGGREGATES(${guid(9)},$,$,$,#${o + 1},(#${o + 8}));
#${o + 10}=IFCWALL(${guid(10)},$,'W',$,$,$,#${o + 26},$,$);
#${o + 11}=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(11)},$,$,$,(#${o + 10}),#${o + 8});
#${o + 12}=IFCQUANTITYVOLUME('NetVolume',$,$,${v.volume},$);
#${o + 13}=IFCQUANTITYAREA('NetSideArea',$,$,${v.area},$);
#${o + 14}=IFCQUANTITYLENGTH('Width',$,$,${v.length},$);
#${o + 15}=IFCELEMENTQUANTITY(${guid(15)},$,'Qto_WallBaseQuantities',$,$,(#${o + 12},#${o + 13},#${o + 14}));
#${o + 16}=IFCRELDEFINESBYPROPERTIES(${guid(16)},$,$,$,(#${o + 10}),#${o + 15});
#${o + 17}=IFCPROPERTYSINGLEVALUE('Reach',$,IFCLENGTHMEASURE(${v.length}),$);
#${o + 18}=IFCPROPERTYSINGLEVALUE('Slope',$,IFCPLANEANGLEMEASURE(${v.angle}),$);
#${o + 19}=IFCPROPERTYSET(${guid(19)},$,'Pset_Dims',$,(#${o + 17},#${o + 18}));
#${o + 20}=IFCRELDEFINESBYPROPERTIES(${guid(20)},$,$,$,(#${o + 10}),#${o + 19});
#${o + 21}=IFCOPENINGELEMENT(${guid(21)},$,'O',$,$,$,$,$,$);
#${o + 22}=IFCRELVOIDSELEMENT(${guid(22)},$,$,$,#${o + 10},#${o + 21});
#${o + 23}=IFCQUANTITYLENGTH('Depth',$,$,${v.length},$);
#${o + 24}=IFCELEMENTQUANTITY(${guid(24)},$,'Qto_OpeningElementBaseQuantities',$,$,(#${o + 23}));
#${o + 25}=IFCRELDEFINESBYPROPERTIES(${guid(25)},$,$,$,(#${o + 21}),#${o + 24});
#${o + 26}=IFCPRODUCTDEFINITIONSHAPE($,$,());
#${o + 27}=IFCSPACE(${guid(27)},$,'R',$,$,$,$,$,$,$,$);
#${o + 28}=IFCRELAGGREGATES(${guid(28)},$,$,$,#${o + 8},(#${o + 27}));
#${o + 29}=IFCQUANTITYAREA('NetFloorArea',$,$,${v.floor},$);
#${o + 30}=IFCELEMENTQUANTITY(${guid(30)},$,'Qto_SpaceBaseQuantities',$,$,(#${o + 29}));
#${o + 31}=IFCRELDEFINESBYPROPERTIES(${guid(31)},$,$,$,(#${o + 27}),#${o + 30});`;
}

async function parse(...projects: string[]): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(`ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('t','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;${projects.join('')}
ENDSEC;
END-ISO-10303-21;
`);
  return new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
}
const metreFirst = () => parse(project(0, 'metre', 'metre'), project(SECOND, 'millimetre', 'millimetre'));
const millimetreFirst = () => parse(project(0, 'millimetre', 'millimetre'), project(SECOND, 'metre', 'metre'));

const near = (actual: unknown, expected: number, what = '') => assert.ok(
  typeof actual === 'number' && Math.abs(actual - expected) <= Math.abs(expected) * 1e-6, `${what} ${String(actual)} is not ${expected}`);

const LIST: ListDefinition = {
  id: 'l', name: 'n', createdAt: 0, updatedAt: 0, entityTypes: [IfcTypeEnum.IfcWall], groups: [],
  columns: [
    { id: 'n', source: 'attribute', propertyName: 'Name' },
    { id: 'v', source: 'quantity', psetName: 'Qto_WallBaseQuantities', propertyName: 'NetVolume' },
    { id: 'a', source: 'quantity', psetName: 'Qto_WallBaseQuantities', propertyName: 'NetSideArea' },
    { id: 'w', source: 'quantity', psetName: 'Qto_WallBaseQuantities', propertyName: 'Width' },
    { id: 'r', source: 'property', psetName: 'Pset_Dims', propertyName: 'Reach' },
    { id: 's', source: 'property', psetName: 'Pset_Dims', propertyName: 'Slope' },
  ],
  grouping: { columnId: 'n', sumColumnIds: ['v', 'w'] },
};
const cells = (provider: ListDataProvider) => executeList(LIST, provider, 'm').rows.map((row) => row.values.slice(1));
const lengthOf = (provider: ListDataProvider, id: number) => provider.getQuantitySets(id).flatMap((set) => set.quantities)
  .find((quantity) => quantity.type === QuantityType.Length)?.value;

const initial = useViewerStore.getState();
afterEach(() => { cleanup(); useViewerStore.setState(initial, true); });

describe('lists over a file with a metre and a millimetre project (#14634)', () => {
  it('give every row in the unit of the first project, whichever that is', async () => {
    for (const [store, expected] of [
      [await metreFirst(), [2, 4, 0.3, 0.3, 180]],
      [await millimetreFirst(), [2e9, 4e6, 300, 300, Math.PI]],
    ] as const) {
      const provider = createProjectUnitListDataProvider(store);
      const rows = cells(provider);
      assert.equal(rows.length, 2);
      for (const row of rows) row.forEach((cell, i) => near(cell, expected[i], LIST.columns[i + 1].propertyName));
      const { summary } = executeList(LIST, provider, 'm');
      near(summary?.sums.v, expected[0] * 2, 'sum of volumes');
      near(summary?.sums.w, expected[2] * 2, 'sum of widths');
    }
  });

  it('do so after an edit is saved and the file is opened again, whichever project is first', async () => {
    for (const open of [metreFirst, millimetreFirst]) {
      const store = await open(), view = new MutablePropertyView(null, 'm');
      view.setProperty(SECOND + WALL, 'Pset_Edit', 'Mark', 'edited');
      const saved = new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content);
      assert.ok(saved.includes("'edited'"));
      const reopened = await new IfcParser().parseColumnar(new TextEncoder().encode(saved).buffer as ArrayBuffer, { disableWorkerScan: true });
      assert.deepEqual(cells(createProjectUnitListDataProvider(reopened)), cells(createProjectUnitListDataProvider(store)));
    }
  });

  it('do so in the reads of a set by its name, and for an opening, which only its wall places', async () => {
    const store = await metreFirst();
    const provider = createProjectUnitListDataProvider(store);
    const named = namedListSetReads(provider, () => true, store);
    const width = named?.getQuantitySetsByName?.(SECOND + WALL, 'Qto_WallBaseQuantities')
      ?.flatMap((set) => set.quantities).find((quantity) => quantity.name === 'Width');
    near(width?.value, 0.3);
    const reach = named?.getPropertySetsByName?.(SECOND + WALL, 'Pset_Dims')
      ?.flatMap((set) => set.properties).find((property) => property.name === 'Reach');
    near(reach?.value, 0.3);
    near(lengthOf(provider, SECOND + OPENING), 0.3);
  });

  it('take the units of the file for a project without a length unit, not metres', async () => {
    for (const units of ['undeclared', 'angle only'] as const) {
      const store = await parse(project(0, 'millimetre', 'millimetre'), project(SECOND, units, 'millimetre'));
      const rows = cells(createProjectUnitListDataProvider(store));
      assert.equal(rows.length, 2);
      for (const row of rows) [2e9, 4e6, 300, 300, Math.PI].forEach((value, i) => near(row[i], value, `${units}, column ${i}`));
    }
  });

  it('do not add up numbers of a project whose units cannot be read', async () => {
    const store = await parse(project(0, 'millimetre', 'millimetre'), project(SECOND, 'unreadable', 'millimetre'));
    const provider = createProjectUnitListDataProvider(store);
    const [first, second] = cells(provider);
    near(first[2], 300);
    for (const cell of second) assert.notEqual(typeof cell, 'number');
    near(executeList(LIST, provider, 'm').summary?.sums.w, 300);
  });

  it('follow a wall that is moved to the other project', async () => {
    const store = await metreFirst();
    const view = new MutablePropertyView(store.properties, 'm');
    view.setQuantityExtractor((id) => extractQuantitiesOnDemand(store, id));
    const provider = createProjectUnitListDataProvider(store, '', undefined, view);
    near(lengthOf(provider, SECOND + WALL), 0.3);
    view.setAttribute(SECOND + 11, 'RelatingStructure', '#8');
    near(lengthOf(provider, SECOND + WALL), 300);
    near(lengthOf(provider, SECOND + OPENING), 300, 'the opening in it');
  });

  it('leave a file with one project as it is written', async () => {
    const provider = createProjectUnitListDataProvider(await parse(project(0, 'millimetre', 'millimetre')));
    assert.deepEqual(cells(provider), [[2e9, 4e6, 300, 300, 3.14159265358979]]);
  });
});

describe('the other readers of one element (#14634)', () => {
  const summary = (store: IfcDataStore, expressId: number, view?: MutablePropertyView) => {
    const { properties, quantities } = summarizeSelection([{ modelId: 'm', expressId }], () => ({ store, view, modelName: 'm' }), {}, 'en');
    return new Map([...properties, ...quantities].flatMap((group) => group.rows).map((row) => [row.name, row.value]));
  };

  it('label its numbers with the units of its project in the summary of a selection', async () => {
    const store = await metreFirst();
    const first = summary(store, WALL), second = summary(store, SECOND + WALL);
    assert.deepEqual([first.get('Width'), first.get('Reach'), first.get('Slope')], ['0.3 m', '0.3 m', '180 °']);
    assert.deepEqual([second.get('Width'), second.get('Reach')], ['300 mm', '300 mm']);
    assert.match(String(second.get('Slope')), /^3\.14\d* rad$/);
    const edited = new MutablePropertyView(store.properties, 'm');
    edited.setQuantityExtractor((id) => extractQuantitiesOnDemand(store, id));
    assert.equal(summary(store, SECOND + WALL, edited).get('Width'), '300 mm');
  });

  it('do so with the millimetre project first, in the summary, the Properties panel and on a room tag', async () => {
    const store = await millimetreFirst();
    assert.deepEqual([summary(store, WALL).get('Width'), summary(store, SECOND + WALL).get('Width')], ['300 mm', '0.3 m']);
    seedModel('m', 0, store, SECOND + WALL);
    const container = render(<PropertiesPanel />);
    await advance(0);
    const reach = container.querySelector(`[data-prop-key="${SECOND + WALL}:Pset_Dims:Reach"]`);
    assert.ok(reach?.querySelector('[title="0.3 m"]'), reach?.outerHTML);
    const label = (entityId: number) => resolveElementTagLabel({
      id: 't', modelId: 'm', entityId, anchor: { x: 0, y: 0 }, offset: { x: 0, y: 0 }, template: 'auto',
    });
    assert.deepEqual([label(SPACE), label(SECOND + SPACE)], ['R · ≈ 5000000 mm²', 'R · ≈ 5 m²']);
  });

  it('do so in the Properties panel, on a room tag, for a zone and in the agent tools', async () => {
    const store = await metreFirst();
    seedModel('m', 0, store, SECOND + WALL);
    const container = render(<PropertiesPanel />);
    await advance(0);
    const reach = container.querySelector(`[data-prop-key="${SECOND + WALL}:Pset_Dims:Reach"]`);
    // In edit mode the row shows the number in an input and the unit in its title.
    assert.ok(reach?.querySelector('[title="300 mm"]'), reach?.outerHTML);

    const label = (entityId: number) => resolveElementTagLabel({
      id: 't', modelId: 'm', entityId, anchor: { x: 0, y: 0 }, offset: { x: 0, y: 0 }, template: 'auto',
    });
    assert.equal(label(SPACE), 'R · ≈ 5 m²');
    assert.equal(label(SECOND + SPACE), 'R · ≈ 5000000 mm²');

    const sources = zoneQuantitySources(useViewerStore.getState());
    assert.equal(sources({ modelId: 'm', expressId: WALL }).scale, 1);
    near(sources({ modelId: 'm', expressId: SECOND + WALL }).scale, 1e-9);

    // The tool reads its quantities through the SDK context and nothing else of it.
    const model = { id: 'm', name: 'm', fileSize: 0, status: 'ready', store, mutationView: () => null,
      bim: { quantities: ({ expressId }: { expressId: number }) => extractQuantitiesOnDemand(store, expressId) } } as unknown as ReadyModel;
    const unit = async (tool: 'geometry_volume' | 'geometry_area', express_id: number) =>
      ((await measureTools[tool].run({} as unknown as ToolHost, model, { express_id }, {})).structured as { unit: string }).unit;
    assert.deepEqual([await unit('geometry_volume', WALL), await unit('geometry_volume', SECOND + WALL)], ['m³', 'mm³']);
    assert.deepEqual([await unit('geometry_area', WALL), await unit('geometry_area', SECOND + WALL)], ['m²', 'mm²']);
  });

  it('add up the declared volumes of a selection across both projects', async () => {
    const store = await metreFirst();
    seedModel('m', 0, store, WALL);
    useViewerStore.setState({ selectedEntitiesSet: new Set([WALL, SECOND + WALL].map((expressId) => entityRefToString({ modelId: 'm', expressId }))) });
    let latest: ReturnType<typeof useSelectionQuantitySummary> | null = null;
    const Probe = () => { latest = useSelectionQuantitySummary(); return null; };
    render(<Probe />);
    const read = latest as ReturnType<typeof useSelectionQuantitySummary> | null;
    const volume = read?.summary?.declared.find((bucket) => bucket.quantityType === QuantityType.Volume);
    assert.equal(volume?.contributing, 2);
    near(volume?.total, 4);
  });

  it('put both walls in one unit in a chart', async () => {
    const fields: ElementFieldBinding[] = [
      { kind: 'quantity', valueKind: 'number', qsetName: 'Qto_WallBaseQuantities', quantityName: 'NetVolume', dataType: 'IFCVOLUMEMEASURE' },
      { kind: 'property', valueKind: 'number', psetName: 'Pset_Dims', propertyName: 'Reach', dataType: 'IFCLENGTHMEASURE' },
      { kind: 'property', valueKind: 'category', psetName: 'Pset_Dims', propertyName: 'Reach', dataType: 'IFCLENGTHMEASURE' },
    ];
    for (const [open, length, unit, shown] of [
      [metreFirst, 0.3, 'm', ['0.3 m', '300 mm']],
      [millimetreFirst, 300, 'mm', ['300 mm', '0.3 m']],
    ] as const) {
      seedModel('m', 0, await open(), WALL);
      const dataset = buildElementsDataset({ kind: 'all' }, fields, useViewerStore.getState());
      const column = (field: ElementFieldBinding) => dataset.columns.findIndex((entry) => entry.id === elementFieldColumnId(field));
      const walls = [WALL, SECOND + WALL].map((id) => dataset.rows.find((row) => row.ids[0] === id)?.values);
      for (const wall of walls) {
        near(wall?.[column(fields[0])], 2, 'volume');
        near(wall?.[column(fields[1])], length, 'length');
      }
      assert.deepEqual([0, 1].map((index) => dataset.columns[column(fields[index])].unit), ['m³', unit]);
      assert.deepEqual(walls.map((wall) => wall?.[column(fields[2])]), shown);
    }
  });
});

describe('a later project once the session has deleted the first one, in millimetres (#14634)', () => {
  const THIRD = 200;
  /** The project of the file that is in millimetres is deleted. */
  const withoutFirst = (store: IfcDataStore) => {
    const view = new MutablePropertyView(store.properties, 'm');
    view.setQuantityExtractor((id) => extractQuantitiesOnDemand(store, id));
    view.deleteEntity(1);
    return view;
  };
  const metres = { symbol: 'm', siScale: 1 };

  it('has no known units when it declares no length unit, rather than metres', async () => {
    for (const units of ['undeclared', 'angle only'] as const) {
      const store = await parse(project(0, 'millimetre', 'millimetre'), project(SECOND, units, 'millimetre'));
      const view = withoutFirst(store), contexts = entityUnitContexts(store, view);
      for (const context of [contexts.of(SECOND + WALL), contexts.file]) assert.deepEqual([context.status, context.value], ['unavailable', null], units);
      seedModel('m', 0, store, SECOND + WALL);
      useViewerStore.setState({ mutationViews: new Map([['m', view]]) });
      const source = zoneQuantitySources(useViewerStore.getState())({ modelId: 'm', expressId: SECOND + WALL });
      assert.deepEqual([source.unitStatus, source.scale], ['unavailable', null], units);
    }
  });

  it('keeps the units it declares, which then answer for the file, and lends them to no other project', async () => {
    const store = await parse(
      project(0, 'millimetre', 'millimetre'), project(SECOND, 'metre', 'metre'), project(THIRD, 'undeclared', 'millimetre'));
    const before = entityUnitContexts(store, undefined);
    assert.equal(before.of(THIRD + WALL).value?.resolvedForUnitType('LENGTHUNIT')?.symbol, 'mm');
    const after = entityUnitContexts(store, withoutFirst(store));
    for (const context of [after.of(SECOND + WALL), after.file]) assert.deepEqual(context.value?.resolvedForUnitType('LENGTHUNIT'), metres);
    assert.equal(after.of(THIRD + WALL).status, 'unavailable');
  });
});
