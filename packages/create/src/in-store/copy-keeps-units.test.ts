/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14672: a copy whose set is written again keeps the unit of every member.
 * Compared on the SAVED file: the same value in the same unit. */

import { describe, expect, it, vi } from 'vitest';
import { IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView, StoreEditor, restoreOverlay, snapshotOverlay } from '@ifc-lite/mutations';
import { StepExporter } from '@ifc-lite/export';
import { copiedUnits } from './copied-quantity-unit.js';
import { copyProductInStore, createCopyContext } from './copy-product.js';
import { cloneElementMetadata } from './edit/metadata-clone.js';

const WALL = 1;
const FILE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#50=IFCPROJECT('0PPPPPPPPPPPPPPPPPPPPP',$,'P',$,$,$,$,(#55),#56);
#51=IFCSITE('0SSSSSSSSSSSSSSSSSSSSS',$,'S',$,$,#60,$,$,.ELEMENT.,$,$,$,$,$);
#53=IFCBUILDINGSTOREY('0RRRRRRRRRRRRRRRRRRRRR',$,'L',$,$,#62,$,$,.ELEMENT.,0.);
#55=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#64,$);
#56=IFCUNITASSIGNMENT((#57));
#57=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#60=IFCLOCALPLACEMENT($,#64);
#62=IFCLOCALPLACEMENT(#60,#64);
#63=IFCLOCALPLACEMENT(#62,#64);
#64=IFCAXIS2PLACEMENT3D(#65,$,$);
#65=IFCCARTESIANPOINT((0.,0.,0.));
#70=IFCRELAGGREGATES('0TTTTTTTTTTTTTTTTTTTTT',$,$,$,#50,(#51));
#71=IFCRELAGGREGATES('0UUUUUUUUUUUUUUUUUUUUU',$,$,$,#51,(#53));
#73=IFCRELCONTAINEDINSPATIALSTRUCTURE('0WWWWWWWWWWWWWWWWWWWWW',$,$,$,(#1,#2),#53);
#1=IFCWALL('1AAAAAAAAAAAAAAAAAAAAA',$,'Wall A',$,$,#63,$,$,.STANDARD.);
#2=IFCWALL('1BBBBBBBBBBBBBBBBBBBBB',$,'Wall B',$,$,#63,$,$,.STANDARD.);
#30=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#31=IFCSIUNIT(*,.AREAUNIT.,.CENTI.,.SQUARE_METRE.);
#32=IFCSIUNIT(*,.VOLUMEUNIT.,.DECI.,.CUBIC_METRE.);
#33=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);
#29=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#34=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.0174532925199433),#29);
#35=IFCCONVERSIONBASEDUNIT(#33,.PLANEANGLEUNIT.,'DEGREE',#34);
#36=IFCSIUNIT(*,.MASSUNIT.,$,.GRAM.);
#37=IFCCONTEXTDEPENDENTUNIT(#33,.LENGTHUNIT.,'course');
#40=IFCPROPERTYSET('0PropertySetGlobalId40',$,'Pset_Own',$,(#41,#42,#43,#44,#45,#46,#48));
#41=IFCPROPERTYSINGLEVALUE('Length',$,IFCLENGTHMEASURE(30.),#30);
#42=IFCPROPERTYSINGLEVALUE('Area',$,IFCAREAMEASURE(5.),#31);
#43=IFCPROPERTYSINGLEVALUE('Volume',$,IFCVOLUMEMEASURE(7.),#32);
#44=IFCPROPERTYSINGLEVALUE('Angle',$,IFCPLANEANGLEMEASURE(45.),#35);
#45=IFCPROPERTYSINGLEVALUE('Mass',$,IFCMASSMEASURE(250.),#36);
#46=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('n'),$);
#48=IFCPROPERTYSINGLEVALUE('Courses',$,IFCLENGTHMEASURE(4.),#37);
#47=IFCRELDEFINESBYPROPERTIES('0RelPsetGlobalId000047',$,$,$,(#1),#40);
#58=IFCELEMENTQUANTITY('0QuantitySetGlobalId50',$,'Qto_Own',$,$,(#91,#92,#93,#95,#96,#98));
#91=IFCQUANTITYLENGTH('Length',$,#30,30.,$);
#92=IFCQUANTITYAREA('Area',$,#31,5.,$);
#93=IFCQUANTITYVOLUME('Volume',$,#32,7.,$);
#95=IFCQUANTITYWEIGHT('Mass',$,#36,250.,$);
#96=IFCQUANTITYCOUNT('Holes',$,$,2.,$);
#98=IFCQUANTITYLENGTH('Courses',$,#37,4.,$);
#97=IFCRELDEFINESBYPROPERTIES('0RelQsetGlobalId000057',$,$,$,(#1),#58);
ENDSEC;
END-ISO-10303-21;
`;

const parse = (bytes: Uint8Array): Promise<IfcDataStore> =>
  new IfcParser().parseColumnar(bytes.slice().buffer as ArrayBuffer, { disableWorkerScan: true });

async function open(text = FILE) {
  const store = await parse(new TextEncoder().encode(text));
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id, current = view, occurrence = id) => extractPropertiesOnDemand(store, id, current, occurrence));
  view.setQuantityExtractor(id => extractQuantitiesOnDemand(store, id));
  return { store, view, editor: new StoreEditor(store, view) };
}

const save = ({ store, view }: Pick<Awaited<ReturnType<typeof open>>, 'store' | 'view'>) => new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });

const HOW = {
  duplicated: ({ store, editor }) => copyProductInStore(createCopyContext(store, editor), WALL).copyId,
  'split into a new piece': ({ store, view, editor }) => {
    const piece = editor.addEntity('IfcWall', ['1NNNNNNNNNNNNNNNNNNNNN', null, 'Piece', null, null, '#63', null, null, '.STANDARD.']).expressId;
    cloneElementMetadata(store, view, editor, WALL, [piece]);
    return piece;
  },
} satisfies Record<string, (model: Awaited<ReturnType<typeof open>>) => number>;
const WAYS = Object.keys(HOW) as (keyof typeof HOW)[];

const EXPECTED = {
  Length: [30, 1e-3], Area: [5, 1e-4], Volume: [7, 1e-3], Angle: [45, Math.PI / 180], Mass: [250, 1e-3],
} as const;

describe.each(WAYS)('an element %s', how => {
  it.each(['blind', 'restored'] as const)('keeps siblings of %s deletions without readers (#14977)', async mode => {
    const { store, view: connected } = await open();
    const view = new MutablePropertyView(null, 'm');
    const edits = mode === 'blind' ? view : connected;
    if (mode === 'blind') {
      edits.setProperty(WALL, 'Pset_Own', 'Note', 'changed');
      edits.setQuantity(WALL, 'Qto_Own', 'Holes', 9);
    }
    edits.deleteProperty(WALL, 'Pset_Own', 'Note');
    edits.deleteQuantity(WALL, 'Qto_Own', 'Holes');
    if (mode === 'restored') {
      const hash = { sourceContentHash: 'a'.repeat(64) };
      restoreOverlay(view, snapshotOverlay(connected, hash), hash);
    }
    const copy = HOW[how]({ store, view, editor: new StoreEditor(store, view) });
    const saved = await parse(save({ store, view }).content);
    for (const id of [WALL, copy]) {
      const properties = extractPropertiesOnDemand(saved, id).flatMap(s => s.properties);
      const quantities = extractQuantitiesOnDemand(saved, id).flatMap(s => s.quantities);
      expect.soft(properties.map(p => p.name).sort()).toEqual(['Angle', 'Area', 'Courses', 'Length', 'Mass', 'Volume']);
      expect.soft(quantities.map(q => q.name).sort()).toEqual(['Area', 'Courses', 'Length', 'Mass', 'Volume']);
      expect.soft(properties.find(p => p.name === 'Length')).toMatchObject({ value: 30, unitSiScale: 0.001 });
      expect.soft(quantities.find(q => q.name === 'Length')).toMatchObject({ value: 30, explicitUnitSiScale: 0.001 });
    }
  });

  it.each([true, false])('keeps the units of its sets (edited first: %s)', async edited => {
    const model = await open();
    if (edited) {
      model.view.setProperty(WALL, 'Pset_Own', 'Note', 'changed', PropertyValueType.Label);
      model.view.setQuantity(WALL, 'Qto_Own', 'Holes', 3, QuantityType.Count);
    }
    const copy = HOW[how](model);
    const { content, stats } = save(model);
    const saved = await parse(content);
    const text = new TextDecoder().decode(content);
    for (const id of [WALL, copy]) {
      const properties = extractPropertiesOnDemand(saved, id).find(set => set.name === 'Pset_Own')!.properties;
      const quantities = extractQuantitiesOnDemand(saved, id).find(set => set.name === 'Qto_Own')!.quantities;
      expect(properties.find(p => p.name === 'Note')?.value).toBe(edited ? 'changed' : 'n');
      expect(quantities.find(q => q.name === 'Holes')?.value).toBe(edited ? 3 : 2);
      for (const [name, [value, scale]] of Object.entries(EXPECTED)) {
        const property = properties.find(p => p.name === name)!;
        expect(property.value, `${name} of #${id}`).toBe(value);
        expect(property.unitSiScale, `${name} of #${id}`).toBeCloseTo(scale, 12);
        if (name === 'Angle') continue; // IFC has no quantity for an angle
        const quantity = quantities.find(q => q.name === name)!;
        expect(quantity.value, `${name} of #${id}`).toBe(value);
        expect(quantity.explicitUnitSiScale, `${name} of #${id}`).toBeCloseTo(scale, 12);
      }
      // A unit the readers cannot convert is still the one the value names.
      expect(properties.find(p => p.name === 'Courses')).toMatchObject({ value: 4, unit: '#37' });
      expect(quantities.find(q => q.name === 'Courses')).toMatchObject({ value: 4, explicitUnitUnresolved: true });
    }
    expect(text.match(/IFCSIUNIT\(/g)).toHaveLength(FILE.match(/IFCSIUNIT\(/g)!.length);
    expect(stats.warnings).toEqual([]);
  });
});

it('a copy whose quantity unit was removed stays without one', async () => {
  const model = await open();
  model.view.setQuantity(WALL, 'Qto_Own', 'Length', 0.03, QuantityType.Length, null);
  const copy = HOW.duplicated(model);
  const saved = await parse(save(model).content);
  expect(extractQuantitiesOnDemand(saved, copy)[0].quantities.find(q => q.name === 'Length')).toEqual({ name: 'Length', type: QuantityType.Length, value: 0.03 });
});

it.each(WAYS.flatMap(how => [[how, false], [how, true]] as const))('an element %s keeps a unit whose name alone would lead to another size (edited in that unit: %s)', async (how, edited) => {
  // A FOOT that is not 0.3048 m, and two units called SPAN.
  const model = await open(FILE.replace('#40=IFCPROPERTYSET(', `#80=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048006),#57);
#81=IFCCONVERSIONBASEDUNIT(#33,.LENGTHUNIT.,'FOOT',#80);
#82=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.2286),#57);
#83=IFCCONVERSIONBASEDUNIT(#33,.LENGTHUNIT.,'SPAN',#82);
#84=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.23),#57);
#85=IFCCONVERSIONBASEDUNIT(#33,.LENGTHUNIT.,'SPAN',#84);
#40=IFCPROPERTYSET(`).replace('IFCLENGTHMEASURE(30.),#30)', 'IFCLENGTHMEASURE(30.),#81)').replace('IFCLENGTHMEASURE(4.),#37)', 'IFCLENGTHMEASURE(4.),#85)')
    .replace("'Length',$,#30,30.", "'Length',$,#81,30.").replace("'Courses',$,#37,4.", "'Courses',$,#85,4."));
  model.view.setProperty(WALL, 'Pset_Own', 'Note', 'changed', PropertyValueType.Label);
  model.view.setQuantity(WALL, 'Qto_Own', 'Holes', 3, QuantityType.Count);
  // Repeating the symbol that is shown means the unit that is there.
  if (edited) for (const [name, value, unit] of [['Length', 31, 'ft'], ['Courses', 5, 'SPAN']] as const) {
    model.view.setProperty(WALL, 'Pset_Own', name, value, PropertyValueType.Real, unit, false, 'IFCLENGTHMEASURE');
    model.view.setQuantity(WALL, 'Qto_Own', name, value, QuantityType.Length, unit);
  }
  const copy = HOW[how](model);
  const { content, stats } = save(model);
  const saved = await parse(content);
  for (const id of [WALL, copy]) for (const [name, value, scale] of [['Length', edited ? 31 : 30, 0.3048006], ['Courses', edited ? 5 : 4, 0.23]] as const) {
    const property = extractPropertiesOnDemand(saved, id).find(set => set.name === 'Pset_Own')!.properties.find(p => p.name === name);
    const quantity = extractQuantitiesOnDemand(saved, id).find(set => set.name === 'Qto_Own')!.quantities.find(q => q.name === name);
    expect(property, `${name} of #${id}`).toMatchObject({ value, unitSiScale: scale });
    expect(quantity, `${name} of #${id}`).toMatchObject({ value, explicitUnitSiScale: scale });
  }
  expect(stats.warnings).toEqual([]);
});

it('a copy whose quantity states a unit of another kind says that it leaves the unit out', async () => {
  // A length stated in cm²: the original keeps its reference, a new record cannot take it.
  const model = await open(FILE.replace("'Length',$,#30,30.", "'Length',$,#31,30."));
  model.view.setQuantity(WALL, 'Qto_Own', 'Holes', 3, QuantityType.Count);
  const copy = HOW.duplicated(model);
  const { content, stats } = save(model);
  const saved = await parse(content);
  const length = (id: number) => extractQuantitiesOnDemand(saved, id)[0].quantities.find(q => q.name === 'Length');
  expect(length(WALL)).toEqual({ name: 'Length', type: QuantityType.Length, value: 30, explicitUnitUnresolved: true });
  expect(length(copy)).toEqual({ name: 'Length', type: QuantityType.Length, value: 30 });
  expect(stats.warnings).toEqual([expect.stringMatching(new RegExp(`could not be written for Qto_Own\\.Length of IfcWall "[^"]*" \\(#${copy}\\)\\. The value was saved without a unit`))]);
});

/** A foot that is not 0.3048 m, so its name alone would lead to another size. */
const FOOT = `#80=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048006),#57);
#81=IFCCONVERSIONBASEDUNIT(#33,.LENGTHUNIT.,'FOOT',#80);
`;

it.each(WAYS)('an element %s says that it loses a unit whose record was deleted', async how => {
  // Without the record, `ft` alone would be read as 0.3048 m, and no unit as metres.
  const model = await open(FILE.replace('#40=IFCPROPERTYSET(', `${FOOT}#40=IFCPROPERTYSET(`)
    .replace('IFCLENGTHMEASURE(30.),#30)', 'IFCLENGTHMEASURE(30.),#81)').replace("'Length',$,#30,30.", "'Length',$,#81,30."));
  model.view.setProperty(WALL, 'Pset_Own', 'Note', 'changed', PropertyValueType.Label);
  model.view.setQuantity(WALL, 'Qto_Own', 'Holes', 3, QuantityType.Count);
  model.view.deleteEntity(81);
  const copy = HOW[how](model);
  const { stats, content } = save(model);
  expect(new TextDecoder().decode(content)).not.toContain('#81');
  // This property reader follows the session, where the record is gone; the quantity reader shows the file.
  for (const [member, unit] of [['Pset_Own.Length', '"#81"'], ['Qto_Own.Length', '"ft (0.3048006 in SI units)"']]) {
    const lost = (stats.warnings ?? []).filter(warning => warning.includes(`The unit ${unit} `) && warning.includes(member));
    expect(lost, member).toEqual([expect.stringContaining(`(#${copy})`)]);
  }
});

it.each(WAYS)('an element %s keeps every digit of a large whole number and its unit', async how => {
  const model = await open(FILE.replace('#40=IFCPROPERTYSET(', `${FOOT}#40=IFCPROPERTYSET(`).replace('IFCLENGTHMEASURE(30.),#30)', 'IFCINTEGER(9007199254740993),#81)'));
  model.view.setProperty(WALL, 'Pset_Own', 'Note', 'changed', PropertyValueType.Label);
  const copy = HOW[how](model);
  const { stats, content } = save(model);
  const saved = await parse(content);
  for (const id of [WALL, copy]) {
    const { expressId } = extractPropertiesOnDemand(saved, id)[0].properties.find(p => p.name === 'Length') as { expressId?: number };
    expect(new TextDecoder().decode(content)).toContain(`#${expressId}=IFCPROPERTYSINGLEVALUE('Length',$,IFCINTEGER(9007199254740993),#81);`);
  }
  expect(stats.warnings).toEqual([]);
});

it.each(WAYS)('an element %s does not take another unit of the same name for a deleted one', async how => {
  // Two units called SPAN. The one that `Courses` names is deleted, the other is 0.2286 m.
  const model = await open(FILE.replace('#40=IFCPROPERTYSET(', `#82=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.2286),#57);
#83=IFCCONVERSIONBASEDUNIT(#33,.LENGTHUNIT.,'SPAN',#82);
#84=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.23),#57);
#85=IFCCONVERSIONBASEDUNIT(#33,.LENGTHUNIT.,'SPAN',#84);
#40=IFCPROPERTYSET(`).replace("'Courses',$,#37,4.", "'Courses',$,#85,4."));
  model.view.setQuantity(WALL, 'Qto_Own', 'Holes', 3, QuantityType.Count);
  model.view.deleteEntity(85);
  const copy = HOW[how](model);
  const { stats, content } = save(model);
  const saved = extractQuantitiesOnDemand(await parse(content), copy)[0].quantities.find(q => q.name === 'Courses');
  expect(saved).toEqual({ name: 'Courses', type: QuantityType.Length, value: 4 });
  const lost = (stats.warnings ?? []).filter(warning => warning.includes('The unit "SPAN (0.23 in SI units)" ') && warning.includes('Qto_Own.Courses'));
  expect(lost).toEqual([expect.stringContaining(`(#${copy})`)]);
});

it.each(WAYS)('an element %s follows a unit whose size the session changed, as the original does', async how => {
  const model = await open(FILE.replace('#40=IFCPROPERTYSET(', `#84=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.23),#57);
#85=IFCCONVERSIONBASEDUNIT(#33,.LENGTHUNIT.,'SPAN',#84);
#40=IFCPROPERTYSET(`).replace("'Courses',$,#37,4.", "'Courses',$,#85,4."));
  model.view.setQuantity(WALL, 'Qto_Own', 'Holes', 3, QuantityType.Count);
  model.view.setPositionalAttribute(84, 0, { typed: { type: 'IFCLENGTHMEASURE', value: 0.25 } });
  const copy = HOW[how](model);
  const { stats, content } = save(model);
  const saved = await parse(content);
  for (const id of [WALL, copy]) {
    expect(extractQuantitiesOnDemand(saved, id)[0].quantities.find(q => q.name === 'Courses'), `#${id}`).toMatchObject({ value: 4, explicitUnit: 'SPAN', explicitUnitSiScale: 0.25 });
  }
  expect(stats.warnings).toEqual([]);
});

it.each(WAYS)('an element %s takes a unit from the set that has the value, not from a detached namesake', async how => {
  // Both kinds have a second set of the same name: `Length` in millimetres in the first, in that foot in the second.
  const model = await open(FILE.replace('#40=IFCPROPERTYSET(', `${FOOT}#86=IFCPROPERTYSET('0PropertySetGlobalId86',$,'Pset_Own',$,(#87,#88));
#87=IFCPROPERTYSINGLEVALUE('Length',$,IFCLENGTHMEASURE(12.),#81);
#88=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('second'),$);
#89=IFCRELDEFINESBYPROPERTIES('0RelPsetGlobalId000089',$,$,$,(#1),#86);
#76=IFCELEMENTQUANTITY('0QuantitySetGlobalId76',$,'Qto_Own',$,$,(#77,#78));
#77=IFCQUANTITYLENGTH('Length',$,#81,12.,$);
#78=IFCQUANTITYCOUNT('Holes',$,$,1.,$);
#79=IFCRELDEFINESBYPROPERTIES('0RelQsetGlobalId000079',$,$,$,(#1),#76);
#40=IFCPROPERTYSET(`));
  const { view } = model;
  view.deletePropertySet(WALL, 'Pset_Own', { globalId: '0PropertySetGlobalId40' });
  view.deleteQuantitySet(WALL, 'Qto_Own', { globalId: '0QuantitySetGlobalId50' });
  view.setProperty(WALL, 'Pset_Own', 'Note', 'changed', PropertyValueType.Label);
  view.setQuantity(WALL, 'Qto_Own', 'Holes', 3, QuantityType.Count);
  const copy = HOW[how](model);
  const { content, stats } = new StepExporter(model.store, view).export({ schema: 'IFC4', applyMutations: true });
  const saved = await parse(content);
  for (const id of [WALL, copy]) {
    const properties = extractPropertiesOnDemand(saved, id).filter(set => set.name === 'Pset_Own').flatMap(set => set.properties);
    const quantities = extractQuantitiesOnDemand(saved, id).filter(set => set.name === 'Qto_Own').flatMap(set => set.quantities);
    expect(properties.filter(p => p.name === 'Length'), `property of #${id}`).toMatchObject([{ value: 12, unitSiScale: 0.3048006 }]);
    expect(quantities.filter(q => q.name === 'Length'), `quantity of #${id}`).toMatchObject([{ value: 12, explicitUnitSiScale: 0.3048006 }]);
  }
  expect(stats.warnings).toEqual([]);
});

/** The file with that foot as project unit, and as the unit of `Length` in both sets. */
const IN_FEET = FILE.replace('IFCUNITASSIGNMENT((#57))', 'IFCUNITASSIGNMENT((#81))').replace('#40=IFCPROPERTYSET(', `${FOOT}#40=IFCPROPERTYSET(`)
  .replace('IFCLENGTHMEASURE(30.),#30)', 'IFCLENGTHMEASURE(30.),#81)').replace("'Length',$,#30,30.", "'Length',$,#81,30.");

it.each(WAYS.flatMap(how => [[how, 'set'], [how, 'member'], [how, 'set and member']] as const))('an element %s keeps the unit of a renamed %s', async (how, renamed) => {
  const model = await open(IN_FEET), { view } = model;
  const set = renamed === 'member' ? 'Pset_Own' : 'Pset_New', name = renamed === 'set' ? 'Length' : 'Span';
  if (renamed !== 'member') view.renameProperty([WALL], { psetName: 'Pset_Own' }, { psetName: 'Pset_New' });
  if (renamed !== 'set') view.renameProperty([WALL], { psetName: set, propName: 'Length' }, { psetName: set, propName: 'Span' });
  const copy = HOW[how](model);
  const { content, stats } = new StepExporter(model.store, view).export({ schema: 'IFC4', applyMutations: true });
  const saved = await parse(content);
  for (const id of [WALL, copy]) {
    const length = extractPropertiesOnDemand(saved, id).find(s => s.name === set)?.properties.find(p => p.name === name);
    expect(length, `#${id}`).toMatchObject({ value: 30, unitSiScale: 0.3048006 });
  }
  expect(stats.warnings).toEqual([]);
});

it.each(WAYS)('an element %s keeps the units it shows when its relationship was pointed at a set with other units', async how => {
  // Wall B has sets of the same names as wall A, with `Length` in that foot. A's own sets have it in millimetres.
  const { store, view, editor } = await open(FILE.replace('#40=IFCPROPERTYSET(', `${FOOT}#86=IFCPROPERTYSET('0PropertySetGlobalId86',$,'Pset_Own',$,(#87,#88));
#87=IFCPROPERTYSINGLEVALUE('Length',$,IFCLENGTHMEASURE(12.),#81);
#88=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('second'),$);
#89=IFCRELDEFINESBYPROPERTIES('0RelPsetGlobalId000089',$,$,$,(#2),#86);
#76=IFCELEMENTQUANTITY('0QuantitySetGlobalId76',$,'Qto_Own',$,$,(#77,#78));
#77=IFCQUANTITYLENGTH('Length',$,#81,12.,$);
#78=IFCQUANTITYCOUNT('Holes',$,$,1.,$);
#79=IFCRELDEFINESBYPROPERTIES('0RelQsetGlobalId000079',$,$,$,(#2),#76);
#40=IFCPROPERTYSET(`));
  view.setPositionalAttribute(47, 5, '#86');
  view.setPositionalAttribute(97, 5, '#76');
  view.setProperty(WALL, 'Pset_Own', 'Note', 'changed', PropertyValueType.Label);
  view.setQuantity(WALL, 'Qto_Own', 'Holes', 3, QuantityType.Count);
  const shownProperty = view.getForEntity(WALL).find(set => set.name === 'Pset_Own')!.properties.find(p => p.name === 'Length')!;
  expect(shownProperty).toMatchObject({ value: 12, unitSiScale: 0.3048006 });
  const copy = HOW[how]({ store, view, editor });
  const saved = await parse(save({ store, view }).content);
  expect(extractPropertiesOnDemand(saved, copy).find(set => set.name === 'Pset_Own')!.properties.find(p => p.name === 'Length'))
    .toMatchObject({ value: 12, unitSiScale: 0.3048006 });
  expect(extractQuantitiesOnDemand(saved, copy).find(set => set.name === 'Qto_Own')!.quantities.find(q => q.name === 'Length'))
    .toMatchObject({ value: 30, explicitUnitSiScale: 1e-3 }); // this host reads quantities as the file relates them
});

it.each(WAYS)('an element %s keeps a unit whose name looks like a reference to another one', async how => {
  // The foot is called `#57`, and record #57 is the metre.
  const model = await open(FILE.replace('#40=IFCPROPERTYSET(', `#80=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#57);
#81=IFCCONVERSIONBASEDUNIT(#33,.LENGTHUNIT.,'#57',#80);
#40=IFCPROPERTYSET(`).replace('IFCLENGTHMEASURE(30.),#30)', 'IFCLENGTHMEASURE(30.),#81)').replace("'Length',$,#30,30.", "'Length',$,#81,30."));
  model.view.setProperty(WALL, 'Pset_Own', 'Note', 'changed', PropertyValueType.Label);
  model.view.setQuantity(WALL, 'Qto_Own', 'Holes', 3, QuantityType.Count);
  const copy = HOW[how](model);
  const saved = await parse(save(model).content);
  for (const id of [WALL, copy]) {
    expect(extractPropertiesOnDemand(saved, id)[0].properties.find(p => p.name === 'Length'), `property of #${id}`).toMatchObject({ value: 30, unitSiScale: 0.3048 });
    expect(extractQuantitiesOnDemand(saved, id)[0].quantities.find(q => q.name === 'Length'), `quantity of #${id}`).toMatchObject({ value: 30, explicitUnitSiScale: 0.3048 });
  }
});

it.each(WAYS.flatMap(how => [
  // A unit called `K` that counts from the freezing point: 20 is 293.15 K.
  [how, 'K', '1.', '-273.15', 1, 273.15],
  // 0 K is -459.67 degrees Fahrenheit.
  [how, 'FAHRENHEIT', '0.5555555555555556', '-459.67', 5 / 9, 459.67 * 5 / 9],
] as const))('an element %s keeps the offset of the temperature unit %s', async (how, name, factor, offset, siScale, siOffset) => {
  // The second unit has the same name and size, and no offset.
  const model = await open(FILE.replace('#46,#48));', '#46,#48,#49));').replace('#40=IFCPROPERTYSET(', `#80=IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.KELVIN.);
#81=IFCMEASUREWITHUNIT(IFCTHERMODYNAMICTEMPERATUREMEASURE(${factor}),#80);
#82=IFCCONVERSIONBASEDUNIT(#33,.THERMODYNAMICTEMPERATUREUNIT.,'${name}',#81);
#83=IFCCONVERSIONBASEDUNITWITHOFFSET(#33,.THERMODYNAMICTEMPERATUREUNIT.,'${name}',#81,${offset});
#49=IFCPROPERTYSINGLEVALUE('Temperature',$,IFCTHERMODYNAMICTEMPERATUREMEASURE(20.),#83);
#40=IFCPROPERTYSET(`));
  model.view.setProperty(WALL, 'Pset_Own', 'Note', 'changed', PropertyValueType.Label);
  const copy = HOW[how](model);
  const saved = await parse(save(model).content);
  for (const id of [WALL, copy]) {
    const temperature = extractPropertiesOnDemand(saved, id)[0].properties.find(p => p.name === 'Temperature');
    expect(temperature?.value, `#${id}`).toBe(20);
    expect(temperature?.unitSiScale, `#${id}`).toBeCloseTo(siScale, 12);
    expect(temperature?.unitSiOffset, `#${id}`).toBeCloseTo(siOffset, 9);
  }
});

it('a quantity whose unit cannot be converted is copied without one when two sets of the element could be its set', async () => {
  // Both have the same name and GlobalId, and `Courses` in different units: nothing says which one it is.
  const { store, view, editor } = await open(FILE.replace('#97=IFCRELDEFINESBYPROPERTIES(', `#38=IFCCONTEXTDEPENDENTUNIT(#33,.LENGTHUNIT.,'row');
#76=IFCELEMENTQUANTITY('0QuantitySetGlobalId50',$,'Qto_Own',$,$,(#77));
#77=IFCQUANTITYLENGTH('Courses',$,#38,4.,$);
#79=IFCRELDEFINESBYPROPERTIES('0RelQsetGlobalId000079',$,$,$,(#1),#76);
#97=IFCRELDEFINESBYPROPERTIES(`));
  view.setQuantity(WALL, 'Qto_Own', 'Holes', 3, QuantityType.Count);
  const copy = HOW.duplicated({ store, view, editor });
  const courses = view.getQuantitiesForEntity(copy).flatMap(set => set.quantities).filter(q => q.name === 'Courses');
  expect(courses).toMatchObject([{ value: 4 }]);
  expect(courses[0].unit).toBeUndefined();
});

// `perQuantity` is what copying costs for each quantity, once for all targets. The copy reads the source's sets four
// times, whatever the unit: twice for its edits, once for the deleted sets and once for the values. Each time that is
// the quantity and its unit, and for #81 the unit's factor and the factor's unit. One more read lists the names. None
// of these are new with #14672.
// Only a unit the readers cannot convert adds one: the quantity's own record says which unit it is.
it.each([
  ['a unit the readers convert', '#81', 17],
  ['a unit only the record itself states', '#37', 10],
])('copying a large set looks the units up once for all targets: %s', async (_, unit, perQuantity) => {
  const COUNT = 200, TARGETS = 6;
  const names = Array.from({ length: COUNT }, (_, i) => `Length ${i}`);
  const { store, view, editor } = await open(FILE.replace('#40=IFCPROPERTYSET(', `${FOOT}#40=IFCPROPERTYSET(`)
    .replace('(#91,#92,#93,#95,#96,#98)', `(#96,${names.map((_, i) => `#${1000 + i}`).join()})`)
    .replace('ENDSEC;\nEND-ISO', `${names.map((name, i) => `#${1000 + i}=IFCQUANTITYLENGTH('${name}',$,${unit},${i}.,$);\n`).join('')}ENDSEC;\nEND-ISO`));
  view.setQuantity(WALL, 'Qto_Own', 'Holes', 3, QuantityType.Count);
  const pieces = Array.from({ length: TARGETS }, (_, i) =>
    editor.addEntity('IfcWall', [`1NNNNNNNNNNNNNNNNNNNN${i}`, null, 'Piece', null, null, '#63', null, null, '.STANDARD.']).expressId);
  const reads = vi.spyOn(store.source, 'decodeUtf8'), lookups = vi.spyOn(store.entityIndex.byType, 'get');
  cloneElementMetadata(store, view, editor, WALL, pieces);
  expect(reads.mock.calls.length).toBeLessThan((perQuantity + 1) * COUNT);
  // The file's units are listed once. Their records are kept after the first read, so the count above would not tell.
  expect(lookups.mock.calls.filter(([type]) => type === 'IFCDERIVEDUNIT').length).toBeLessThanOrEqual(1);
  for (const piece of pieces) {
    const quantities = view.getQuantitiesForEntity(piece).find(set => set.name === 'Qto_Own')!.quantities;
    expect(quantities).toHaveLength(COUNT + 1);
    expect(quantities.filter(q => q.unit === unit)).toHaveLength(COUNT);
  }
});

it('knows a removed unit after the set was created again without a reader (#14735)', async () => {
  const { store } = await open();
  const view = new MutablePropertyView(null, 'm');
  view.setQuantity(WALL, 'Qto_Own', 'Length', 3, QuantityType.Length, null);
  view.createQuantitySet(WALL, 'Qto_Own', [{ name: 'Width', value: 5, quantityType: QuantityType.Length }]);
  // A copy lists the sets of the file with the edits of the session on top.
  const set = view.getQuantitiesForEntity(WALL, () => extractQuantitiesOnDemand(store, WALL)).find(({ name }) => name === 'Qto_Own')!;
  const length = set.quantities.find(({ name }) => name === 'Length')!;
  expect(length.value).toBe(3);
  expect(copiedUnits(store, view, WALL).quantity(set, length)).toBeNull();
});
