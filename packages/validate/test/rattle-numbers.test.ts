/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { oddNumbers } from '../src/rattle/numbers.js';

const KEYWORD = 'IFCX1E2';
function scan(...args: string[]) {
  let text = '';
  const rows = args.map((arg, i) => {
    const start = text.length, at = start + `#${i + 1}=`.length;
    text += `#${i + 1}=${KEYWORD}(${arg});\n`;
    return { id: i + 1, keyword: { start: at, end: at + KEYWORD.length }, record: { start, end: text.length - 1 } };
  });
  const result = oddNumbers(Buffer.from(text, 'latin1'), rows);
  return { total: result.total, first: result.first && [result.first.id, text.slice(result.first.start, result.first.end), result.first.fault] };
}

describe('numbers that ISO 10303-21 does not allow', () => {
  it.each([
    ['5E-05', 'no-point'], ['5e-05', 'no-point'], ['1E2', 'no-point'], ['-12e+3', 'no-point'],
    ['.5', 'no-digit-before-point'], ['-.5E1', 'no-digit-before-point'], ['+.5', 'no-digit-before-point'], ['.5e1', 'no-digit-before-point'],
    ['1.e2', 'lower-case-e'], ['1.25e-2', 'lower-case-e'],
  ])('finds %s', (value, fault) => {
    for (const around of ['X', '(X,1.)', "'a',X", 'IFCREAL(X)', '/* c */X/* d */', '$,*,X', '.T.,X', '#5,X'])
      expect(scan(around.replace('X', value)), around).toEqual({ total: 1, first: [1, value, fault] });
  });

  it.each(['0', '-5', '+1.', '0.', '1.25', '-1.5E-10', '1.E2', '1.E+2', '1.E400', '$', '*', '#12'])('accepts %s', value =>
    expect(scan(value, `(${value},${value})`)).toEqual({ total: 0, first: undefined }));

  it('leaves everything that is not a number alone', () => {
    expect(scan(
      "'5e-05'", "'it''s .5'", "''", "'','1e2'", '"01E2"', '/* 5e-05 \' */1.', '/***/1.', '.E5.', '.T.', '.E_1E2.', 'IFCA1E2(1.)', 'IFC2X3_1E2(.F.)', "'/*',1.,'*/'", '#1,#2',
    )).toEqual({ total: 0, first: undefined });
  });

  it('counts all of them and names the first', () => {
    expect(scan('1.', "'5e1',(.5,2e3)", '1.e2')).toEqual({ total: 3, first: [2, '.5', 'no-digit-before-point'] });
  });

  it('looks only at the records it was given', () => {
    expect(oddNumbers(Buffer.from('5e-05;#1=A(1.);'), [{ id: 1, keyword: { start: 9, end: 10 }, record: { start: 6, end: 14 } }])).toEqual({ total: 0 });
  });
});
