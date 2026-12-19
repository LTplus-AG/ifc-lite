/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Geometry on an IFCX type node belongs to the type, not to a placed object
// (ifcx-param#34, M1a). STEP-derived types were already left out through their
// original instance (hello-wall); these files carry no such instance.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { addIfcxOverlay, parseFederatedIfcx, parseIfcx } from '../index.js';
import type { IfcxNode, IfcxParseResult } from '../index.js';

const CLASS = 'bsi::ifc::class';
const MESH = 'usd::usdgeom::mesh';
const triangle = { points: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faceVertexIndices: [0, 1, 2] };
const buffer = (data: IfcxNode[]) =>
  new TextEncoder().encode(JSON.stringify({ header: { ifcxVersion: 'ifcx_alpha' }, data })).buffer;
const at = (x: number) => ({ 'usd::xformop': { transform: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [x, 0, 0, 1]] } });

const library: IfcxNode[] = [
  { path: 'type', children: { Frame: 'frame' }, attributes: { [CLASS]: { code: 'IfcWindow' }, [MESH]: triangle } },
  { path: 'frame', attributes: { [MESH]: { ...triangle, points: [[0, 0, 0], [2, 0, 0], [0, 1, 0]] } } },
];
const project: IfcxNode[] = [
  { path: 'project', children: { A: 'a', B: 'b' }, attributes: { [CLASS]: { code: 'IfcProject' } } },
  { path: 'a', inherits: { windowType: 'type' }, attributes: { [CLASS]: { code: 'IfcWindow' }, ...at(10) } },
  { path: 'b', inherits: { windowType: 'type' }, attributes: { [CLASS]: { code: 'IfcWindow' }, ...at(20) } },
];

/** Every drawn mesh as its owner's path and its smallest x. */
function drawn(model: IfcxParseResult): string[] {
  return model.meshes
    .map(mesh => `${model.idToPath.get(mesh.expressId)}@${Math.min(...mesh.positions.filter((_, i) => i % 3 === 0))}`)
    .sort();
}

it('ifcx-param#34 draws a type’s geometry at its occurrences only, in single, federated and overlay loads', async () => {
  const both = { name: 'both.ifcx', buffer: buffer([...library, ...project]) };
  const base = await parseFederatedIfcx([{ name: 'library.ifcx', buffer: buffer([
    ...library, { path: 'a', inherits: { windowType: 'type' }, attributes: { [CLASS]: { code: 'IfcWindow' } } },
  ]) }]);
  for (const model of [
    await parseIfcx(both.buffer),
    await parseFederatedIfcx([both]),
    // The type and its occurrences come from different files, in either order.
    await parseFederatedIfcx([{ name: 'library.ifcx', buffer: buffer(library) }, { name: 'project.ifcx', buffer: buffer(project) }]),
    await parseFederatedIfcx([{ name: 'project.ifcx', buffer: buffer(project) }, { name: 'library.ifcx', buffer: buffer(library) }]),
    await addIfcxOverlay(base, buffer(project), 'project.ifcx'),
  ]) {
    assert.deepEqual(drawn(model), ['a@10', 'a@10', 'b@20', 'b@20']);
    assert.ok(model.pathToId.has('type'), 'the type stays in the model');
  }
});

it('ifcx-param#34 leaves out types that no occurrence uses', async () => {
  for (const attributes of [
    { [CLASS]: { code: 'IfcSanitaryTerminalType' } },
    { [CLASS]: { code: 'IfcSanitaryTerminal' }, 'ifcxparam::row': 'B600' },
    { [CLASS]: { code: 'IfcSanitaryTerminal' }, 'ifcxparam::catalog': { manufacturer: 'Example', uri: 'https://example.org' } },
    { 'ifcxparam::row': 'B600' },
  ]) {
    const data: IfcxNode[] = [
      { path: 'project', children: { Types: 'type', Placed: 'placed' }, attributes: { [CLASS]: { code: 'IfcProject' } } },
      { path: 'type', children: { Body: 'body' }, attributes },
      { path: 'placed', children: { Body: 'body' }, attributes: { [CLASS]: { code: 'IfcSanitaryTerminal' } } },
      { path: 'body', attributes: { [MESH]: triangle } },
    ];
    const file = buffer(data);
    for (const model of [await parseIfcx(file), await parseFederatedIfcx([{ name: 'a.ifcx', buffer: file }])]) {
      // The shared body is still drawn where the placed object uses it.
      assert.deepEqual(drawn(model), ['placed@0'], JSON.stringify(attributes));
    }
  }
});

it('ifcx-param#34 an occurrence that composes its type’s row and catalog is drawn', async () => {
  const data: IfcxNode[] = [
    { path: 'type', attributes: { [CLASS]: { code: 'IfcValve' }, 'ifcxparam::row': 'DN25', 'ifcxparam::catalog': {} } },
    { path: 'valve', inherits: { valveType: 'type' }, attributes: { [MESH]: triangle } },
  ];
  assert.deepEqual(drawn(await parseIfcx(buffer(data))), ['valve@0']);
});

it('ifcx-param#34 files without ifcxparam keys keep every placed object', async () => {
  const data: IfcxNode[] = [
    { path: 'wall', inherits: { material: 'steel', prototype: 'model' }, attributes: { [CLASS]: { code: 'IfcWall' }, ...at(5) } },
    // Neither edge names a type, so the target stays an object of its own.
    { path: 'model', attributes: { [CLASS]: { code: 'IfcWall' }, [MESH]: triangle } },
    { path: 'steel', attributes: { 'bsi::ifc::material': { code: 'STEEL' } } },
  ];
  assert.deepEqual(drawn(await parseIfcx(buffer(data))), ['model@0', 'wall@5']);

  const sample = readFileSync(new URL('../../../../apps/viewer/public/samples/hello-wall.ifcx', import.meta.url));
  const model = await parseIfcx(new Uint8Array(sample).buffer);
  const counts: Record<string, number> = {};
  for (const mesh of model.meshes) counts[mesh.ifcType!] = (counts[mesh.ifcType!] ?? 0) + 1;
  assert.deepEqual(counts, { IfcSpace: 4, IfcWall: 2, IfcWindow: 4 });
});
