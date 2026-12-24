/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14672: an edit may name the project's unit, and `$` then says the same. That
 * holds only while it is the project's unit: after the session gave the project
 * another one, `$` would turn 35 of the old unit into 35 of the new one.
 */
import { expect, it } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { StepExporter } from './step-exporter.js';

const WALL = 20, TYPE = 21;
/** The project's area unit is `#10` RAI, or `#12`, the derived SPAN² that no quantity can reference. `#9` has square metres. */
const file = (area: '#10' | '#12') => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjectGlobalId000001',$,'Project',$,$,$,$,$,#8);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#4=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#5=IFCDIMENSIONALEXPONENTS(2,0,0,0,0,0,0);
#6=IFCMEASUREWITHUNIT(IFCAREAMEASURE(1600.),#3);
#7=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.2286),#2);
#8=IFCUNITASSIGNMENT((#11,${area}));
#9=IFCUNITASSIGNMENT((#2,#3));
#10=IFCCONVERSIONBASEDUNIT(#5,.AREAUNIT.,'RAI',#6);
#11=IFCCONVERSIONBASEDUNIT(#4,.LENGTHUNIT.,'SPAN',#7);
#12=IFCDERIVEDUNIT((#13),.AREAUNIT.,$);
#13=IFCDERIVEDUNITELEMENT(#11,2);
#${WALL}=IFCWALL('0WallGlobalId000000020',$,'Wall',$,$,$,$,$,$);
#${TYPE}=IFCWALLTYPE('0WallTypeGlobalId00021',$,'Type',$,$,(#23),$,$,$,.STANDARD.);
#22=IFCRELDEFINESBYTYPE('0RelTypeGlobalId000022',$,$,$,(#${WALL}),#${TYPE});
#23=IFCELEMENTQUANTITY('0QuantitySetGlobalId23',$,'Qto_Own',$,$,(#24));
#24=IFCQUANTITYAREA('Area',$,$,5.,$);
#40=IFCELEMENTQUANTITY('0QuantitySetGlobalId40',$,'Qto_Own',$,$,(#41));
#41=IFCQUANTITYAREA('Area',$,$,5.,$);
#43=IFCRELDEFINESBYPROPERTIES('0RelQsetGlobalId000043',$,$,$,(#${WALL}),#40);
ENDSEC;
END-ISO-10303-21;
`;

type Change = (view: MutablePropertyView, editor: StoreEditor) => void;
const toSquareMetres: Change = view => view.setPositionalAttribute(1, 8, '#9');
const REPLACED: [string, '#10' | '#12', string, Change][] = [
  ['its record is deleted', '#10', 'RAI', (view, editor) => { toSquareMetres(view, editor); editor.removeEntity(10); }],
  ['its record becomes another unit', '#10', 'RAI', view => view.setPositionalAttribute(10, 2, 'NGAN')],
  ['no quantity can reference its record', '#12', 'SPAN²', toSquareMetres],
];

async function save(entity: number, area: '#10' | '#12', unit: string, change: Change, name = 'Area') {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(file(area)).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  change(view, new StoreEditor(store, view));
  view.setQuantity(entity, 'Qto_Own', name, 35, QuantityType.Area, unit);
  const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
  return { line: new TextDecoder().decode(content).split('\n').find(line => line.includes(`IFCQUANTITYAREA('${name}'`) && line.includes('35.')), warnings: stats.warnings };
}

it.each(REPLACED)("refuses a type's quantity in the project's former unit when %s", async (_, area, unit, change) => {
  for (const name of ['Area', 'New']) await expect(save(TYPE, area, unit, change, name)).rejects.toThrow(`names the unit "${unit}", which the project no longer uses`);
});

it.each(REPLACED)("reports an element's quantity in the project's former unit when %s", async (_, area, unit, change) => {
  const { line, warnings } = await save(WALL, area, unit, change);
  expect(line).toContain("'Area',$,$,35.");
  expect(warnings).toEqual([expect.stringContaining(`The unit "${unit}" could not be written for Qto_Own.Area of IfcWall "Wall" (#${WALL})`)]);
});

it.each([TYPE, WALL])("writes no unit and no warning while the project still has the unit (#%i)", async entity => {
  const { line, warnings } = await save(entity, '#12', 'SPAN²', () => {});
  expect(line).toContain("'Area',$,$,35.");
  expect(warnings).toEqual([]);
});

it.each([TYPE, WALL])('references the former unit while the file still has its record (#%i)', async entity => {
  const { line, warnings } = await save(entity, '#10', 'RAI', toSquareMetres);
  expect(line).toContain("'Area',$,#10,35.");
  expect(warnings).toEqual([]);
});
