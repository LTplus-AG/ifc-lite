/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { before, test } from 'node:test';
import { PropertyValueType } from '@ifc-lite/data';
import type { MergeModelInput, SectionExportOptions } from '@ifc-lite/export';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { ScheduleExtraction } from '@ifc-lite/parser';
import { initSync } from '@ifc-lite/wasm';
import { registerRoomSymbolicSource } from '@/lib/collab/room-symbolic-source';
import { configuredView, parseStep } from '@/test/agent-tools-fixture';
import { PROXY_A, PROXY_B, tabularFixtureStore, WALL } from '@/test/tabular-store-fixture';
import { exportModelStep } from './model-step-export';
import { sectionMergeInputs } from './section-export';

// Door #50 crosses the plane x = 0, door #99 is at x = 20 and has the highest id.
// Both use the property set #61; #71 belongs to #99 alone.
const [KEPT, CUT] = [50, 99];
const DOORS = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0M7tQ9Jbj1BAeHd7rqnDmQ',$,'Project',$,$,$,$,(#10),#4);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCUNITASSIGNMENT((#2));
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#11,$);
#11=IFCAXIS2PLACEMENT3D(#12,$,$);
#12=IFCCARTESIANPOINT((0.,0.,0.));
#13=IFCAXIS2PLACEMENT3D(#14,$,$);
#14=IFCCARTESIANPOINT((20.,0.,0.));
#22=IFCLOCALPLACEMENT($,#11);
#23=IFCLOCALPLACEMENT($,#13);
#41=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,10.,8.);
#42=IFCEXTRUDEDAREASOLID(#41,#11,#43,2.);
#43=IFCDIRECTION((0.,0.,1.));
#44=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#42));
#45=IFCPRODUCTDEFINITIONSHAPE($,$,(#44));
#50=IFCDOOR('0M7tQ9Jbj1BAeHd7rqnDmR',$,'Kept',$,$,#22,#45,$,2.,1.,$,$,$);
#60=IFCPROPERTYSINGLEVALUE('Shared',$,IFCINTEGER(1),$);
#61=IFCPROPERTYSET('0M7tQ9Jbj1BAeHd7rqnDmU',$,'Pset_Shared',$,(#60));
#62=IFCRELDEFINESBYPROPERTIES('0M7tQ9Jbj1BAeHd7rqnDmV',$,$,$,(#50,#99),#61);
#70=IFCPROPERTYSINGLEVALUE('Own',$,IFCINTEGER(1),$);
#71=IFCPROPERTYSET('0M7tQ9Jbj1BAeHd7rqnDmW',$,'Pset_Own',$,(#70));
#72=IFCRELDEFINESBYPROPERTIES('0M7tQ9Jbj1BAeHd7rqnDmX',$,$,$,(#99),#71);
#80=IFCMATERIAL('Oak',$,$);
#81=IFCRELASSOCIATESMATERIAL('0M7tQ9Jbj1BAeHd7rqnDmY',$,$,$,(#50),#80);
#82=IFCRELASSOCIATESMATERIAL('0M7tQ9Jbj1BAeHd7rqnDmZ',$,$,$,(#99),#80);
#99=IFCDOOR('0M7tQ9Jbj1BAeHd7rqnDmS',$,'Cut away',$,$,#23,#45,$,2.,1.,$,$,$);
ENDSEC;
END-ISO-10303-21;`;
const doors = () => parseStep(new TextEncoder().encode(DOORS));
const wholeNumber = (value: number) => ({ typed: { type: 'IfcInteger', value } });

/** The same edits on both doors, and on the records of their sets. */
function edit(view: MutablePropertyView): void {
  for (const id of [KEPT, CUT]) {
    view.setAttribute(id, 'OverallHeight', 'tall');
    // The name of the kept door's property looks like the id of the other door.
    view.setProperty(id, 'Pset_New', id === KEPT ? 'like #99' : 'Count', 2.5, PropertyValueType.Integer);
  }
  view.setPositionalAttribute(60, 2, wholeNumber(3.5));
  view.setPositionalAttribute(70, 2, wholeNumber(4.5));
  view.deleteEntity(80);
}
/** A map unit the export cannot write: a warning about the whole file. */
const georefMutations: MergeModelInput['georefMutations'] = {
  projectedCRS: { name: 'EPSG:2056', mapUnit: 'FURLONG' },
  mapConversion: { eastings: 1, northings: 2, orthogonalHeight: 3, xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1 },
};

/** Which of the expected lines `warnings` has. */
function found(warnings: readonly string[]): string[] {
  const lines: Record<string, RegExp> = {
    'kept height': /entity #50: attribute OverallHeight not written/,
    'kept property': /Property 'like #99' in 'Pset_New' of #50 .*2\.5 was written as 3/,
    'kept material': /Relationship #81 \(IfcRelAssociatesMaterial\) was withheld/,
    'shared property': /Attribute NominalValue of #60 .*3\.5 was written as 4/,
    'cut height': /entity #99: attribute OverallHeight not written/,
    'cut property': /Property 'Count' in 'Pset_New' of #99 .*2\.5 was written as 3/,
    'cut material': /Relationship #82 \(IfcRelAssociatesMaterial\) was withheld/,
    'cut own property': /Attribute NominalValue of #70 .*4\.5 was written as 5/,
    file: /FURLONG/,
  };
  const names = warnings.map((warning) => Object.keys(lines).find((name) => lines[name].test(warning)) ?? warning);
  return names.sort();
}
const OF_KEPT = ['kept height', 'kept material', 'kept property'];
const OF_CUT = ['cut height', 'cut material', 'cut own property', 'cut property'];
const EVERYWHERE = ['file', 'shared property'];

const left = (mode: 'trim' | 'whole'): SectionExportOptions => ({ planes: [{ normal: [1, 0, 0], offset: 0 }], mode });
const right = (mode: 'trim' | 'whole'): SectionExportOptions => ({ planes: [{ normal: [-1, 0, 0], offset: -15 }], mode });

const OPTIONS = { schema: 'IFC4', includeGeometry: true, applyMutations: true, visibleOnly: true } as const;
const bytesOf = (content: string | Uint8Array) => typeof content === 'string' ? new TextEncoder().encode(content) : content;

before(() => {
  initSync({ module: new Uint8Array(readFileSync(new URL('../../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url))) });
});

async function exportDoors(section: SectionExportOptions | undefined) {
  const dataStore = await doors();
  const mutationView = configuredView(dataStore, 'm');
  edit(mutationView);
  const result = await exportModelStep({
    modelId: 'm', dataStore, mutationView, section, options: { ...OPTIONS, georefMutations }, scheduleState: null,
  });
  return { warnings: result.stats.warnings, exported: await parseStep(bytesOf(result.content)) };
}

test('without a section, an export warns about both doors (#14968)', async () => {
  assert.deepEqual(found((await exportDoors(undefined)).warnings), [...OF_CUT, ...EVERYWHERE, ...OF_KEPT].sort());
});

for (const mode of ['trim', 'whole'] as const) {
  test(`a section export of one model warns only about what is in the file, ${mode} (#14968)`, async () => {
    const { warnings, exported } = await exportDoors(left(mode));
    assert.equal(exported.entityIndex.byId.has(KEPT), true);
    assert.equal(exported.entityIndex.byId.has(CUT), false);
    assert.deepEqual(found(warnings), [...EVERYWHERE, ...OF_KEPT].sort());
  });

  test(`a merged section export cuts the warnings of each model by its own section, ${mode} (#14968)`, async () => {
    const inputs: MergeModelInput[] = [];
    for (const id of ['A', 'B']) {
      const dataStore = await doors();
      const mutationView = configuredView(dataStore, id);
      edit(mutationView);
      inputs.push({ id, name: id, dataStore, mutationView, georefMutations });
    }
    const visibility = { hidden: new Map<string, Set<number>>(), isolated: new Map<string, Set<number> | null>() };
    const { warnings } = await sectionMergeInputs(inputs, visibility, 'IFC4', (id) => (id === 'A' ? left : right)(mode));
    const of = (id: string) => found(warnings.filter((warning) => warning.startsWith(`${id}: `)));
    assert.deepEqual(of('A'), [...EVERYWHERE, ...OF_KEPT].sort());
    assert.deepEqual(of('B'), [...EVERYWHERE, ...OF_CUT].sort());
  });
}

test('a schedule record that takes the id of a removed door does not bring its warning back (#14968)', async () => {
  const dataStore = await doors();
  const mutationView = configuredView(dataStore, 'm');
  for (const id of [KEPT, CUT]) mutationView.setAttribute(id, 'OverallHeight', 'tall');
  const scheduleData: ScheduleExtraction = {
    hasSchedule: true, workSchedules: [], workCalendars: [], sequences: [],
    tasks: Array.from({ length: CUT }, (_, index) => ({ expressId: 0, globalId: `t${index}`, name: 'Task', isMilestone: false, predefinedType: 'INSTALLATION' as const,
      childGlobalIds: [], productExpressIds: [], productGlobalIds: [], controllingScheduleGlobalIds: [] })),
  };
  const result = await exportModelStep({
    modelId: 'm', dataStore, mutationView, section: left('whole'), options: OPTIONS,
    scheduleState: { scheduleData, scheduleIsEdited: false, scheduleSourceModelId: 'm' },
  });
  const reused = (await parseStep(bytesOf(result.content))).entityIndex.byId.get(CUT);
  assert.ok(reused && reused.type !== 'IFCDOOR', 'the number of the door is in use again');
  assert.deepEqual(found(result.stats.warnings), ['kept height']);
});

test('a shared room compares its warnings with the ids of the file, not of the room (#14968)', async () => {
  // In the room, the door that is cut away has the id the project has in the file.
  const owners = new Map([[CUT, PROXY_A], [KEPT, PROXY_B], [1, WALL]]);
  const dataStore = tabularFixtureStore({ source: new TextEncoder().encode('{"not":"step"}').buffer });
  const portable = await doors();
  registerRoomSymbolicSource(dataStore, {
    dataStore: portable, source: portable.source, seededIds: new Set(owners.keys()), ownerIds: owners,
    placements: new Map(), baselines: new Map(), structuredPsets: new Map(), structuredQuantities: new Map(), structuredAttributes: new Map(),
  });
  const mutationView = configuredView(dataStore, 'room');
  mutationView.setAttribute(PROXY_A, 'OverallHeight', 'tall');
  mutationView.setAttribute(PROXY_B, 'OverallHeight', 'tall');
  const run = async (section?: SectionExportOptions) => found((await exportModelStep({
    modelId: 'room', dataStore, mutationView, section,
    options: OPTIONS, scheduleState: null,
  })).stats.warnings);
  assert.deepEqual(await run(), ['cut height', 'kept height']);
  assert.deepEqual(await run(left('trim')), ['kept height']);
});
