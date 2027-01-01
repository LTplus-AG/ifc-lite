/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { uuidV5 } from '@ifc-lite/encoding';
import { jcsCanonicalString } from './jcs.js';
import { createHash } from 'node:crypto';
import { it } from 'node:test';
import { addIfcxOverlay, parseFederatedIfcx, parseIfcx } from '../index.js';
import type { Evaluator, IfcxParseOptions, IfcxParseResult } from '../index.js';
import { ATTR, type IfcxNode } from '../types.js';
import type { ParamDiagnostic } from './evaluator.js';

const definitionJson = '{"id":"example.org/test/block","inputs":{"width":{"scope":"instance","type":"length"}},"version":"1.0.0"}';
const digest = (text: string) => `sha256-${createHash('sha256').update(text).digest('hex')}`;
const pin = { definition: 'example.org/test/block@1.0.0', digest: digest(definitionJson) };
const widthKey = 'ifcxparam::value::org.example::test.block::width';
const stamp = {
  inputsHash: digest(`{"attributes":{"ifcxparam::ref":${JSON.stringify(pin)},"${widthKey}":1},"v":"ifcx-param-inputs/1"}`),
  sourceHash: digest('source at width 1'),
  evaluator: 'fixture@1.0.0',
};
const triangle = { points: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faceVertexIndices: [0, 1, 2] };

function file(data: IfcxNode[]) {
  return new TextEncoder().encode(JSON.stringify({ header: { ifcxVersion: 'ifcx_alpha' }, data })).buffer;
}

function base(width = 1, includeDefinition = true, extend?: (data: IfcxNode[]) => void) {
  const children = {
    changed: 'changed',
    current: 'current',
    ...(includeDefinition ? { [`definition:${pin.digest.slice(7)}`]: 'definition' } : {}),
  };
  const occurrence = {
    inherits: { buildingElementProxyType: 'type' },
    attributes: { [ATTR.CLASS]: { code: 'IfcBuildingElementProxy' }, 'ifcxparam::derived': stamp },
  };
  const data: IfcxNode[] = [
    { path: 'project', attributes: {
      [ATTR.CLASS]: { code: 'IfcProject' },
      'ifcxparam::bakeProfile': { representations: ['Body', 'Clearance'] },
    }, children },
    { path: 'definition', attributes: { 'ifcxparam::definition': definitionJson } },
    { path: 'type', attributes: { 'ifcxparam::ref': pin, [widthKey]: 1 } },
    { path: 'changed', ...occurrence, attributes: { ...occurrence.attributes, [widthKey]: width },
      children: { Body: 'baked', Detail: 'authored' } },
    { path: 'current', ...occurrence, children: { Body: 'baked' } },
    { path: 'baked', attributes: { [ATTR.MESH]: triangle } },
    { path: 'authored', attributes: {
      [ATTR.MESH]: { ...triangle, points: [[0, 0, 0], [3, 0, 0], [0, 1, 0]] },
    } },
  ];
  extend?.(data);
  // The placement cases change stored attributes. Seal the resulting legacy
  // body before parsing so these tests exercise evaluation on a valid bake.
  const body = data.find(n => n.path === 'baked')!;
  const attributes = { ...body.attributes };
  const output = digest(jcsCanonicalString({ attributes, inherits: {} }));
  body.path = uuidV5('6694cf7f-4e93-5e1a-b699-8a6a365d411b', 'baked/' + output);
  body.attributes = { ...attributes, 'ifcxparam::baked': { outputDigest: output } };
  for (const node of data) {
    if (node.children?.Body !== 'baked') continue;
    node.children.Body = body.path;
    node.attributes = { ...node.attributes, 'ifcxparam::derived': { ...stamp, outputDigest: { Body: output } } };
  }
  return file(data);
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
  assert.deepEqual(request.profile, ['Body']);
  assert.equal(request.occurrence.node.path, 'changed');
  return {
    status: 'ok',
    sourceHash: digest('source at width 2'),
    records: {},
    meshes: [{
      name: 'Body',
      positions: new Float64Array([0, 0, 0, 2, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
    }],
  };
};

it('#13035 replaces only the stale occurrence’s baked edge across all parser entries', async () => {
  const diagnostics: ParamDiagnostic[] = [];
  const options: IfcxParseOptions = { evaluator: { evaluate }, onParamDiagnostic: d => diagnostics.push(d) };
  const single = await parseIfcx(base(2), options);
  const layers = await parseFederatedIfcx([...baseLayer(), { name: 'changed.ifcx', buffer: overlay() }], options);
  const initial = await parseFederatedIfcx(baseLayer(), options);
  const updated = await addIfcxOverlay(initial, overlay(), 'changed.ifcx', options);
  // These minimal stamps omit dependency records, even when the input hash matches.
  assert.deepEqual(diagnostics.map(d => d.code), Array(5).fill('unverified'));
  for (const model of [single, layers, updated]) {
    assert.deepEqual(meshWidths(model, 'changed'), [2, 3]);
    assert.deepEqual(meshWidths(model, 'current'), [1]);
  }
  assert.deepEqual(meshWidths(initial, 'changed'), [1, 3]);
  assert.deepEqual(meshWidths(await addIfcxOverlay(updated, file([]), 'empty.ifcx'), 'changed'), [1, 3]);
});

it('#13035 compares the stamp when reading baked-only and preserves geometry when the pin is unresolved', async () => {
  const diagnostics: ParamDiagnostic[] = [];
  const options: IfcxParseOptions = { onParamDiagnostic: d => diagnostics.push(d) };
  assert.deepEqual(meshWidths(await parseIfcx(base(2), options), 'changed'), [1, 3]);
  assert.deepEqual(diagnostics.map(({ path, status }) => [path, status]), [['changed', 'stale'], ['current', 'unverified']]);

  diagnostics.length = 0;
  const evaluateOptions: IfcxParseOptions = { ...options, evaluator: { evaluate } };
  const unresolved = await parseIfcx(base(2, false), evaluateOptions);
  assert.deepEqual(meshWidths(unresolved, 'changed'), [1, 3]);
  assert.deepEqual(diagnostics.map(({ status }) => status), ['unresolved', 'unresolved']);
});

it('#13035 keeps the baked body on evaluator rejection, pending output, or unchanged sourceHash', async () => {
  const diagnostics: ParamDiagnostic[] = [];
  const read = (evaluate: Evaluator['evaluate']) => {
    const options: IfcxParseOptions = { evaluator: { evaluate }, onParamDiagnostic: d => diagnostics.push(d) };
    return parseIfcx(base(2), options);
  };
  const rejected = await read(async () => { throw new Error('worker timeout'); });
  const pending = await read(async () => ({ status: 'pending', message: 'missing material' }));
  const unchanged = await read(async request => ({ ...await evaluate(request), sourceHash: stamp.sourceHash }));
  for (const model of [rejected, pending, unchanged]) assert.deepEqual(meshWidths(model, 'changed'), [1, 3]);
  assert.deepEqual(diagnostics.filter(d => d.code !== 'unverified'), [
    { path: 'changed', status: 'failed', message: 'worker timeout' },
    { path: 'changed', status: 'pending', message: 'missing material' },
    // ifcx-param#34: the source did not change, but the evaluated geometry is not the stored one.
    { path: 'changed', status: 'unverified', code: 'outputDigest', message: 'Evaluated geometry differs from the stored bake' },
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
  const options: IfcxParseOptions = {
    evaluator: { evaluate },
    onProgress: event => { if (event.phase === 'geometry' && event.percent === 100) throw failure; },
  };
  await assert.rejects(addIfcxOverlay(model, overlay(), 'rollback.ifcx', options), failure);
  assert.deepEqual(model.layerStack.getLayers(), originalLayers);
  assert.deepEqual(meshWidths(model, 'changed'), [1, 3]);
});

it('#13035 admits evaluated geometry through the same placement and visibility as the stored body', async () => {
  const fixture = (evaluated: boolean, visibility: string) => base(evaluated ? 2 : 1, true, data => {
    const project = data.find(node => node.path === 'project')!;
    project.attributes = {
      ...project.attributes, [ATTR.VISIBILITY]: { visibility },
      [ATTR.TRANSFORM]: { transform: [[0, 1, 0, 0], [-1, 0, 0, 0], [0, 0, 1, 0], [10, 20, 30, 1]] },
    };
    const changed = data.find(node => node.path === 'changed')!;
    changed.attributes = {
      ...changed.attributes, [ATTR.VISIBILITY]: { visibility: 'inherited' },
      [ATTR.TRANSFORM]: { transform: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [2, 3, 4, 1]] },
    };
    const baked = data.find(node => node.path === 'baked')!;
    baked.attributes = {
      ...baked.attributes, [ATTR.DIFFUSE_COLOR]: [0.2, 0.4, 0.6],
      [ATTR.TRANSFORM]: { transform: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [1, 0, 1, 1]] },
      [ATTR.MESH]: evaluated ? triangle : { ...triangle, points: [[0, 0, 0], [2, 0, 0], [0, 1, 0]] },
    };
  });
  const changedMeshes = (model: IfcxParseResult) =>
    model.meshes.filter(mesh => mesh.expressId === model.pathToId.get('changed'));
  const options: IfcxParseOptions = { evaluator: { evaluate } };
  const stored = changedMeshes(await parseIfcx(fixture(false, 'visible')));
  assert.equal(stored.length, 2);
  assert.deepEqual(Array.from(stored[0].positions), [7, 35, -23, 7, 35, -25, 6, 35, -23]);
  assert.deepEqual(changedMeshes(await parseIfcx(fixture(true, 'visible'), options)), stored);
  assert.deepEqual(changedMeshes(await parseIfcx(fixture(true, 'invisible'), options)), []);
});

it('#13035 stored visibility overrides the evaluator on a previously baked edge', async () => {
  // A stored visibility on the baked edge, such as a layer showing the envelope, wins.
  const shown: Evaluator['evaluate'] = async request => {
    const result = await evaluate(request);
    return result.status === 'ok' ? { ...result, meshes: [{ ...result.meshes[0], invisible: true }] } : result;
  };
  const override = base(2, true, data => {
    const baked = data.find(node => node.path === 'baked')!;
    baked.attributes = { ...baked.attributes, [ATTR.VISIBILITY]: { visibility: 'inherited' } };
  });
  assert.deepEqual(meshWidths(await parseIfcx(override, { evaluator: { evaluate: shown } }), 'changed'), [2, 3]);
});

it('#13035 keeps the entire shared-use group baked when either the parent or child is stale', async () => {
  // UUIDv5(identity namespace, "changed/leaf/left/handle/sash1").
  const childPath = 'b05ef677-48da-5b15-9476-c9ea34645d29';
  for (const [parentWidth, childWidth] of [[2, 1], [1, 2], [2, 2]]) {
    const buffer = base(parentWidth, true, data => {
      const parent = data.find(node => node.path === 'changed')!;
      parent.children = { ...parent.children, 'leaf:left~handle:sash1': childPath };
      data.push({
        path: childPath,
        attributes: { ...parent.attributes, 'ifcxparam::ref': pin, [widthKey]: childWidth },
        children: { Body: 'baked' },
      });
    });
    const diagnostics: ParamDiagnostic[] = [];
    const requests: string[] = [];
    const model = await parseIfcx(buffer, {
      onParamDiagnostic: diagnostic => diagnostics.push(diagnostic),
      evaluator: { evaluate: request => {
        requests.push(request.occurrence.node.path);
        return evaluate(request);
      } },
    });
    assert.deepEqual(requests, []);
    assert.deepEqual(meshWidths(model, 'changed'), [1, 3]);
    assert.deepEqual(meshWidths(model, childPath), [1]);
    const stale = [parentWidth === 2 ? 'changed' : '', childWidth === 2 ? childPath : ''].filter(Boolean);
    assert.deepEqual(diagnostics.filter(d => d.code !== 'unverified').map(({ path, status }) => [path, status]).sort(), stale.sort().map(path => [path, 'pending']));
  }
});

it('#13035 diagnoses malformed evaluator results and keeps the baked edge', async () => {
  const diagnostics: ParamDiagnostic[] = [];
  for (const result of [undefined, { status: 'ok', sourceHash: 'changed', records: {} }]) {
    const model = await parseIfcx(base(2), {
      // @ts-expect-error A JavaScript evaluator can return a malformed result.
      evaluator: { evaluate: async () => result },
      onParamDiagnostic: diagnostic => diagnostics.push(diagnostic),
    });
    assert.deepEqual(meshWidths(model, 'changed'), [1, 3]);
  }
  assert.deepEqual(diagnostics.filter(d => d.code !== 'unverified'), Array(2).fill({
    path: 'changed', status: 'failed', message: 'Invalid IFCX evaluator result',
  }));
});

it('ifcx-param#95 keeps the stored geometry when the evaluator used another profile', async () => {
  for (const sourceHash of [stamp.sourceHash, digest('changed')]) {
    const model = await parseIfcx(base(2), { evaluator: { evaluate: async request => ({
      ...await evaluate(request), sourceHash, bakeProfileDigest: digest('another profile'),
    }) } });
    assert.deepEqual(meshWidths(model, 'changed'), [1, 3]);
    assert.deepEqual(model.paramDiagnostics?.filter(d => d.path === 'changed').map(d => [d.status, d.code]), [['failed', 'profile']]);
  }
});

it('resolves material colour and opacity from recorded material refs for new and switched evaluated parts', async () => {
  const ceramicBodyAttrs = { [ATTR.MESH]: triangle };
  const ceramicInherits = { material: 'mat-ceramic' };
  const ceramicOutput = digest(jcsCanonicalString({ attributes: ceramicBodyAttrs, inherits: ceramicInherits }));
  const ceramicPath = uuidV5('6694cf7f-4e93-5e1a-b699-8a6a365d411b', `baked/${ceramicOutput}`);
  const buffer = file([
    {
      path: 'project',
      attributes: {
        [ATTR.CLASS]: { code: 'IfcProject' },
        'ifcxparam::bakeProfile': { representations: ['Body'] },
      },
      children: { changed: 'changed', [`definition:${pin.digest.slice(7)}`]: 'definition' },
    },
    { path: 'definition', attributes: { 'ifcxparam::definition': definitionJson } },
    { path: 'type', attributes: { 'ifcxparam::ref': pin, [widthKey]: 1 } },
    { path: 'mat-ceramic', attributes: { [ATTR.MATERIAL]: { code: 'Ceramic' }, [ATTR.DIFFUSE_COLOR]: [0.95, 0.94, 0.92] } },
    { path: 'mat-water', attributes: { [ATTR.MATERIAL]: { code: 'Water' }, [ATTR.DIFFUSE_COLOR]: [0.1, 0.5, 0.8], [ATTR.OPACITY]: 0.35 } },
    { path: 'mat-slate', attributes: { [ATTR.MATERIAL]: { code: 'Slate' }, [ATTR.DIFFUSE_COLOR]: [0.15, 0.16, 0.18] } },
    {
      path: 'changed',
      inherits: { buildingElementProxyType: 'type' },
      attributes: {
        [ATTR.CLASS]: { code: 'IfcBuildingElementProxy' },
        [widthKey]: 2,
        'ifcxparam::derived': { ...stamp, outputDigest: { 'Body.ceramic': ceramicOutput } },
      },
      children: { 'Body.ceramic': ceramicPath, Detail: 'authored' },
    },
    {
      path: ceramicPath,
      inherits: ceramicInherits,
      attributes: { ...ceramicBodyAttrs, 'ifcxparam::baked': { outputDigest: ceramicOutput } },
    },
    { path: 'authored', attributes: { [ATTR.MESH]: { ...triangle, points: [[0, 0, 0], [3, 0, 0], [0, 1, 0]] } } },
  ]);
  const model = await parseIfcx(buffer, {
    evaluator: {
      evaluate: async () => ({
        status: 'ok',
        sourceHash: digest('water-and-slate'),
        records: {
          representations: {
            Body: [
              { part: 'ceramic', material: { ref: 'mat-slate' } },
              { part: 'water', material: { ref: 'mat-water' } },
            ],
          },
        },
        meshes: [
          { name: 'Body.ceramic', positions: new Float64Array([0, 0, 0, 2, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) },
          { name: 'Body.water', positions: new Float64Array([0, 0, 0, 4, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) },
        ],
      }),
    },
  });
  const changedId = model.pathToId.get('changed');
  const evaluated = model.meshes
    .filter(mesh => mesh.expressId === changedId)
    .map(mesh => ({ width: Math.max(...mesh.positions.filter((_, i) => i % 3 === 0)), color: mesh.color }))
    .sort((a, b) => a.width - b.width);
  // Width 2: switched from mat-ceramic to mat-slate; Width 3: authored child; Width 4: new Body.water part.
  assert.deepEqual(evaluated[0], { width: 2, color: [0.15, 0.16, 0.18, 1] });
  assert.deepEqual(evaluated[2], { width: 4, color: [0.1, 0.5, 0.8, 0.35] });
});

it('clears stale material on unstyled switch, preserves own overrides/null masks, and isolates non-leaf replacements', async () => {
  const redAttrs = { [ATTR.MESH]: triangle };
  const redInherits = { material: 'mat-red' };

  const buildModel = (extraBake: Partial<IfcxNode>, extraNodes: IfcxNode[] = []) => {
    const rawAttrs: Record<string, unknown> = { ...redAttrs, ...extraBake.attributes };
    const redOutput = digest(jcsCanonicalString({ attributes: rawAttrs, inherits: redInherits }));
    const redPath = uuidV5('6694cf7f-4e93-5e1a-b699-8a6a365d411b', `baked/${redOutput}`);
    return file([
      {
        path: 'project',
        attributes: { [ATTR.CLASS]: { code: 'IfcProject' }, 'ifcxparam::bakeProfile': { representations: ['Body'] } },
        children: { changed: 'changed', [`definition:${pin.digest.slice(7)}`]: 'definition' },
      },
      { path: 'definition', attributes: { 'ifcxparam::definition': definitionJson } },
      { path: 'type', attributes: { 'ifcxparam::ref': pin, [widthKey]: 1 } },
      { path: 'mat-red', attributes: { [ATTR.MATERIAL]: { code: 'Red' }, [ATTR.DIFFUSE_COLOR]: [1, 0, 0], [ATTR.OPACITY]: 0.3 } },
      { path: 'mat-plain', attributes: { [ATTR.MATERIAL]: { code: 'Plain' } } },
      {
        path: 'changed',
        inherits: { buildingElementProxyType: 'type' },
        attributes: {
          [ATTR.CLASS]: { code: 'IfcBuildingElementProxy' },
          [widthKey]: 2,
          'ifcxparam::derived': { ...stamp, outputDigest: { Body: redOutput } },
        },
        children: { Body: redPath },
      },
      {
        path: redPath,
        inherits: redInherits,
        attributes: { ...rawAttrs, 'ifcxparam::baked': { outputDigest: redOutput } },
        ...(extraBake.children ? { children: extraBake.children } : {}),
      },
      ...extraNodes,
    ]);
  };

  const evalWith = (materialRef: string): IfcxParseOptions => ({
    evaluator: {
      evaluate: async () => ({
        status: 'ok',
        sourceHash: digest(`eval-${materialRef}`),
        records: { representations: { Body: [{ material: { ref: materialRef } }] } },
        meshes: [{ name: 'Body', positions: new Float64Array([0, 0, 0, 2, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) }],
      }),
    },
  });

  // 1. Switch from translucent red to unstyled material clears colour and opacity.
  const unstyled = await parseIfcx(buildModel({}), evalWith('mat-plain'));
  assert.deepEqual(unstyled.meshes[0].color, [0.8, 0.8, 0.8, 1]);

  // 2. Authored presentation override on baked child survives a material switch.
  const overridden = await parseIfcx(
    buildModel({ attributes: { [ATTR.DIFFUSE_COLOR]: [0.2, 0.4, 0.6], [ATTR.OPACITY]: 0.9 } }),
    evalWith('mat-plain'),
  );
  assert.deepEqual(overridden.meshes[0].color, [0.2, 0.4, 0.6, 0.9]);

  // 3. Explicit null mask on baked child stays masked even when material is unchanged.
  const masked = await parseIfcx(
    buildModel({ attributes: { [ATTR.DIFFUSE_COLOR]: null, [ATTR.OPACITY]: null } }),
    evalWith('mat-red'),
  );
  assert.deepEqual(masked.meshes[0].color, [0.8, 0.8, 0.8, 1]);

  // 4. Non-leaf bake switching to unstyled material does not leak old red into replacement,
  //    while retained nested product keeps the old red presentation.
  const nonLeaf = await parseIfcx(
    buildModel(
      { children: { Nested: 'nested' } },
      [{ path: 'nested', attributes: { [ATTR.CLASS]: { code: 'IfcBuildingElementProxy' }, [ATTR.MESH]: { ...triangle, points: [[0, 0, 0], [5, 0, 0], [0, 1, 0]] } } }],
    ),
    evalWith('mat-plain'),
  );
  const byWidth = nonLeaf.meshes
    .map(m => ({ width: Math.max(...m.positions.filter((_, i) => i % 3 === 0)), color: m.color }))
    .sort((a, b) => a.width - b.width);
  assert.deepEqual(byWidth, [
    { width: 2, color: [0.8, 0.8, 0.8, 1] },
    { width: 5, color: [1, 0, 0, 0.3] },
  ]);

  // 5. Legacy evaluator returning records: {} (no representations) preserves stored red appearance.
  const legacy = await parseIfcx(buildModel({}), {
    evaluator: {
      evaluate: async () => ({
        status: 'ok',
        sourceHash: digest('eval-legacy'),
        records: {},
        meshes: [{ name: 'Body', positions: new Float64Array([0, 0, 0, 2, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) }],
      }),
    },
  });
  assert.deepEqual(legacy.meshes[0].color, [1, 0, 0, 0.3]);

  // 6. Malformed material.ref pointing to a non-material node (e.g. a green IfcWall) is ignored.
  const malformedRef = await parseIfcx(
    buildModel({}, [{ path: 'green-wall', attributes: { [ATTR.CLASS]: { code: 'IfcWall' }, [ATTR.DIFFUSE_COLOR]: [0, 1, 0] } }]),
    evalWith('green-wall'),
  );
  assert.deepEqual(malformedRef.meshes[0].color, [0.8, 0.8, 0.8, 1]);
});
