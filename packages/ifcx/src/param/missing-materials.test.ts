/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { composeIfcx } from '../composition.js';
import { parseFederatedIfcx, parseIfcx } from '../index.js';
import type { IfcxNode } from '../types.js';
import { missingMaterials } from './missing-materials.js';

const VALUE = 'ifcxparam::value::org.example::test.drawer::front';
const SLOT = 'ifcxparam::slot::org.example::test.drawer::knobModel';
const missing = (...data: IfcxNode[]) => missingMaterials(composeIfcx({
  header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: '', timestamp: '' }, imports: [], schemas: {}, data,
}), new Set(data.map(({ path }) => path)));
const knob = (values: object) => ({ definition: 'example.org/test/stud@1.0.0', digest: `sha256-${'0'.repeat(64)}`, values });

// The cases `material-node-*` of the ifcx-param vectors (spec/vectors/resolution.json).
it('names a stored material without a node once, on the node that holds the key', () => {
  const steel: IfcxNode = { path: 'steel', attributes: { 'bsi::ifc::material': { code: 'Steel', uri: 'https://example.org/steel' } } };
  const base: IfcxNode = { path: 'base', attributes: { [VALUE]: { ref: 'steel' } } };
  const heirs: IfcxNode[] = [{ path: 'type', inherits: { base: 'base' } }, { path: 'occ', inherits: { doorType: 'type' } }, { path: 'occ2', inherits: { doorType: 'type' } }];
  assert.deepEqual(missing(steel, base, ...heirs), []);
  assert.deepEqual(missing(base, ...heirs), [{ node: 'base', attribute: VALUE, material: 'steel' }]);
});

it('still misses a material that a `material` edge leads to as well', () => {
  const type: IfcxNode = { path: 'type', inherits: { material: 'gone' }, attributes: { [VALUE]: { ref: 'gone' } } };
  assert.deepEqual(missing(type), [{ node: 'type', attribute: VALUE, material: 'gone' }]);
});

it('names a material in a slot value by its pointer, at any depth', () => {
  assert.deepEqual(missing({ path: 'type', attributes: { [VALUE]: { ref: 'gone' }, [SLOT]: knob({ mat: { ref: 'oak' }, 'a/b~c': knob({ mat: { ref: 'ash' } }) }) } }), [
    { node: 'type', attribute: VALUE, material: 'gone' },
    { node: 'type', attribute: SLOT, pointer: '/values/mat', material: 'oak' },
    { node: 'type', attribute: SLOT, pointer: '/values/a~1b~0c/values/mat', material: 'ash' },
  ]);
});

it('takes nothing for a material but an object whose one member `ref` is a string', () => {
  assert.deepEqual(missing({ path: 'type', inherits: { material: 'gone' }, attributes: {
    [VALUE]: { ref: 'gone', more: 1 }, [`${VALUE}2`]: { ref: 1 }, [`${VALUE}3`]: 'gone', [`${VALUE}4`]: { values: { mat: { ref: 'gone' } } },
    [SLOT]: { ref: 'gone' }, 'acme::value': { ref: 'gone' },
  } }), []);
});

it('names one whose node the file does not hold but an edge leads to, in one file and in a stack', async () => {
  const data: IfcxNode[] = [
    { path: 'type', inherits: { material: 'gone' }, attributes: { [VALUE]: { ref: 'gone' } } },
    { path: 'other', children: { part: 'gone' } },
  ];
  const buffer = new TextEncoder().encode(JSON.stringify({ header: { ifcxVersion: 'ifcx_alpha' }, imports: [], schemas: {}, data })).buffer as ArrayBuffer;
  for (const model of [await parseIfcx(buffer), await parseFederatedIfcx([{ name: 'a.ifcx', buffer }])]) {
    assert.deepEqual(model.missingMaterials, [{ node: 'type', attribute: VALUE, material: 'gone' }]);
  }
});
