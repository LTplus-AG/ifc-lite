/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14775: after an edit of a type's own quantity, the reader behind the
 * properties card gives what the export writes. Every case exports the session,
 * reads the saved file again and compares the two, member by member.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { IfcParser, extractProjectUnits, extractQuantitiesOnDemand, extractTypeEntityOwnQuantities, extractTypeQuantitiesOnDemand, quantitySiScale, readCurrentTypeQuantities } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor, replayQuantityMutation, type Mutation } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';

const WALL = 20, TYPE = 21, SET = 'Qto_Type';
const { Length, Area, Volume, Weight, Time, Count, Number: Plain } = QuantityType;

/** A metre file whose units from `#30` on are not in the project's unit assignment. */
const file = ({ schema = 'IFC4', assigned = '#2,#3,#4,#5', extra = [] as string[], members = '' } = {}) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
${[
    "#1=IFCPROJECT('0ProjectGlobalId000001',$,'Project',$,$,$,$,$,#8);",
    '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
    '#3=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);',
    '#4=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);',
    '#5=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);',
    `#8=IFCUNITASSIGNMENT((${assigned}));`,
    `#${WALL}=IFCWALL('0WallGlobalId000000020',$,'Wall',$,$,$,$,$,$);`,
    `#${TYPE}=IFCWALLTYPE('0WallTypeGlobalId00021',$,'Type',$,$,(#23),$,$,$,.STANDARD.);`,
    `#22=IFCRELDEFINESBYTYPE('0RelTypeGlobalId000022',$,$,$,(#${WALL}),#${TYPE});`,
    `#23=IFCELEMENTQUANTITY('0QuantitySetGlobalId23',$,'${SET}',$,$,(#24,#25,#26,#27,#28${members}));`,
    "#24=IFCQUANTITYLENGTH('Plain',$,$,3.,$);",
    "#25=IFCQUANTITYLENGTH('Stated',$,#30,30.,$);",
    "#26=IFCQUANTITYAREA('Sibling',$,#31,5.,$);",
    "#27=IFCQUANTITYLENGTH('Odd',$,#31,6.,$);",
    "#28=IFCQUANTITYCOUNT('Pieces',$,$,7.,$);",
    '#30=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
    '#31=IFCSIUNIT(*,.AREAUNIT.,.CENTI.,.SQUARE_METRE.);',
    '#33=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);',
    '#34=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.2286),#2);',
    "#35=IFCCONVERSIONBASEDUNIT(#33,.LENGTHUNIT.,'SPAN',#34);",
    "#37=IFCCONTEXTDEPENDENTUNIT(#33,.LENGTHUNIT.,'course');",
    '#38=IFCDERIVEDUNITELEMENT(#2,2);', "#39=IFCDERIVEDUNIT((#38),.USERDEFINED.,'metre squared');",
    '#60=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048006),#2);', "#61=IFCCONVERSIONBASEDUNIT(#33,.LENGTHUNIT.,'FOOT',#60);",
    ...extra,
  ].join('\n')}
ENDSEC;
END-ISO-10303-21;
`;

const parse = (bytes: Uint8Array) => new IfcParser().parseColumnar(bytes.slice().buffer as ArrayBuffer, { disableWorkerScan: true });
async function open(options?: Parameters<typeof file>[0]) {
  return { store: await parse(new TextEncoder().encode(file(options))), view: new MutablePropertyView(null, 'm') };
}

type Session = Awaited<ReturnType<typeof open>>;
/** The type's quantities as the session shows them and as the saved file has them. */
async function both({ store, view }: Session, schema: 'IFC4' | 'IFC2X3' | 'IFC4X3' = 'IFC4') {
  const read = readCurrentTypeQuantities(store, WALL, view);
  const { content, stats } = new StepExporter(store, view).export({ schema, applyMutations: true });
  const saved = await parse(content);
  const members = (sets: { name: string; quantities: { name: string }[] }[] | undefined) => (sets ?? []).flatMap(set => set.quantities.map(q => ({ set: set.name, ...q })));
  return {
    read, warnings: stats.unitWarnings ?? [], units: extractProjectUnits(saved.source, saved.entityIndex),
    card: members(read.value?.quantities) as ReturnType<typeof rows>, file: members(extractTypeQuantitiesOnDemand(saved, WALL)?.quantities) as ReturnType<typeof rows>,
  };
}
const rows = () => [] as Array<{ set: string } & Parameters<typeof quantitySiScale>[0]>;

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { warn.mockRestore(); });

describe('the unit of an edited type quantity before and after saving', () => {
  /** The quantity, its kind and unit in the edit, and the SI scale both sides read; none is the project's unit. */
  it.each([
    ['a record outside the unit assignment', 'Plain', Length, '#30', 1e-3],
    ['a record of the file\'s own unit', 'Plain', Length, '#35', 0.2286],
    ['a unit only the file defines', 'Plain', Length, 'SPAN', 0.2286],
    ['a standard unit the file has', 'Plain', Length, 'mm', 1e-3],
    ['a standard unit the file lacks', 'Plain', Length, 'dm', 0.1],
    ['a standard conversion the file lacks', 'Plain', Length, 'inch', 0.0254],
    ['ft, while the file calls another size FOOT', 'Plain', Length, 'ft', 0.3048],
    ['a unit of the assignment', 'Plain', Length, 'METRE', 1],
    ['an area unit of the file', 'Plain', Area, 'cm²', 1e-4],
    ['another unit than the one it has', 'Stated', Length, 'SPAN', 0.2286],
    ['the unit it has', 'Stated', Length, 'mm', 1e-3],
    ['no unit, and keeps its own', 'Stated', Length, undefined, 1e-3],
    ['no unit, and has none', 'Plain', Length, undefined, undefined],
    ['no unit, while its kind changes', 'Stated', Area, undefined, undefined],
    ['another unit, while its kind changes', 'Stated', Area, 'cm²', 1e-4],
    ['the removal of its unit', 'Stated', Length, null, undefined],
    ['the removal of its unit, while its kind changes', 'Stated', Volume, null, undefined],
    ['a blank name', 'Plain', Length, ' ', undefined],
    ['a mass in g', 'Plain', Weight, 'g', 1e-3],
    ['a time in min', 'Plain', Time, 'min', 60],
    ['a new quantity in a unit of the file', 'New', Length, 'SPAN', 0.2286],
    ['a new quantity in a unit the file lacks', 'New', Volume, 'L', 1e-3],
  ] as const)('names %s', async (_, name, type, unit, scale) => {
    const session = await open();
    session.view.setQuantity(TYPE, SET, name, 35, type, unit);
    const { read, card, file: saved, warnings } = await both(session);
    expect(read).toMatchObject({ status: 'available', reason: null });
    expect(card).toEqual(saved);
    const edited = card.find(q => q.name === name)!;
    expect(edited).toMatchObject({ type, value: 35 });
    expect(edited.explicitUnitUnresolved).toBeUndefined();
    if (scale === undefined) expect(edited.explicitUnitSiScale).toBeUndefined();
    else expect(edited.explicitUnitSiScale).toBeCloseTo(scale, 12);
    // Only a unit the file states can be lost here, and then the project's unit is what the card shows.
    expect(warnings).toHaveLength(name === 'Stated' && type === Area && unit === undefined ? 1 : 0);
  });

  it.each([
    ['is unknown', 'Plain', Length, 'furlong'],
    ['is of another kind', 'Sibling', Area, 'mm'],
    ['is of another kind, as the quantity changes its own', 'Stated', Area, 'mm'],
    ['is a record of another kind', 'Plain', Length, '#31'],
    ['is a record that is no unit', 'Plain', Length, '#1'],
    ['is a record the file does not have', 'Plain', Length, '#999'],
    ['is a derived unit, which no quantity takes', 'Plain', Area, '#39'],
    ['is a rate', 'Plain', Volume, 'l/s'],
    ['is given to a count', 'Pieces', Count, 'mm'],
    ['is given to a new quantity', 'New', Length, 'furlong'],
  ] as const)('leaves only the quantity unresolved whose unit %s', async (_, name, type, unit) => {
    const session = await open();
    session.view.setQuantity(TYPE, SET, name, 35, type, unit);
    const { read, card, file: saved, warnings, units } = await both(session);
    expect(read).toMatchObject({ status: 'available', reason: null });
    expect(card.find(q => q.name === name)).toEqual({ set: SET, name, type, value: 35, explicitUnitUnresolved: true });
    expect(saved.find(q => q.name === name)).toEqual({ set: SET, name, type, value: 35 });
    expect(warnings).toEqual([expect.stringContaining(`could not be written for ${SET}.${name} of `)]);
    // The siblings stay, and no calculation can take the number for one in the project's unit.
    expect(card.filter(q => q.name !== name)).toEqual(saved.filter(q => q.name !== name));
    expect(quantitySiScale(card.find(q => q.name === name)!, units)).toBeNaN();
  });

  it('says of a unit without a size that is named by its record what the saved file says', async () => {
    const session = await open();
    session.view.setQuantity(TYPE, SET, 'Plain', 35, Length, '#37');
    const { read, card, file: saved, warnings } = await both(session);
    expect(read.status).toBe('available');
    expect(card).toEqual(saved);
    expect(card.find(q => q.name === 'Plain')).toEqual({ set: SET, name: 'Plain', type: Length, value: 35, explicitUnitUnresolved: true });
    expect(warnings).toEqual([]);
  });

  it.each([undefined, null, 'mm'])('keeps a length the file states in cm² unresolved until its unit is replaced (the edit names %s)', async unit => {
    const session = await open();
    session.view.setQuantity(TYPE, SET, 'Odd', 35, Length, unit);
    const { card, file: saved } = await both(session);
    expect(card).toEqual(saved);
    expect(card.find(q => q.name === 'Odd')?.explicitUnitUnresolved).toBe(unit === undefined ? true : undefined);
  });

  it.each([['two sizes', 0.3], ['one size', 0.2286]])('does not choose between units that share a name and have %s', async (_, factor) => {
    const session = await open({ extra: [`#70=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(${factor}),#2);`, "#71=IFCCONVERSIONBASEDUNIT(#33,.LENGTHUNIT.,'SPAN',#70);"] });
    session.view.setQuantity(TYPE, SET, 'Plain', 35, Length, 'SPAN');
    const { card, file: saved, warnings } = await both(session);
    const ambiguous = factor === 0.3;
    expect(card.find(q => q.name === 'Plain')?.explicitUnitUnresolved).toBe(ambiguous ? true : undefined);
    expect(warnings).toHaveLength(ambiguous ? 1 : 0);
    if (!ambiguous) expect(card).toEqual(saved);
  });

  it('shows the name the file gives a unit of the size the edit names', async () => {
    const session = await open({ extra: ['#70=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.01),#2);', "#71=IFCCONVERSIONBASEDUNIT(#33,.LENGTHUNIT.,'FINGER',#70);"] });
    session.view.setQuantity(TYPE, SET, 'Plain', 35, Length, 'cm');
    const { card, file: saved } = await both(session);
    expect(card).toEqual(saved);
    expect(card.find(q => q.name === 'Plain')?.explicitUnit).toBe('FINGER');
  });

  it("reads a quantity in the project's unit when the edit names just that one", async () => {
    // A derived unit is no `IfcNamedUnit`, so the quantity cannot name it. Without a unit it reads in it anyway.
    const session = await open({ assigned: '#35,#71', extra: ['#70=IFCDERIVEDUNITELEMENT(#35,2);', '#71=IFCDERIVEDUNIT((#70),.AREAUNIT.,$);'] });
    session.view.setQuantity(TYPE, SET, 'Sibling', 35, Area, 'SPAN²');
    const { card, file: saved, warnings } = await both(session);
    expect(card).toEqual(saved);
    expect(card.find(q => q.name === 'Sibling')).toEqual({ set: SET, name: 'Sibling', type: Area, value: 35 });
    expect(warnings).toEqual([]);
  });

  it.each([['edited', '.DECI.', 0.1], ['deleted', null, 1e-3]])('follows a unit record that was %s in the session', async (_, prefix, scale) => {
    const session = await open({ members: ',#29', extra: ["#29=IFCQUANTITYLENGTH('Kept',$,#2,1.,$);", '#72=IFCSIUNIT(*,.LENGTHUNIT.,.CENTI.,.METRE.);'] });
    session.view.setQuantity(TYPE, SET, 'Plain', 35, Length, prefix ? '#72' : 'cm');
    if (prefix) session.view.setPositionalAttribute(72, 2, prefix);
    else new StoreEditor(session.store, session.view).removeEntity(72);
    const { card, file: saved, warnings } = await both(session);
    expect(card).toEqual(saved);
    expect(card.find(q => q.name === 'Plain')?.explicitUnitSiScale).toBeCloseTo(prefix ? scale : 0.01, 12);
    expect(warnings).toEqual([]);
  });

  it('finds a unit record that was added in the session', async () => {
    const session = await open();
    const factor = new StoreEditor(session.store, session.view).addEntity('IfcMeasureWithUnit', [{ typed: { type: 'IfcLengthMeasure', value: 0.7 } }, '#2']).expressId;
    const unit = new StoreEditor(session.store, session.view).addEntity('IfcConversionBasedUnit', ['#33', '.LENGTHUNIT.', 'ELL', `#${factor}`]).expressId;
    session.view.setQuantity(TYPE, SET, 'Plain', 35, Length, 'ELL');
    session.view.setQuantity(TYPE, SET, 'Stated', 36, Length, `#${unit}`);
    const { card, file: saved } = await both(session);
    expect(card).toEqual(saved);
    expect(card.filter(q => ['Plain', 'Stated'].includes(q.name)).map(q => [q.value, q.explicitUnit, q.explicitUnitSiScale])).toEqual([[35, 'ELL', 0.7], [36, 'ELL', 0.7]]);
  });

  it('gives an edit to the first of two sets of one name, on both sides', async () => {
    const session = await open({ extra: [
      `#80=IFCELEMENTQUANTITY('0QuantitySetGlobalId80',$,'${SET}',$,$,(#81,#82));`,
      "#81=IFCQUANTITYLENGTH('Stated',$,#30,8.,$);", "#82=IFCQUANTITYLENGTH('Second',$,#30,9.,$);",
    ] });
    session.view.setPositionalAttribute(TYPE, 5, ['#23', '#80']);
    session.view.setQuantity(TYPE, SET, 'Stated', 35, Length, 'furlong');
    session.view.setQuantity(TYPE, SET, 'Second', 36, Length, 'SPAN');
    const { read, card, file: saved } = await both(session);
    expect(read.status).toBe('available');
    expect(card.filter(q => q.name === 'Stated')).toEqual([
      { set: SET, name: 'Stated', type: Length, value: 35, explicitUnitUnresolved: true }, saved.filter(q => q.name === 'Stated')[1]]);
    expect(card.filter(q => q.name !== 'Stated')).toEqual(saved.filter(q => q.name !== 'Stated'));
    expect(card.find(q => q.name === 'Second')?.explicitUnitSiScale).toBeCloseTo(0.2286, 12);
  });

  it.each([['SPAN', 0.2286], ['furlong', undefined]])('reads a set made in the session with a quantity in %s', async (unit, scale) => {
    const session = await open();
    session.view.setQuantity(TYPE, 'Qto_New', 'Made', 35, Length, unit);
    session.view.setQuantity(TYPE, 'Qto_New', 'Bare', 36, Length);
    const { card, file: saved } = await both(session);
    expect(card.filter(q => q.name !== 'Made')).toEqual(saved.filter(q => q.name !== 'Made'));
    const made = card.find(q => q.name === 'Made')!;
    if (scale === undefined) expect(made.explicitUnitUnresolved).toBe(true);
    else expect(made).toEqual(saved.find(q => q.name === 'Made'));
  });

  it('gives a number quantity only a unit without a dimension', async () => {
    const session = await open({ schema: 'IFC4X3_ADD2', extra: ['#90=IFCMEASUREWITHUNIT(IFCRATIOMEASURE(0.01),#91);',
      "#91=IFCCONTEXTDEPENDENTUNIT(#33,.USERDEFINED.,'ONE');", "#92=IFCCONVERSIONBASEDUNIT(#33,.USERDEFINED.,'PERCENT',#90);"] });
    session.view.setQuantity(TYPE, SET, 'New', 35, Plain, 'mm');
    const { card, file: saved, warnings } = await both(session, 'IFC4X3');
    expect(card.find(q => q.name === 'New')).toEqual({ set: SET, name: 'New', type: Plain, value: 35, explicitUnitUnresolved: true });
    expect(saved.find(q => q.name === 'New')?.explicitUnitSiScale).toBeUndefined();
    expect(warnings).toHaveLength(1);
  });
});

describe('the unit of a type quantity after undo and redo (#14755)', () => {
  /** With `known`, the view reads the type's own quantities from the file; the viewer reads only those of elements. */
  async function openWithBase(known: boolean) {
    const session = await open(), { store, view } = session;
    view.setQuantityExtractor(id => known ? extractTypeEntityOwnQuantities(store, id, view) : extractQuantitiesOnDemand(store, id, view));
    const agree = async () => {
      const { read, card, file: saved, warnings } = await both(session);
      expect(read).toMatchObject({ status: 'available', reason: null });
      return { card, saved, warnings };
    };
    /** As the viewer undoes: an edit that found no earlier value is taken back whole. */
    const undo = (edit: Mutation, skipHistory = true) => edit.type === 'CREATE_QUANTITY'
      ? view.removeQuantityMutation(edit.entityId, edit.psetName!, edit.propName) : replayQuantityMutation(view, edit, 'undo', skipHistory);
    return { view, agree, undo };
  }

  describe.each([
    ['Plain', Length, true], ['Stated', Length, true], ['Odd', Length, true], ['Sibling', Area, true],
    ['Plain', Length, false], ['Stated', Length, false], ['Odd', Length, false], ['Sibling', Area, false],
  ] as const)('%s (kind %s, in a view that knows it: %s)', (name, kind, known) => {
    const other = kind === Length ? Area : Length;
    it.each([
      ['the value', kind, undefined],
      ['the unit', kind, 'SPAN'],
      ['the unit to a record', kind, kind === Length ? '#35' : '#31'],
      ['the unit away', kind, null],
      ['the unit to one that cannot be written', kind, 'furlong'],
      ['the kind', other, undefined],
      ['the kind and the unit', other, other === Area ? 'cm²' : 'mm'],
    ] as const)('an edit of %s', async (_, type, unit) => {
      const { view, agree, undo } = await openWithBase(known);
      const before = await agree();
      expect(before.card).toEqual(before.saved);
      const edit = view.setQuantity(TYPE, SET, name, 35, type, unit);
      expect(edit.type).toBe(known ? 'UPDATE_QUANTITY' : 'CREATE_QUANTITY');
      const edited = await agree();
      // An area has no SPAN, and nothing has a furlong. Only such a unit may set the two apart, and then the card says so.
      const unwritable = unit === 'furlong' || (unit === 'SPAN' && type === Area);
      expect(edited.card).toEqual(edited.saved.map(q => unwritable && q.name === name ? { ...q, explicitUnitUnresolved: true } : q));
      for (const skipHistory of [true, false]) {
        undo(edit, skipHistory);
        const undone = await agree();
        expect(undone.card).toEqual(before.card);
        expect(undone.saved).toEqual(before.saved);
        expect(undone.warnings).toEqual([]);
        replayQuantityMutation(view, edit, 'redo', skipHistory);
        expect(await agree()).toEqual(edited);
      }
    });
  });

  it('undoing the second of two edits of the kind leaves the unit of the file out, and the next edit gets it back', async () => {
    const { view, agree, undo } = await openWithBase(true);
    view.setQuantity(TYPE, SET, 'Stated', 35, Area);
    const first = await agree();
    undo(view.setQuantity(TYPE, SET, 'Stated', 36, Area, 'cm²'));
    const undone = await agree();
    expect(undone).toEqual(first);
    expect(undone.card).toEqual(undone.saved);
    expect(undone.card.find(q => q.name === 'Stated')).toEqual({ set: SET, name: 'Stated', type: Area, value: 35 });
    view.setQuantity(TYPE, SET, 'Stated', 37, Length);
    const { card, saved } = await agree();
    expect(card).toEqual(saved);
    expect(card.find(q => q.name === 'Stated')).toMatchObject({ value: 37, explicitUnit: 'mm', explicitUnitSiScale: 1e-3 });
  });
});

describe('a unit without a size in the file itself (#7353)', () => {
  it.each([['before any edit', undefined], ['after an edit of a sibling', 'mm']])('still refuses the whole read %s', async (_, unit) => {
    const session = await open({ members: ',#29', extra: ["#29=IFCQUANTITYLENGTH('Courses',$,#37,4.,$);"] });
    if (unit) session.view.setQuantity(TYPE, SET, 'Plain', 35, Length, unit);
    expect(readCurrentTypeQuantities(session.store, WALL, session.view)).toEqual({
      status: 'unavailable', reason: 'Native quantity unit is unresolved or unsupported', value: null,
    });
  });
});
