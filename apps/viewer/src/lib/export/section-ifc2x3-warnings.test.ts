/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** IFC2X3 lets one relation name a set. What joining them costs is said about elements a section can cut away (#14968). */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { before, test } from 'node:test';
import type { SectionExportOptions } from '@ifc-lite/export';
import { initSync } from '@ifc-lite/wasm';
import { configuredView, parseStep } from '@/test/agent-tools-fixture';
import { exportModelStep } from './model-step-export';
import { sectionMergeInputs } from './section-export';

const guid = (id: number) => `0M7tQ9Jbj1BAeHd7rq${String(id).padStart(4, '0')}`;
const refs = (ids: number[]) => ids.map((id) => `#${id}`).join(',');
const door = (id: number, placement: number) => `#${id}=IFCDOOR('${guid(id)}',$,'Door',$,$,#${placement},#45,$,2.,1.,$,$,$);`;
const set = (id: number, name: string) => `#${id}=IFCPROPERTYSET('${guid(id)}',$,'${name}',$,(#70));`;
const rel = (id: number, doors: number[], setId: number) => `#${id}=IFCRELDEFINESBYPROPERTIES('${guid(id)}',$,$,$,(${refs(doors)}),#${setId});`;

/**
 * Two sets with one name on each of `doors`, in opposite order to seven anchor
 * doors (#71..#77) ahead of them: fewer doors swap if the second set stays first,
 * so `settleSetOrder` keeps that order and the two change places on `doors`.
 */
const ANCHORS = [71, 72, 73, 74, 75, 76, 77];
const swapped = (first: number, name: string, doors: number[]) => [
  set(first, name), set(first + 1, name), rel(first + 2, ANCHORS, first + 1), rel(first + 3, ANCHORS, first), rel(first + 4, doors, first), rel(first + 5, doors, first + 1),
];

// Doors #51 to #55 stand at x = 0, doors #61 to #63 at x = 20.
const DOORS = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,(#10),#4);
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
${[51, 52, 53, 54, 55, ...ANCHORS].map((id) => door(id, 22)).join('\n')}
${[61, 62, 63].map((id) => door(id, 23)).join('\n')}
#70=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('a'),$);
${[...swapped(100, 'Some', [61, 62, 51, 52, 53, 55]), ...swapped(110, 'Gone', [62, 63]), ...swapped(120, 'Kept', [51, 52])].join('\n')}
${[set(130, 'Joined'), rel(131, [54], 130), rel(132, [61, 62], 130), rel(133, [51, 63], 130)].join('\n')}
ENDSEC;
END-ISO-10303-21;`;
const left: SectionExportOptions = { planes: [{ normal: [1, 0, 0], offset: 0 }], mode: 'whole' };
const OPTIONS = { schema: 'IFC2X3', includeGeometry: true, applyMutations: true, visibleOnly: true } as const;

async function editedDoors(modelId: string) {
  const dataStore = await parseStep(new TextEncoder().encode(DOORS));
  const mutationView = configuredView(dataStore, modelId);
  // Both relations are joined with #131, so their new names are lost.
  mutationView.setAttribute(132, 'Name', 'of cut doors');
  mutationView.setAttribute(133, 'Name', 'of a kept door');
  return { dataStore, mutationView };
}

/** The lines about sets that changed places or relations that were joined: which one, and what it says after the usual text. */
const read = (warnings: readonly string[]) => warnings.flatMap((warning) => {
  const [, name, added] = /named "(\w+)" changed places on .* can now reach a different one\.(.*)$/.exec(warning)
    ?? /Its edited Name "([^"]+)" was not written\.(.*)$/.exec(warning) ?? [];
  return name === undefined ? [] : [`${name}:${added}`];
}).sort();
const AFTER = [
  'Kept:',
  'Some: The section kept 4 of these 6 elements: #51, #52, #53 and 1 more.',
  // One of its two doors is cut away, but the line is about the relation.
  'of a kept door:',
];

before(() => {
  initSync({ module: new Uint8Array(readFileSync(new URL('../../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url))) });
});

test('a section export as IFC2X3 says only what joining the relations cost the elements it kept (#14968)', async () => {
  const run = async (section?: SectionExportOptions) =>
    (await exportModelStep({ modelId: 'm', ...await editedDoors('m'), section, options: OPTIONS, scheduleState: null })).stats;
  assert.deepEqual(read((await run()).warnings), ['Gone:', 'Kept:', 'Some:', 'of a kept door:', 'of cut doors:']);
  assert.deepEqual(read((await run(left)).warnings), AFTER);
});

test('a merged section export as IFC2X3 does the same for each model (#14968)', async () => {
  const input = { id: 'A', name: 'A', ...await editedDoors('A') };
  const visibility = { hidden: new Map<string, Set<number>>(), isolated: new Map<string, Set<number> | null>() };
  const { warnings } = await sectionMergeInputs([input], visibility, 'IFC2X3', () => left);
  assert.deepEqual(read(warnings), AFTER);
});
