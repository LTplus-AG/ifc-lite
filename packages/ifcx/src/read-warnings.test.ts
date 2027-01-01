/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it, type TestContext } from 'node:test';
import { ATTR, composeFederated, parseFederatedIfcx, parseIfcx, type IfcxNode } from './index.js';

const wall = { [ATTR.CLASS]: { code: 'IfcWall', uri: 'u' } };
const triangle = { points: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faceVertexIndices: [0, 1, 2] };
const count = 'bsi::ifc::prop::Count';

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

  it(`${mode} warns about a potentially rounded Count and keeps the numeric quantity`, async t => {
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

it('reports an inherited missing child on the surviving occurrence of a deleted template', async t => {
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
