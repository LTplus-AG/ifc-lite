/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { parseFederatedIfcx, parseIfcx } from '../index.js';
import type { EvaluationFile, EvaluationRequest, IfcxFile, IfcxNode, IfcxParseOptions } from '../index.js';

const FILE = readFileSync(new URL('../../../../tests/vectors/ifcx-param/catalog-products.ifcx', import.meta.url), 'utf8');
const BASIN_TYPE = 'f0a59a2d-77de-54d5-8145-ee357aaf21d8';
const BASINS = ['039e09fd-5c07-5fb4-887b-a3f57836d52d', '74f8b4d8-c6df-507c-9b9f-9762d242e4b4'];
const WIDTH = 'ifcxparam::value::org.example::sanitary.wall-basin::width';
const buffer = (file: IfcxFile) => new TextEncoder().encode(JSON.stringify(file)).buffer;

/** The requests of the example file with another width on the type of two basins, from one file and from a stack. */
async function requests(edit: (data: IfcxNode[]) => void = () => {}) {
  const collected: EvaluationRequest[][] = [];
  for (const layered of [false, true]) {
    const file = JSON.parse(FILE) as IfcxFile;
    edit(file.data);
    const change: IfcxNode = { path: BASIN_TYPE, attributes: { [WIDTH]: 0.61 } };
    const seen: EvaluationRequest[] = [];
    const released: EvaluationFile[] = [];
    const options: IfcxParseOptions = { evaluator: {
      evaluate: async request => {
        assert.equal(released.length, 0);
        seen.push(request);
        return { status: 'failed', message: 'not evaluated' };
      },
      release: embedded => { released.push(embedded); },
    } };
    if (layered) {
      const layer = { ...file, data: [change] };
      await parseFederatedIfcx([{ name: 'base', buffer: buffer(file) }, { name: 'change', buffer: buffer(layer) }], options);
    } else {
      Object.assign(file.data.find(node => node.path === BASIN_TYPE)!.attributes!, change.attributes);
      await parseIfcx(buffer(file), options);
    }
    assert.deepEqual(released, seen.length ? [seen[0].file] : [], 'released once, after the last request');
    assert.ok(seen.every(request => request.file === seen[0].file), 'one object for the whole file');
    collected.push(seen);
  }
  const plain = collected.map(seen => seen.map(({ file, nodesJson, definitionDigest, occurrence }) =>
    ({ path: occurrence.node.path, nodesJson, definitionDigest, documents: [...file.documents].sort(), meshes: file.meshes })));
  assert.deepEqual(plain[0], plain[1], 'one file and a stack send the same');
  return plain[0];
}

it('ifcx-param#34 an evaluator gets each stale occurrence in path order, with its own nodes and the file documents', async () => {
  const data = (JSON.parse(FILE) as IfcxFile).data;
  const seen = await requests();
  assert.deepEqual(seen.map(request => request.path), BASINS);
  const embedded = data.flatMap(node => node.attributes?.['ifcxparam::definition'] ?? []);
  assert.equal(embedded.length, 4);
  assert.deepEqual(seen[0].documents, [...embedded].sort());
  assert.deepEqual(seen[0].meshes, []);

  const nodes = JSON.parse(seen[0].nodesJson) as Record<string, Required<IfcxNode>>;
  assert.deepEqual(Object.keys(nodes).sort(), [BASINS[0], BASIN_TYPE].sort());
  const occurrence = data.find(node => node.path === BASINS[0])!;
  assert.deepEqual(nodes[BASINS[0]], {
    attributes: { 'bsi::ifc::class': occurrence.attributes!['bsi::ifc::class'] }, inherits: occurrence.inherits,
  }, 'what the occurrence inherits, its record and its placement are not its own');
  assert.deepEqual(nodes[BASIN_TYPE], {
    attributes: { ...data.find(node => node.path === BASIN_TYPE)!.attributes, [WIDTH]: 0.61 }, inherits: {},
  });
});

it('ifcx-param#34 the paths come in the order of their UTF-16 code units, whatever order the file has', async () => {
  const seen = await requests(data => { data.reverse(); });
  assert.deepEqual(seen.map(request => request.path), BASINS);
});

it('ifcx-param#34 an attribute of another key without a canonical form is left out and stops nothing', async () => {
  const seen = await requests(data => {
    const type = data.find(node => node.path === BASIN_TYPE)!;
    Object.assign(type.attributes!, { 'acme::text': '\ud800', 'acme::nested': { list: [1, '\udc00'] }, 'acme::note': 'kept' });
  });
  assert.deepEqual(seen.map(request => request.path), BASINS);
  const { attributes } = (JSON.parse(seen[0].nodesJson) as Record<string, Required<IfcxNode>>)[BASIN_TYPE];
  assert.deepEqual(Object.keys(attributes).filter(key => key.startsWith('acme::')), ['acme::note']);
});

it('ifcx-param#34 authored null masks stay on the node that wrote them, including leaf templates', async () => {
  const seen = await requests(data => {
    const type = data.find(node => node.path === BASIN_TYPE)!;
    const occurrence = data.find(node => node.path === BASINS[0])!;
    Object.assign(type.attributes!, { 'acme::rating': 2, 'acme::leafMask': null, 'usd::xformop': null });
    Object.assign(occurrence.attributes!, { 'acme::rating': null, 'usd::visibility': null });
  });
  const nodes = JSON.parse(seen[0].nodesJson) as Record<string, Required<IfcxNode>>;
  assert.equal(nodes[BASIN_TYPE].attributes['acme::rating'], 2);
  assert.equal(nodes[BASIN_TYPE].attributes['acme::leafMask'], null);
  assert.equal(Object.hasOwn(nodes[BASIN_TYPE].attributes, 'usd::xformop'), false);
  assert.equal(nodes[BASINS[0]].attributes['acme::rating'], null);
  assert.equal(Object.hasOwn(nodes[BASINS[0]].attributes, 'acme::leafMask'), false);
  assert.equal(Object.hasOwn(nodes[BASINS[0]].attributes, 'usd::visibility'), false);
});

it('ifcx-param#34 supplied meshes of the project reach the evaluator', async () => {
  const mesh = '{"faceVertexIndices":[0,1,2],"points":[[0,0,0],[1,0,0],[0,1,0]]}';
  const name = `mesh:${createHash('sha256').update(mesh).digest('hex')}`;
  const seen = await requests(data => {
    const project = data.find(node => (node.attributes?.['bsi::ifc::class'] as { code?: string } | undefined)?.code === 'IfcProject')!;
    project.children = { ...project.children, [name]: 'supplied', 'mesh:other': 'other' };
    data.push({ path: 'supplied', attributes: { 'ifcxparam::mesh': mesh } }, { path: 'other', attributes: { 'ifcxparam::mesh': '{}' } });
  });
  assert.deepEqual(seen[0].meshes, [mesh]);
});

it('ifcx-param#34 the file is released when a parse fails between two occurrences', async () => {
  const file = JSON.parse(FILE) as IfcxFile;
  file.data.find(node => node.path === BASIN_TYPE)!.attributes![WIDTH] = 0.61;
  let released = 0;
  await assert.rejects(parseIfcx(buffer(file), {
    evaluator: { evaluate: async () => ({ status: 'failed', message: 'not evaluated' }), release: () => { released++; } },
    onParamDiagnostic: ({ status }) => { if (status === 'failed') throw new Error('stop'); },
  }), /stop/);
  assert.equal(released, 1);
});
