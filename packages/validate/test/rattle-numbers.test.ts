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

/** Scans a record that ends at the bar, and fails when the scan reads a byte behind it. */
function clipped(value: string) {
  const text = `#1=A(${value.replace('|', '')}`, end = 5 + value.indexOf('|');
  const source = new Proxy(Buffer.from(text, 'latin1'), {
    get(bytes, key) {
      if (typeof key === 'string' && Number(key) >= end) throw new RangeError(`read byte ${key} of a record that ends at ${end}`);
      return Reflect.get(bytes, key);
    },
  });
  const { total, first } = oddNumbers(source, [{ id: 1, keyword: { start: 3, end: 4 }, record: { start: 0, end } }]);
  return { total, first: first && [text.slice(first.start, first.end), first.fault] };
}

describe('numbers that ISO 10303-21 does not allow', () => {
  it.each([
    ['5E-05', 'no-point'], ['5e-05', 'no-point'], ['1E2', 'no-point'], ['-12e+3', 'no-point'],
    ['.5', 'no-digit-before-point'], ['-.5E1', 'no-digit-before-point'], ['+.5', 'no-digit-before-point'], ['.5e1', 'no-digit-before-point'],
    ['1.e2', 'lower-case-e'], ['1.25e-2', 'lower-case-e'],
    ['1.E', 'no-exponent-digit'], ['1.E+', 'no-exponent-digit'], ['-1.5E-', 'no-exponent-digit'], ['1.e', 'lower-case-e'], ['1E', 'no-point'],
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

  // Each text tempts a scanner to end it too early or too late. Then `5e-05` inside counts, or the one behind it does not.
  const TEXTS = [
    String.raw`'\S\'5e-05'`, String.raw`'\S\' 5e-05 \S\' .5'`, String.raw`'5e-05\S\''`, String.raw`'\S\'''5e-05'`, String.raw`'it''s \S\'5e-05'`,
    String.raw`'\S\A5e-05'`, String.raw`'\S\A'`, String.raw`'\S\X'`, String.raw`'\S\\'`, String.raw`'\S\S\S\'5e-05'`, String.raw`'\PB\\S\'5e-05'`,
    String.raw`'5e-05\\'`, String.raw`'\\5e-05'`, String.raw`'\\\\'`, String.raw`'\\S\\'`, String.raw`'\\\S\'5e-05'`, String.raw`'\\S\S\'5e-05'`,
    String.raw`'\X\A75e-05'`, String.raw`'\X\27'`, String.raw`'\X2\00A7\X0\5e-05'`, String.raw`'\X2\00A7\X0\'`, String.raw`'\X4\0001F600\X0\'`,
    "'it''s 5e-05'", "'5e-05'''", "'''5e-05'", "''''", "''",
  ];

  it.each(TEXTS)('reads the text %s to its end', text => {
    expect(scan(`${text},$,$`, `(${text},${text}),1.`)).toEqual({ total: 0, first: undefined });
    for (const around of [`${text},$,@`, `${text},@,${text}`, `(${text}),IFCREAL(@)`, `@,${text}`])
      expect(scan(around.replace('@', '5e-05')), around).toEqual({ total: 1, first: [1, '5e-05', 'no-point'] });
  });

  it('counts all of them and names the first', () => {
    expect(scan('1.', "'5e1',(.5,2e3)", '1.e2')).toEqual({ total: 3, first: [2, '.5', 'no-digit-before-point'] });
  });

  // Each source goes on past the end of its record, in the way that would change the answer.
  it.each([
    ['1.E|+5', '1.E', 'no-exponent-digit'], ['1.E+|5', '1.E+', 'no-exponent-digit'], ['5e|-05', '5e', 'no-point'], ['-|.5', '-', 'no-digit-before-point'],
  ])('ends a number with its record: %s', (value, shown, fault) => {
    expect(clipped(value)).toEqual({ total: 1, first: [shown, fault] });
  });

  it.each(['1|.e2', '1.|e2', '5|e-05', '/|*', '/*|*/', '/* *|/', "'|'", String.raw`'\S\|'5e-05'`, String.raw`'\S\'|5e-05'`, '#|1', '.T|.'])('reads nothing past the end of a record: %s', value =>
    expect(clipped(value)).toEqual({ total: 0, first: undefined }));

  it('looks only at the records it was given', () => {
    expect(oddNumbers(Buffer.from('5e-05;#1=A(1.);'), [{ id: 1, keyword: { start: 9, end: 10 }, record: { start: 6, end: 14 } }])).toEqual({ total: 0 });
  });
});
