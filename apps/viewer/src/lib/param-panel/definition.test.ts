/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { CABINET } from './__tests__/cabinet.js';
import { grouped, localised, readDefinition } from './definition.js';
import { findRows, inputTables, matchingRow, rowFit } from './rows.js';
import { uiExpressionCopy } from './ui-expression-copy.js';

const definition = readDefinition(CABINET);
const input = (id: string) => definition.inputs.find((candidate) => candidate.id === id)!;

it('ifcx-param#95 reads the inputs of a definition with units, limits, choices and scope', () => {
  const width = input('width');
  assert.deepEqual(
    [width.kind, width.unit, width.min, width.max, width.step, width.fallback, width.scope, width.optional],
    ['quantity', 'mm', '300', '1200', '50', 0.6, 'instance', false],
  );
  assert.equal(input('depth').scope, 'type', 'an input without a scope belongs to the type');
  assert.deepEqual([input('gap').optional, input('gap').unit, input('gap').fallback], [true, 'm', undefined]);
  assert.deepEqual([input('shelves').kind, input('shelves').unit, input('shelves').max], ['integer', undefined, '6']);
  assert.equal(input('doorKind').fallback, 'wood');
  assert.deepEqual(input('doorKind').options, [{ value: 'glass', label: { en: 'Glass', de: 'Glas' } }, { value: 'wood', label: 'wood' }]);
  assert.deepEqual(grouped(definition.inputs).map(({ group, inputs }) => [group, inputs.map(({ id }) => id)]), [
    ['Sizes', ['width', 'depth']], [undefined, ['door', 'doorKind', 'gap', 'shelves']],
  ]);
  assert.deepEqual(['de-CH', 'fr'].map((locale) => localised(width.label, locale)), ['Breite', 'Width']);
});

it('ifcx-param#95 finds the inputs a check reads through derived values', () => {
  assert.deepEqual(definition.checks.map(({ id, severity, reads }) => [id, severity, [...reads].sort()]), [
    ['shelfSpace', 'error', ['shelves', 'width']], ['wide', 'warning', ['width']],
  ]);
});

const type = (path: string, row: string, depth: number, digest = 'pin') => ({ path, name: path, row, definition: { definition: 'cabinet', digest }, values: { depth } });

it('ifcx-param#95 a row is chosen by article number or size, and names the type that fits when the values are locked', () => {
  const [table, ...others] = inputTables(definition, undefined, () => undefined);
  assert.deepEqual(others, []);
  assert.deepEqual(table.inputs.map(({ id }) => id), ['width', 'depth']);
  assert.equal(matchingRow(table, {})?.id, 'C600', 'defaults count');
  assert.equal(matchingRow(table, { width: 0.65 }), undefined);
  const sizes = (row: (typeof table.rows)[number]) => `${Number(row.values.width) * 1000}`;
  assert.deepEqual(findRows(table, '4002', 'en', sizes).map(({ id }) => id), ['C900']);
  assert.deepEqual(findRows(table, ' 900 ', 'en', sizes).map(({ id }) => id).sort(), ['C900', 'C900D']);

  const own = type('Narrow', 'C600', 0.4);
  const values = { depth: 0.4 };
  const locked = ({ scope }: { scope: string }) => scope === 'type';
  const row = (id: string) => table.rows.find((candidate) => candidate.id === id)!;
  assert.deepEqual(rowFit(table, row('C900'), values, locked, [own], own), { fits: true, values: { width: 0.9 } });
  const deep = rowFit(table, row('C900D'), values, locked, [own, type('Other', 'C900D', 0.5, 'other pin'), type('Deep', 'C900D', 0.5)], own);
  assert.deepEqual([deep.fits, !deep.fits && deep.type, !deep.fits && deep.inputs.map(({ id }) => id)], [false, 'Deep', ['depth']]);
  const alone = rowFit(table, row('C900D'), values, locked, [own], own);
  assert.equal(!alone.fits && alone.type, undefined);
});

it('ifcx-param#95 a catalog table has the rows of the package its type pins, and says when that is missing', () => {
  const doc = JSON.parse(CABINET) as { tables: Record<string, unknown> };
  const { columns, rows } = doc.tables.sizes as { columns: Record<string, unknown>; rows: Record<string, Record<string, unknown>> };
  doc.tables.sizes = { catalog: 'example.org/test/cabinets' };
  const catalogue = readDefinition(JSON.stringify(doc));
  const pinned = { ...type('Narrow', 'C600', 0.4), catalog: { package: 'example.org/test/cabinets@1.0.0', digest: 'rows' } };
  const content = JSON.stringify({ columns: { ...columns, state: { role: 'status' }, colour: { role: 'property' } }, rows: { ...rows, Old: { width: null, depth: { q: '400', u: 'mm' }, state: 'discontinued' } } });
  const [table] = inputTables(catalogue, pinned, (digest) => (digest === 'rows' ? content : undefined));
  assert.deepEqual([table.missing, table.rows.length], [false, 6]);
  const old = table.rows.find(({ id }) => id === 'Old')!;
  assert.deepEqual([old.discontinued, old.article, old.values.width], [true, undefined, undefined]);
  // #15853 Clearing the width would restore 600 mm and select C600 instead of Old.
  const fit = rowFit(table, old, { depth: 0.4, width: 0.9 }, (field) => field.id === 'depth', [pinned], pinned);
  assert.equal(fit.fits, false);
  if (!fit.fits) assert.deepEqual(fit.inputs.map(({ id }) => id), ['width']);
  assert.deepEqual([undefined, pinned].map((owner) => inputTables(catalogue, owner, () => undefined)[0].missing), [true, true]);
});

it('ifcx-param#95 the copy for enabled and visible keeps the inputs and never takes a name of the definition', () => {
  const copy = uiExpressionCopy(CABINET)!;
  assert.deepEqual(Object.values(copy.outputs).sort((a, b) => (a.input < b.input ? -1 : 1)), [
    { input: 'doorKind', member: 'visible' }, { input: 'gap', member: 'enabled' },
  ]);
  const doc = JSON.parse(CABINET) as { inputs: Record<string, { ui?: unknown }>; derived: Record<string, unknown> };
  doc.derived.ui_visible_doorKind = doc.derived.half;
  const renamed = uiExpressionCopy(JSON.stringify(doc))!;
  assert.equal(Object.keys(renamed.outputs).some((name) => name in doc.derived), false);
  for (const each of Object.values(doc.inputs)) delete each.ui;
  assert.equal(uiExpressionCopy(JSON.stringify(doc)), undefined);
});
