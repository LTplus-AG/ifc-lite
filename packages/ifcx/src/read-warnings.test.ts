/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it, type TestContext } from 'node:test';
import { QuantityType } from '@ifc-lite/data';
import { ATTR, composeFederated, parseFederatedIfcx, parseIfcx, type IfcxNode } from './index.js';

// Regression coverage for #16137 read warnings.
const wall = { [ATTR.CLASS]: { code: 'IfcWall', uri: 'u' } };
const triangle = { points: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faceVertexIndices: [0, 1, 2] };
const count = 'bsi::ifc::prop::Count';
const explicitCount = 'bsi::ifc::v5a::Qto_WallBaseQuantities::Panels';
const customFrequency = 'bsi::ifc::v5a::Custom::Frequency';

function file(data: IfcxNode[]): ArrayBuffer {
  const text = JSON.stringify({ header: { ifcxVersion: 'ifcx_alpha' }, imports: [], schemas: {}, data });
  // Put the original decimal literal on the wire before JavaScript can round it.
  return new TextEncoder().encode(text.replaceAll('"large-integer"', '9007199254740993')).buffer;
}

function capture(t: TestContext) {
  const warnings: string[] = [];
  t.mock.method(console, 'warn', (message: string) => warnings.push(message));
  return warnings;
}

for (const layered of [false, true]) {
  const mode = layered ? 'layers' : 'single file';
  const read = (data: IfcxNode[], edits: IfcxNode[] = []) => layered
    ? parseFederatedIfcx([{ buffer: file(data), name: 'base.ifcx' }, { buffer: file(edits), name: 'edit.ifcx' }])
    : parseIfcx(file([...data, ...edits]));

  it(`${mode} warns about a skipped mesh and still draws its neighbour`, async t => {
    const warnings = capture(t);
    const result = await read([
      { path: 'broken', attributes: { ...wall, [ATTR.MESH]: { ...triangle, points: [[0, 0]] } } },
      { path: 'good', attributes: { ...wall, [ATTR.MESH]: triangle } },
    ]);
    assert.deepEqual(result.meshes.map(mesh => result.idToPath.get(mesh.expressId)), ['good']);
    assert.equal(warnings.filter(w => /mesh/i.test(w) && w.includes('broken')).length, 1);
  });

  for (const field of ['children', 'inherits'] as const) {
    it(`${mode} names both ends of a missing ${field} reference`, async t => {
      const warnings = capture(t);
      const result = await read([{ path: 'wall', attributes: wall }], [{ path: 'wall', [field]: { part: 'absent' } }]);
      assert.ok(result.pathToId.has('wall'));
      assert.equal(warnings.filter(w => w.includes('wall') && w.includes('absent')).length, 1);
    });
  }

  it(`${mode} warns neutrally about a large custom number and an explicit IfcQuantityCount (#16137)`, async t => {
    const customWarnings = capture(t);
    const customOnly = await read([{ path: 'panel', attributes: { ...wall, [customFrequency]: 1e20 } }]);
    const customQuantities = customOnly.quantities.getForEntity(customOnly.pathToId.get('panel')!).flatMap(set => set.quantities);
    assert.deepEqual(customQuantities.map(q => [q.name, q.type, q.value]), [['Frequency', QuantityType.Count, 1e20]]);
    assert.equal(customWarnings.length, 1);
    assert.match(customWarnings[0], /panel/);
    assert.match(customWarnings[0], /Frequency/);
    assert.match(customWarnings[0], /precision|round|digits/i);
    assert.doesNotMatch(customWarnings[0], /\bcount\b/i);

    customWarnings.length = 0;
    const combined = await read([{
      path: 'panel',
      attributes: {
        ...wall,
        [customFrequency]: 1e20,
        [explicitCount]: { type: 'IfcQuantityCount', value: 'large-integer' },
      },
    }]);
    const combinedQuantities = combined.quantities.getForEntity(combined.pathToId.get('panel')!).flatMap(set => set.quantities);
    assert.deepEqual(combinedQuantities.map(q => [q.name, q.type, q.value]), [
      ['Frequency', QuantityType.Count, 1e20],
      ['Panels', QuantityType.Count, Number('9007199254740993')],
    ]);
    assert.equal(customWarnings.length, 1);
    assert.match(customWarnings[0], /\b2\b.*digits/i);
    assert.doesNotMatch(customWarnings[0], /\bcount\b/i);
  });

  it(`${mode} warns about a potentially rounded Count and keeps the numeric quantity (#16137)`, async t => {
    const warnings = capture(t);
    const result = await read([{ path: 'panel', attributes: { ...wall, [count]: 'large-integer' } }]);
    const quantities = result.quantities.getForEntity(result.pathToId.get('panel')!).flatMap(set => set.quantities);
    assert.deepEqual(quantities.map(q => [q.name, q.value]), [['Count', Number('9007199254740993')]]);
    assert.ok(warnings.some(w => w.includes('panel') && w.includes('Count') && /precision|round|digits/i.test(w)));
  });

  it(`${mode} stays quiet about overridden values, removed links and targets supplied later`, async t => {
    const warnings = capture(t);
    const result = await read([{
      path: 'wall', attributes: { ...wall, [count]: 'large-integer', [ATTR.MESH]: {} },
      children: { part: 'later', other: 'absent' }, inherits: { base: 'absent' },
    }], [
      { path: 'later' },
      { path: 'wall', attributes: { [count]: Number.MAX_SAFE_INTEGER, [ATTR.MESH]: triangle },
        children: { other: null }, inherits: { base: null } },
    ]);
    assert.equal(result.meshes.length, 1);
    assert.deepEqual(warnings, []);
  });
}

it('names the active layers when the layer containing the target is switched off', async t => {
  const warnings = capture(t);
  const { layerStack } = await parseFederatedIfcx([
    { name: 'base.ifcx', buffer: file([{ path: 'wall', attributes: wall, children: { shape: 'body' } }]) },
    { name: 'shape.ifcx', buffer: file([{ path: 'body', attributes: { [ATTR.MESH]: triangle } }]) },
  ]);
  assert.deepEqual(warnings, []);
  const shape = layerStack.getLayers().find(layer => layer.name === 'shape.ifcx')!;
  layerStack.setLayerEnabled(shape.id, false);
  assert.equal(composeFederated(layerStack).composed.get('wall')?.children.size, 0);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /unresolved in the active layers.*wall.*body/);
  layerStack.setLayerEnabled(shape.id, true);
  assert.equal(composeFederated(layerStack).composed.get('wall')?.children.get('shape')?.path, 'body');
  assert.equal(warnings.length, 1);
});

it('reports an inherited missing child on the surviving occurrence of a deleted template (#16137)', async t => {
  const warnings = capture(t);
  const data: IfcxNode[] = [
    { path: 'template', children: { part: 'absent' }, attributes: { 'ifclite::deleted': true } },
    { path: 'wall', attributes: wall, inherits: { base: 'template' } },
  ];
  const result = await parseIfcx(file(data));
  assert.ok(result.pathToId.has('wall'));
  assert.equal(warnings.filter(w => w.includes('wall') && w.includes('absent')).length, 1);

  warnings.length = 0;
  await parseIfcx(file([...data, { path: 'wall', children: { part: null } }]));
  assert.deepEqual(warnings, []);
});

it('counts inherited missing children across many occurrences without losing overrides (#16137)', async t => {
  const warnings = capture(t);
  const data: IfcxNode[] = [
    { path: 'real', attributes: wall },
    { path: 'template', children: { a: 'missing-a', b: 'missing-b', c: 'missing-c' }, attributes: { 'ifclite::deleted': true } },
    { path: 'wall-1', attributes: wall, inherits: { base: 'template' } },
    { path: 'wall-2', attributes: wall, inherits: { base: 'template' } },
    { path: 'wall-3', attributes: wall, inherits: { base: 'template' }, children: { a: null } },
    { path: 'wall-4', attributes: wall, inherits: { base: 'template' }, children: { b: 'real' } },
  ];
  await parseIfcx(file(data));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /10 reference\(s\) in children.*wall-1.*missing-a/);
});
