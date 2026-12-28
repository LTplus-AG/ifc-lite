/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// The material of a baked body that names none, because it is the one of the default.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import type { ComposedNode, IfcxFile } from '../types.js';
import { bakedDigest, bakedPath } from './carrier.js';
import { definedMaterial } from './default-material.js';
import type { EmbeddedDefinition } from './embedded-definitions.js';
import { readExportScene } from './export-scene.js';

const ref = (input: string) => ({ op: 'ref', args: [input] });
const solid = (input: string, more: object = {}) => ({ op: 'extrude', material: ref(input), ...more });
const plain = (more: object = {}) => ({ op: 'block', ...more });
const materialNode = (path: string, uri: string): [string, ComposedNode] =>
  [path, { path, attributes: new Map([['bsi::ifc::material', { code: path, uri }]]), children: new Map() }];
const composed = new Map([materialNode('steel', 'urn:steel'), materialNode('glass', 'urn:glass')]);
const inputs = new Map<string, unknown>([
  ['ifcxparam::value::org.example::window::frame', { ref: 'steel' }], ['ifcxparam::value::org.example::window::pane', { ref: 'glass' }],
  ['ifcxparam::value::org.example::window::other', { ref: 'glass' }], ['ifcxparam::value::org.example::window::lost', { ref: 'nowhere' }],
]);
const material = (uri?: string) => ({ type: 'material', ...(uri && { default: { uri } }) });
const definitionOf = (...representations: object[]) => ({
  id: 'example.org/window', representations,
  inputs: { frame: material('urn:steel'), pane: material('urn:glass'), other: material('urn:steel'), lost: material('urn:steel'), bare: material() },
} as unknown as EmbeddedDefinition);
const madeOf = (name: string, ...representations: object[]) => definedMaterial(name, definitionOf(...representations), inputs, composed);
const body = (...ops: object[]) => ({ identifier: 'Body', ops });
const [STEEL, GLASS] = ['steel', 'glass'].map(node => ({ ownMaterial: 'stated', material: node }));
const LOST = { ownMaterial: 'stated' };
const NONE = {};

it('is the node that the value of the input names, when it has the URI of the default', () => {
  assert.deepEqual(madeOf('Body', body(solid('frame'))), STEEL);
  for (const input of ['other', 'lost', 'bare', 'unset']) assert.deepEqual(madeOf('Body', body(solid(input))), LOST, input);
  assert.deepEqual(madeOf('Body', body(plain())), NONE);
});

it('is that of the input a part is named after, and none for a body in one piece of several', () => {
  const window = body(solid('frame'), { op: 'group', ops: [solid('pane')] });
  assert.deepEqual(['Body.frame', 'Body.pane', 'Body.other', 'Body'].map(name => madeOf(name, window)), [STEEL, GLASS, LOST, LOST]);
});

it('reads the body of the same view, and nothing but bodies', () => {
  const views = [body(solid('frame')), { ...body(solid('pane')), targetView: 'PLAN_VIEW' }, { identifier: 'Clearance', ops: [solid('pane')] }];
  assert.deepEqual(['Body', 'Body@PLAN_VIEW', 'Body@SKETCH_VIEW', 'Clearance'].map(name => madeOf(name, ...views)), [STEEL, GLASS, NONE, NONE]);
});

it('is that of the solids that are drawn, and not of an operand or a hidden one', () => {
  const operands = [solid('frame', { id: 'a' }), solid('pane', { id: 'b' })];
  const cut = (more: object = {}) => ({ op: 'difference', id: 'cut', of: ['a', 'b'], ...more });
  assert.deepEqual(madeOf('Body', body(...operands, cut())), NONE);
  assert.deepEqual(madeOf('Body', body(...operands, cut({ material: ref('frame') }))), STEEL);
  assert.deepEqual(madeOf('Body', body(plain(), solid('frame', { emit: false }))), NONE);
  assert.deepEqual(madeOf('Body', body(plain(), { op: 'group', emit: false, ops: [solid('frame')] })), NONE);
});

it('is that of a hidden solid which a place or a mirror draws', () => {
  for (const op of ['place', 'mirror']) {
    assert.deepEqual(madeOf('Body', body(solid('frame', { id: 'a', emit: false }), { op, id: 'p', of: ['a', 'q', 'gone'] }, { op, id: 'q', of: ['r'] }, { op, id: 'r', of: ['q'] })), STEEL, op);
  }
});

it('is unknown when a merged child can bring in its own, which a child with a body of its own cannot', () => {
  const merged = body(solid('frame'), { op: 'group', ops: [{ op: 'use', id: 'c' }] });
  assert.deepEqual(madeOf('Body', merged), { ownMaterial: 'possible' });
  // Only a solid with a material is in a part, so the part has one, whichever it is.
  assert.deepEqual(madeOf('Body.frame', merged), LOST);
  assert.deepEqual(madeOf('Body', body(solid('frame'), { op: 'use', shared: true, id: 'c' }, { op: 'element', id: 'e', ops: [solid('pane')] })), STEEL);
});

it('is not known without the definition, but a part has one', () => {
  assert.deepEqual(['Body', 'Body.frame', 'Clearance.frame'].map(name => definedMaterial(name, undefined, inputs, composed)), [NONE, LOST, NONE]);
});

it('reads a definition once for all its instances', () => {
  const definition = definitionOf(body(solid('frame')));
  const { representations } = definition;
  let reads = 0;
  Object.defineProperty(definition, 'representations', { get: () => { reads++; return representations; } });
  assert.deepEqual(definedMaterial('Body', definition, inputs, composed), STEEL);
  const first = reads;
  for (const name of ['Body', 'Body.frame', 'Body@PLAN_VIEW']) definedMaterial(name, definition, inputs, composed);
  assert.equal(reads, first);
});

it('gives the body of an exported element its material, and an edge comes first', () => {
  const file = JSON.parse(readFileSync(new URL('../../../../tests/vectors/ifcx-param/catalog-products.ifcx', import.meta.url), 'utf8')) as IfcxFile;
  const at = (path: string) => file.data.find(node => node.path === path)!;
  const elbow = at(file.data.map(({ children }) => children?.Elbow_1).find(Boolean)!);
  const type = at(Object.values(elbow.inherits!)[0]!);
  const expectedMaterial = (Object.entries(type.attributes!).find(([key]) => key.endsWith('::material'))?.[1] as { ref?: string } | undefined)?.ref;
  assert.ok(expectedMaterial);
  const read = () => readExportScene([file]).elements.find(({ name }) => name === 'Elbow_1')!.meshes[0];
  assert.equal(read().material, expectedMaterial);
  const mesh = at(elbow.children!.Body!);
  const rebake = (inherits: Record<string, string>) => {
    const { 'ifcxparam::baked': _, ...attributes } = mesh.attributes!;
    const outputDigest = bakedDigest({ attributes, inherits });
    Object.assign(mesh, { inherits, path: elbow.children!.Body = bakedPath(outputDigest), attributes: { ...attributes, 'ifcxparam::baked': { outputDigest } } });
    Object.assign(elbow.attributes!['ifcxparam::derived'] as object, { outputDigest: { Body: outputDigest } });
  };
  rebake({});
  assert.equal(read().material, expectedMaterial);
  file.data.push({ path: 'brass', attributes: { 'bsi::ifc::material': { code: 'BRASS' } } });
  rebake({ material: 'brass' });
  assert.equal(read().material, 'brass');
});
