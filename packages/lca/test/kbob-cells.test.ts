/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { beforeAll, describe, expect, it } from 'vitest';

interface Cells {
  nameText(v: unknown): string;
  secondBasis(v: unknown): string | undefined;
  massPer(raw: unknown, unit: string, second?: string): unknown;
  unitOf(v: unknown): string | undefined;
}

// A plain script, so loaded by URL: it has no type declarations.
let cells: Cells;
beforeAll(async () => {
  cells = (await import(new URL('../scripts/kbob-cells.mjs', import.meta.url).href)) as Cells;
});

describe('KBOB converter cells (Neon r2 on #13368)', () => {
  it('reads a second basis only as kg/m3 plus one known basis', () => {
    expect(cells.secondBasis('kg/m3')).toBeUndefined();
    expect(cells.secondBasis('kg/m3; kg/m2')).toBe('kg/m2');
    expect(cells.secondBasis('kg/m3 ; kg/lm')).toBe('kg/m');
    for (const heading of ['kg/m3; constructor', 'kg/m3; kg/m2; kg/lm', 'kg/m2; kg/m3', 'kg/m3;'])
      expect(() => cells.secondBasis(heading), heading).toThrow(/group basis/);
  });

  it('takes a mixed group kg mass up to 20 as the second basis, from 200 as a density, and fails between', () => {
    expect(cells.massPer(4, 'kg', 'kg/m2')).toEqual({ unit: 'kg/m2', value: 4 });
    expect(cells.massPer(20, 'kg', 'kg/m2')).toEqual({ unit: 'kg/m2', value: 20 });
    expect(cells.massPer(200, 'kg', 'kg/m2')).toEqual({ unit: 'kg/m3', value: 200 });
    for (const v of [20.5, 199]) expect(() => cells.massPer(v, 'kg', 'kg/m2'), String(v)).toThrow(/could be kg\/m3 or kg\/m2/);
    expect(() => cells.massPer('10 - 300', 'kg', 'kg/m')).toThrow(/spans two bases/);
    expect(cells.massPer("1'400 - 1'500", 'kg', 'kg/m2')).toEqual({ unit: 'kg/m3', min: 1400, max: 1500 });
    // Outside a mixed group, or on a non-kg row, the value keeps the unit's basis.
    expect(cells.massPer(4, 'kg')).toEqual({ unit: 'kg/m3', value: 4 });
    expect(cells.massPer(50, 'm2', 'kg/m2')).toEqual({ unit: 'kg/m2', value: 50 });
  });

  it('drops trailing superscript footnote marks from a name, not a unit superscript', () => {
    const sup = (text: string) => ({ text, font: { vertAlign: 'superscript' } });
    expect(cells.nameText({ richText: [{ text: 'Fensterrahmen Aluminium' }, sup('1')] })).toBe('Fensterrahmen Aluminium');
    expect(cells.nameText({ richText: [{ text: 'Kies gebrochen' }, sup('7,5'), { text: ' ' }] })).toBe('Kies gebrochen');
    expect(cells.nameText({ richText: [{ text: 'Ug-Wert 0.5 W/m' }, sup('2'), { text: 'K' }] })).toBe('Ug-Wert 0.5 W/m2K');
    expect(cells.nameText('Backstein')).toBe('Backstein');
    // An exponent right after a unit at the end stays (/code-review on 7c3b68e03a).
    expect(cells.nameText({ richText: [{ text: 'Fassadenplatte 20 kg/m' }, sup('2')] })).toBe('Fassadenplatte 20 kg/m2');
  });

  it('reads only the units KBOB uses, not inherited keys (Neon r3 on #13368)', () => {
    expect(cells.unitOf('Stk.')).toBe('pcs');
    expect(cells.unitOf('m2')).toBe('m2');
    for (const unit of ['constructor', 'toString', '__proto__', 'Liter']) expect(cells.unitOf(unit), unit).toBeUndefined();
  });

  it('fails on a formula cell that evaluates to an error', () => {
    expect(() => cells.nameText({ result: { error: '#N/A' } })).toThrow(/#N\/A/);
  });
});
