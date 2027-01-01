/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { it } from 'node:test';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { uuidV5 } from '@ifc-lite/encoding';
import { parseFederatedIfcx, parseIfcx, type EvaluationFile, type EvaluationRequest, type Evaluator, type ParametricScene } from '../index.js';
import { composeIfcx } from '../composition.js';
import { IFCX_APPEARANCE, IFCX_IMAGE } from '../appearance-wire.js';
import { finalizeIfcx } from '../finalize.js';
import { ATTR, type IfcxFile, type IfcxNode } from '../types.js';
import { jcsCanonicalString } from './jcs.js';

const digest = (text: string) => `sha256-${createHash('sha256').update(text).digest('hex')}`;
const definitionJson = jcsCanonicalString({
  id: 'example.org/test/block', version: '1.0.0',
  inputs: {
    width: { scope: 'instance', type: 'length' }, depth: { type: 'length' }, finish: { scope: 'instance', type: 'material' },
  },
});
const pin = { definition: 'example.org/test/block@1.0.0', digest: digest(definitionJson) };
const key = (id: string) => `ifcxparam::value::org.example::test.block::${id}`;
const triangle = (width: number) => ({ points: [[0, 0, 0], [width, 0, 0], [0, 1, 0]], faceVertexIndices: [0, 1, 2] });
const at = (x: number) => ({ transform: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [x, 0, 0, 1]] });

/** Two blocks of one type, 10 m apart on a storey 100 m out. The first states its width, and both share the stored mesh. */
function file(extend?: (nodes: Map<string, IfcxNode>) => void): ArrayBuffer {
  const mesh = { [ATTR.MESH]: triangle(1) };
  const output = digest(jcsCanonicalString({ attributes: mesh, inherits: {} }));
  const body = uuidV5('6694cf7f-4e93-5e1a-b699-8a6a365d411b', `baked/${output}`);
  const derived = { inputsHash: digest('other'), sourceHash: digest('stored'), evaluator: 'fixture@1.0.0', outputDigest: { Body: output } };
  const block = (path: string, x: number, attributes: Record<string, unknown>, children = {}): IfcxNode => ({
    path, inherits: { buildingElementProxyType: 'type' }, children: { Body: body, ...children },
    attributes: { [ATTR.CLASS]: { code: 'IfcBuildingElementProxy' }, [ATTR.TRANSFORM]: at(x), 'ifcxparam::derived': derived, ...attributes },
  });
  const list: IfcxNode[] = [
    { path: 'project', attributes: { [ATTR.CLASS]: { code: 'IfcProject' } }, children: { storey: 'storey', [`definition:${pin.digest.slice(7)}`]: 'definition' } },
    { path: 'definition', attributes: { 'ifcxparam::definition': definitionJson } },
    { path: 'storey', attributes: { [ATTR.CLASS]: { code: 'IfcBuildingStorey' }, [ATTR.TRANSFORM]: at(100) }, children: { first: 'first', second: 'second', wall: 'wall' } },
    { path: 'oak', attributes: { [ATTR.MATERIAL]: { code: 'Oak' } } },
    { path: 'type', attributes: { [ATTR.CLASS]: { code: 'IfcBuildingElementProxyType' }, 'bsi::ifc::prop::Name': 'B1', 'ifcxparam::ref': pin,
      'ifcxparam::row': 'B1', 'ifcxparam::catalog': { package: 'example.org/test/rows@1.0.0', digest: digest('rows') },
      [key('width')]: 1, [key('depth')]: 0.5 } },
    block('first', 0, { [key('width')]: 2, [key('finish')]: { ref: 'oak' } }, { Detail: 'detail' }),
    block('second', 10, {}),
    { path: 'detail', attributes: { [ATTR.MESH]: triangle(7) } },
    { path: 'wall', attributes: { [ATTR.CLASS]: { code: 'IfcWall' }, [ATTR.MESH]: triangle(5) } },
    { path: body, attributes: { ...mesh, 'ifcxparam::baked': { outputDigest: output } } },
  ];
  const nodes = new Map(list.map(node => [node.path, node]));
  extend?.(nodes);
  return new TextEncoder().encode(JSON.stringify({ header: { ifcxVersion: 'ifcx_alpha' }, data: [...nodes.values()] })).buffer;
}

/** Answers with a triangle as wide as the input says, and keeps what it was asked. */
function recorder(answer?: Awaited<ReturnType<Evaluator['evaluate']>>) {
  const requests: EvaluationRequest[] = [];
  const released: EvaluationFile[] = [];
  const evaluator: Evaluator = {
    evaluate: async request => {
      requests.push(request);
      const { width } = JSON.parse(request.valuesJson) as { width: number };
      return answer ?? {
        status: 'ok', sourceHash: digest(`source ${width}`), records: { representations: { Body: [{}] } },
        meshes: [{ name: 'Body', positions: new Float64Array([0, 0, 0, width, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) }],
      };
    },
    release: source => { released.push(source); },
  };
  return { evaluator, requests, released };
}

async function open(extend?: Parameters<typeof file>[0]) {
  const model = await parseIfcx(file(extend), { retainParametric: true });
  assert.ok(model.parametric);
  const id = (path: string) => model.pathToId.get(path)!;
  return { model, scene: model.parametric, id };
}

async function reach(scene: ParametricScene, id: number, own: Record<string, unknown>, evaluator: Evaluator) {
  const result = await scene.evaluate(id, own, evaluator);
  assert.equal(result.status, 'ok', JSON.stringify(result));
  return result.meshes.map(mesh => Math.max(...mesh.positions.filter((_, i) => i % 3 === 0))).sort((a, b) => a - b);
}

it('ifcx-param#95 only an opted-in parametric parse keeps the original file for a draft', async () => {
  assert.equal((await parseIfcx(file(), { retainDraftSource: true })).draftSource, undefined);
  assert.equal((await open()).model.draftSource, undefined);
  const options = { retainParametric: true, retainDraftSource: true };
  const plain = file(nodes => { for (const path of ['first', 'second']) nodes.delete(path); });
  assert.equal((await parseIfcx(plain, options)).draftSource, undefined);
  const { draftSource } = await parseIfcx(file(), options);
  const second = draftSource?.data.find(node => node.path === 'second');
  assert.equal(second?.inherits?.buildingElementProxyType, 'type');
  assert.equal(second?.attributes?.[key('width')], undefined, 'inherited width stays on the type');
  assert.equal(draftSource?.data.find(node => node.path === 'type')?.attributes?.[key('width')], 1);
});

it('ifcx-param#95 a parse keeps its parametric occurrences only when asked, and nothing for a file without one', async () => {
  assert.equal((await parseIfcx(file())).parametric, undefined);
  const plain = await parseIfcx(file(nodes => { for (const path of ['first', 'second']) nodes.delete(path); }), { retainParametric: true });
  assert.equal(plain.parametric, undefined);
  const { scene, id } = await open();
  assert.deepEqual([...scene.expressIds].sort(), [id('first'), id('second')].sort());
  assert.deepEqual(scene.types, [{
    path: 'type', name: 'B1', definition: pin, row: 'B1',
    catalog: { package: 'example.org/test/rows@1.0.0', digest: digest('rows') },
    values: Object.assign(Object.create(null), { width: 1, depth: 0.5 }),
  }]);
  const first = scene.occurrence(id('first'))!;
  assert.deepEqual({ ...first.values }, { width: 2, depth: 0.5, finish: { ref: 'oak' } });
  assert.deepEqual([...first.own].sort(), ['finish', 'width']);
  assert.equal(first.type, scene.types[0]);
  assert.equal(first.definitionJson, definitionJson);
  assert.equal(first.fault, undefined);
  assert.equal(scene.materialName('oak'), 'Oak');
  assert.equal(scene.occurrence(id('wall')), undefined);
});

it('ifcx-param#95 evaluates one occurrence where the file places it, with its authored parts and nothing else', async () => {
  const { model, scene, id } = await open();
  const { evaluator, requests, released } = recorder();
  const before = model.meshes.map(mesh => [...mesh.positions]);
  assert.deepEqual(await reach(scene, id('first'), { width: 3 }, evaluator), [103, 107]);
  assert.deepEqual(await reach(scene, id('second'), { width: 4 }, evaluator), [114]);
  // Without a value of its own, the occurrence has the one of its type again.
  assert.deepEqual(await reach(scene, id('first'), {}, evaluator), [101, 107]);
  assert.deepEqual(requests.map(request => JSON.parse(request.valuesJson)), [{ width: 3, depth: 0.5 }, { width: 4, depth: 0.5 }, { width: 1, depth: 0.5 }]);
  const sent = JSON.parse(requests[0].nodesJson) as Record<string, { attributes: Record<string, unknown> }>;
  assert.deepEqual(Object.keys(sent).sort(), ['first', 'type']);
  assert.equal(sent.first.attributes[key('width')], 3);
  assert.equal(Object.hasOwn(sent.first.attributes, key('depth')), false, 'a value of the type is not stated by the occurrence');
  assert.deepEqual(released, requests.map(request => request.file));
  assert.equal(new Set(released).size, 3, 'each evaluation has its own time');
  assert.deepEqual(model.meshes.map(mesh => [...mesh.positions]), before);
  assert.deepEqual({ ...scene.occurrence(id('first'))!.values }, { width: 2, depth: 0.5, finish: { ref: 'oak' } });
});

it('ifcx-param#95 an overlay is part of what is evaluated', async () => {
  const overlay = new TextEncoder().encode(JSON.stringify({
    header: { ifcxVersion: 'ifcx_alpha' }, data: [{ path: 'storey', attributes: { [ATTR.TRANSFORM]: at(200) } }],
  })).buffer;
  const model = await parseFederatedIfcx([{ name: 'base', buffer: file() }, { name: 'overlay', buffer: overlay }], {
    retainParametric: true, knownIds: new Map([['second', 42]]),
  });
  assert.ok(model.parametric);
  assert.equal(model.parametric.occurrence(42)?.path, 'second');
  assert.deepEqual(await reach(model.parametric, 42, { width: 4 }, recorder().evaluator), [214]);
});

it('ifcx-param#95 a width edit can retain the occurrence finish without overriding the type depth', async () => {
  const { scene, id } = await open();
  const first = scene.occurrence(id('first'))!;
  const own = Object.fromEntries([...first.own].map(input => [input, first.values[input]]));
  const { evaluator, requests } = recorder();
  assert.deepEqual(await reach(scene, first.expressId, { ...own, width: 0.9 }, evaluator), [Math.fround(100.9), 107]);
  assert.deepEqual(JSON.parse(requests[0].valuesJson), { width: 0.9, depth: 0.5, finish: { ref: 'oak' } });
  const sent = JSON.parse(requests[0].nodesJson) as Record<string, { attributes: Record<string, unknown> }>;
  assert.equal(Object.hasOwn(sent.first.attributes, key('depth')), false);
});

it('ifcx-param#95 refuses undeclared preview inputs before dispatch, including Object prototype names', async () => {
  const { scene, id } = await open();
  const { evaluator, requests } = recorder();
  for (const input of ['widht', 'constructor', '__proto__']) {
    const result = await scene.evaluate(id('first'), { width: 3, [input]: 0.9 }, evaluator);
    assert.equal(result.status, 'failed');
    assert.equal(result.message, `Undeclared parametric input key ${input}`);
  }
  assert.equal(requests.length, 0);
});

it('ifcx-param#95 reports the same bake profile conflict before and during a preview', async () => {
  for (const representations of [[], ['Body', 'Clearance']]) {
    const { scene, id } = await open(nodes => {
      nodes.set('other', {
        path: 'other', children: { shared: 'first' },
        attributes: { [ATTR.CLASS]: { code: 'IfcProject' }, 'ifcxparam::bakeProfile': { representations } },
      });
    });
    const first = scene.occurrence(id('first'))!;
    assert.equal(first.fault?.code, 'profileConflict');
    const { evaluator, requests } = recorder();
    assert.deepEqual(await scene.evaluate(first.expressId, {}, evaluator), { status: 'failed', ...first.fault });
    assert.equal(requests.length, 0);
    assert.equal(scene.occurrence(id('second'))!.fault, undefined);
    assert.deepEqual(await reach(scene, id('second'), {}, evaluator), [111]);
  }
});

it('ifcx-param#95 passes on what the evaluator could not do, and refuses what it must not be asked', async () => {
  const { scene, id } = await open();
  const pending = { status: 'pending', message: 'later', code: 'limitFuel' } as const;
  const limited = recorder(pending);
  assert.deepEqual(await scene.evaluate(id('first'), { width: 3 }, limited.evaluator), pending);
  assert.equal(limited.released.length, 1);
  assert.equal(limited.released[0], limited.requests[0].file);
  const asked = recorder();
  const locked = await scene.evaluate(id('first'), { depth: 1 }, asked.evaluator);
  assert.deepEqual([locked.status, 'code' in locked && locked.code], ['failed', 'typeOverride']);
  assert.equal(asked.requests.length, 0);
  const envelope = recorder({
    status: 'ok', sourceHash: digest('x'), records: {},
    meshes: [{ name: 'Clearance.front', positions: new Float64Array(9), indices: new Uint32Array([0, 1, 2]) }],
  });
  const profile = await scene.evaluate(id('first'), { width: 3 }, envelope.evaluator);
  assert.deepEqual([profile.status, 'code' in profile && profile.code], ['failed', 'profile']);
});

it('ifcx-param#95 says why an occurrence cannot be evaluated', async () => {
  const { scene, id } = await open(nodes => { nodes.delete('definition'); delete nodes.get('project')!.children![`definition:${pin.digest.slice(7)}`]; });
  const { fault, definitionJson: json } = scene.occurrence(id('first'))!;
  assert.deepEqual([fault?.code, json], ['unresolved', undefined]);
  const result = await scene.evaluate(id('first'), { width: 3 }, recorder().evaluator);
  assert.deepEqual([result.status, 'code' in result && result.code], ['failed', 'unresolved']);
});

it('ifcx-param#95 a requested Clearance cannot replace Body when representation records are absent', async () => {
  const { scene, id } = await open(nodes => {
    const json = jcsCanonicalString({ ...JSON.parse(definitionJson), interface: { envelopes: { front: {} } } });
    const updated = { ...pin, digest: digest(json) };
    const project = nodes.get('project')!;
    project.attributes!['ifcxparam::bakeProfile'] = { representations: ['Body', 'Clearance'] };
    project.children = { storey: 'storey', [`definition:${updated.digest.slice(7)}`]: 'definition' };
    nodes.get('definition')!.attributes!['ifcxparam::definition'] = json;
    nodes.get('type')!.attributes!['ifcxparam::ref'] = updated;
  });
  const clearance = { name: 'Clearance.front', positions: new Float64Array(9), indices: new Uint32Array([0, 1, 2]) };
  const answer = { status: 'ok', sourceHash: digest('changed'), records: {}, meshes: [clearance] } as const;
  const partial = recorder(answer);
  const result = await scene.evaluate(id('first'), { width: 3 }, partial.evaluator);
  assert.deepEqual(partial.requests[0].profile, ['Body', 'Clearance']);
  assert.deepEqual([result.status, 'code' in result && result.code], ['failed', 'profile']);
  const full = recorder({ ...answer, meshes: [{ ...clearance, name: 'Body' }, clearance] });
  assert.equal((await scene.evaluate(id('first'), { width: 3 }, full.evaluator)).status, 'ok');
});

it('ifcx-param#95 retained sources still identify the author of an input and preserve null opinions', async () => {
  const { scene, id } = await open(nodes => {
    const type = nodes.get('type')!;
    type.inherits = { base: 'base' };
    delete type.attributes![key('width')];
    nodes.set('base', { path: 'base', attributes: { [key('width')]: 1, 'example::tag': 'old' } });
    type.attributes!['example::tag'] = null;
    nodes.get('first')!.attributes!['example::other'] = null;
  });
  const { evaluator, requests } = recorder();
  assert.deepEqual(await reach(scene, id('first'), {}, evaluator), [101, 107]);
  const sent = JSON.parse(requests[0].nodesJson) as Record<string, { attributes: Record<string, unknown> }>;
  assert.equal(sent.base.attributes[key('width')], 1);
  assert.equal(Object.hasOwn(sent.type.attributes, key('width')), false);
  assert.equal(sent.type.attributes['example::tag'], null);
  assert.equal(sent.first.attributes['example::other'], null);
});

it('ifcx-param#95 a missing type remains missing in the retained scene', async () => {
  const { scene, id } = await open(nodes => {
    nodes.delete('type');
    nodes.get('first')!.attributes!['ifcxparam::ref'] = pin;
  });
  assert.equal(scene.occurrence(id('first'))?.fault?.code, 'inheritsMissing');
});

it('ifcx-param#95 retaining a wide occurrence does not pass its children as function arguments', async () => {
  const buffer = file();
  const composed = composeIfcx(JSON.parse(new TextDecoder().decode(buffer)) as IfcxFile);
  const first = composed.get('first')!;
  const detail = composed.get('detail')!;
  detail.attributes.delete(ATTR.MESH);
  for (let i = 0; i < 150_000; i++) first.children.set(String(i), detail);
  const model = await finalizeIfcx(composed, buffer.byteLength, performance.now(), { retainParametric: true });
  assert.equal(model.parametric?.occurrence(model.pathToId.get('first')!)?.path, 'first');
});

it('ifcx-param#95 lets go of the rest of the file, which can be large', async () => {
  setFlagsFromString('--expose_gc');
  const gc = runInNewContext('gc') as () => void;
  /** Keep only the parametric scene from the parser's actual extraction step. */
  async function retain() {
    const buffer = file(nodes => {
      // Both occurrences override this edge. Neither the type nor the image should retain the wall.
      nodes.get('type')!.children = { Body: 'wall' };
      nodes.get('first')!.attributes![IFCX_APPEARANCE] = { image: { ref: 'image' } };
      nodes.set('image', { path: 'image', attributes: { [IFCX_IMAGE]: {} }, children: { unused: 'wall' } });
    });
    const composed = composeIfcx(JSON.parse(new TextDecoder().decode(buffer)) as IfcxFile);
    const { parametric: scene, pathToId: ids } = await finalizeIfcx(composed, buffer.byteLength, performance.now(), { retainParametric: true });
    assert.ok(scene);
    const held = {
      wall: new WeakRef(composed.get('wall')!), type: new WeakRef(composed.get('type')!), image: new WeakRef(composed.get('image')!),
      composed: new WeakRef(composed), ids: new WeakRef(ids),
    };
    return { scene, first: ids.get('first')!, held };
  }
  const { scene, first, held } = await retain();
  for (let i = 0; i < 10; i++) {
    await new Promise(resolve => setTimeout(resolve, 0));
    gc();
  }
  assert.deepEqual(Object.entries(held).filter(([, ref]) => ref.deref()).map(([name]) => name), []);
  assert.deepEqual(await reach(scene, first, { width: 3 }, recorder().evaluator), [103, 107]);
});

it('ifcx-param#95 says before any change that a child the file does not mark as evaluated is in the way', async () => {
  const { scene, id } = await open(nodes => {
    const first = nodes.get('first')!;
    nodes.set('first', { ...first, children: { ...first.children, Body: 'detail' } });
  });
  assert.deepEqual([scene.occurrence(id('first'))!.fault?.code, scene.occurrence(id('second'))!.fault], ['authoredChild', undefined]);
  const asked = recorder();
  const result = await scene.evaluate(id('first'), { width: 3 }, asked.evaluator);
  assert.deepEqual([result.status, 'code' in result && result.code, asked.requests.length], ['failed', 'authoredChild', 0]);
});

it('ifcx-param#95 previews with Body by default and refuses a mismatched evaluator profile', async () => {
  const { scene, id } = await open(nodes => {
    nodes.get('project')!.attributes!['ifcxparam::bakeProfile'] = { representations: ['Clearance'] };
  });
  const asked = recorder({
    status: 'ok', sourceHash: digest('changed'), bakeProfileDigest: digest('wrong profile'), records: {},
    meshes: [{ name: 'Body', positions: new Float64Array(9), indices: new Uint32Array([0, 1, 2]) }],
  });
  const result = await scene.evaluate(id('first'), { width: 3 }, asked.evaluator);
  assert.deepEqual(asked.requests[0].profile, ['Body']);
  assert.deepEqual([result.status, 'code' in result && result.code], ['failed', 'profile']);
});

it('applies material node colour and opacity to newly-appearing parts during live preview', async () => {
  const { scene, id } = await open(nodes => {
    nodes.set('glass', {
      path: 'glass',
      attributes: { [ATTR.MATERIAL]: { code: 'Glass' }, [ATTR.DIFFUSE_COLOR]: [0.7, 0.85, 0.9], [ATTR.OPACITY]: 0.25 },
    });
  });
  const asked = recorder({
    status: 'ok',
    sourceHash: digest('with-glass'),
    records: {
      representations: {
        Body: [
          { part: 'frame', material: { ref: 'oak' } },
          { part: 'glass', material: { ref: 'glass' } },
        ],
      },
    },
    meshes: [
      { name: 'Body.frame', positions: new Float64Array([0, 0, 0, 2, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) },
      { name: 'Body.glass', positions: new Float64Array([0, 0, 0, 4, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) },
    ],
  });
  const result = await scene.evaluate(id('first'), { width: 2 }, asked.evaluator);
  assert.equal(result.status, 'ok');
  const glassMesh = result.meshes.find(mesh => Math.max(...mesh.positions.filter((_, i) => i % 3 === 0)) === 104);
  assert.ok(glassMesh);
  assert.deepEqual(glassMesh.color, [0.7, 0.85, 0.9, 0.25]);
});

it('clears stale translucent material when live preview switches to an unstyled code-only material', async () => {
  const { scene, id } = await open(nodes => {
    nodes.set('mat-red', {
      path: 'mat-red',
      attributes: { [ATTR.MATERIAL]: { code: 'Red' }, [ATTR.DIFFUSE_COLOR]: [1, 0, 0], [ATTR.OPACITY]: 0.3 },
    });
    const first = nodes.get('first')!;
    const bodyPath = first.children!.Body;
    assert.equal(typeof bodyPath, 'string');
    const bodyNode = nodes.get(bodyPath as string)!;
    const meshAttrs = { [ATTR.MESH]: bodyNode.attributes![ATTR.MESH] };
    const redInherits = { material: 'mat-red' };
    const redOutput = digest(jcsCanonicalString({ attributes: meshAttrs, inherits: redInherits }));
    const redPath = uuidV5('6694cf7f-4e93-5e1a-b699-8a6a365d411b', `baked/${redOutput}`);
    nodes.set(redPath, {
      path: redPath,
      inherits: redInherits,
      attributes: { ...meshAttrs, 'ifcxparam::baked': { outputDigest: redOutput } },
    });
    first.children = { ...first.children, Body: redPath };
    first.attributes = {
      ...first.attributes,
      'ifcxparam::derived': {
        ...(first.attributes!['ifcxparam::derived'] as Record<string, unknown>),
        outputDigest: { Body: redOutput },
      },
    };
  });
  // Switch to `oak`, which has `bsi::ifc::material` (`Oak`) and no diffuseColor/opacity.
  const asked = recorder({
    status: 'ok',
    sourceHash: digest('switched-to-plain-oak'),
    records: { representations: { Body: [{ material: { ref: 'oak' } }] } },
    meshes: [{ name: 'Body', positions: new Float64Array([0, 0, 0, 2, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) }],
  });
  const result = await scene.evaluate(id('first'), { width: 2, finish: { ref: 'oak' } }, asked.evaluator);
  assert.equal(result.status, 'ok');
  const bodyMesh = result.meshes.find(mesh => Math.max(...mesh.positions.filter((_, i) => i % 3 === 0)) === 102);
  assert.ok(bodyMesh);
  assert.deepEqual(bodyMesh.color, [0.8, 0.8, 0.8, 1]);

  // Legacy evaluator omitting representation records preserves stored translucent red in live preview too.
  const legacyAsked = recorder({
    status: 'ok',
    sourceHash: digest('legacy-width-only'),
    records: {},
    meshes: [{ name: 'Body', positions: new Float64Array([0, 0, 0, 2, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) }],
  });
  const legacyResult = await scene.evaluate(id('first'), { width: 2 }, legacyAsked.evaluator);
  assert.equal(legacyResult.status, 'ok');
  const legacyBody = legacyResult.meshes.find(mesh => Math.max(...mesh.positions.filter((_, i) => i % 3 === 0)) === 102);
  assert.ok(legacyBody);
  assert.deepEqual(legacyBody.color, [1, 0, 0, 0.3]);
});

it('preserves composed appearance including inherited template null masks across unchanged and switched material refs', async () => {
  const { scene, id } = await open(nodes => {
    nodes.set('mat-tint', {
      path: 'mat-tint',
      attributes: { [ATTR.MATERIAL]: { code: 'Tint' }, [ATTR.DIFFUSE_COLOR]: [0.2, 0.6, 0.9], [ATTR.OPACITY]: 0.7 },
    });
    nodes.set('mat-bronze', {
      path: 'mat-bronze',
      attributes: { [ATTR.MATERIAL]: { code: 'Bronze' }, [ATTR.DIFFUSE_COLOR]: [0.4, 0.3, 0.2], [ATTR.OPACITY]: 0.5 },
    });
    nodes.set('mask-opacity', {
      path: 'mask-opacity',
      attributes: { [ATTR.OPACITY]: null },
    });
    const first = nodes.get('first')!;
    const bodyPath = first.children!.Body;
    assert.equal(typeof bodyPath, 'string');
    const bodyNode = nodes.get(bodyPath as string)!;
    const meshAttrs = { [ATTR.MESH]: bodyNode.attributes![ATTR.MESH] };
    const inherits = { material: 'mat-tint', zMask: 'mask-opacity' };
    const out = digest(jcsCanonicalString({ attributes: meshAttrs, inherits }));
    const path = uuidV5('6694cf7f-4e93-5e1a-b699-8a6a365d411b', `baked/${out}`);
    nodes.set(path, { path, inherits, attributes: { ...meshAttrs, 'ifcxparam::baked': { outputDigest: out } } });
    first.children = { ...first.children, Body: path };
    first.attributes = {
      ...first.attributes,
      'ifcxparam::derived': { ...(first.attributes!['ifcxparam::derived'] as Record<string, unknown>), outputDigest: { Body: out } },
    };
  });
  const evalMat = async (ref: string) => {
    const asked = recorder({
      status: 'ok',
      sourceHash: digest(`eval-${ref}`),
      records: { representations: { Body: [{ material: { ref } }] } },
      meshes: [{ name: 'Body', positions: new Float64Array([0, 0, 0, 2, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) }],
    });
    const result = await scene.evaluate(id('first'), { width: 2 }, asked.evaluator);
    assert.equal(result.status, 'ok');
    const bodyMesh = result.meshes.find(mesh => Math.max(...mesh.positions.filter((_, i) => i % 3 === 0)) === 102);
    assert.ok(bodyMesh);
    return bodyMesh.color;
  };
  // Unchanged ref keeps alpha 1; switched ref takes new RGB [0.4, 0.3, 0.2] while zMask still masks opacity to 1.
  assert.deepEqual(await evalMat('mat-tint'), [0.2, 0.6, 0.9, 1]);
  assert.deepEqual(await evalMat('mat-bronze'), [0.4, 0.3, 0.2, 1]);
});

it('matches inheritance precedence for later template overrides and earlier null masks across material switches', async () => {
  const setupWith = (inherits: Record<string, string>) => open(nodes => {
    nodes.set('mat-tint', {
      path: 'mat-tint',
      attributes: { [ATTR.MATERIAL]: { code: 'Tint' }, [ATTR.DIFFUSE_COLOR]: [0.2, 0.6, 0.9], [ATTR.OPACITY]: 0.7 },
    });
    nodes.set('mat-bronze', {
      path: 'mat-bronze',
      attributes: { [ATTR.MATERIAL]: { code: 'Bronze' }, [ATTR.DIFFUSE_COLOR]: [0.4, 0.3, 0.2], [ATTR.OPACITY]: 0.5 },
    });
    nodes.set('mask-opacity', { path: 'mask-opacity', attributes: { [ATTR.OPACITY]: null } });
    nodes.set('style-085', { path: 'style-085', attributes: { [ATTR.OPACITY]: 0.85 } });
    nodes.set('empty-template', { path: 'empty-template', attributes: {} });
    const first = nodes.get('first')!;
    const bodyPath = first.children!.Body;
    assert.equal(typeof bodyPath, 'string');
    const bodyNode = nodes.get(bodyPath as string)!;
    const meshAttrs = { [ATTR.MESH]: bodyNode.attributes![ATTR.MESH] };
    const out = digest(jcsCanonicalString({ attributes: meshAttrs, inherits }));
    const path = uuidV5('6694cf7f-4e93-5e1a-b699-8a6a365d411b', `baked/${out}`);
    nodes.set(path, { path, inherits, attributes: { ...meshAttrs, 'ifcxparam::baked': { outputDigest: out } } });
    first.children = { ...first.children, Body: path };
    first.attributes = {
      ...first.attributes,
      'ifcxparam::derived': { ...(first.attributes!['ifcxparam::derived'] as Record<string, unknown>), outputDigest: { Body: out } },
    };
  });
  const switchToBronze = async (inherits: Record<string, string>) => {
    const { scene, id } = await setupWith(inherits);
    const asked = recorder({
      status: 'ok',
      sourceHash: digest('switch-bronze'),
      records: { representations: { Body: [{ material: { ref: 'mat-bronze' } }] } },
      meshes: [{ name: 'Body', positions: new Float64Array([0, 0, 0, 2, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) }],
    });
    const result = await scene.evaluate(id('first'), { width: 2 }, asked.evaluator);
    assert.equal(result.status, 'ok');
    const bodyMesh = result.meshes.find(mesh => Math.max(...mesh.positions.filter((_, i) => i % 3 === 0)) === 102);
    assert.ok(bodyMesh);
    return bodyMesh.color;
  };
  // 1. Later template explicit opacity override (0.85) wins over replacement material opacity (0.5).
  assert.deepEqual(await switchToBronze({ material: 'mat-tint', zStyle: 'style-085' }), [0.4, 0.3, 0.2, 0.85]);
  // 2. Earlier null mask is overridden by replacement material opacity (0.5), even with an unrelated later template.
  assert.deepEqual(
    await switchToBronze({ aMask: 'mask-opacity', material: 'mat-tint', zOther: 'empty-template' }),
    [0.4, 0.3, 0.2, 0.5],
  );
});
