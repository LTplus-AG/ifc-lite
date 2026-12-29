/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fromSi, readDecimal, stepDecimal, toSi } from './quantity.js';

test('ifcx-param#95 a decimal with a unit is rounded once, as the evaluator stores it', () => {
  const stored: [string, string, number][] = [
    ['8.2', 'mm', 0.0082], ['600', 'mm', 0.6], ['0.1', 'in', 0.00254], ['1', 'ft', 0.3048], ['90', 'deg', 1.5707963267948966],
    ['3600', 'm3/h', 1], ['1', 'm3/h', 1 / 3600], ['1.25', 'bar', 125000], ['-12.5', 'mm', -0.0125], ['0', 'mm', 0], ['-0', 'mm', 0],
    ['.5', 'm', 0.5], ['5.', 'm', 5], ['1e-3', 'm', 0.001],
    // Halfway between two doubles, and just past it.
    ['9007199254740993', '1', 9007199254740992], ['9007199254740993.0000001', '1', 9007199254740994],
  ];
  for (const [q, u, value] of stored) assert.equal(toSi({ q, u }), value, `${q} ${u}`);
  assert.notEqual(8.2 / 1000, 0.0082);
  for (let i = 0; i < 2000; i++) {
    // A power of ten is exact in JSON's own reading of the shifted decimal, so the two must agree.
    assert.equal(toSi({ q: `${i}.7`, u: 'mm' }), Number(`${i}.7e-3`));
  }
  for (const [q, u] of [['', 'mm'], ['.', 'mm'], ['1,5', 'mm'], ['5', 'furlong'], ['1e400', 'm'], ['5', 'toString']]) {
    assert.equal(toSi({ q, u }), undefined, `${q} ${u}`);
  }
});

test('ifcx-param#95 a stored value reads back as the shortest decimal that stores it', () => {
  for (const [value, u, q] of [
    [0.0082, 'mm', '8.2'], [0.6, 'mm', '600'], [1.5707963267948966, 'deg', '90'], [0, 'mm', '0'], [-0.0125, 'mm', '-12.5'],
    [1 / 3600, 'm3/h', '1'], [1200, 'mm', '1200000'], [0.0000005, 'm', '0.0000005'],
  ] as const) assert.equal(fromSi(value, u), q);
  for (const value of [0.1 + 0.2, Math.PI, 1e-9 / 3]) assert.equal(toSi({ q: fromSi(value, 'mm'), u: 'mm' }), value);
});

test('ifcx-param#95 a typed number may use a comma, and nothing else is guessed', () => {
  assert.deepEqual(['600', ' 12,5 ', '-3', '\u22123', '+4', '1.', '.5'].map(readDecimal), ['600', '12.5', '-3', '-3', '4', '1.', '.5']);
  assert.deepEqual(['', '-', '1e3', '1.200,5', '6oo', '1 200', '\u0661'].map(readDecimal), Array(7).fill(undefined));
});

test('#15853 a degree input must be finite and zero has no sign', () => {
  for (const q of ['1e400', '-1e400']) assert.equal(toSi({ q, u: 'deg' }), undefined);
  assert.equal(toSi({ q: '-0', u: 'deg' }), 0);
});

test('#15853 display units can exceed the double range while the stored SI value stays finite', () => {
  for (const u of ['mm', 'kW', 'in', 'm3/h']) {
    for (const magnitude of [Number.MAX_VALUE, Number.MIN_VALUE, 2 ** -1022]) {
      for (const value of [magnitude, -magnitude]) {
        const q = fromSi(value, u);
        assert.equal(readDecimal(q), q);
        assert.equal(toSi({ q, u }), value, u);
      }
    }
  }
});

test('#15853 stepping preserves small increments and clamps on the decimal grid', () => {
  const step = '0.000000000001';
  const next = stepDecimal('1', step, 1);
  assert.equal(next, '1.000000000001');
  assert.equal(stepDecimal(next, step, -1), '1');
  assert.equal(stepDecimal('-0.1', '0.2', 1), '0.1');
  assert.equal(stepDecimal('9007199254740992', '1', 1), '9007199254740993');
  assert.equal(stepDecimal('1', step, 1, undefined, '1.0000000000005'), '1.0000000000005');
  assert.equal(stepDecimal('0', '.1', -1, '-.05'), '-.05');
});
