/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A unit warning is about many elements at once, and a section can cut some of them away (#14968). */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { registerLocale, setLocale } from '@/i18n/registry.js';
import { exportWarnings } from './export-warnings.js';
import { shownWarning } from './shown-warning.js';
import { readFileSync } from 'node:fs';
import { before, test } from 'node:test';
import { PropertyValueType } from '@ifc-lite/data';
import type { SectionExportOptions } from '@ifc-lite/export';
import { initSync } from '@ifc-lite/wasm';
import { configuredView, parseStep } from '@/test/agent-tools-fixture';
import { exportModelStep } from './model-step-export';
import { sectionMergeInputs } from './section-export';

// Doors #51 to #54 stand at x = 0, doors #61 to #63 at x = 20.
const door = (id: number, placement: number) => `#${id}=IFCDOOR('0M7tQ9Jbj1BAeHd7rqnD${id}',$,'Door',$,$,#${placement},#45,$,2.,1.,$,$,$);`;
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
${[51, 52, 53, 54].map((id) => door(id, 22)).join('\n')}
${[61, 62, 63].map((id) => door(id, 23)).join('\n')}
ENDSEC;
END-ISO-10303-21;`;

/** Unit → the doors with a value in it, in the order of the edits. The file has none of these units. */
const VALUES: Record<string, number[]> = {
  furlong: [61, 62, 51, 52, 53, 54],
  cubit: [61, 62, 63, 51],
  span: [62, 63],
  chain: [51, 52],
};
const left: SectionExportOptions = { planes: [{ normal: [1, 0, 0], offset: 0 }], mode: 'whole' };
const OPTIONS = { schema: 'IFC4', includeGeometry: true, applyMutations: true, visibleOnly: true } as const;

async function editedDoors(modelId: string) {
  const dataStore = await parseStep(new TextEncoder().encode(DOORS));
  const mutationView = configuredView(dataStore, modelId);
  for (const [unit, ids] of Object.entries(VALUES)) for (const id of ids) {
    // Two values for each door: the line counts values, the added sentence counts elements.
    for (const name of ['A', 'B']) mutationView.setProperty(id, `Pset_${unit}`, name, 2, PropertyValueType.Real, unit, false, 'IFCLENGTHMEASURE');
  }
  return { dataStore, mutationView };
}

/** The unit of each line, the number of values it states, and what it says after the usual text. */
const read = (warnings: readonly string[] = []) => warnings.map((warning) => {
  const [, unit, count, added] = /The unit "(\w+)" could not be written for (\d+) values: .* read in the project's unit\.(.*)$/.exec(warning) ?? [warning];
  return [unit, count, added];
}).sort();
const AFTER = [
  ['chain', '4', ''],
  // The three doors the line itself names are all cut away here.
  ['cubit', '8', ' The section kept 1 of these 4 elements: #51.'],
  ['furlong', '12', ' The section kept 4 of these 6 elements: #51, #52, #53 and 1 more.'],
];

before(() => {
  initSync({ module: new Uint8Array(readFileSync(new URL('../../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url))) });
});

test('a section export says which elements of a unit warning it kept, and drops a line that lost them all (#14968)', async () => {
  const run = async (section?: SectionExportOptions) =>
    (await exportModelStep({ modelId: 'm', ...await editedDoors('m'), section, options: OPTIONS, scheduleState: null })).stats;
  const whole = await run();
  assert.deepEqual(read(whole.warnings), Object.entries(VALUES).map(([unit, ids]) => [unit, `${ids.length * 2}`, '']).sort());

  const stats = await run(left);
  // #14777 Appending the section summary must keep the original warning translatable.
  const tag = 'de';
  registerLocale(tag, (await import(`../../i18n/locales/${tag}.ts`)).default);
  try {
    setLocale(tag);
    const line = exportWarnings(stats).map(w => shownWarning(w)).find(text => text.includes('furlong')) ?? '';
    assert.match(line, /Projekteinheit.*4 von 6.*#51, #52, #53/);
    assert.doesNotMatch(line, /The unit|section kept|could not be written/);
  } finally {
    setLocale('en');
  }
  assert.deepEqual(read(stats.warnings), AFTER);
  // The ion upload compares the two lists, and a reader of the ids looks a line up by its text.
  assert.deepEqual(stats.unitWarnings, stats.warnings);
  assert.deepEqual([...new Set(stats.recordWarnings?.map(({ message }) => message))].sort(), [...stats.warnings].sort());
});

test('a merged section export does the same for each model (#14968)', async () => {
  const input = { id: 'A', name: 'A', ...await editedDoors('A') };
  const visibility = { hidden: new Map<string, Set<number>>(), isolated: new Map<string, Set<number> | null>() };
  const { warnings } = await sectionMergeInputs([input], visibility, 'IFC4', () => left);
  assert.deepEqual(read(warnings), AFTER);
});
