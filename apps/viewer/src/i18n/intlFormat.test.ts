/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { formatLocaleDate, formatLocaleList, formatLocaleNumber, formatLocaleValueList, parseLocaleNumber } from './intlFormat.js';

test('formats schedule numbers and lists with the active locale', () => {
  assert.equal(formatLocaleNumber('de', 3.5, { minimumFractionDigits: 1, maximumFractionDigits: 1 }), '3,5');
  assert.equal(formatLocaleList('de', ['A', 'B', 'C']), 'A, B und C');
  assert.equal(
    formatLocaleDate('de', new Date(2026, 8, 19, 12), { year: 'numeric', month: 'short', day: 'numeric' }),
    '19. Sept. 2026',
  );
});

test('falls back to English for an invalid locale identifier', () => {
  assert.throws(() => Intl.getCanonicalLocales('replaceable'), RangeError);
  assert.equal(formatLocaleNumber('replaceable', 3.5, { minimumFractionDigits: 1 }), '3.5');
  assert.equal(formatLocaleList('replaceable', ['A', 'B']), 'A and B');
  assert.equal(
    formatLocaleDate('replaceable', new Date(Date.UTC(2026, 8, 19)), { year: 'numeric', timeZone: 'UTC' }),
    '2026',
  );
});

test('parses localized decimal separators, grouping and digits as one complete number', () => {
  assert.equal(parseLocaleNumber('de-DE', '1.234,5'), 1234.5);
  assert.equal(parseLocaleNumber('ar-EG', '١٬٢٣٤٫٥'), 1234.5);
  assert.equal(parseLocaleNumber('de-DE', '1234,5 trailing'), null);
});

test('only the integer part may contain complete groups in the active locale', () => {
  for (const input of [',123', '123,', '1,,234', '1,2,3', '1234,567', '1.2,345', '1e1,000', '1,234.5,678']) {
    assert.equal(parseLocaleNumber('en', input), null, input);
  }
  for (const input of ['1.5', '1..5', '1.234,5.678', '1.234e1.2']) {
    assert.equal(parseLocaleNumber('de', input), null, input);
  }
  assert.equal(parseLocaleNumber('fr', '12\u202f34,5'), null);
  assert.equal(parseLocaleNumber('ar-EG', '١٬٢٣٫٥'), null);
  assert.equal(parseLocaleNumber('en-IN', '123,456.5'), null);
  assert.equal(parseLocaleNumber('en-IN', '+12,34,567.5e-1'), 123456.75);
  assert.equal(parseLocaleNumber('de', '-1.234.567,5E+1'), -12345675);
  assert.equal(parseLocaleNumber('de', '1234567,5'), 1234567.5);
  assert.equal(parseLocaleNumber('ar-EG', '\u061c-١٬٢٣٤٫٥e٢'), -123450);
});

test('lists a vector\'s components without a conjunction, never ambiguous with a decimal comma (#9668)', () => {
  assert.equal(formatLocaleValueList('en', ['1.5', '0', '-1']), '1.5, 0, -1');
  for (const locale of ['de', 'fr', 'it']) {
    const items = [formatLocaleNumber(locale, 1.5), '0', '-1'];
    assert.equal(formatLocaleValueList(locale, items), `${items[0]}; 0; -1`, locale);
  }
});

test('constructs one number formatter per locale and options, not one per number', (t) => {
  const Original = Intl.NumberFormat;
  let constructed = 0;
  Intl.NumberFormat = new Proxy(Original, {
    construct(target, args) { constructed += 1; return Reflect.construct(target, args); },
  });
  t.after(() => { Intl.NumberFormat = Original; });
  // Fresh literals each time, as callers write them; 7 digits is used nowhere else.
  for (let i = 0; i < 500; i += 1) formatLocaleNumber('de', i + 0.5, { minimumFractionDigits: 7 });
  assert.equal(constructed, 1);
});

test('a stored formatter is only used for the same locale and all the same options', () => {
  const locales = ['en', 'de', 'fr', 'de-CH', 'ar-EG', 'replaceable'];
  const options: Array<Intl.NumberFormatOptions | undefined> = [
    undefined, {}, { maximumFractionDigits: 0 }, { maximumFractionDigits: 1 }, { minimumFractionDigits: 1 },
    { maximumFractionDigits: undefined }, { maximumSignificantDigits: 3 }, { useGrouping: false }, { useGrouping: true },
    { style: 'percent' }, { style: 'percent', maximumFractionDigits: 2 }, { maximumFractionDigits: 2, style: 'percent' },
    { style: 'unit', unit: 'meter' }, { style: 'unit', unit: 'millimeter' }, { style: 'currency', currency: 'EUR' },
    { style: 'currency', currency: 'CHF' }, { notation: 'compact' },
  ];
  // Two rounds and more combinations than are kept, so hits, misses and evictions all occur.
  for (let round = 0; round < 2; round += 1) {
    for (const locale of locales) {
      for (const option of options) {
        for (const value of [0, -0, 1234567.891, -0.00042, Number.NaN, Number.POSITIVE_INFINITY]) {
          const expected = new Intl.NumberFormat(locale === 'replaceable' ? 'en' : locale, option).format(value);
          assert.equal(formatLocaleNumber(locale, value, option), expected, `${locale} ${JSON.stringify(option)} ${value}`);
        }
      }
    }
  }
});

test('a locale or option that spells out another key does not get its formatter', () => {
  const zero = { maximumFractionDigits: 0 };
  assert.equal(formatLocaleNumber('fr', 1.5, zero), '2');
  for (const locale of ['maximumFractionDigits:number:0|fr', 'fr|maximumFractionDigits:number:1:0']) {
    assert.equal(formatLocaleNumber(locale, 1.5), '1.5', locale);
  }
  formatLocaleNumber('fr', 1.5, { style: 'currency', currency: 'EUR', ...zero });
  assert.throws(() => formatLocaleNumber('fr', 1.5, { style: 'currency', currency: 'EUR|maximumFractionDigits:number:0' }), RangeError);

  assert.equal(formatLocaleNumber('en', 0.5, { style: 'percent', ...zero }), '50%');
  const unknownOption: object = { 'style:string:7:percent|maximumFractionDigits': 0 };
  assert.equal(formatLocaleNumber('en', 0.5, unknownOption), '0.5');
  // An option the key cannot see must not end up in the stored formatter either.
  const hidden = Object.defineProperty({ minimumFractionDigits: 6 }, 'style', { value: 'percent', enumerable: false });
  formatLocaleNumber('en', 0.5, hidden);
  assert.equal(formatLocaleNumber('en', 0.5, { minimumFractionDigits: 6 }), '0.500000');
  let reads = 0;
  formatLocaleNumber('en', 0.5, { minimumFractionDigits: 5, get style() { reads += 1; return reads === 1 ? 'decimal' as const : 'percent' as const; } });
  assert.equal(formatLocaleNumber('en', 0.5, { minimumFractionDigits: 5, style: 'decimal' }), '0.50000');
});

test('invalid number options fail on every call, not only the first', () => {
  for (let i = 0; i < 2; i += 1) {
    assert.throws(() => formatLocaleNumber('en', 1, { maximumFractionDigits: 101 }), RangeError);
    assert.throws(() => formatLocaleNumber('en', 1, { style: 'currency' }), TypeError);
  }
});
