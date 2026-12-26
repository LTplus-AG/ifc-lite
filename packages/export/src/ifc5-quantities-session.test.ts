/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #15039: an IFCX export writes the quantities as the session has them, or names them. */

import { describe, expect, it } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView, type QuantityBaseRevision } from '@ifc-lite/mutations';
import { buildIfcxDataStore, extractQuantitiesOnDemand, IfcParser, OccurrenceQuantityReadError, parseIfcx, type IfcDataStore } from '@ifc-lite/parser';
import { Ifc5Exporter } from './ifc5-exporter.js';

const guid = (n: number): string => `0${String(n).padStart(21, '0')}`;
const SQUARE_AND_CUBIC_METRES = `#4=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#5=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);`;

/** A wall of 2700.1 mm. Its width names centimetres itself, and `Layers` groups other quantities. */
async function model(units = SQUARE_AND_CUBIC_METRES, assigned = '#2,#4,#5', more = '', edit = (text: string) => text): Promise<IfcDataStore> {
  return new IfcParser().parseColumnar(new TextEncoder().encode(edit(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('q','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCUNITASSIGNMENT((${assigned}));
${units}
#6=IFCSIUNIT(*,.LENGTHUNIT.,.CENTI.,.METRE.);
#20=IFCWALL('${guid(20)}',$,'wall',$,$,$,$,$,$);
#30=IFCQUANTITYLENGTH('Length',$,$,2700.1,$);
#31=IFCQUANTITYLENGTH('Width',$,#6,57.,$);
#32=IFCQUANTITYAREA('NetSideArea',$,$,7.25,$);
#35=IFCELEMENTQUANTITY('${guid(35)}',$,'Qto_WallBaseQuantities',$,$,(#30,#31,#32));
#36=IFCRELDEFINESBYPROPERTIES('${guid(36)}',$,$,$,(#20),#35);
#40=IFCQUANTITYLENGTH('Thickness',$,$,100.,$);
#41=IFCPHYSICALCOMPLEXQUANTITY('Layers',$,(#40),'layer',$,$);
#42=IFCELEMENTQUANTITY('${guid(42)}',$,'Assembly',$,$,(#41));
#43=IFCRELDEFINESBYPROPERTIES('${guid(43)}',$,$,$,(#20),#42);
${more}
ENDSEC;
END-ISO-10303-21;`)).buffer as ArrayBuffer, { disableWorkerScan: true });
}

/** `session` reads the edits of the records, `file` knows only the file, and `none` leaves the reading to the export. */
type Reader = 'session' | 'file' | 'none';
const READERS: Reader[] = ['session', 'file', 'none'];
function viewOf(store: IfcDataStore, reader: Reader = 'session'): MutablePropertyView {
  const view = new MutablePropertyView(store.properties, 'm');
  if (reader !== 'none') view.setQuantityExtractor((id, current) => extractQuantitiesOnDemand(store, id, reader === 'session' ? current : undefined));
  return view;
}

const PREFIX = 'bsi::ifc::v5a::';
/** What the file has and what the export says it lacks, for the wall. */
function exported(store: IfcDataStore, view: MutablePropertyView | null, options = {}): { file: Record<string, string>; leftOut: string[] } {
  const { content, stats } = new Ifc5Exporter(store, null, view ?? undefined).export({ onlyKnownProperties: false, onlyTreeEntities: false, ...options });
  const nodes = (JSON.parse(content) as { data: { attributes?: Record<string, { value: number; unit?: string }> }[] }).data;
  const attributes = nodes.flatMap((node) => Object.entries(node.attributes ?? {}))
    // A property has the same kind of key: a file opened from IFCX brings `Name` along as one.
    .filter(([key, attribute]) => key.startsWith(PREFIX) && typeof attribute.value !== 'string');
  return {
    file: Object.fromEntries(attributes.map(([key, { value, unit }]) => [key.slice(PREFIX.length), `${value} ${unit}`])),
    leftOut: stats.quantitiesLeftOut.map(({ setName, quantityName, reason }) => `${setName}.${quantityName}: ${reason}`),
  };
}
const FILE = { 'Qto_WallBaseQuantities::Length': '2.7001 m', 'Qto_WallBaseQuantities::Width': '0.57 m', 'Qto_WallBaseQuantities::NetSideArea': '7.25 m²' };
const NO_LENGTH = { 'Qto_WallBaseQuantities::Width': FILE['Qto_WallBaseQuantities::Width'], 'Qto_WallBaseQuantities::NetSideArea': FILE['Qto_WallBaseQuantities::NetSideArea'] };
const LAYERS = 'Assembly.Layers: grouped';
const ALL_UNREADABLE = ['Length', 'Width', 'NetSideArea'].map((name) => `Qto_WallBaseQuantities.${name}: unreadable`);

describe('quantities of the session in an IFCX export (#15039)', () => {
  it.each(READERS)('an edited record of a quantity: the new value, and the old one without the edits (reader: %s)', async (reader) => {
    const store = await model();
    const view = viewOf(store, reader);
    view.setPositionalAttribute(30, 3, 5000);
    expect(exported(store, view)).toEqual({ file: { ...FILE, 'Qto_WallBaseQuantities::Length': '5 m' }, leftOut: [LAYERS] });
    expect(exported(store, view, { applyMutations: false })).toEqual({ file: FILE, leftOut: [LAYERS] });
  });

  it('an edit in the quantity panel comes on top of an edited record', async () => {
    const store = await model();
    const view = viewOf(store);
    view.setPositionalAttribute(30, 3, 5000);
    view.setQuantity(20, 'Qto_WallBaseQuantities', 'Length', 6000, QuantityType.Length);
    expect(exported(store, view).file['Qto_WallBaseQuantities::Length']).toBe('6 m');
  });

  it('an edited project unit counts for the quantities without a unit of their own', async () => {
    const store = await model();
    const view = viewOf(store);
    view.setPositionalAttribute(2, 2, '.CENTI.');
    expect(exported(store, view)).toEqual({ file: { ...FILE, 'Qto_WallBaseQuantities::Length': '27.001 m' }, leftOut: [LAYERS] });
    expect(exported(store, view, { applyMutations: false })).toEqual({ file: FILE, leftOut: [LAYERS] });
  });

  it('an edited length unit counts for areas too, where the project has no unit for them', async () => {
    const store = await model('', '#2');
    expect(exported(store, viewOf(store)).file['Qto_WallBaseQuantities::NetSideArea']).toBe('0.00000725 m²');
    const view = viewOf(store);
    view.setPositionalAttribute(2, 2, '.CENTI.');
    expect(exported(store, view).file['Qto_WallBaseQuantities::NetSideArea']).toBe('0.000725 m²');
  });

  it.each(READERS)('the edited unit of one quantity (reader: %s)', async (reader) => {
    const store = await model();
    const view = viewOf(store, reader);
    view.setPositionalAttribute(6, 2, '.DECI.');
    expect(exported(store, view)).toEqual({ file: { ...FILE, 'Qto_WallBaseQuantities::Width': '5.7 m' }, leftOut: [LAYERS] });
  });

  it('a project unit that is gone after an edit: only the quantities that need it are left out', async () => {
    const store = await model();
    const view = viewOf(store);
    expect(view.deleteEntity(2)).toBe(true);
    expect(exported(store, view)).toEqual({ file: NO_LENGTH, leftOut: ['Qto_WallBaseQuantities.Length: unknown-unit', LAYERS] });
    const areas = await model('', '#2');
    const edited = viewOf(areas);
    edited.deleteEntity(2);
    expect(exported(areas, edited)).toEqual({
      file: { 'Qto_WallBaseQuantities::Width': '0.57 m' }, leftOut: ['Qto_WallBaseQuantities.Length: unknown-unit', 'Qto_WallBaseQuantities.NetSideArea: unknown-unit', LAYERS],
    });
  });

  it('a deleted unit that a quantity does not need: the quantity keeps its own', async () => {
    const angle = await model(`${SQUARE_AND_CUBIC_METRES}\n#7=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);`, '#2,#4,#5,#7');
    const view = viewOf(angle);
    view.deleteEntity(7);
    view.setPositionalAttribute(2, 2, '.CENTI.');
    expect(exported(angle, view)).toEqual({ file: { ...FILE, 'Qto_WallBaseQuantities::Length': '27.001 m' }, leftOut: [LAYERS] });

    const store = await model();
    const areas = viewOf(store);
    areas.deleteEntity(2);
    areas.setPositionalAttribute(4, 2, '.CENTI.');
    expect(exported(store, areas)).toEqual({
      file: { ...NO_LENGTH, 'Qto_WallBaseQuantities::NetSideArea': '0.000725 m²' }, leftOut: ['Qto_WallBaseQuantities.Length: unknown-unit', LAYERS],
    });
  });

  it('a new name of the project is no edit of its units', async () => {
    // The assignment names two length units. The first one counts, as before the edit.
    const store = await model(SQUARE_AND_CUBIC_METRES, '#2,#6,#4,#5');
    const view = viewOf(store);
    view.setAttribute(1, 'Name', 'Renamed');
    expect(exported(store, view)).toEqual({ file: FILE, leftOut: [LAYERS] });
  });

  it('a set whose record was edited to something unreadable: its quantities are named', async () => {
    const store = await model();
    const view = viewOf(store);
    view.setPositionalAttribute(35, 5, 'nothing');
    expect(exported(store, view)).toEqual({ file: {}, leftOut: [...ALL_UNREADABLE, LAYERS] });
  });

  it('a group of quantities is named as long as the session has it', async () => {
    const store = await model();
    expect(exported(store, null)).toEqual({ file: FILE, leftOut: [LAYERS] });
    const view = viewOf(store);
    view.setPositionalAttribute(41, 0, 'Shells');
    expect(exported(store, view).leftOut).toEqual(['Assembly.Shells: grouped']);
    view.deleteEntity(42);
    expect(exported(store, view)).toEqual({ file: FILE, leftOut: [] });
  });

  it.each(READERS)('the sets a type names itself, with the edits of their records (reader: %s)', async (reader) => {
    const type = `#50=IFCWALLTYPE('${guid(50)}',$,'type',$,$,(#35),$,$,$,.NOTDEFINED.);`;
    const store = await model(undefined, undefined, type, (text) => text.replace(/^#36=.*$/m, ''));
    expect(store.entities.getName(50)).toBe('type');
    const view = viewOf(store, reader);
    expect(exported(store, view)).toEqual({ file: FILE, leftOut: [LAYERS] });
    view.setPositionalAttribute(30, 3, 5000);
    view.setPositionalAttribute(6, 2, '.DECI.');
    expect(exported(store, view)).toEqual({ file: { ...FILE, 'Qto_WallBaseQuantities::Length': '5 m', 'Qto_WallBaseQuantities::Width': '5.7 m' }, leftOut: [LAYERS] });
    view.setPositionalAttribute(50, 5, 'nothing');
    expect(exported(store, view)).toEqual({ file: {}, leftOut: [LAYERS, ...ALL_UNREADABLE] });
  });

  it.each(READERS)('a cleared value is named, and a zero the user typed is written (reader: %s)', async (reader) => {
    const store = await model();
    const view = viewOf(store, reader);
    view.setPositionalAttribute(30, 3, null);
    expect(exported(store, view)).toEqual({ file: NO_LENGTH, leftOut: ['Qto_WallBaseQuantities.Length: unreadable', LAYERS] });
    view.setPositionalAttribute(30, 3, 0);
    expect(exported(store, view)).toEqual({ file: { ...FILE, 'Qto_WallBaseQuantities::Length': '0 m' }, leftOut: [LAYERS] });
    view.setPositionalAttribute(30, 3, null);
    view.setQuantity(20, 'Qto_WallBaseQuantities', 'Length', 0, QuantityType.Length);
    expect(exported(store, view)).toEqual({ file: { ...FILE, 'Qto_WallBaseQuantities::Length': '0 m' }, leftOut: [LAYERS] });
  });

  it('a value the file itself leaves empty is named, and its own zero is written', async () => {
    const store = await model(undefined, undefined, '', (text) => text.replace('2700.1', '$').replace('57.', '0.'));
    for (const view of [null, viewOf(store)]) {
      expect(exported(store, view)).toEqual({
        file: { 'Qto_WallBaseQuantities::Width': '0 m', 'Qto_WallBaseQuantities::NetSideArea': '7.25 m²' }, leftOut: ['Qto_WallBaseQuantities.Length: unreadable', LAYERS],
      });
    }
  });

  it('a quantity that lost its name is named by its id', async () => {
    const store = await model();
    const view = viewOf(store);
    view.setPositionalAttribute(30, 0, '');
    expect(exported(store, view)).toEqual({ file: NO_LENGTH, leftOut: ['Qto_WallBaseQuantities.#30: unreadable', LAYERS] });
    // A deleted one is gone, with nothing to report.
    view.deleteEntity(30);
    expect(exported(store, view)).toEqual({ file: NO_LENGTH, leftOut: [LAYERS] });
  });

  it.each(READERS)('an unreadable set costs only its own quantities (reader: %s)', async (reader) => {
    const store = await model();
    const view = viewOf(store, reader);
    view.setQuantity(20, 'Mine', 'Span', 1500, QuantityType.Length);
    view.setPositionalAttribute(35, 5, 'nothing');
    expect(exported(store, view)).toEqual({ file: { 'Mine::Span': '1.5 m' }, leftOut: [...ALL_UNREADABLE, LAYERS] });
    view.setPositionalAttribute(42, 5, 'nothing');
    expect(exported(store, view).leftOut).toEqual([...ALL_UNREADABLE, 'Assembly.Layers: unreadable']);
  });

  it('a value the user typed stays when the record of its set cannot be read later', async () => {
    const store = await model();
    const view = viewOf(store);
    view.setQuantity(20, 'Qto_WallBaseQuantities', 'Length', 6000, QuantityType.Length);
    view.setPositionalAttribute(35, 5, 'nothing');
    expect(exported(store, view)).toEqual({ file: { 'Qto_WallBaseQuantities::Length': '6 m' }, leftOut: [...ALL_UNREADABLE.slice(1), LAYERS] });
  });

  it('an unreadable set that has nothing but a group does not stop the export', async () => {
    const store = await model(undefined, undefined, '', (text) => text.replace(/^#36=.*$/m, ''));
    const view = viewOf(store);
    view.setPositionalAttribute(42, 5, 'nothing');
    expect(exported(store, view)).toEqual({ file: {}, leftOut: ['Assembly.Layers: unreadable'] });
  });

  it.each(['session', 'file'] as const)('a set the session cannot list as measured again does not stop the export (reader: %s)', async (reader) => {
    const store = await model();
    const view = viewOf(store, reader);
    view.setQuantityBaseRevisions(() => { extractQuantitiesOnDemand(store, 20, view); return []; });
    view.setPositionalAttribute(35, 5, 'nothing');
    // The reader of the file still shows the three old numbers. They are no measured ones.
    expect(exported(store, view)).toEqual({ file: {}, leftOut: [...ALL_UNREADABLE, LAYERS] });
  });

  /** The wall measured again: these areas, in the file's derived mm² unit (#14995), in place of those of the file. Its lengths stay as they are. */
  function measuredAgain(store: IfcDataStore, areas: Record<string, number>, revisions: () => QuantityBaseRevision[]): MutablePropertyView {
    const view = viewOf(store);
    view.setQuantityExtractor((id, current) => extractQuantitiesOnDemand(store, id, current).map((set) => (set.name === 'Assembly' ? set
      : { ...set, quantities: set.quantities.map((row) => (row.name in areas ? { name: row.name, type: row.type, value: areas[row.name] } : row)) })));
    view.setQuantityBaseRevisions(revisions);
    return view;
  }
  const AREA = 'Qto_WallBaseQuantities::NetSideArea';
  const revised = (measured?: string[]) => () => [{ entityId: 20, setName: 'Qto_WallBaseQuantities', globalId: guid(35), ...(measured ? { measured } : {}) }];
  /** Millimetres without a unit for areas, and a second area of 8 m² in mm². */
  const twoAreas = () => model("#33=IFCQUANTITYAREA('GrossSideArea',$,$,8000000.,$);", '#2', '', (text) => text.replace('(#30,#31,#32)', '(#30,#31,#32,#33)'));

  it('a measured value in a mm-only file follows the derived mm² unit (#14995)', async () => {
    const store = await twoAreas();
    const view = measuredAgain(store, { NetSideArea: 7_250_000 }, revised(['NetSideArea']));
    expect(exported(store, view)).toEqual({ file: { ...FILE, [AREA]: '7.25 m²', 'Qto_WallBaseQuantities::GrossSideArea': '8 m²' }, leftOut: [LAYERS] });
  });

  it('values typed over measured or file areas both follow the derived mm² unit (#14995)', async () => {
    const store = await twoAreas();
    const view = measuredAgain(store, { NetSideArea: 9_000_000 }, revised(['NetSideArea']));
    view.setQuantity(20, 'Qto_WallBaseQuantities', 'NetSideArea', 25_000_000, QuantityType.Area);
    view.setQuantity(20, 'Qto_WallBaseQuantities', 'GrossSideArea', 6_000_000, QuantityType.Area);
    expect(exported(store, view)).toEqual({ file: { ...FILE, [AREA]: '25 m²', 'Qto_WallBaseQuantities::GrossSideArea': '6 m²' }, leftOut: [LAYERS] });
  });

  it('of two sets with one name both follow the derived mm² unit (#14995)', async () => {
    const store = await model(`#70=IFCELEMENTQUANTITY('${guid(70)}',$,'Qto_WallBaseQuantities',$,$,(#71));
#71=IFCQUANTITYAREA('GrossSideArea',$,$,8000000.,$);
#72=IFCRELDEFINESBYPROPERTIES('${guid(72)}',$,$,$,(#20),#70);`, '#2');
    const view = measuredAgain(store, { NetSideArea: 9_000_000 }, revised(['NetSideArea', 'GrossSideArea']));
    expect(exported(store, view)).toEqual({ file: { ...FILE, [AREA]: '9 m²', 'Qto_WallBaseQuantities::GrossSideArea': '8 m²' }, leftOut: [LAYERS] });
  });

  it('where nobody says which values were measured, unedited derived mm² agrees with the file and edited length leaves it open (#14995)', async () => {
    const store = await model('', '#2');
    const same = measuredAgain(store, { NetSideArea: 7_250_000 }, revised());
    expect(exported(store, same)).toEqual({ file: { ...FILE, [AREA]: '7.25 m²' }, leftOut: [LAYERS] });
    same.setQuantity(20, 'Qto_WallBaseQuantities', 'NetSideArea', 25_000_000, QuantityType.Area);
    expect(exported(store, same)).toEqual({ file: { ...FILE, [AREA]: '25 m²' }, leftOut: [LAYERS] });
    // Editing LENGTHUNIT in session makes the unlabelled measured area's unit open.
    const edited = measuredAgain(store, { NetSideArea: 7_250_000 }, revised());
    edited.setPositionalAttribute(2, 2, '.CENTI.');
    expect(exported(store, edited)).toEqual({
      file: { 'Qto_WallBaseQuantities::Length': '27.001 m', 'Qto_WallBaseQuantities::Width': '0.57 m' },
      leftOut: ['Qto_WallBaseQuantities.NetSideArea: unknown-unit', LAYERS],
    });
    // With a unit for areas both answers are the same.
    const clear = await model();
    expect(exported(clear, measuredAgain(clear, { NetSideArea: 7.25 }, revised()))).toEqual({ file: FILE, leftOut: [LAYERS] });
  });

  it('without the list of the measured sets, a value that differs from the record is named and not written', async () => {
    const noList = () => { throw new OccurrenceQuantityReadError('a set of another element'); };
    const store = await model();
    expect(exported(store, measuredAgain(store, {}, noList))).toEqual({ file: FILE, leftOut: [LAYERS] });
    expect(exported(store, measuredAgain(store, { NetSideArea: 9 }, noList))).toEqual({
      file: { 'Qto_WallBaseQuantities::Length': FILE['Qto_WallBaseQuantities::Length'], 'Qto_WallBaseQuantities::Width': FILE['Qto_WallBaseQuantities::Width'] },
      leftOut: ['Qto_WallBaseQuantities.NetSideArea: unreadable', LAYERS],
    });
  });

  it('a set measured again after an edit of the shape follows the derived mm² unit (#14995)', async () => {
    const store = await model('', '#2');
    const view = viewOf(store);
    view.setQuantityExtractor((id, current) => extractQuantitiesOnDemand(store, id, current).map((set) => (set.name === 'Assembly' ? set
      : { ...set, quantities: [set.quantities[0], set.quantities[1], { name: 'NetSideArea', type: QuantityType.Area, value: 9_000_000 }] })));
    expect(exported(store, view).file['Qto_WallBaseQuantities::NetSideArea']).toBe('0.00000725 m²');
    view.setQuantityBaseRevisions(() => [{ entityId: 20, setName: 'Qto_WallBaseQuantities' }]);
    expect(exported(store, view)).toEqual({ file: { ...FILE, 'Qto_WallBaseQuantities::NetSideArea': '9 m²' }, leftOut: [LAYERS] });
  });

  it('a group is named once, and not at all where its set was taken off the element', async () => {
    // The set holds a plain quantity too, and names the group twice.
    const store = await model(undefined, undefined, '', (text) => text.replace("'Assembly',$,$,(#41)", "'Assembly',$,$,(#40,#41,#41)"));
    const view = viewOf(store);
    expect(exported(store, view)).toEqual({ file: { ...FILE, 'Assembly::Thickness': '0.1 m' }, leftOut: [LAYERS] });
    view.deleteQuantitySet(20, 'Assembly', { globalId: guid(42) });
    expect(exported(store, view)).toEqual({ file: FILE, leftOut: [] });
  });

  it('a set with more members than a session reads: it is named, and the others are written', async () => {
    const store = await model(undefined, undefined, '', (text) => text.replace("'Assembly',$,$,(#41)", `'Assembly',$,$,(${Array(4097).fill('#41').join()})`));
    for (const view of [null, viewOf(store)]) expect(exported(store, view)).toEqual({ file: FILE, leftOut: ['Assembly.#42: unreadable'] });
  });

  it('an edited unit of another kind changes nothing', async () => {
    // The assignment names two length units: read again after an edit, it would be unreadable.
    const store = await model(SQUARE_AND_CUBIC_METRES, '#2,#6,#4,#5');
    const view = viewOf(store);
    view.setPositionalAttribute(5, 2, '.CENTI.');
    expect(exported(store, view)).toEqual({ file: FILE, leftOut: [LAYERS] });
  });

  it('a new element has the quantities its session gives it', async () => {
    const store = await model();
    const view = new MutablePropertyView(store.properties, 'm');
    const { expressId } = view.createEntity('IFCWALL', [guid(90), null, 'new', null, null, null, null, null, null]);
    view.setQuantityExtractor((id, current) => id === expressId
      ? [{ name: 'Measured', quantities: [{ name: 'Length', type: QuantityType.Length, value: 5000 }] }] : extractQuantitiesOnDemand(store, id, current));
    expect(exported(store, view)).toEqual({ file: { ...FILE, 'Measured::Length': '5 m' }, leftOut: [LAYERS] });
  });

  it('a model opened from IFCX: an edit counts, and nothing is measured again', async () => {
    const buffer = new TextEncoder().encode(new Ifc5Exporter(await model()).export({ onlyKnownProperties: false, onlyTreeEntities: false }).content).buffer as ArrayBuffer;
    const store = buildIfcxDataStore(await parseIfcx(buffer), buffer);
    const wall = Array.from(store.entities.expressId).find((id) => store.entities.getName(id) === 'wall')!;
    for (const reader of READERS) {
      const view = viewOf(store, reader);
      expect(exported(store, view)).toEqual({ file: FILE, leftOut: [] });
      view.setQuantity(wall, 'Qto_WallBaseQuantities', 'Length', 5, QuantityType.Length, 'm');
      expect(exported(store, view)).toEqual({ file: { ...FILE, 'Qto_WallBaseQuantities::Length': '5 m' }, leftOut: [] });
    }
  });
});
