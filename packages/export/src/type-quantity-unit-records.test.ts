/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14775: the unit of a type's quantity after the session also edited the unit
 * records, the project's units or the whole set. The properties card and the
 * saved file have to give the same, also after undo and redo.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import * as mutations from '@ifc-lite/mutations';
import { StoreEditor } from '@ifc-lite/mutations';
import { extractTypeEntityOwnQuantities, readCurrentTypeQuantities } from '@ifc-lite/parser';
import { SET, TYPE, WALL, both, edits, open, step, type Session } from './__fixtures__/type-quantity-session.js';

const { Length, Area, Count } = QuantityType;
const REFUSED = { status: 'unavailable', reason: 'Native quantity unit is unresolved or unsupported', value: null };

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { warn.mockRestore(); });

/** A session whose view knows the type's own quantities, so that they can be deleted. */
async function openKnown() {
  const session = await open(), { store, view } = session;
  view.setQuantityExtractor(id => extractTypeEntityOwnQuantities(store, id, view));
  return session;
}
const editor = ({ store, view }: Session) => new StoreEditor(store, view);
const add = (session: Session, type: string, attributes: Parameters<StoreEditor['addEntity']>[1]) => editor(session).addEntity(type, attributes).expressId;
/** A length unit of `metres`, by that name. */
const addLength = (session: Session, name: string, metres: number) => add(session, 'IfcConversionBasedUnit', ['#33', '.LENGTHUNIT.', name,
  `#${add(session, 'IfcMeasureWithUnit', [{ typed: { type: 'IfcLengthMeasure', value: metres } }, '#2'])}`]);
/** Lets only the area unit of the project be `unit`. */
const assignArea = (session: Session, unit: string) => session.view.setPositionalAttribute(8, 0, ['#2', unit, '#4', '#5']);
const AREA_IN_SPAN = { assigned: '#35,#71', extra: ['#70=IFCDERIVEDUNITELEMENT(#35,2);', '#71=IFCDERIVEDUNIT((#70),.AREAUNIT.,$);'] };
const SPAN_ASSIGNED = { assigned: '#35,#3,#4,#5' };

type Row = { set: string; name: string; type: number; value: number; explicitUnit?: string; explicitUnitSiScale?: number; explicitUnitUnresolved?: boolean };
/** Card and file say the same, but for a unit that could not be written, which the card has to say and the export to report. */
function agree({ card, file, warnings }: { card: Row[]; file: Row[]; warnings: string[] }, unwritten: string[] = []) {
  expect(card).toEqual(file.map(row => unwritten.includes(row.name) ? { ...row, explicitUnitUnresolved: true } : row));
  expect(warnings).toHaveLength(unwritten.length ? 1 : 0);
}
const readOnly = ({ store, view }: Session) => readCurrentTypeQuantities(store, WALL, view);
const scaleOf = (rows: Row[], name: string) => rows.find(row => row.name === name)?.explicitUnitSiScale;

describe('a quantity that names a unit whose record the session changed (#14775)', () => {
  it.each<[string, Parameters<typeof open>[0], (session: Session) => unknown, string, number | undefined]>([
    ['the assigned unit is renamed and another one takes its name', SPAN_ASSIGNED,
      s => { s.view.setPositionalAttribute(35, 2, 'HAND'); addLength(s, 'SPAN', 0.3); }, 'SPAN', 0.3],
    ['the assigned unit is renamed, and the edit has the new name', SPAN_ASSIGNED, s => s.view.setPositionalAttribute(35, 2, 'HAND'), 'HAND', 0.2286],
    ['the assigned unit gets another size', SPAN_ASSIGNED, s => s.view.setPositionalAttribute(34, 0, { typed: { type: 'IfcLengthMeasure', value: 0.25 } }), 'SPAN', 0.25],
    ['the assigned unit is deleted and one of that name is added', SPAN_ASSIGNED, s => { editor(s).removeEntity(35); addLength(s, 'SPAN', 0.3); }, 'SPAN', 0.3],
    ['the assigned metre becomes a decimetre', undefined, s => s.view.setPositionalAttribute(2, 2, '.DECI.'), 'METRE', 1],
    ['the assigned FOOT becomes a standard foot', { assigned: '#61,#3,#4,#5' }, s => s.view.setPositionalAttribute(60, 0, { typed: { type: 'IfcLengthMeasure', value: 0.3048 } }), 'ft', 0.3048],
    ['another unit of the name is assigned', { assigned: '#2,#3,#4,#5' },
      s => s.view.setPositionalAttribute(8, 0, [`#${addLength(s, 'SPAN', 0.2286)}`, '#3', '#4', '#5']), 'SPAN', 0.2286],
    ['the edited unit is named by its record and changes', undefined, s => s.view.setPositionalAttribute(35, 2, 'HAND'), '#35', 0.2286],
    ['the unit becomes one of another kind', undefined, s => { s.view.setPositionalAttribute(35, 1, '.AREAUNIT.'); }, 'SPAN', undefined],
  ])('%s', async (_, options, change, unit, scale) => {
    const name = 'Plain';
    const session = await open(options);
    const before = await both(session);
    agree(before);
    const written = [edits(session, () => change(session)), edits(session, () => session.view.setQuantity(TYPE, SET, name, 35, Length, unit))];
    const edited = await both(session);
    agree(edited, scale === undefined ? [name] : []);
    if (scale === undefined) expect(scaleOf(edited.card, name)).toBeUndefined(); else expect(scaleOf(edited.card, name)).toBeCloseTo(scale, 12);
    // The unit records go back first, below the quantity's edit, and then all of it.
    const added = step(session, written[0], 'undo');
    const alone = await both(session);
    agree(alone, alone.warnings.length ? [name] : []);
    step(session, written[0], 'redo', added);
    expect(await both(session)).toEqual(edited);
    for (const each of [...written].reverse()) step(session, each, 'undo', added);
    expect(await both(session)).toEqual(before);
    for (const each of written) step(session, each, 'redo', added);
    expect(await both(session)).toEqual(edited);
  });

  it.each<[string, (session: Session) => unknown, [string, number, string]?]>([
    ['the assigned length is renamed', s => s.view.setPositionalAttribute(35, 2, 'HAND'), ['Plain', Length, 'SPAN']],
    ['the assigned length is deleted', s => editor(s).removeEntity(35), ['Plain', Length, 'SPAN']],
    ['the project has another assignment', s => s.view.setPositionalAttribute(1, 8, `#${add(s, 'IfcUnitAssignment', [['#2', '#3']])}`)],
    ['the assignment has another area unit', s => assignArea(s, '#3')],
    ['the assignment has no area unit', s => s.view.setPositionalAttribute(8, 0, ['#35'])],
    ['the project has no assignment', s => s.view.setPositionalAttribute(1, 8, null)],
    ['the length in the assigned area unit is renamed', s => s.view.setPositionalAttribute(35, 2, 'HAND')],
    ['the assigned area unit is deleted', s => editor(s).removeEntity(71)],
    ['the project is replaced by one in m²', s => {
      const units = add(s, 'IfcUnitAssignment', [['#2', '#3']]);
      editor(s).removeEntity(1);
      add(s, 'IfcProject', ['1ProjectGlobalId000001', null, 'Second', null, null, null, null, null, `#${units}`]);
    }],
  ])('names the project\'s former unit, no record of which a quantity can take: %s', async (_, change, [name, type, unit] = ['Sibling', Area, 'SPAN²']) => {
    const session = await open(AREA_IN_SPAN);
    const before = await both(session);
    const written = [edits(session, () => change(session)), edits(session, () => session.view.setQuantity(TYPE, SET, name, 35, type, unit))];
    // 35 without a unit would be read in the project's new one. The card says it of this quantity only, and nothing is saved.
    const refused = async () => {
      const { status, value } = readOnly(session);
      expect(status).toBe('available');
      expect(value!.quantities[0].quantities.find(row => row.name === name)).toEqual({ name, type, value: 35, explicitUnitUnresolved: true });
      expect(value!.quantities[0].quantities.filter(row => row.explicitUnitUnresolved).map(row => row.name).sort()).toEqual(['Odd', name].sort());
      await expect(both(session)).rejects.toThrow(`names the unit "${unit}", which the project no longer uses`);
    };
    await refused();
    const added = step(session, written[0], 'undo');
    const alone = await both(session);
    agree(alone);
    if (type === Area) expect(alone.card.find(row => row.name === name)).toEqual({ set: SET, name, type, value: 35 });
    step(session, written[0], 'redo', added);
    await refused();
    for (const each of [...written].reverse()) step(session, each, 'undo', added);
    expect(await both(session)).toEqual(before);
    for (const each of written) step(session, each, 'redo', added);
    await refused();
  });

  it('says without a unit what the project assigns now, also when that is the unit the edit names', async () => {
    const session = await open({ extra: AREA_IN_SPAN.extra });
    assignArea(session, '#71');
    session.view.setQuantity(TYPE, SET, 'Sibling', 35, Area, 'SPAN²');
    const result = await both(session);
    agree(result);
    expect(result.card.find(row => row.name === 'Sibling')).toEqual({ set: SET, name: 'Sibling', type: Area, value: 35 });
    expect(result.units.unitForMeasure('IfcAreaMeasure')?.symbol).toBe('SPAN²');
  });

  it.each(['a retyped unit first', 'an added unit first'])('takes the same one of two units of one size, with %s', async order => {
    const session = await open({ extra: ['#70=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.01),#2);', "#71=IFCCONVERSIONBASEDUNITWITHOFFSET(#33,.LENGTHUNIT.,'FINGER',#70,0.);"] });
    const changes = [() => session.view.setEntityType(71, 'IfcConversionBasedUnit'), () => addLength(session, 'THUMB', 0.01)];
    for (const change of order.startsWith('a retyped') ? changes : changes.reverse()) change();
    session.view.setQuantity(TYPE, SET, 'Plain', 35, Length, 'cm');
    const result = await both(session);
    agree(result);
    expect(result.card.find(row => row.name === 'Plain')?.explicitUnit).toBe('FINGER');
  });

  it('takes the unit an unedited file always gave: an SI unit before a conversion, then the first in the file', async () => {
    const units = ["#90=IFCCONVERSIONBASEDUNIT(#33,.LENGTHUNIT.,'THUMB',#70);", "#71=IFCCONVERSIONBASEDUNIT(#33,.LENGTHUNIT.,'FINGER',#70);"];
    for (const [extra, label] of [[units, 'THUMB'], [[...units, '#95=IFCSIUNIT(*,.LENGTHUNIT.,.CENTI.,.METRE.);'], 'cm']] as const) {
      const session = await open({ extra: ['#70=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.01),#2);', ...extra] });
      session.view.setQuantity(TYPE, SET, 'Plain', 35, Length, 'cm');
      const result = await both(session);
      agree(result);
      expect(result.card.find(row => row.name === 'Plain')?.explicitUnit).toBe(label);
    }
  });
});

describe('edits of a whole set (#14775)', () => {
  const plain = [{ name: 'Plain', value: 35, quantityType: Length, unit: 'mm' }];
  const made = (session: Session, rows = plain) => session.view.createQuantitySet(TYPE, SET, rows);
  it.each<[string, (session: Session) => unknown]>([
    ['written over the one of the file', s => made(s)],
    ['written over the one of the file, in a unit only it defines', s => made(s, [{ ...plain[0], unit: 'SPAN' }])],
    ['written over it with a quantity it did not have', s => made(s, [{ name: 'New', value: 4, quantityType: Area, unit: 'cm²' }])],
    ['written over the one of the file with nothing in it', s => made(s, [])],
    ['deleted', s => s.view.deleteQuantitySet(TYPE, SET)],
    ['taken off by its GlobalId', s => s.view.deleteQuantitySet(TYPE, SET, { globalId: '0QuantitySetGlobalId23' })],
    ['taken off by its GlobalId after an edit', s => { s.view.setQuantity(TYPE, SET, 'Plain', 35, Length, 'mm'); s.view.deleteQuantitySet(TYPE, SET, { globalId: '0QuantitySetGlobalId23' }); }],
    ['deleted and made again', s => { s.view.deleteQuantitySet(TYPE, SET); made(s); }],
    ['deleted and made again with nothing in it', s => { s.view.deleteQuantitySet(TYPE, SET); made(s, []); }],
    ['written over, then one of its quantities edited', s => { made(s); s.view.setQuantity(TYPE, SET, 'Plain', 36, Length, 'SPAN'); }],
    ['written over, then one of its quantities deleted', s => { made(s); s.view.deleteQuantity(TYPE, SET, 'Plain'); }],
    ['written over, then deleted', s => { made(s); s.view.deleteQuantitySet(TYPE, SET); }],
    ['renamed', s => s.view.setPositionalAttribute(23, 2, 'Qto_Renamed')],
    ['renamed after an edit', s => {
      s.view.setQuantity(TYPE, SET, 'Plain', 35, Length, 'mm');
      let err: unknown;
      try { s.view.setPositionalAttribute(23, 2, 'Qto_Renamed'); } catch (e) { err = e; }
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).name).toBe('SetRenameConflictError');
      expect((err as Error).message).toContain(`#${TYPE}`);
    }],
    ['renamed before an edit', s => { s.view.setPositionalAttribute(23, 2, 'Qto_Renamed'); s.view.setQuantity(TYPE, 'Qto_Renamed', 'Plain', 35, Length, 'mm'); }],
    ['new', s => s.view.createQuantitySet(TYPE, 'Qto_New', [...plain, { name: 'Pieces', value: 3, quantityType: Count, unit: undefined as unknown as string }])],
    ['new with nothing in it', s => s.view.createQuantitySet(TYPE, 'Qto_New', [])],
  ])('%s', async (label, change) => {
    const session = await openKnown(), before = await both(session);
    const written = edits(session, () => change(session)), edited = await both(session);
    expect(edited.read.reason).toBeNull();
    agree(edited);
    if (label === 'renamed after an edit' || label === 'renamed before an edit') {
      const expectedSet = label === 'renamed before an edit' ? 'Qto_Renamed' : SET;
      expect(edited.card.find(row => row.name === 'Plain')).toMatchObject({ set: expectedSet, value: 35, explicitUnit: 'mm' });
      expect(edited.file.find(row => row.name === 'Plain')).toMatchObject({ set: expectedSet, value: 35, explicitUnit: 'mm' });
    }
    const added = step(session, written, 'undo');
    expect(await both(session)).toEqual(before);
    step(session, written, 'redo', added);
    expect(await both(session)).toEqual(edited);
  });

  it('renamed after an edit on non-refusable path keeps card and file in sync across undo and redo', async () => {
    const runUnrefused = (mutations as Record<string, unknown>).runWithoutRenameRefusal as
      | (<T>(view: object, fn: () => T) => T)
      | undefined;
    expect(typeof runUnrefused).toBe('function');
    const session = await openKnown(), before = await both(session);
    const written = edits(session, () => {
      session.view.setQuantity(TYPE, SET, 'Plain', 35, Length, 'mm');
      runUnrefused!(session.view, () => session.view.setPositionalAttribute(23, 2, 'Qto_Renamed'));
    });
    const edited = await both(session);
    expect(edited.read.reason).toBeNull();
    agree(edited);
    const added = step(session, written, 'undo');
    expect(await both(session)).toEqual(before);
    step(session, written, 'redo', added);
    expect(await both(session)).toEqual(edited);
  });
});

it('takes a set off by its GlobalId that a relationship gives the type', async () => {
  const session = await open({ extra: ["#80=IFCELEMENTQUANTITY('0QuantitySetGlobalId80',$,'Qto_Related',$,$,(#81));", "#81=IFCQUANTITYLENGTH('Far',$,#30,8.,$);",
    `#82=IFCRELDEFINESBYPROPERTIES('0RelQsetGlobalId000082',$,$,$,(#${TYPE}),#80);`] });
  session.view.setQuantityExtractor(id => extractTypeEntityOwnQuantities(session.store, id));
  const before = await both(session);
  expect(before.card.some(row => row.name === 'Far')).toBe(true);
  session.view.deleteQuantitySet(TYPE, 'Qto_Related', { globalId: '0QuantitySetGlobalId80' });
  const after = await both(session);
  agree(after);
  expect(after.card).toEqual(before.card.filter(row => row.name !== 'Far'));
});

describe('a deleted or unreadable unit that no quantity needs any more (#14775)', () => {
  it.each(['deleted', 'without a size'].flatMap(state => ([
    ['another unit', s => s.view.setQuantity(TYPE, SET, 'Stated', 35, Length, 'cm')],
    ['no unit', s => s.view.setQuantity(TYPE, SET, 'Stated', 35, Length, null)],
    ['another kind', s => s.view.setQuantity(TYPE, SET, 'Stated', 35, Area)],
    ['another kind and unit', s => s.view.setQuantity(TYPE, SET, 'Stated', 35, Area, 'cm²')],
    ['been deleted', s => s.view.deleteQuantity(TYPE, SET, 'Stated')],
    ['been deleted with its set', s => s.view.deleteQuantitySet(TYPE, SET)],
  ] as [string, (session: Session) => unknown][]).map(row => [state, ...row] as const)))('that is %s: the quantity has %s', async (state, _, change) => {
    const session = await openKnown();
    if (state === 'deleted') editor(session).removeEntity(30); else session.view.setEntityType(30, 'IfcContextDependentUnit');
    expect(readOnly(session).status).toBe('unavailable');
    const written = edits(session, () => change(session));
    const { read, card, file } = await both(session);
    expect(read).toMatchObject({ status: 'available', reason: null });
    expect(card).toEqual(file);
    step(session, written, 'undo');
    expect(readOnly(session).status).toBe('unavailable');
  });

  it('still refuses when only another quantity, or only the value, is edited (#7353)', async () => {
    const session = await open();
    session.view.setEntityType(30, 'IfcContextDependentUnit');
    session.view.setQuantity(TYPE, SET, 'Plain', 35, Length, 'cm');
    expect(readOnly(session)).toEqual(REFUSED);
    session.view.setQuantity(TYPE, SET, 'Stated', 35, Length);
    expect(readOnly(session)).toEqual(REFUSED);
  });
});

describe.each([['with its own unit', 'Stated'], ['without one', 'Plain']])('a set that cannot be told apart by its GlobalId, once the edit of a quantity %s is undone (#15006)', (_unit, name) => {
  it.each<[string, Parameters<typeof open>[0], (session: Session) => unknown, RegExp]>([
    ['it has none', undefined, s => s.view.setPositionalAttribute(23, 0, null), /identity is missing/],
    ['another set has the same', { extra: [`#90=IFCELEMENTQUANTITY('0QuantitySetGlobalId23',$,'${SET}',$,$,(#91));`, "#91=IFCQUANTITYLENGTH('Far',$,#30,8.,$);"] },
      s => s.view.setPositionalAttribute(TYPE, 5, ['#23', '#90']), /ambiguous/],
  ])('%s: refused while edited, read and saved again after the undo', async (_, options, prepare, refusal) => {
    const session = await open(options), { store, view } = session;
    view.setQuantityExtractor(id => extractTypeEntityOwnQuantities(store, id, view));
    prepare(session);
    const before = await both(session);
    agree(before);
    const written = edits(session, () => view.setQuantity(TYPE, SET, name, 35, Length));
    expect(readOnly(session).reason).toMatch(refusal);
    await expect(both(session)).rejects.toThrow(/ambiguous/);
    step(session, written, 'undo');
    expect(view.getQuantityMutation(TYPE, SET, name)).toBeDefined();
    expect(await both(session)).toEqual(before);
    step(session, written, 'redo');
    expect(readOnly(session).reason).toMatch(refusal);
  });

  it('still refuses a unit that cannot be read in the set', async () => {
    const session = await openKnown();
    session.view.setEntityType(30, 'IfcContextDependentUnit');
    step(session, edits(session, () => session.view.setQuantity(TYPE, SET, 'Plain', 35, Length)), 'undo');
    expect(readOnly(session)).toEqual(REFUSED);
  });
});
