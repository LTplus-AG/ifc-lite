/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #16082: a save says so when elements or a map conversion of a deleted IfcProject are then read in another length unit.
 * The Rust twin is `step_log_deleted_project_16082.rs`, with the same file and the same lines.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { extractPropertiesOnDemand, IfcParser } from '@ifc-lite/parser';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';

type Unit = 'm' | 'nested m' | 'mm' | 'nm' | 'ft' | 'survey ft' | 'none' | 'unreadable';
const ORDERS = [['m', 'mm', '1000', '0.001'], ['mm', 'm', '0.001', '1000']] as const;

const PREFIX: Partial<Record<Unit, string>> = { mm: '.MILLI.', nm: '.NANO.' };
/** 'nested m': a metre by way of two conversion based units, which this export cannot rewrite but readers follow; with a degree and a franc. */
const nested = (at: number): string[] => [
  `#${at + 2}=IFCUNITASSIGNMENT((#${at + 8},#${at + 9},#${at + 3}));`,
  `#${at + 3}=IFCCONVERSIONBASEDUNIT(#${at + 20},.LENGTHUNIT.,'outer',#${at + 4});`, `#${at + 4}=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(1.),#${at + 5});`,
  `#${at + 5}=IFCCONVERSIONBASEDUNIT(#${at + 20},.LENGTHUNIT.,'inner',#${at + 6});`, `#${at + 6}=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(1.),#${at + 7});`,
  `#${at + 7}=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);`, `#${at + 20}=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);`,
  `#${at + 8}=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);`, `#${at + 9}=IFCMONETARYUNIT('CHF');`,
];
const units = (at: number, unit: Unit): string[] => unit === 'none' ? [] : unit === 'nested m' ? nested(at) : [
  `#${at + 2}=IFCUNITASSIGNMENT((#${at + 3}));`,
  ...(unit === 'ft' || unit === 'survey ft' ? [
    `#${at + 3}=IFCCONVERSIONBASEDUNIT($,.LENGTHUNIT.,'${unit}',#${at + 4});`,
    `#${at + 4}=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(${unit === 'ft' ? '0.3048' : '0.3048006096'}),#${at + 5});`,
    `#${at + 5}=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);`,
  ] : [`#${at + 3}=IFCSIUNIT(*,.LENGTHUNIT.,${PREFIX[unit] ?? '$'},${unit === 'unreadable' ? '.CUBIT.' : '.METRE.'});`]),
];

/** A project with a site and two walls on it, its records from `at` on. `map`: how it states a map conversion. */
function project(at: number, name: string, unit: Unit, map?: 'record' | 'set'): string[] {
  const guid = (n: number) => `'${String(at + n).padStart(22, '0')}'`;
  return [
    `#${at + 1}=IFCPROJECT(${guid(1)},$,'${name}',$,$,$,$,(#${at + 10}),${unit === 'none' ? '$' : `#${at + 2}`});`,
    ...units(at, unit),
    `#${at + 10}=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#${at + 11},$);`,
    `#${at + 11}=IFCAXIS2PLACEMENT3D(#${at + 12},$,$);`, `#${at + 12}=IFCCARTESIANPOINT((0.,0.,0.));`,
    `#${at + 40}=IFCSITE(${guid(40)},$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);`,
    `#${at + 41}=IFCRELAGGREGATES(${guid(41)},$,$,$,#${at + 1},(#${at + 40}));`,
    `#${at + 42}=IFCWALL(${guid(42)},$,'W1',$,$,$,$,$,$);`, `#${at + 43}=IFCWALL(${guid(43)},$,'W2',$,$,$,$,$,$);`,
    `#${at + 44}=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(44)},$,$,$,(#${at + 42},#${at + 43}),#${at + 40});`,
    ...(map === 'record' ? [
      `#${at + 30}=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);`,
      `#${at + 32}=IFCMAPCONVERSION(#${at + 10},#${at + 30},2600000.,1200000.,400.,$,$,1.);`,
    ] : map === 'set' ? [
      `#${at + 50}=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(2600000.),$);`,
      `#${at + 54}=IFCPROPERTYSET(${guid(54)},$,'ePSet_MapConversion',$,(#${at + 50}));`,
      `#${at + 55}=IFCRELDEFINESBYPROPERTIES(${guid(55)},$,$,$,(#${at + 40}),#${at + 54});`,
    ] : []),
  ];
}

const file = (...projects: string[][]): string =>
  `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${projects.flat().join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;

async function save(text: string, edit: (view: MutablePropertyView) => void) {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);
  const view = new MutablePropertyView(null, 'model');
  view.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
  view.setExpressIdWatermark(899);
  edit(view);
  const { stats } = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
  return { lines: stats.warnings.filter((w) => w.startsWith('IfcProject ')), details: stats.warningDetails?.filter(({ code }) => code.startsWith('deletedProject')) };
}
const remove = (...ids: number[]) => (view: MutablePropertyView) => { for (const id of ids) view.deleteEntity(id); };

const elements = (project: string, unit: string, readIn: string, factor: string, total: number) =>
  `IfcProject ${project} was deleted, but its elements stay in the file. Their numbers are in ${unit} and are now read in ${readIn}, so they have ${factor} times their real size (elements affected: ${total}).`;
const conversion = (project: string, unit: string, readIn: string, factor: string) =>
  `IfcProject ${project} was deleted, but its map conversion stays in the file. It is meant for lengths in ${unit} and is now used for lengths in ${readIn}, so place and size on the map are wrong (factor ${factor}).`;
const unknown = (project: string, total = 3) =>
  `IfcProject ${project} was deleted, but its elements stay in the file. The length unit of their numbers or the one they are now read in cannot be read, so sizes may be wrong (elements affected: ${total}).`;
const unknownConversion = (project: string) =>
  `IfcProject ${project} was deleted, but its map conversion stays in the file. The length unit it is meant for or the one it is now used for cannot be read, so place and size on the map may be wrong.`;

describe('a save after the session deleted a project in another length unit (#16082)', () => {
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });

  it.each(ORDERS)('%s then %s: names the project, both units, the factor and how many elements', async (a, b, second, first) => {
    const text = file(project(0, 'A', a), project(100, 'B', b));
    expect((await save(text, remove(1))).lines).toEqual([elements('#1 "A"', a, b, first, 3)]);
    const { lines, details } = await save(text, remove(101));
    expect(lines).toEqual([elements('#101 "B"', b, a, second, 3)]);
    expect(details).toEqual([{ code: 'deletedProjectElements', message: lines[0], params: { project: '#101 "B"', unit: b, readIn: a, factor: second, total: 3 } }]);
  });

  it.each(ORDERS)('%s then %s: counts only what stays, and says nothing once nothing does', async (a, b, second) => {
    const text = file(project(0, 'A', a), project(100, 'B', b));
    expect((await save(text, remove(101, 142))).lines).toEqual([elements('#101 "B"', b, a, second, 2)]);
    expect((await save(text, remove(101, 140, 142, 143))).lines).toEqual([]);
  });

  it.each(ORDERS)('%s then %s: a map conversion left behind, as a record or as a property set', async (a, b, second, first) => {
    for (const map of ['record', 'set'] as const) {
      const later = file(project(0, 'A', a), project(100, 'B', b, map));
      expect((await save(later, remove(101))).lines, map).toEqual([elements('#101 "B"', b, a, second, 3), conversion('#101 "B"', b, a, second)]);
      // The one of the project that stays is right.
      expect((await save(later, remove(1))).lines, map).toEqual([elements('#1 "A"', a, b, first, 3)]);
    }
  });

  it('is silent for projects in the same unit, one without a unit of its own, and a session that deletes no project', async () => {
    for (const unit of ['m', 'mm'] as const) for (const other of [unit, 'none'] as const) {
      expect((await save(file(project(0, 'A', unit, 'record'), project(100, 'B', other)), remove(101))).lines).toEqual([]);
    }
    const mixed = file(project(0, 'A', 'm'), project(100, 'B', 'mm', 'record'));
    expect((await save(mixed, remove(142))).lines).toEqual([]);
    expect((await save(mixed, () => {})).lines).toEqual([]);
  });

  it('counts the elements of a project that took its unit from the deleted first one', async () => {
    expect((await save(file(project(0, 'A', 'mm'), project(100, 'B', 'none')), remove(1))).lines).toEqual([elements('#1 "A"', 'mm', 'm', '1000', 6)]);
  });

  it('warns too when the only project is deleted: without one, a file is read in metres', async () => {
    expect((await save(file(project(0, 'A', 'mm')), remove(1))).lines).toEqual([elements('#1 "A"', 'mm', 'm', '1000', 3)]);
    expect((await save(file(project(0, 'A', 'm')), remove(1))).lines).toEqual([]);
  });

  it('says that the sizes may be wrong when a unit cannot be read', async () => {
    const text = file(project(0, 'A', 'm'), project(100, 'B', 'unreadable', 'record'));
    expect((await save(text, remove(101))).lines).toEqual([unknown('#101 "B"'), unknownConversion('#101 "B"')]);
    expect((await save(text, remove(101, 140, 142, 143))).lines).toEqual([unknownConversion('#101 "B"')]);
    expect((await save(text, remove(1))).lines).toEqual([unknown('#1 "A"')]);
  });

  it('takes the unit a session gave to the project that is left, also one that cannot be read', async () => {
    const text = file(project(0, 'A', 'm'), project(100, 'B', 'm'), project(200, 'C', 'unreadable'));
    const other = (view: MutablePropertyView) => { view.deleteEntity(1); view.setPositionalAttribute(101, 8, '#202'); };
    expect((await save(text, other)).lines).toEqual([unknown('#1 "A"')]);
    // A list without a unit no longer says what the source list said.
    const cleared = (view: MutablePropertyView) => { view.deleteEntity(1); view.setPositionalAttribute(102, 0, []); };
    expect((await save(file(project(0, 'A', 'm'), project(100, 'B', 'mm')), cleared)).lines).toEqual([unknown('#1 "A"')]);
    const renamed = (view: MutablePropertyView) => { view.deleteEntity(1); view.setPositionalAttribute(103, 2, '.MILLI.'); };
    expect((await save(file(project(0, 'A', 'm'), project(100, 'B', 'm')), renamed)).lines).toEqual([elements('#1 "A"', 'm', 'mm', '0.001', 3)]);
  });

  it('writes very small and very close factors in full', async () => {
    const nano = file(project(0, 'A', 'm'), project(100, 'B', 'nm'));
    expect((await save(nano, remove(101))).lines).toEqual([elements('#101 "B"', '0.000000001 m', 'm', '1000000000', 3)]);
    expect((await save(nano, remove(1))).lines).toEqual([elements('#1 "A"', 'm', '0.000000001 m', '0.000000001', 3)]);
    expect((await save(file(project(0, 'A', 'ft'), project(100, 'B', 'survey ft')), remove(1))).lines).toEqual([elements('#1 "A"', 'ft', '0.304801 m', '1.000002', 3)]);
  });

  it('reads a map conversion in the project whose context it names when saved', async () => {
    const own = file(project(0, 'A', 'm'), project(100, 'B', 'mm', 'record'), project(200, 'C', 'mm'));
    const toC = (view: MutablePropertyView) => { view.deleteEntity(101); view.setPositionalAttribute(132, 0, '#210'); };
    expect((await save(own, toC)).lines).toEqual([elements('#101 "B"', 'mm', 'm', '1000', 3)]);
    const first = file(project(0, 'A', 'm', 'record'), project(100, 'C', 'm'), project(200, 'B', 'mm'));
    const toB = (view: MutablePropertyView) => { view.deleteEntity(1); view.setPositionalAttribute(32, 0, '#210'); };
    expect((await save(first, toB)).lines).toEqual([conversion('#1 "A"', 'm', 'mm', '0.001')]);
  });

  it.each(ORDERS)('%s then %s: names a map conversion in a property set the session edited', async (a, b, second) => {
    const edited = (view: MutablePropertyView) => { view.deleteEntity(101); view.setProperty(140, 'ePSet_MapConversion', 'Eastings', 2600001, PropertyValueType.Real); };
    const text = file(project(0, 'A', a), project(100, 'B', b, 'set'));
    expect((await save(text, edited)).lines).toEqual([elements('#101 "B"', b, a, second, 3), conversion('#101 "B"', b, a, second)]);
  });

  it('takes only the length unit of the project that is left as changed, not its other units', async () => {
    const text = file(project(0, 'A', 'm'), project(100, 'B', 'nested m'));
    const after = async (...edits: Array<[id: number, slot: number, value: string | string[]]>) =>
      (await save(text, (view) => { view.deleteEntity(1); for (const [id, slot, value] of edits) view.setPositionalAttribute(id, slot, value); })).lines;
    expect(await after()).toEqual([]);
    expect(await after([108, 2, '.MILLI.'], [109, 0, 'EUR'])).toEqual([]);
    // Another list with the same length unit, and the value a record already has.
    expect(await after([102, 0, ['#103']], [107, 3, '.METRE.'])).toEqual([]);
    // Now in millimetres by a way this export cannot follow, and a unit that became a length unit it cannot read.
    expect(await after([107, 2, '.MILLI.'])).toEqual([unknown('#1 "A"')]);
    expect(await after([108, 1, '.LENGTHUNIT.'])).toEqual([unknown('#1 "A"')]);
    // No longer a length unit: B states none, so it is read in metres.
    expect(await after([103, 1, '.PLANEANGLEUNIT.'])).toEqual([]);
  });

  it.each(ORDERS)('%s then %s: does not count a map conversion the session itself wrote', async (a, b, second, first) => {
    const write = (view: MutablePropertyView, id: number) => view.setProperty(id, 'ePSet_MapConversion', 'Eastings', 2600001, PropertyValueType.Real);
    const text = file(project(0, 'A', a), project(100, 'B', b, 'set'));
    // The set of B is edited, and B stays. Neither a new wall nor a wall of A had a set of that name.
    const created = (view: MutablePropertyView) => {
      view.deleteEntity(1); write(view, 140);
      write(view, view.createEntity('IfcWall', ['0000000000000000000900', null, 'New', null, null, null, null, null, null]).expressId);
    };
    expect((await save(text, created)).lines).toEqual([elements('#1 "A"', a, b, first, 3)]);
    expect((await save(text, (view) => { view.deleteEntity(1); write(view, 140); write(view, 42); })).lines).toEqual([elements('#1 "A"', a, b, first, 3)]);
    // The other way round, the set of A is the edited one and the wall of deleted B got a new one.
    const other = file(project(0, 'A', a, 'set'), project(100, 'B', b));
    expect((await save(other, (view) => { view.deleteEntity(101); write(view, 40); write(view, 142); })).lines).toEqual([elements('#101 "B"', b, a, second, 3)]);
    // A second set of another name on the same object is new as well.
    const scaled = (view: MutablePropertyView) => { view.deleteEntity(101); write(view, 140); view.setProperty(140, 'ePSet_MapConversionScaled', 'Eastings', 1, PropertyValueType.Real); };
    expect((await save(text, scaled)).lines).toEqual([elements('#101 "B"', b, a, second, 3), conversion('#101 "B"', b, a, second)]);
  });

  it('follows the elements a session gave to the other project, and names each project deleted', async () => {
    const three = file(project(0, 'A', 'm'), project(100, 'B', 'mm'), project(200, 'C', 'm'));
    // Site B now hangs under A: it has an owner again, and is still read in metres.
    const moved = (view: MutablePropertyView) => { view.deleteEntity(101); view.setPositionalAttribute(141, 4, '#1'); };
    expect((await save(three, moved)).lines).toEqual([elements('#101 "B"', 'mm', 'm', '1000', 3)]);
    // Under C, in its own unit, nothing changes. A is the first project left, so its unit would be taken without an owner.
    const toC = (view: MutablePropertyView) => { view.deleteEntity(101); view.setPositionalAttribute(141, 4, '#201'); };
    expect((await save(file(project(0, 'A', 'm'), project(100, 'B', 'mm'), project(200, 'C', 'mm')), toC)).lines).toEqual([]);
    // B states no unit and was read in that of A, which stays.
    expect((await save(file(project(0, 'A', 'm'), project(100, 'B', 'none'), project(200, 'C', 'mm')), toC)).lines).toEqual([elements('#101 "B"', 'm', 'mm', '0.001', 3)]);
    expect((await save(three, remove(1, 201))).lines).toEqual([elements('#1 "A"', 'm', 'mm', '0.001', 3), elements('#201 "C"', 'm', 'mm', '0.001', 3)]);
  });
});
