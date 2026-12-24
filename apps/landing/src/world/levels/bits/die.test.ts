/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { STOPS } from '../../journey.js';
import { argumentsOf, idOf, type FieldFacts } from '../point/field.js';
import { compose } from '../point/layout.js';
import { BALL, DOT, DOT_ORIGIN, EM } from '../point/type.js';
import { bitOf, CELLS, CENTRE, COLUMNS, FLOOR, ROW_X, ROWS, SIDE } from './die.js';

const world = new URL('../../../../public/world/', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, world), 'latin1');
const facts = JSON.parse(read('point/field.json')) as FieldFacts;
const lines = read('point/field.txt').split('\n');
const model = read('model/terrace.ifc');
let at = 0;
const field = { ...facts, text: facts.runs.map(([, count]) => lines.slice(at, (at += count))) };
const near = (actual: number, expected: number, what: string): void =>
  assert.ok(Math.abs(actual - expected) < 1e-6, `${what}: ${actual} is not ${expected}`);
const hero = field.text[0].find((line) => idOf(line) === field.hero) ?? '';

test('the die fits the decimal point: the places of the journey agree with the type and the die', () => {
  const scale = (DOT.side * EM) / SIDE;
  const [bits, point] = ['bits', 'point'].map((id) => STOPS.find((stop) => stop.id === id));
  assert.ok(bits && point);
  near(bits.unit / point.unit, scale, 'unit');
  near(bits.origin[0], DOT_ORIGIN[0] - CENTRE.x * scale, 'x');
  near(bits.origin[1], DOT_ORIGIN[1] - FLOOR * scale, 'y');
  near(bits.origin[2], DOT_ORIGIN[2] - CENTRE.z * scale, 'z');
  // The sphere stands on the vertex that stop `mesh` ends on, which is that level's origin.
  point.origin.forEach((v, axis) => near(v + BALL[axis] * 0.1, 0, `sphere, axis ${axis}`));
});

test('every line that is set stands in the file', () => {
  for (const line of field.text.flat()) assert.ok(model.includes(`\n${line}`), line.slice(0, 80));
});

test('each link of the chain cites the one before it, or is cited by it as the relating object', () => {
  const text = new Map(field.text.flat().map((line) => [idOf(line), line]));
  const cites = (line: number, id: number): boolean => new RegExp(`[(,]#${id}(?!\\d)`).test(text.get(line) ?? '');
  facts.chain.slice(1).forEach((id, i) => {
    const before = facts.chain[i];
    assert.ok(cites(id, before) || (/=IFCREL/.test(text.get(before) ?? '') && cites(before, id)), `#${before} to #${id}`);
  });
  assert.match(text.get(facts.chain.at(-1) ?? 0) ?? '', /=IFCPROJECT\(/);
});

test('the blocks spell the file: the text band is the source, the falling point is a lit bit of the full stop', () => {
  const byte = (row: number): number =>
    CELLS.filter((cell) => cell.column === 1).reduce((sum, cell) => sum + bitOf(facts.index, cell, row) * 2 ** cell.bit, 0);
  const spelt = Array.from({ length: ROWS }, (_, row) => String.fromCharCode(byte(row))).join('');
  assert.equal(spelt, model.slice(facts.index.textFirst, facts.index.textFirst + ROWS));
  const row = ROW_X.indexOf(0);
  const cell = CELLS.find(({ z }) => z === 0);
  assert.ok(cell);
  assert.equal(COLUMNS[cell.column].key, 'text');
  assert.equal(String.fromCharCode(byte(row)), '.');
  assert.equal(bitOf(facts.index, cell, row), 1);
  assert.equal(facts.index.expressIds[row], facts.hero);
  assert.equal(facts.index.byteLengths[row], hero.length);
  assert.ok(model.startsWith(hero, facts.index.byteOffsets[row]));
});

test('the hero line is set in full on both layouts, with the decimal point in the same place', () => {
  for (const narrow of [false, true]) {
    const layout = compose(field, narrow);
    const pieces = layout.slugs.filter((slug) => slug.line === hero && slug.band === layout.bands[0]);
    assert.equal(pieces.map((piece) => piece.text).join(''), hero);
    const piece = pieces.find(({ text }) => text.includes('.'));
    assert.ok(piece);
    const x = piece.band.left + (piece.column + piece.text.indexOf('.') + 0.5) * 0.618 * EM;
    near(x, DOT_ORIGIN[0], narrow ? 'phone' : 'desktop');
  }
  assert.equal(argumentsOf(hero).length, 1);
});

test('every thread has both its ends on the table', () => {
  for (const narrow of [false, true]) {
    const layout = compose(field, narrow);
    facts.chain.slice(1, 7).forEach((id, i) => {
      const before = facts.chain[i];
      assert.ok(layout.find(id, `#${before}`) ?? layout.find(before, `#${id}`), `${narrow ? 'phone' : 'desktop'}: #${before} to #${id}`);
    });
  }
});
