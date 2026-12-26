/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IFC4 has no `IfcQuantityNumber`, so such a quantity is left out and named in a
 * warning (#14882). Its unit goes with it: a second warning, that the value was
 * saved without its unit, would be wrong (#14672).
 */

import { expect, it } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { extractQuantitiesOnDemand, extractTypeEntityOwnQuantities, IfcParser } from '@ifc-lite/parser';
import { MergedExporter } from './merged-exporter.js';
import { StepExporter } from './step-exporter.js';

const WALL = 20, TYPE = 21;
const FILE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjectGlobalId000001',$,'Project',$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#4=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#${WALL}=IFCWALL('0WallGlobalId000000020',$,'Wall',$,$,$,$,$,$);
#${TYPE}=IFCWALLTYPE('0WallTypeGlobalId00021',$,'Type',$,$,(#23,#26),$,$,$,.STANDARD.);
#23=IFCELEMENTQUANTITY('0QuantitySetGlobalId23',$,'Qto_Own',$,$,(#24,#25));
#24=IFCQUANTITYLENGTH('Length',$,#4,30.,$);
#25=IFCQUANTITYCOUNT('Count',$,$,5,$);
#26=IFCELEMENTQUANTITY('0QuantitySetGlobalId26',$,'Qto_Odd',$,$,(#27));
#27=IFCQUANTITYLENGTH('Length',$,'no unit',3.,$);
#40=IFCELEMENTQUANTITY('0QuantitySetGlobalId40',$,'Qto_Own',$,$,(#41,#42));
#41=IFCQUANTITYLENGTH('Length',$,#4,30.,$);
#42=IFCQUANTITYCOUNT('Count',$,$,5,$);
#43=IFCRELDEFINESBYPROPERTIES('0RelQsetGlobalId000043',$,$,$,(#${WALL}),#40);
#44=IFCELEMENTQUANTITY('0QuantitySetGlobalId44',$,'Qto_Odd',$,$,(#45));
#45=IFCQUANTITYLENGTH('Length',$,'no unit',3.,$);
#46=IFCRELDEFINESBYPROPERTIES('0RelQsetGlobalId000046',$,$,$,(#${WALL}),#44);
#47=IFCELEMENTQUANTITY('0QuantitySetGlobalId47',$,'Qto_Number',$,$,(#48,#49));
#48=IFCQUANTITYNUMBER('Factor',$,'no unit',0.5,$);
#49=IFCQUANTITYCOUNT('Count',$,$,5,$);
#50=IFCRELDEFINESBYPROPERTIES('0RelQsetGlobalId000050',$,$,$,(#${WALL}),#47);
ENDSEC;
END-ISO-10303-21;
`;

type Edit = (view: MutablePropertyView) => void;
const toNumber = (entity: number, set: string, name: string, unit?: string): Edit =>
  view => { view.setQuantity(entity, set, name, 0.5, QuantityType.Number, unit); };

/** Edits the file and saves it. Returns the line written for a number that this test is about, and all warnings that name one. */
async function save(edit: Edit, set: string, name: string, schema: 'IFC4' | 'IFC4X3', merged: boolean) {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(FILE).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setQuantityExtractor(id => (id === TYPE ? extractTypeEntityOwnQuantities(store, id) : extractQuantitiesOnDemand(store, id)));
  edit(view);
  const { content, stats } = merged
    ? await new MergedExporter([{ id: 'm', name: 'M', dataStore: store, mutationView: view }]).exportAsync({ schema })
    : new StepExporter(store, view).export({ schema, applyMutations: true });
  const lines = new TextDecoder().decode(content).split('\n').filter(line => line.includes(`IFCQUANTITYNUMBER('${name}'`));
  const warnings = (stats.warnings ?? []).filter(warning => warning.includes(`${set}.${name} of `) || warning.includes(`'${name}' in '${set}'`));
  return { lines, warnings };
}

const EDITS: [string, number, string, string, Edit][] = [
  ['a new quantity of an element, with a unit', WALL, 'Qto_Own', 'Ratio', toNumber(WALL, 'Qto_Own', 'Ratio', 'mm')],
  ['a new quantity of a type, with a unit', TYPE, 'Qto_Own', 'Ratio', toNumber(TYPE, 'Qto_Own', 'Ratio', 'mm')],
  ["an element's length, changed to a number", WALL, 'Qto_Own', 'Length', toNumber(WALL, 'Qto_Own', 'Length')],
  ["a type's length, changed to a number", TYPE, 'Qto_Own', 'Length', toNumber(TYPE, 'Qto_Own', 'Length')],
  ["a type's length, changed to a number with a unit", TYPE, 'Qto_Own', 'Length', toNumber(TYPE, 'Qto_Own', 'Length', '#2')],
  ["an element's length without a readable unit, changed to a number", WALL, 'Qto_Odd', 'Length', toNumber(WALL, 'Qto_Odd', 'Length')],
  ["a type's length without a readable unit, changed to a number", TYPE, 'Qto_Odd', 'Length', toNumber(TYPE, 'Qto_Odd', 'Length')],
];

/** Nobody edits this number, so its record stays as the file has it and there is nothing to report (#15056). */
const UNTOUCHED: (typeof EDITS)[number] =
  ["an element's number without a readable unit, beside an edit", WALL, 'Qto_Number', 'Factor', view => { view.setQuantity(WALL, 'Qto_Number', 'Count', 6, QuantityType.Count); }];

for (const merged of [false, true]) {
  const how = merged ? 'merged' : 'single';

  it.each([...EDITS, UNTOUCHED])(`IFC4, ${how} export: only says that it left out %s`, async (_, entity, set, name, edit) => {
    const { lines, warnings } = await save(edit, set, name, 'IFC4', merged);
    expect(lines).toEqual([]);
    expect(warnings).toEqual([expect.stringMatching(new RegExp(`'${name}' in '${set}' of #${entity} .*0\\.5 was left out, because IFC4 has no IfcQuantityNumber`))]);
  });

  it.each(EDITS)(`IFC4X3, ${how} export: keeps the value and reports the lost unit of %s`, async (_, entity, set, name, edit) => {
    const { lines, warnings } = await save(edit, set, name, 'IFC4X3', merged);
    expect(lines).toEqual([expect.stringContaining(`'${name}',$,$,0.5`)]);
    expect(warnings).toEqual([expect.stringMatching(new RegExp(`could not be written for ${set}\\.${name} of .*\\(#${entity}\\)`))]);
  });

  it(`IFC4X3, ${how} export: keeps ${UNTOUCHED[0]} as it is`, async () => {
    const [, , set, name, edit] = UNTOUCHED;
    const { lines, warnings } = await save(edit, set, name, 'IFC4X3', merged);
    expect(lines).toEqual(["#48=IFCQUANTITYNUMBER('Factor',$,'no unit',0.5,$);"]);
    expect(warnings).toEqual([]);
  });
}
