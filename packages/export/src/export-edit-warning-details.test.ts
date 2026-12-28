/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportAnonymizedSubset } from './anonymize-export.js';
import { MergedExporter } from './merged-exporter.js';
import { StepExporter } from './step-exporter.js';

const guid = (key: string) => key.padEnd(22, '0');
async function model(records: readonly string[], schema = 'IFC4') {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m.ifc','',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid('project')}',$,'M',$,$,$,$,$,#9);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#9=IFCUNITASSIGNMENT((#2));
${records.join('\n')}
ENDSEC;
END-ISO-10303-21;
`).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
  return { store, view };
}

interface Stats { warnings: string[]; warningDetails?: readonly { message: string; code: string; params?: object; model?: string }[] }
/** The code and values each line has an entry for. A line without one is under its own text. */
function listed({ warnings, warningDetails = [] }: Stats) {
  const details = new Map(warningDetails.map((detail) => [detail.message, detail]));
  return warnings.map((line) => [details.get(line)?.code ?? line, details.get(line)?.params]);
}

const WALL = `#20=IFCWALL('${guid('wall')}',$,'W',$,$,$,$,$,$);`;

describe('stats.warningDetails of edits and of an anonymized export (#14777)', () => {
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('says which values were written rounded or left out, in one model and in a merge', async () => {
    const { store, view } = await model([WALL, `#21=IFCSTAIRFLIGHT('${guid('flight')}',$,'S',$,$,$,$,$,3,4,$,$,$);`], 'IFC4X3');
    view.setProperty(20, 'Pset_A', 'Layers', 2.5, PropertyValueType.Integer);
    view.setProperty(20, 'Pset_A', 'Rows', 'many', PropertyValueType.Integer);
    view.setProperty(20, 'Pset_A', 'Width', Number.NaN, PropertyValueType.Real);
    view.createQuantitySet(20, 'Qto_A', [{ name: 'Holes', value: 2.5, quantityType: QuantityType.Count }]);
    view.setAttribute(21, 'NumberOfRisers', '2.5');
    const { stats } = new StepExporter(store, view).export({ schema: 'IFC4X3' });
    const at = { set: 'Pset_A', element: `#20 (${guid('wall')})` };
    const expected = [
      ['propertyRounded', { ...at, name: 'Layers', value: '2.5', written: '3' }],
      ['propertyNotWhole', { ...at, name: 'Rows', value: '"many"' }],
      ['propertyNotFinite', { ...at, name: 'Width', value: 'NaN' }],
      ['quantityRounded', { ...at, set: 'Qto_A', name: 'Holes', value: '2.5', written: '3' }],
      ['attributeRounded', { attribute: 'NumberOfRisers', id: 21, type: 'IfcStairFlight', value: '"2.5"', written: '3' }],
    ];
    for (const entry of expected) expect(listed(stats)).toContainEqual(entry);
    expect(stats.warnings).toContain(`Property 'Layers' in 'Pset_A' of #20 (${guid('wall')}): 2.5 was written as 3, because this property holds whole numbers only.`);
    expect(stats.changedValues?.map(({ message }) => message).sort()).toEqual([...stats.warnings].sort());

    const merged = new MergedExporter([{ id: 'a', name: 'North: A', dataStore: store, mutationView: view }, { id: 'b', name: 'B', dataStore: (await model([])).store }]);
    const { stats: together } = await merged.exportAsync({ schema: 'IFC4X3' });
    for (const entry of expected) expect(listed(together)).toContainEqual(entry);
  });

  it('has no entry for a rounded value whose record the merge left out, and one for each that stays', async () => {
    const flight = (id: number) => `#${id}=IFCSTAIRFLIGHT('${guid(`flight${id}`)}',$,'S',$,$,$,$,$,3,4,$,$,$);`;
    const records = [
      flight(21), flight(23), "#22=IFCPROPERTYLISTVALUE('Steps',$,(IFCINTEGER(1),IFCINTEGER(2)),$);",
      `#24=IFCPROPERTYSET('${guid('set')}',$,'Pset_A',$,(#22));`, `#25=IFCRELDEFINESBYPROPERTIES('${guid('rel')}',$,$,$,(#23),#24);`,
    ];
    const { store, view } = await model(records);
    const half = { typed: { type: 'IfcInteger', value: 2.5 } };
    view.setAttribute(21, 'NumberOfRisers', '2.5');
    view.setPositionalAttribute(22, 2, [half, half]);
    const merge = async (first: readonly string[], hidden: number[]) => (await new MergedExporter([
      { id: 'a', name: 'First', dataStore: (await model(first)).store }, { id: 'b', name: 'Second', dataStore: store, mutationView: view },
    ]).exportAsync({ schema: 'IFC4', visibleOnly: hidden.length > 0, hiddenEntityIdsByModel: new Map([['b', new Set(hidden)]]) })).stats;
    const line = 'Second: Attribute ListValues of #22 (IfcPropertyListValue): 2.5 was written as 3, because this attribute holds whole numbers only.';
    // Left out as hidden, or because the first model has a stair flight with its GlobalId.
    for (const stats of [await merge([], [21]), await merge([flight(21)], [])]) {
      expect(stats.warnings.filter((warning) => warning.includes('whole numbers'))).toEqual([line, line]);
      const details = stats.warningDetails ?? [];
      expect(details.filter(({ code }) => String(code) === 'attributeRounded').map(({ message, model: name }) => [message, name])).toEqual([[line, 'Second'], [line, 'Second']]);
      for (const { message } of details) expect(stats.warnings).toContain(message);
    }
  });

  it('exports more changed values than a call takes arguments, in one model and in a merge', async () => {
    const count = 150_000;
    // ListPositions is a LIST OF IfcInteger. One declaration covers every
    // member, so this needs no per-value typed wrappers in memory or in STEP.
    const { store, view } = await model(['#22=IFCREFERENCE($,$,$,(1),$);']);
    view.setPositionalAttribute(22, 3, Array.from({ length: count }, (_, i) => i + 0.5));
    const merged = new MergedExporter([{ id: 'a', name: 'First', dataStore: store, mutationView: view }, { id: 'b', name: 'Second', dataStore: (await model([])).store }]);
    // The merge exports the edited model before reparsing it. Observe that
    // real single-model result instead of exporting all 150,000 edits twice.
    const bake = vi.spyOn(StepExporter.prototype, 'export');
    const together = await merged.exportAsync({ schema: 'IFC4' });
    const single = bake.mock.results[0];
    if (single?.type !== 'return') throw new Error('Expected the edited model to be exported before merging');
    for (const [stats, modelName] of [[single.value.stats, undefined], [together.stats, 'First']] as const) {
      const details = stats.warningDetails ?? [];
      expect(stats.warnings).toHaveLength(count);
      expect(details).toHaveLength(count);
      for (const index of [0, count / 2, count - 1]) {
        expect(details[index].message).toBe(stats.warnings[index]);
        expect(details[index].model).toBe(modelName);
        expect(details[index].params).toMatchObject({ attribute: 'ListPositions', value: `${index}.5`, written: String(index + 1) });
      }
    }
  });

  it('names the IFC attributes that schedule records lose in IFC4', async () => {
    const { store } = await model([
      `#30=IFCSCHEDULETIMECONTROL('${guid('time')}',$,$,$,$,#31,$,$,$,$,$,$,$,$,$,$,$,$,.T.,$,$,$,$);`, '#31=IFCCALENDARDATE(1,2,2024);',
      `#32=IFCMOVE('${guid('move')}',$,$,$,$,'T1',$,$,.F.,$,#33,#33,$);`, `#33=IFCSPACE('${guid('space')}',$,$,$,$,$,$,$,.ELEMENT.,.INTERNAL.,$);`,
    ], 'IFC2X3');
    const { stats } = new StepExporter(store).export({ schema: 'IFC4' });
    expect(listed(stats)).toContainEqual(['scheduleNotConverted', { count: 1, type: 'IfcScheduleTimeControl', lostEn: 'the dates and criticality of their tasks are', attributes: 'ActualStart, IsCritical' }]);
    expect(listed(stats)).toContainEqual(['scheduleAsTask', { count: 1, type: 'IfcMove', lostEn: 'the places they move from and to are', attributes: 'MoveFrom, MoveTo' }]);
    expect(stats.warnings).toContain('1 IfcScheduleTimeControl record(s) were not converted: the dates and criticality of their tasks are missing from the exported file.');
  });

  it('says which edits a delta left out, with a list that has no English words', async () => {
    const ids = [20, 21, 22, 23, 24, 25, 26];
    const { store, view } = await model(ids.map((id) => `#${id}=IFCWALL('${guid(`wall${id}`)}',$,'W',$,$,$,$,$,$);`));
    for (const id of ids) view.setAttribute(id, 'Name', 'New');
    const { stats } = new StepExporter(store, view).export({ schema: 'IFC4', deltaOnly: true });
    expect(listed(stats)).toEqual([['deltaAttributes', { count: 7, ids: '#20, #21, #22, #23, #24, … (+2)', idsEn: '#20, #21, #22, #23, #24, +2 more' }]]);
    expect(stats.warnings[0]).toMatch(/^deltaOnly export carried no attribute edits for 7 existing entities \(#20, #21, #22, #23, #24, \+2 more\): /);
  });

  it('says what an anonymized export could not make anonymous', async () => {
    const placed = (id: number, placement: string) => `#${id}=IFCWALL('${guid(`wall${id}`)}',$,'W',$,$,${placement},$,$,$);`;
    const { store } = await model([
      placed(20, '#30'), placed(21, '#40'), placed(22, '#50'), placed(23, '#60'),
      '#30=IFCGRIDPLACEMENT($,$);', '#40=IFCLOCALPLACEMENT(#41,#43);', '#41=IFCLOCALPLACEMENT(#40,#43);',
      '#42=IFCCARTESIANPOINT((5.,6.,7.));', '#43=IFCAXIS2PLACEMENT3D(#42,$,$);',
      '#50=IFCLOCALPLACEMENT($,#43);', '#60=IFCLOCALPLACEMENT($,#43);',
    ]);
    const { stats } = exportAnonymizedSubset(store, new Set([1, 20, 21, 22, 23]));
    expect(listed(stats)).toEqual(expect.arrayContaining([
      ['anonymizePlacementKind', { id: 30, type: 'IFCGRIDPLACEMENT' }],
      ['anonymizePlacementCycle', { start: 40, id: 40 }],
      ['anonymizeSeveralRoots', { count: 2 }],
    ]));
    expect(stats.warnings).toContain('Placement chain from #40 revisits #40 (PlacementRelTo cycle); left untouched.');
  });
});
