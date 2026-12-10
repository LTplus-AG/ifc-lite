/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { it } from 'node:test';
import { addIfcxOverlay, parseFederatedIfcx, parseIfcx } from '../index.js';
import type { IfcxParseResult } from '../parse-result.js';
import { ATTR, type IfcxNode } from '../types.js';
import type { Evaluator, InternalIfcxParseOptions, ParamDiagnostic } from './evaluator.js';

const definitionJson = '{"id":"example.org/test/block","inputs":{"width":{"type":"length"}},"version":"1.0.0"}';
const digest = (text: string) => `sha256-${createHash('sha256').update(text).digest('hex')}`;
const pin = { definition: 'example.org/test/block@1.0.0', digest: digest(definitionJson) };
const widthKey = 'ifcxparam::value::org.example::test.block::width';
const stamp = {
  inputsHash: digest(`{"attributes":{"ifcxparam::ref":${JSON.stringify(pin)},"${widthKey}":1},"v":"ifcx-param-inputs/1"}`),
  sourceHash: digest('source at width 1'),
  outputDigest: { Body: digest('baked triangle') },
  evaluator: 'fixture',
};
const triangle = { points: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faceVertexIndices: [0, 1, 2] };

function file(data: IfcxNode[]) {
  return new TextEncoder().encode(JSON.stringify({ header: { ifcxVersion: 'ifcx_alpha' }, data })).buffer;
}

function base(width = 1, includeDefinition = true) {
  const children = {
    changed: 'changed',
    current: 'current',
    ...(includeDefinition ? { [`definition:${pin.digest.slice(7)}`]: 'definition' } : {}),
  };
  const occurrence = {
    inherits: { buildingElementProxyType: 'type' },
    attributes: { [ATTR.CLASS]: { code: 'IfcBuildingElementProxy' }, 'ifcxparam::derived': stamp },
  };
  return file([
    { path: 'project', attributes: {
      [ATTR.CLASS]: { code: 'IfcProject' },
      'ifcxparam::bakeProfile': { representations: ['Body', 'Clearance'] },
    }, children },
    { path: 'definition', attributes: { 'ifcxparam::definition': definitionJson } },
    { path: 'type', attributes: { 'ifcxparam::ref': pin, [widthKey]: 1 } },
    { path: 'changed', ...occurrence, attributes: { ...occurrence.attributes, [widthKey]: width },
      children: { Body: 'baked', Detail: 'authored' } },
    { path: 'current', ...occurrence, children: { Body: 'baked' } },
    { path: 'baked', attributes: { 'ifcxparam::baked': { outputDigest: stamp.outputDigest.Body }, [ATTR.MESH]: triangle } },
    { path: 'authored', attributes: {
      [ATTR.MESH]: { ...triangle, points: [[0, 0, 0], [3, 0, 0], [0, 1, 0]] },
    } },
  ]);
}

const overlay = () => file([{ path: 'changed', attributes: { [widthKey]: 2 } }]);
const baseLayer = () => [{ name: 'base.ifcx', buffer: base() }];

function meshWidths(model: IfcxParseResult, path: string): number[] {
  const id = model.pathToId.get(path);
  assert.ok(id !== undefined);
  return model.meshes.filter(mesh => mesh.expressId === id)
    .map(mesh => Math.max(...mesh.positions.filter((_, index) => index % 3 === 0)))
    .sort((left, right) => left - right);
}

const evaluate: Evaluator['evaluate'] = async request => {
  const input: unknown = JSON.parse(request.valuesJson);
  assert.deepEqual(input, { width: 2 });
  assert.equal(request.definitionJson, definitionJson);
  assert.equal(request.definitionDigest, pin.digest);
  assert.deepEqual(request.profile, ['Body', 'Clearance']);
  assert.equal(request.occurrence.node.path, 'changed');
  return {
    status: 'ok',
    sourceHash: digest('source at width 2'),
    records: {},
    meshes: [{
      expressId: request.occurrence.expressId,
      positions: new Float32Array([0, 0, 0, 2, 0, 0, 0, 0, -1]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
      color: [0.8, 0.8, 0.8, 1],
    }],
  };
};

it('#13035 replaces only the stale occurrence’s baked edge across all parser entries', async () => {
  const diagnostics: ParamDiagnostic[] = [];
  const options: InternalIfcxParseOptions = { evaluator: { evaluate }, onParamDiagnostic: d => diagnostics.push(d) };
  const single = await parseIfcx(base(2), options);
  const layers = await parseFederatedIfcx([...baseLayer(), { name: 'changed.ifcx', buffer: overlay() }], options);
  const initial = await parseFederatedIfcx(baseLayer(), options);
  const updated = await addIfcxOverlay(initial, overlay(), 'changed.ifcx', options);
  assert.deepEqual(diagnostics, []);
  for (const model of [single, layers, updated]) {
    assert.deepEqual(meshWidths(model, 'changed'), [2, 3]);
    assert.deepEqual(meshWidths(model, 'current'), [1]);
  }
  assert.deepEqual(meshWidths(initial, 'changed'), [1, 3]);
  assert.deepEqual(meshWidths(await addIfcxOverlay(updated, file([]), 'empty.ifcx'), 'changed'), [1, 3]);
});

it('#13035 compares the stamp when reading baked-only and preserves geometry when the pin is unresolved', async () => {
  const diagnostics: ParamDiagnostic[] = [];
  const options: InternalIfcxParseOptions = { onParamDiagnostic: d => diagnostics.push(d) };
  assert.deepEqual(meshWidths(await parseIfcx(base(2), options), 'changed'), [1, 3]);
  assert.deepEqual(diagnostics.map(({ path, status }) => [path, status]), [['changed', 'stale']]);

  diagnostics.length = 0;
  const evaluateOptions: InternalIfcxParseOptions = { ...options, evaluator: { evaluate } };
  const unresolved = await parseIfcx(base(2, false), evaluateOptions);
  assert.deepEqual(meshWidths(unresolved, 'changed'), [1, 3]);
  assert.deepEqual(diagnostics.map(({ status }) => status), ['unresolved', 'unresolved']);
});

it('#13035 keeps the baked body on evaluator rejection, pending output, or unchanged sourceHash', async () => {
  const diagnostics: ParamDiagnostic[] = [];
  const read = (evaluate: Evaluator['evaluate']) => {
    const options: InternalIfcxParseOptions = { evaluator: { evaluate }, onParamDiagnostic: d => diagnostics.push(d) };
    return parseIfcx(base(2), options);
  };
  const rejected = await read(async () => { throw new Error('worker timeout'); });
  const pending = await read(async () => ({ status: 'pending', message: 'missing material' }));
  const unchanged = await read(async request => ({ ...await evaluate(request), sourceHash: stamp.sourceHash }));
  for (const model of [rejected, pending, unchanged]) assert.deepEqual(meshWidths(model, 'changed'), [1, 3]);
  assert.deepEqual(diagnostics, [
    { path: 'changed', status: 'failed', message: 'worker timeout' },
    { path: 'changed', status: 'pending', message: 'missing material' },
  ]);
});

it('#13035 preserves baked-only progress timing and rolls back after awaited evaluation', async () => {
  const completed: string[] = [];
  const reading = parseIfcx(base(2), { onProgress: event => {
    if (event.percent === 100) completed.push(event.phase);
  } });
  assert.deepEqual(completed, ['parse', 'compose', 'entities', 'properties', 'geometry', 'hierarchy', 'relationships']);
  assert.deepEqual(meshWidths(await reading, 'changed'), [1, 3]);

  const model = await parseFederatedIfcx(baseLayer());
  const originalLayers = [...model.layerStack.getLayers()];
  const failure = new Error('stop after evaluation');
  const options: InternalIfcxParseOptions = {
    evaluator: { evaluate },
    onProgress: event => { if (event.phase === 'geometry' && event.percent === 100) throw failure; },
  };
  await assert.rejects(addIfcxOverlay(model, overlay(), 'rollback.ifcx', options), failure);
  assert.deepEqual(model.layerStack.getLayers(), originalLayers);
  assert.deepEqual(meshWidths(model, 'changed'), [1, 3]);
});
