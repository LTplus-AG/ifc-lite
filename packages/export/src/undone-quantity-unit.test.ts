/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14755: undoing an edit leaves a quantity in its own unit. Read from the saved file, for an element and for a type. */
import { expect, it } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView, replayQuantityMutation } from '@ifc-lite/mutations';
import { IfcParser, extractQuantitiesOnDemand, extractTypeEntityOwnQuantities, getInheritanceChainAcrossSchemas, type IfcDataStore } from '@ifc-lite/parser';
import { StepExporter } from './step-exporter.js';

const MEMBERS = {
  Millimetres: "('Millimetres','as built',#30,30.,'a*b')",
  Course: "('Course',$,#37,4.,$)",
  Odd: "('Odd',$,#31,6.,$)",
};
const FILE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjectGlobalId000001',$,'Project',$,$,$,$,$,#8);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#8=IFCUNITASSIGNMENT((#2));
#20=IFCBEAM('0BeamGlobalId000000020',$,'Beam',$,$,$,$,$,$);
#30=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#31=IFCSIUNIT(*,.AREAUNIT.,.CENTI.,.SQUARE_METRE.);
#33=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#37=IFCCONTEXTDEPENDENTUNIT(#33,.LENGTHUNIT.,'course');
#50=IFCELEMENTQUANTITY('0QuantitySetGlobalId50',$,'Qto_Own',$,$,(#51,#52,#53));
#51=IFCQUANTITYLENGTH${MEMBERS.Millimetres};
#52=IFCQUANTITYLENGTH${MEMBERS.Course};
#53=IFCQUANTITYLENGTH${MEMBERS.Odd};
#57=IFCRELDEFINESBYPROPERTIES('0RelQsetGlobalId000057',$,$,$,(#20),#50);
#60=IFCBEAMTYPE('0BeamTypeGlobalId00060',$,'Type',$,$,(#61),$,$,$,.BEAM.);
#61=IFCELEMENTQUANTITY('0QuantitySetGlobalId61',$,'Qto_Own',$,$,(#62,#63,#64));
#62=IFCQUANTITYLENGTH${MEMBERS.Millimetres};
#63=IFCQUANTITYLENGTH${MEMBERS.Course};
#64=IFCQUANTITYLENGTH${MEMBERS.Odd};
ENDSEC;
END-ISO-10303-21;
`;
const parse = (bytes: Uint8Array): Promise<IfcDataStore> =>
  new IfcParser().parseColumnar(bytes.slice().buffer as ArrayBuffer, { disableWorkerScan: true });

const open = (store: IfcDataStore) => {
  const view = new MutablePropertyView(null, 'm');
  view.setQuantityExtractor(entity => getInheritanceChainAcrossSchemas(store.entityIndex.byId.get(entity)!.type).includes('IfcTypeObject')
    ? extractTypeEntityOwnQuantities(store, entity) : extractQuantitiesOnDemand(store, entity));
  const save = () => {
    const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
    return { content, text: new TextDecoder().decode(content), warnings: stats.warnings };
  };
  return { view, save };
};

const CASES = (['an element', 'a type'] as const).flatMap(owner => (['Millimetres', 'Course', 'Odd'] as const)
  .flatMap(name => ([undefined, 'cm', null] as const).map(unit => [owner, name, unit] as const)));

it.each(CASES)('the quantity of %s keeps its unit after an undone edit (%s, edit names %s)', async (owner, name, unit) => {
  const id = owner === 'a type' ? 60 : 20;
  const store = await parse(new TextEncoder().encode(FILE));
  const { view, save } = open(store);
  const edit = view.setQuantity(id, 'Qto_Own', name, 35, QuantityType.Length, unit);
  const [value, reference] = { Millimetres: ['30.', '#30'], Course: ['4.', '#37'], Odd: ['6.', '#31'] }[name];
  for (const direction of ['undo', 'redo', 'undo'] as const) {
    replayQuantityMutation(view, edit, direction, true);
    const { content, text, warnings } = save();
    const saved = await parse(content);
    const set = (owner === 'a type' ? extractTypeEntityOwnQuantities(saved, id) : extractQuantitiesOnDemand(saved, id)).find(qset => qset.name === 'Qto_Own')!;
    expect(set.quantities).toHaveLength(3);
    const written = new Set(text.match(new RegExp(`IFCQUANTITYLENGTH\\('${name}',[^;]*`, 'g'))!.map(line => line.split(',').slice(2, 4).join()));
    if (direction === 'undo') expect([...written]).toEqual([`${reference},${value}`]);
    else expect(set.quantities.find(q => q.name === name)?.value).toBe(35);
    expect(warnings).toEqual([]);
  }
});

it.each([['an element', 20], ['a type', 60]] as const)('two edits of the kind, the second undone, still report the unit of %s, and the next edit of the length is saved in it', async (_, id) => {
  const { view, save } = open(await parse(new TextEncoder().encode(FILE)));
  view.setQuantity(id, 'Qto_Own', 'Millimetres', 31, QuantityType.Area);
  const second = view.setQuantity(id, 'Qto_Own', 'Millimetres', 32, QuantityType.Area);
  replayQuantityMutation(view, second, 'undo', true);
  expect(save().warnings).toEqual([expect.stringContaining('Qto_Own.Millimetres')]);
  view.setQuantity(id, 'Qto_Own', 'Millimetres', 35, QuantityType.Length);
  const { text, warnings } = save();
  expect(text).toMatch(/IFCQUANTITYLENGTH\('Millimetres',[^,]*,#30,35\.,/);
  expect(warnings).toEqual([]);
});

it('an undo replayed on a file in metres is saved in the millimetres it was recorded in', async () => {
  const edit = open(await parse(new TextEncoder().encode(FILE))).view.setQuantity(20, 'Qto_Own', 'Millimetres', 3, QuantityType.Length, 'cm');
  const { view, save } = open(await parse(new TextEncoder().encode(FILE.replaceAll("('Millimetres','as built',#30,", "('Millimetres','as built',$,"))));
  // Recorded in this view's journal: the export writes a set only if the journal names it.
  replayQuantityMutation(view, edit, 'undo');
  const { content, warnings } = save();
  const set = extractQuantitiesOnDemand(await parse(content), 20).find(qset => qset.name === 'Qto_Own')!;
  expect(set.quantities.find(q => q.name === 'Millimetres')).toMatchObject({ value: 30, explicitUnit: 'mm', explicitUnitSiScale: 1e-3 });
  expect(warnings).toEqual([]);
});
