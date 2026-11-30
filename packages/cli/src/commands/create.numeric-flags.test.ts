/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect, vi } from 'vitest';
import { parseElementParams } from './create.js';
import { parseColorArg, parseColorFlag } from './number-flags.js';

// parseElementParams never touches the creator or the viewer URL; stub them so
// the test does not depend on built workspace dists.
vi.mock('@ifc-lite/create', () => ({ IfcCreator: class {} }));
vi.mock('@ifc-lite/viewer-core/url', () => ({ viewerUrl: () => '' }));

// A numeric flag that is not exactly a number must be refused: `parseFloat`
// and `.map(Number)` turn the text into a different, finite value, and that
// value is written into the IFC file.
describe('parseElementParams numeric flags are read exactly (#12129)', () => {
  it.each([
    ['3,5', 'decimal comma'],
    ['12abc', 'trailing junk'],
    ['', 'empty'],
    ['1e999', 'overflow'],
    ['0x10', 'hex'],
  ])('refuses --height %j (%s)', (raw) => {
    expect(() => parseElementParams(['wall', '--height', raw])).toThrow(/--height/);
  });

  it('still reads plain decimals, signs and exponents', () => {
    const p = parseElementParams(['wall', '--height', '-2.5e1', '--thickness', ' .5 ']);
    expect(p.Height).toBe(-25);
    expect(p.Thickness).toBe(0.5);
  });

  it('refuses an empty coordinate component instead of reading it as 0', () => {
    expect(() => parseElementParams(['column', '--position', '10,20,'])).toThrow(/--position/);
    expect(() => parseElementParams(['wall', '--start', '1,,3'])).toThrow(/--start/);
  });

  it('refuses a wall id that is not an integer', () => {
    expect(() => parseElementParams(['wall-door', '--wall-id', '42abc'])).toThrow(/--wall-id/);
    expect(() => parseElementParams(['wall-door', '--wall-id', '4.2'])).toThrow(/--wall-id/);
  });

  it.each(['1,abc,0', ',0.5,0', '1,2,', '1,2,0x3'])('refuses --color %j', (raw) => {
    expect(() => parseColorFlag(raw)).toThrow(/--color/);
  });

  it.each(['1,0.5', '1,0.5,0,1'])('refuses --color %j: it needs exactly three numbers', (raw) => {
    expect(() => parseColorFlag(raw)).toThrow(/--color needs three numbers/);
  });

  it('reads a whole r,g,b colour', () => {
    expect(parseColorFlag('1, 0.5,0')).toEqual([1, 0.5, 0]);
  });

  it('refuses a numeric flag that is the last argument and has no value', () => {
    expect(() => parseElementParams(['wall', '--height'])).toThrow(/--height needs a value/);
    expect(() => parseElementParams(['wall', '--start'])).toThrow(/--start needs a value/);
  });

  it('accepts a signed operand', () => {
    expect(parseElementParams(['wall', '--rise', '-2']).Rise).toBe(-2);
  });

  it('refuses an explicitly empty --color and keeps an absent one optional', () => {
    expect(() => parseColorArg(['wall', '--color', ''])).toThrow(/--color/);
    expect(() => parseColorArg(['wall', '--color'])).toThrow(/--color needs a value/);
    expect(parseColorArg(['wall'])).toBeUndefined();
    expect(parseColorArg(['wall', '--color', '0,1,0'])).toEqual([0, 1, 0]);
  });
});
