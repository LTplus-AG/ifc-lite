/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ifc-lite diff --by-content` is a differ against a known-edit oracle: apply
 * one known edit to a fixture and the diff must report exactly that edit, no
 * more and no less.
 *
 * An `IfcPropertySingleValue` measure (`IfcLengthMeasure`, `IfcAreaMeasure`,
 * …) is stored in the project's raw author unit, exactly like an
 * `IfcElementQuantity` (`Qto_`) quantity. Before `diff-engine.ts` scaled it,
 * a wall re-exported from a metre-authored file into a millimetre-authored
 * one — same physical width, zero design edits — hashed to two different
 * `dataHash` values and was reported `modified · data`, on every quantified
 * *and* every measure-propertied element in the model.
 *
 * | Case | Expected | Before this fix | After |
 * |---|---|---|---|
 * | `Width` re-authored in a different project length unit (2.5 m ↔ 2500 mm), same physical width | `unchanged` | `modified · data` (RED) | `unchanged` (GREEN) |
 * | Control: genuine edit within one unit (2500 mm → 3000 mm) | `modified · data` | `modified · data` | `modified · data` (unaffected) |
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { initDiff, diffModels } from '@ifc-lite/diff';
import { buildFileFingerprints } from './diff-engine.js';
import { loadIfcBytes } from '../loader.js';
import { guid } from './diff-test-helpers.js';
import {
  UNIT_SCALE_COMBINED_METRE_MODEL,
  UNIT_SCALE_COMBINED_MILLIMETRE_MODEL,
  UNIT_SCALE_COMBINED_PROPERTY_EDITED_MODEL,
  UNIT_SCALE_COMBINED_QUANTITY_EDITED_MODEL,
  UNIT_SCALE_COMBINED_UNKNOWN_MODEL,
  UNIT_SCALE_METRE_MODEL,
  UNIT_SCALE_MILLIMETRE_EDITED_MODEL,
  UNIT_SCALE_MILLIMETRE_MODEL,
} from './diff-unit-scale-fixtures.js';

// #8042: these tests call synchronous hashing/merge APIs directly.
beforeAll(async () => { await initDiff(); });

async function fingerprintsOf(source: string) {
  const store = await loadIfcBytes(new TextEncoder().encode(source), 'model');
  return buildFileFingerprints(store);
}

describe('diff --by-content: measure-property unit scale', () => {
  it('keeps length and area distinct when their scaled magnitudes agree', async () => {
    const size = (amount: string, unit: string) => fingerprintsOf(UNIT_SCALE_METRE_MODEL
      .replace('#40=', '#32= IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n#33= IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);\n#40=')
      .replace("'Width',$,IFCLENGTHMEASURE(2.5),$", `'Size',$,${amount},${unit}`));
    const base = await size('IFCREAL(2000.)', '#32');
    const compare = async (amount: string, unit: string) =>
      diffModels(base, await size(amount, unit), { scope: 'data' }).byKey.get(guid('WALL'));
    expect((await compare('IFCREAL(2.)', '#33'))?.changedComponents).toContain('pset:Pset_X');
    expect((await compare('IFCAREAMEASURE(2.)', '$'))?.state).toBe('modified');
    expect((await compare('IFCREAL(2.)', '$'))?.state).toBe('modified');
    expect((await compare('IFCREAL(2.)', '#31'))?.state).toBe('unchanged');
    expect((await compare('IFCLENGTHMEASURE(2.)', '$'))?.state).toBe('unchanged');
  });

  it('compares temperatures in kelvin, so 20 °C is 293.15 K and not 20 K', async () => {
    const units = '#31= IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.KELVIN.);\n#32= IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.DEGREE_CELSIUS.);';
    const temperature = (value: string, projectUnit: string, ownUnit = '$') => fingerprintsOf(UNIT_SCALE_METRE_MODEL
      .replace('#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', units)
      .replace('IFCUNITASSIGNMENT((#31))', `IFCUNITASSIGNMENT((${projectUnit}))`)
      .replace("'Width',$,IFCLENGTHMEASURE(2.5),$", `'Temperature',$,IFCTHERMODYNAMICTEMPERATUREMEASURE(${value}),${ownUnit}`));
    const celsius = await temperature('20.', '#32');
    const state = async (head: ReturnType<typeof temperature>) => diffModels(celsius, await head, { scope: 'data' }).byKey.get(guid('WALL'))?.state;
    expect(await state(temperature('293.15', '#31'))).toBe('unchanged');
    expect(await state(temperature('20.', '#31'))).toBe('modified');
    expect(await state(temperature('20.', '#31', '#32'))).toBe('unchanged');
  });

  it('compares the explicit Unit even when the project assignment stays in metres', async () => {
    const explicitWidth = (value: string, unit: string) => UNIT_SCALE_METRE_MODEL
      .replace('#40=', '#32= IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n#40=')
      .replace('IFCLENGTHMEASURE(2.5),$', `IFCLENGTHMEASURE(${value}),${unit}`);
    const base = await fingerprintsOf(explicitWidth('2.', '#31'));
    const compare = async (value: string) => {
      const head = await fingerprintsOf(explicitWidth(value, '#32'));
      return diffModels(base, head, { scope: 'data' }).byKey.get(guid('WALL'));
    };
    expect((await compare('2.'))?.changedComponents).toContain('pset:Pset_X');
    expect((await compare('2000.'))?.state).toBe('unchanged');
  });

  it('does not report a re-export as changed when only the project length unit changed', async () => {
    const base = await fingerprintsOf(UNIT_SCALE_METRE_MODEL);
    const head = await fingerprintsOf(UNIT_SCALE_MILLIMETRE_MODEL);
    const diff = diffModels(base, head, { scope: 'data' });
    const wall = diff.byKey.get(guid('WALL'));
    expect(wall?.state).toBe('unchanged');
    expect(wall?.changeKinds).toEqual([]);
  });

  it('control: a genuine width edit riding on the same unit is still reported', async () => {
    const base = await fingerprintsOf(UNIT_SCALE_MILLIMETRE_MODEL);
    const head = await fingerprintsOf(UNIT_SCALE_MILLIMETRE_EDITED_MODEL);
    const diff = diffModels(base, head, { scope: 'data' });
    const wall = diff.byKey.get(guid('WALL'));
    expect(wall?.state).toBe('modified');
    expect(wall?.changeKinds).toEqual(['data']);
    expect(wall?.changedComponents).toContain('pset:Pset_X');
  });

  it('control: a genuine width edit AND a unit change together are still reported', async () => {
    const base = await fingerprintsOf(UNIT_SCALE_METRE_MODEL);
    const head = await fingerprintsOf(UNIT_SCALE_MILLIMETRE_EDITED_MODEL);
    const diff = diffModels(base, head, { scope: 'data' });
    const wall = diff.byKey.get(guid('WALL'));
    expect(wall?.state).toBe('modified');
    expect(wall?.changedComponents).toContain('pset:Pset_X');
  });
});

/**
 * A `Qto_` quantity and a measure-typed `Pset` property are scaled through
 * two independent calls sharing one `units` value (`buildDataInput`) — a
 * rebase that combined this fix with #3549's quantity scaling threaded both
 * through that single variable. These pin each path being applied EXACTLY
 * ONCE and independently of the other: a value scaled twice by an
 * accidentally-chained implementation would read a same-unit re-export as
 * `modified`, and an edit to only one of the two would report changes on
 * both rather than the one component that actually moved.
 */
describe('diff --by-content: quantity and property unit scale do not interfere', () => {
  it('re-export into a different project unit changes neither the quantity nor the property', async () => {
    const base = await fingerprintsOf(UNIT_SCALE_COMBINED_METRE_MODEL);
    const head = await fingerprintsOf(UNIT_SCALE_COMBINED_MILLIMETRE_MODEL);
    const diff = diffModels(base, head, { scope: 'data' });
    const wall = diff.byKey.get(guid('WALL'));
    expect(wall?.state).toBe('unchanged');
    expect(wall?.changeKinds).toEqual([]);
  });

  it('a genuine quantity edit is reported on the quantity set only, not the property', async () => {
    const base = await fingerprintsOf(UNIT_SCALE_COMBINED_MILLIMETRE_MODEL);
    const head = await fingerprintsOf(UNIT_SCALE_COMBINED_QUANTITY_EDITED_MODEL);
    const diff = diffModels(base, head, { scope: 'data' });
    const wall = diff.byKey.get(guid('WALL'));
    expect(wall?.state).toBe('modified');
    expect(wall?.changedComponents).toContain('qset:Qto_WallBaseQuantities');
    expect(wall?.changedComponents).not.toContain('pset:Pset_X');
  });

  it('a genuine property edit is reported on the property set only, not the quantity', async () => {
    const base = await fingerprintsOf(UNIT_SCALE_COMBINED_MILLIMETRE_MODEL);
    const head = await fingerprintsOf(UNIT_SCALE_COMBINED_PROPERTY_EDITED_MODEL);
    const diff = diffModels(base, head, { scope: 'data' });
    const wall = diff.byKey.get(guid('WALL'));
    expect(wall?.state).toBe('modified');
    expect(wall?.changedComponents).toContain('pset:Pset_X');
    expect(wall?.changedComponents).not.toContain('qset:Qto_WallBaseQuantities');
  });
});

describe('diff --by-content: a length unit that cannot be read (#14926)', () => {
  it('reports the same numbers in metres and in an unknown unit as changed, and a file against itself as unchanged', async () => {
    const metre = await fingerprintsOf(UNIT_SCALE_COMBINED_METRE_MODEL);
    const unknown = await fingerprintsOf(UNIT_SCALE_COMBINED_UNKNOWN_MODEL);
    const again = await fingerprintsOf(UNIT_SCALE_COMBINED_UNKNOWN_MODEL);
    const wall = (base: typeof metre, head: typeof metre) => diffModels(base, head, { scope: 'data' }).byKey.get(guid('WALL'))?.state;
    expect(wall(metre, unknown)).toBe('modified');
    expect(wall(unknown, again)).toBe('unchanged');
  });
});
