/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14990: what an edit of one record or value must not do to the others in an IFCX file. */

import { describe, expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { composeIfcx, type IfcxFile } from '@ifc-lite/ifcx';
import type { IfcDataStore } from '@ifc-lite/parser';
import { MM, SET, exported, model, readIfcx, single, viewOf } from './__fixtures__/ifcx-property-model.js';

const BIG = '1234567890123456789';
const TYPED = `bsi::ifc::v5a::${SET}::Height`, FLAT = 'bsi::ifc::prop::Height';

describe('an edited unit or property record', () => {
  it.each([['the length prefix', 90, 2, '.CENTI.'], ['another property', 102, 0, 'Renamed']] as const)('%s leaves every digit of an integer', async (_what, id, index, value) => {
    const store = await model([['Big', single(`IFCINTEGER(${BIG})`)], ['Count', single(`IFCCOUNTMEASURE(${BIG})`)], ['Reach', single('IFCLENGTHMEASURE(3000.)')]]);
    const before = exported(store), view = viewOf(store);
    expect(before.typed('Big')).toEqual({ type: 'IfcInteger', value: BIG });
    view.setPositionalAttribute(id, index, value);
    const after = exported(store, {}, view);
    expect([after.typed('Big'), after.typed('Count')]).toEqual([before.typed('Big'), before.typed('Count')]);
    expect(after.stats.roundedIntegers).toEqual(before.stats.roundedIntegers);
  });

  const PRICE: Parameters<typeof model>[0] = [['Price', single('IFCMONETARYMEASURE(12.5)')], ['Reach', single('IFCLENGTHMEASURE(3000.)')]];
  const ODD = "#92=IFCCONTEXTDEPENDENTUNIT(#5,.PLANEANGLEUNIT.,'odd');", CHF = "#91=IFCMONETARYUNIT(.CHF.);", ZERO = '#5=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);';

  it('keeps the currency beside a unit of another kind that cannot be read', async () => {
    const store = await model(PRICE, [MM, CHF, ODD].join('\n'), ZERO), view = viewOf(store);
    expect(exported(store).typed('Price')).toEqual({ type: 'IfcMonetaryMeasure', value: 12.5, unit: 'CHF' });
    view.setPositionalAttribute(90, 2, '.CENTI.');
    const { typed, leftOut } = exported(store, {}, view);
    expect([typed('Price'), typed('Reach'), leftOut]).toEqual([{ type: 'IfcMonetaryMeasure', value: 12.5, unit: 'CHF' }, { type: 'IfcLengthMeasure', value: 30, unit: 'm' }, []]);
  });

  it('gives the edited currency, and none where the file declares none', async () => {
    const store = await model(PRICE, [MM, CHF, ODD].join('\n'), ZERO), view = viewOf(store);
    view.setPositionalAttribute(91, 0, '.EUR.');
    expect(exported(store, {}, view).typed('Price')).toEqual({ type: 'IfcMonetaryMeasure', value: 12.5, unit: '€' });

    const without = await model(PRICE), edited = viewOf(without);
    edited.setPositionalAttribute(90, 2, '.CENTI.');
    expect(exported(without, {}, edited).typed('Price')).toEqual(exported(without).typed('Price'));
  });

  it('leaves a price out when the edited currency has no name', async () => {
    const store = await model(PRICE, [MM, CHF].join('\n')), view = viewOf(store);
    view.setPositionalAttribute(91, 0, null);
    const { typed, leftOut } = exported(store, {}, view);
    expect([typed('Price'), leftOut]).toEqual([undefined, [['Price', 'unknown-unit']]]);
  });
});

describe('a changes-only file with official names, over a source that has all of them', () => {
  const heights = (base: string, changes: string): Record<string, unknown> => {
    const [over, under] = [changes, base].map((text) => JSON.parse(text) as IfcxFile);
    const nodes = [...composeIfcx({ ...under, data: [...under.data, ...over.data] }).values()];
    return Object.fromEntries(nodes.flatMap(({ attributes }) => [...attributes]).filter(([key]) => key.endsWith('::Height') || key.endsWith('::Depth')));
  };
  const open = async (from: string, officialBase: boolean): Promise<{ base: string; store: IfcDataStore; id: number; length: (metres: number) => number }> => {
    const step = await model([['Height', single('IFCLENGTHMEASURE(3000.)')], ['Depth', single('IFCLENGTHMEASURE(1000.)')]]);
    const base = exported(step, { onlyKnownProperties: officialBase }).content;
    if (from === 'STEP') return { base, store: step, id: 20, length: (metres) => metres * 1000 };
    const store = await readIfcx(base);
    return { base, store, id: Array.from(store.entities.expressId).find((entity) => store.entities.getName(entity) === 'wall')!, length: (metres) => metres };
  };

  // An IFCX file with official names only has the height as a quantity, which an edit of a property does not change.
  it.each([['STEP', false], ['STEP', true], ['IFCX', false]] as const)('%s, base with official names only: %s: no old value stays beside or instead of an edited one', async (from, officialBase) => {
    const { base, store, id, length } = await open(from, officialBase);
    const edit = (value: number, unit?: string) => {
      const view = viewOf(store);
      if (from === 'IFCX') view.setOnDemandExtractor((entity) => store.properties!.getForEntity(entity));
      view.setProperty(id, SET, 'Height', value, PropertyValueType.Real, unit, false, 'IFCLENGTHMEASURE');
      const changes = exported(store, { changesOnly: true, onlyKnownProperties: true }, view);
      return { leftOut: changes.leftOut, over: heights(base, changes.content) };
    };
    const untouched = heights(base, base);
    expect(untouched[FLAT]).toBe(3);
    const { [FLAT]: _flat, [TYPED]: _typed, ...others } = untouched;

    // Written: the new value under the official name, and nothing that says 3 m.
    expect(edit(length(5), from === 'IFCX' ? 'm' : undefined)).toEqual({ leftOut: [], over: { ...others, [FLAT]: 5 } });
    // Not writable under the official name: named, and not the old value either.
    expect(edit(12, 'ft')).toEqual({ leftOut: [['Height', 'other-meaning']], over: others });
    // Only the unit differs.
    expect(edit(3, 'ft')).toEqual({ leftOut: [['Height', 'other-meaning']], over: others });
  });

  it('with all names: an edited unit clears the official name, and a value that cannot be written leaves no old one', async () => {
    const { base, store, id } = await open('IFCX', false);
    const edit = (value: number, unit: string) => {
      const view = viewOf(store);
      view.setOnDemandExtractor((entity) => store.properties!.getForEntity(entity));
      view.setProperty(id, SET, 'Height', value, PropertyValueType.Real, unit, false, 'IFCLENGTHMEASURE');
      const changes = exported(store, { changesOnly: true }, view);
      return { leftOut: changes.leftOut, flat: heights(base, changes.content)[FLAT], typed: heights(base, changes.content)[TYPED] };
    };
    expect(edit(3, 'ft')).toEqual({ leftOut: [], flat: undefined, typed: { type: 'IfcLengthMeasure', value: 3, unit: 'ft' } });
    expect(edit(NaN, 'm')).toEqual({ leftOut: [['Height', 'not-writable']], flat: undefined, typed: undefined });
  });
});
