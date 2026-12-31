/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// The status a reader reports for a stored bake it did not evaluate, and the
// verifier behind it (ifcx-param#34, M1a). Driven through the parser entries.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { it } from 'node:test';
import { uuidV5 } from '@ifc-lite/encoding';
import { composeIfcx } from '../composition.js';
import { parseFederatedIfcx, parseIfcx } from '../index.js';
import type { IfcxNode, IfcxParseOptions, ParamDiagnostic } from '../index.js';
import { checkBakedNodes, checkExportBakes } from './baked-nodes.js';
import { evaluateOccurrences } from './evaluate-occurrences.js';

const sha = (text: string) => 'sha256-' + createHash('sha256').update(text).digest('hex');
const definition = '{"id":"example.org/block","inputs":{"n":{"type":"integer"}},"version":"1.0.0"}';
const pin = { definition: 'example.org/block@1.0.0', digest: sha(definition) };
const input = 'ifcxparam::value::org.example::block::n';
const inputsHash = sha(`{"attributes":{"ifcxparam::ref":{"definition":"${pin.definition}","digest":"${pin.digest}"},"${input}":4},"v":"ifcx-param-inputs/1"}`);

type Mesh = { faceVertexIndices: number[]; points: number[][] };
/** A baked node sealed as the spec states: digest over its own attributes, path from the digest. */
function bake(mesh: Mesh): IfcxNode & { attributes: Record<string, unknown> } {
  const outputDigest = sha(`{"attributes":{"usd::usdgeom::mesh":${JSON.stringify(mesh)}},"inherits":{}}`);
  return {
    path: uuidV5('6694cf7f-4e93-5e1a-b699-8a6a365d411b', 'baked/' + outputDigest),
    attributes: { 'usd::usdgeom::mesh': mesh, 'ifcxparam::baked': { outputDigest } },
  };
}
const digestOf = (node: IfcxNode) => (node.attributes!['ifcxparam::baked'] as { outputDigest: string }).outputDigest;
const triangle = (width = 1): Mesh => ({ faceVertexIndices: [0, 1, 2], points: [[0, 0, 0], [width, 0, 0], [0, 1, 0]] });

function sample({ body = bake(triangle()), embed = true, n = 4 } = {}) {
  const derived = {
    language: 'ifcx-param/1.0', evaluator: 'fixture@1.0.0', sourceHash: sha('source'), inputsHash,
    dependencies: { definition: pin.digest, uses: {}, packages: {} }, outputDigest: { Body: digestOf(body) },
    bakeProfileDigest: sha('{"bakeProfile":{"representations":["Body"]},"v":"ifcx-param-profile/1"}'),
  };
  const type: IfcxNode = {
    path: 'type', attributes: { 'bsi::ifc::class': { code: 'IfcValve' }, 'ifcxparam::ref': pin, [input]: n },
  };
  const nodes: IfcxNode[] = [
    { path: 'project', attributes: { 'bsi::ifc::class': { code: 'IfcProject' } },
      children: { valve: 'valve', ...(embed ? { ['definition:' + pin.digest.slice(7)]: 'document' } : {}) } },
    { path: 'document', attributes: { 'ifcxparam::definition': definition } },
    type,
    { path: 'valve', inherits: { valveType: 'type' }, children: { Body: body.path },
      attributes: { 'bsi::ifc::class': { code: 'IfcValve' }, 'ifcxparam::derived': derived } },
    body,
  ];
  return { nodes, body, type, derived };
}

const buffer = (data: IfcxNode[]) =>
  new TextEncoder().encode(JSON.stringify({ header: { ifcxVersion: 'ifcx_alpha' }, data })).buffer;

/** Parse as one file and as a federated stack. Both readers have to agree. */
async function report(layers: IfcxNode[][], evaluator?: IfcxParseOptions['evaluator'], meshes = 1) {
  const results: ParamDiagnostic[][] = [];
  for (const federated of [false, true]) {
    const diagnostics: ParamDiagnostic[] = [];
    const options: IfcxParseOptions = { evaluator, onParamDiagnostic: d => diagnostics.push(d) };
    const model = federated
      ? await parseFederatedIfcx(layers.map((data, i) => ({ name: `${i}.ifcx`, buffer: buffer(data) })), options)
      : await parseIfcx(buffer(layers.flat()), options);
    assert.equal(model.meshes.length + (model.displayOnlyMeshes?.length ?? 0), meshes, 'the stored geometry stays visible');
    // The readers visit nodes in different orders.
    results.push(diagnostics.sort((a, b) => a.path.localeCompare(b.path)));
  }
  assert.deepEqual(results[0], results[1]);
  return results[0].map(({ path, status, code }) => [path, status, ...(code ? [code] : [])]);
}
const never: IfcxParseOptions['evaluator'] = { evaluate: async () => assert.fail('a matching bake is not evaluated') };

it('ifcx-param#34 a matching bake that was not evaluated is unverified, with or without an evaluator', async () => {
  const { nodes } = sample();
  assert.deepEqual(await report([nodes]), [['valve', 'unverified']]);
  assert.deepEqual(await report([nodes], never), [['valve', 'unverified']]);
  // The bake and its project arrive in different layers.
  assert.deepEqual(await report([nodes.slice(2), nodes.slice(0, 2)]), [['valve', 'unverified']]);
});

it('#14289 identifies the mismatched mesh while retaining both visible bakes', async () => {
  const { nodes, body, derived } = sample();
  const intactBody = bake(triangle(2));
  nodes[0].children = { ...nodes[0].children, intact: 'intact' };
  nodes.push({
    ...nodes[3],
    path: 'intact',
    children: { Body: intactBody.path },
    attributes: { ...nodes[3].attributes, 'ifcxparam::derived': {
      ...derived, outputDigest: { Body: digestOf(intactBody) },
    } },
  }, intactBody);
  const overlay: IfcxNode[] = [{ path: body.path, attributes: { 'usd::usdgeom::mesh': triangle(1.5) } }];
  for (const parsed of [
    await parseIfcx(buffer([...nodes, ...overlay])),
    await parseFederatedIfcx([{ name: 'base.ifcx', buffer: buffer(nodes) }, { name: 'patch.ifcx', buffer: buffer(overlay) }]),
  ]) {
    assert.deepEqual(parsed.meshes.map(mesh => mesh.expressId), [parsed.pathToId.get('intact')]);
    assert.deepEqual(parsed.displayOnlyMeshes?.map(mesh => mesh.expressId), [parsed.pathToId.get('valve')]);
    assert.deepEqual(parsed.paramDiagnostics?.map(d => [d.path, d.status, d.code]).sort(), [
      ['intact', 'unverified', undefined], ['valve', 'invalid', 'outputDigest'],
    ]);
  }
});

it('ifcx-param#34 each occurrence has one status: stale before evaluation, none once evaluated here', async () => {
  const { nodes, derived } = sample({ n: 5 });
  // A package this reader cannot resolve used to add a second report.
  Object.assign(derived.dependencies, { packages: { sizes: sha('package') } });
  assert.deepEqual(await report([nodes]), [['valve', 'stale']]);
  const { points, faceVertexIndices } = triangle(2);
  assert.deepEqual(await report([nodes], { evaluate: async () => ({
    status: 'ok', sourceHash: sha('new source'), records: {},
    meshes: [{ name: 'Body', positions: new Float64Array(points.flat()), indices: new Uint32Array(faceVertexIndices) }],
  }) }), []);
});

it('ifcx-param#34 a file without ifcxparam keys reports nothing', async () => {
  const data: IfcxNode[] = [{ path: 'wall', attributes: { 'bsi::ifc::class': { code: 'IfcWall' }, 'usd::usdgeom::mesh': triangle() } }];
  assert.deepEqual(await report([data], never), []);
});

it('ifcx-param#34 a tampered bake is invalid, also when its definition is not in the file', async () => {
  for (const embed of [true, false]) {
    const clean = sample({ embed });
    assert.deepEqual(await report([clean.nodes]), [['valve', embed ? 'unverified' : 'unresolved']]);

    const mesh = sample({ embed });
    mesh.body.attributes['usd::usdgeom::mesh'] = triangle(1.5);
    assert.deepEqual(await report([mesh.nodes], never), [['valve', 'invalid', 'outputDigest']]);

    // Mesh and marker agree with each other, but not with the record or the path.
    const marker = sample({ embed });
    marker.body.attributes = { ...bake(triangle(1.5)).attributes };
    assert.deepEqual(await report([marker.nodes], never), [['valve', 'invalid', 'outputDigest']]);

    // Only the marker disagrees.
    const stamped = sample({ embed });
    stamped.body.attributes['ifcxparam::baked'] = { outputDigest: digestOf(bake(triangle(1.5))) };
    assert.deepEqual(await report([stamped.nodes], never), [['valve', 'invalid', 'outputDigest']]);

    // Everything agrees except the content path.
    const moved = sample({ embed });
    moved.body.path = 'elsewhere';
    moved.nodes[3].children = { Body: 'elsewhere' };
    assert.deepEqual(await report([moved.nodes], never), [['valve', 'invalid', 'outputDigest']]);

    // A second layer edits the shared baked node.
    const edit = [{ path: clean.body.path, attributes: { 'usd::usdgeom::mesh': triangle(1.5) } }];
    assert.deepEqual(await report([clean.nodes, edit], never), [['valve', 'invalid', 'outputDigest']]);
  }
});

function compose(nodes: IfcxNode[]) {
  const header = { id: 'limit', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: '', timestamp: '' };
  return composeIfcx({ header, imports: [], schemas: {}, data: nodes });
}
/** Evaluate below the parser entry: importing a million points as geometry takes over a minute. */
function reportScene(nodes: IfcxNode[]) {
  const scene = compose(nodes);
  const ids = new Map([...scene.keys()].map((path, i) => [path, i + 1]));
  const diagnostics: ParamDiagnostic[] = [];
  evaluateOccurrences(scene, ids, { onParamDiagnostic: d => diagnostics.push(d) });
  return diagnostics.map(d => [d.path, d.status, d.code]);
}

it('ifcx-param#34 a baked mesh over the point limit is left unchecked, and hides no mismatch', () => {
  const points = Array.from({ length: 1_000_001 }, (_, i) => [i % 2, i % 3, 0]);
  const large = bake({ faceVertexIndices: [0, 1, 2], points });
  const { nodes } = sample({ body: large });
  assert.deepEqual(reportScene(nodes), [['valve', 'unverified', 'limitMesh']]);
  assert.deepEqual(reportScene(sample({ body: large, embed: false }).nodes), [['valve', 'unresolved', 'limitMesh']]);

  // The next output of the same occurrence is tampered with.
  const { nodes: both, derived } = sample({ body: large });
  const part = bake(triangle());
  both.push(part);
  both[3].children = { Body: large.path, 'Body.frame': part.path };
  Object.assign(derived.outputDigest, { 'Body.frame': digestOf(part) });
  part.attributes['usd::usdgeom::mesh'] = triangle(1.5);
  assert.deepEqual(reportScene(both), [['valve', 'invalid', 'outputDigest']]);
});

it('ifcx-param#34 the point limit of a file counts each baked node once', () => {
  const first = bake(triangle());
  const second = bake(triangle(2));
  const { nodes, derived } = sample({ body: first });
  nodes.push(second, { ...nodes[3], path: 'shared' }, { ...nodes[3], path: 'last', children: { Body: second.path },
    attributes: { ...nodes[3].attributes, 'ifcxparam::derived': { ...derived, outputDigest: { Body: digestOf(second) } } } });
  const codes = (file: number) => [...checkBakedNodes(compose(nodes), { node: 3, file })].map(([node, { error }]) => [node.path, error?.code]);
  assert.deepEqual(codes(6), [['valve', undefined], ['shared', undefined], ['last', undefined]]);
  assert.deepEqual(codes(5), [['valve', undefined], ['shared', undefined], ['last', 'limitMesh']]);
  // ifcx-param#95: a per-output retry after the scene pass cannot spend the file limit again.
  const scene = compose(nodes);
  const { bakes, faultOf } = checkExportBakes(scene, { node: 3, file: 5 });
  const last = scene.get('last')!;
  assert.equal(bakes.get(last)?.error?.code, 'limitMesh');
  assert.equal(faultOf(last, 'Body', digestOf(second))?.error.code, 'limitMesh');
  assert.equal(faultOf(scene.get('shared')!, 'Body', digestOf(first)), undefined);
});

it('ifcx-param#34 a child that fails verification is counted once', () => {
  const body = bake(triangle());
  body.attributes['vendor::estimate'] = Number.POSITIVE_INFINITY;
  const { nodes } = sample({ body });
  nodes.push({ ...nodes[3], path: 'shared' });
  const codes = (file: number) => [...checkBakedNodes(compose(nodes), { node: 3, file })].map(([node, { error }]) => [node.path, error?.code]);
  // Two owners share one three-point child. Counting the failed child twice would trip a file limit of 5.
  assert.deepEqual(codes(5), [['valve', 'outputDigest'], ['shared', 'outputDigest']]);

  // The failed child still consumes the file budget, so a later three-point bake trips the same limit.
  const other = bake(triangle(2));
  nodes.push(other, { ...nodes[3], path: 'last', children: { Body: other.path },
    attributes: { ...nodes[3].attributes, 'ifcxparam::derived': { ...nodes[3].attributes!['ifcxparam::derived'] as object, outputDigest: { Body: digestOf(other) } } } });
  assert.deepEqual(codes(5), [['valve', 'outputDigest'], ['shared', 'outputDigest'], ['last', 'limitMesh']]);
});

it('ifcx-param#34 a mismatch is reported first, before a missing node', async () => {
  const { nodes, body } = sample();
  nodes[3].inherits = { ...nodes[3].inherits, material: 'missing' };
  assert.deepEqual(await report([nodes]), [['valve', 'invalid', 'inheritsMissing']]);
  body.attributes['usd::usdgeom::mesh'] = triangle(1.5);
  assert.deepEqual(await report([nodes]), [['valve', 'invalid', 'outputDigest']]);
});

it('ifcx-param#34 a bake that has no canonical form is invalid and does not stop the import', async () => {
  const { nodes, body } = sample();
  body.attributes['vendor::estimate'] = 1234567;
  const data = JSON.stringify({ header: { ifcxVersion: 'ifcx_alpha' }, data: nodes }).replace('1234567', '1e400');
  const diagnostics: ParamDiagnostic[] = [];
  const model = await parseIfcx(new TextEncoder().encode(data).buffer, { onParamDiagnostic: d => diagnostics.push(d) });
  assert.equal(model.meshes.length, 0);
  assert.equal(model.displayOnlyMeshes?.length, 1);
  assert.deepEqual(diagnostics.map(d => [d.path, d.status, d.code]), [['valve', 'invalid', 'outputDigest']]);
});

it('ifcx-param#34 an evaluation that differs from the stored bake under the same source hash is reported', async () => {
  const evaluator = (mesh: Mesh, name = 'Body', invisible?: boolean): IfcxParseOptions['evaluator'] => ({ evaluate: async () => ({
    status: 'ok', sourceHash: sha('source'), records: {},
    meshes: [{ name, invisible, positions: new Float64Array(mesh.points.flat()), indices: new Uint32Array(mesh.faceVertexIndices) }],
  }) });
  const { nodes } = sample({ n: 5 });
  assert.deepEqual(await report([nodes], evaluator(triangle())), []);
  const differs = [['valve', 'unverified', 'outputDigest']];
  assert.deepEqual(await report([nodes], evaluator(triangle(1.5))), differs);
  assert.deepEqual(await report([nodes], evaluator({ ...triangle(), faceVertexIndices: [0, 2, 1] })), differs);
  assert.deepEqual(await report([nodes], evaluator(triangle(), 'Body.frame')), differs);
  assert.deepEqual(await report([nodes], evaluator(triangle(), 'Body', true)), differs);
});

it('ifcx-param#34 a classless recorded node still reports a tampered bake', async () => {
  const { nodes, body, derived } = sample();
  const clean = sample();
  nodes[0].children = { ...nodes[0].children, host: 'host' };
  nodes[3] = { path: 'host', attributes: { 'bsi::ifc::class': { code: 'IfcWall' } }, children: { part: 'part' } };
  nodes.push({
    path: 'part', children: { Body: body.path },
    attributes: { 'ifcxparam::ref': pin, [input]: 4, 'ifcxparam::derived': derived },
  });
  body.attributes['usd::usdgeom::mesh'] = triangle(1.5);
  assert.deepEqual(await report([nodes], never, 1), [['part', 'invalid', 'outputDigest']]);

  // Without the pin and the record the same tamper is already reported.
  const bare = structuredClone(clean.nodes);
  bare[0].children = { ...bare[0].children, host: 'host' };
  bare[3] = { path: 'host', attributes: { 'bsi::ifc::class': { code: 'IfcWall' } }, children: { part: 'part' } };
  bare.push({ path: 'part', children: { Body: clean.body.path } });
  const bareBody = bare.find((node) => node.path === clean.body.path);
  assert.ok(bareBody?.attributes);
  bareBody.attributes['usd::usdgeom::mesh'] = triangle(1.5);
  assert.deepEqual(await report([bare], never, 1), [['part', 'invalid', 'outputDigest']]);
});

it('ifcx-param#34 baked geometry without a derived record is checked against its own marker', async () => {
  const { nodes, body } = sample();
  delete nodes[3].attributes!['ifcxparam::derived'];
  // A pinned node that has baked children needs a record.
  assert.deepEqual(await report([nodes]), [['valve', 'invalid']]);
  // Without a pin nothing is known to be wrong.
  nodes[3].inherits = {};
  assert.deepEqual(await report([nodes]), []);
  body.attributes['usd::usdgeom::mesh'] = triangle(1.5);
  assert.deepEqual(await report([nodes]), [['valve', 'invalid', 'outputDigest']]);
  // A group without a class inside the object can hold the bake.
  nodes[3].children = { Parts: 'parts' };
  nodes.push({ path: 'parts', children: { Body: body.path } });
  assert.deepEqual(await report([nodes]), [['parts', 'invalid', 'outputDigest']]);
});

it('ifcx-param#34 a type node with a derived record is invalid and never evaluated', async () => {
  const { nodes, type, derived, body } = sample();
  type.children = { Body: body.path };
  type.attributes!['ifcxparam::derived'] = { ...derived, inputsHash: sha('old inputs') };
  assert.deepEqual(await report([nodes], never), [['type', 'invalid'], ['valve', 'unverified']]);
});

it('ifcx-param#34 a type node with baked children and no record is invalid', async () => {
  const { nodes, type, body } = sample();
  type.children = { Body: body.path };
  assert.deepEqual(await report([nodes], never), [['type', 'invalid'], ['valve', 'unverified']]);
});

it('ifcx-param#34 a classless row with its own valid derived record is invalid', async () => {
  const { nodes, derived } = sample();
  nodes.push({
    path: 'row',
    attributes: { 'ifcxparam::row': {}, 'ifcxparam::derived': { ...derived, outputDigest: {} } },
  });
  assert.deepEqual(await report([nodes], never), [['row', 'invalid'], ['valve', 'unverified']]);
});

it('ifcx-param#34 a classless row cannot own a baked child shared with a recorded occurrence', async () => {
  const { nodes, body } = sample();
  nodes.push({ path: 'row', attributes: { 'ifcxparam::row': {} }, children: { Body: body.path } });
  assert.deepEqual(await report([nodes], never), [['row', 'invalid'], ['valve', 'unverified']]);
});

it('ifcx-param#34 a fault in the stored ports is reported beside the status and does not stop an evaluation', async () => {
  const frame = { origin: [0, 0, 0], axis: [0, 0, 1], refDirection: [1, 0, 0] };
  const ports = { a: { domain: 'PIPE', flow: 'SINK', size: 0, frame } };
  for (const [members, code] of [[{ ports }, 'portShape'], [{ ports: { a: { ...ports.a, size: 1 } } }, 'portDigest']] as const) {
    const current = sample();
    Object.assign(current.derived, members);
    assert.deepEqual(await report([current.nodes], never), [['valve', 'invalid', code], ['valve', 'unverified', 'unverified']]);
    const away = sample({ embed: false });
    Object.assign(away.derived, members);
    assert.deepEqual(await report([away.nodes], never), [['valve', 'invalid', code], ['valve', 'unresolved']]);
    const stale = sample({ n: 5 });
    Object.assign(stale.derived, members);
    let calls = 0;
    const evaluator: IfcxParseOptions['evaluator'] = { evaluate: async () => (calls++, { status: 'failed', message: 'reached' }) };
    assert.deepEqual(await report([stale.nodes], evaluator), [['valve', 'invalid', code], ['valve', 'failed']]);
    assert.equal(calls, 2);
  }
});

it('ifcx-param#34 a derived record with a wrong member is invalid, and one that lacks a member is not verified', async () => {
  for (const [members, status] of [
    [{ evaluator: 'fixture' }, 'invalid invalidStamp'], [{ tolerance: 1 }, 'invalid invalidStamp'],
    [{ evaluator: undefined }, 'unverified unverified'], [{ sourceHash: undefined }, 'unverified unverified'],
    // A later language has its own members.
    [{ language: 'ifcx-param/2.0', tolerance: 1, ports: 1 }, 'unverified unverified'],
  ] as const) {
    const s = sample();
    Object.assign(s.derived, members);
    assert.deepEqual(await report([s.nodes], never), [['valve', ...status.split(' ')]]);
  }
});

it('ifcx-param#34 ports are expected exactly when the embedded definition declares some', async () => {
  const none = 'sha256-fdcc5e6cb419c56605f25aaf0e45e9cd2a7224b8960a9068a30f2d82b12c6632';
  const declaring = definition.replace('"version"', '"interface":{"ports":{"a":{}}},"version"');
  const declaringPin = { definition: pin.definition, digest: sha(declaring) };
  const swap = (text: string) => text.replaceAll(JSON.stringify(definition), JSON.stringify(declaring))
    .replaceAll(pin.digest.slice(7), declaringPin.digest.slice(7))
    .replaceAll(inputsHash, sha(`{"attributes":{"ifcxparam::ref":${JSON.stringify(declaringPin)},"${input}":4},"v":"ifcx-param-inputs/1"}`));
  for (const [members, code] of [[{}, ['unverified']], [{ ports: {}, portsDigest: none }, []]] as const) {
    const s = sample();
    Object.assign(s.derived, members);
    const nodes = JSON.parse(swap(JSON.stringify(s.nodes))) as IfcxNode[];
    assert.deepEqual(await report([nodes], never), [['valve', 'unverified', ...code]]);
  }
  const s = sample();
  Object.assign(s.derived, { ports: {}, portsDigest: none });
  assert.deepEqual(await report([s.nodes], never), [['valve', 'unverified', 'unverified']]);
  const away = sample({ embed: false });
  Object.assign(away.derived, { ports: {}, portsDigest: none });
  assert.deepEqual(await report([away.nodes], never), [['valve', 'unresolved']]);
});

it('allows diffuseColor and opacity inherited from a material node while rejecting non-material templates', async () => {
  const matPath = 'mat-ceramic';
  const makeCase = (matAttrs: Record<string, unknown>, edge = 'material') => {
    const s = sample();
    const mesh = triangle(1);
    const inherits = { [edge]: matPath };
    const digest = sha(`{"attributes":{"usd::usdgeom::mesh":${JSON.stringify(mesh)}},"inherits":${JSON.stringify(inherits)}}`);
    const id = uuidV5('6694cf7f-4e93-5e1a-b699-8a6a365d411b', 'baked/' + digest);
    s.nodes[4] = { path: id, inherits, attributes: { 'usd::usdgeom::mesh': mesh, 'ifcxparam::baked': { outputDigest: digest } } };
    s.nodes[3].children = { Body: id };
    s.derived.outputDigest = { Body: digest };
    s.nodes.push({ path: matPath, attributes: matAttrs });
    return s;
  };

  // Legitimate material node with diffuseColor + opacity: no unverified error code, and stale edits re-evaluate.
  const coloured = makeCase({
    'bsi::ifc::material': { code: 'CERAMIC', uri: 'https://example.org/CERAMIC' },
    'bsi::ifc::presentation::diffuseColor': [0.94, 0.93, 0.89],
    'bsi::ifc::presentation::opacity': 0.95,
  });
  assert.deepEqual(await report([coloured.nodes], never), [['valve', 'unverified']]);
  let evaluated = 0;
  const layer: IfcxNode[] = [{ path: 'type', attributes: { [input]: 5 } }];
  await report([coloured.nodes, layer], { evaluate: async () => (evaluated++, { status: 'failed', message: 'reached' }) });
  assert.equal(evaluated, 2);

  // Non-material template carrying diffuseColor must still be flagged unverified and refused re-evaluation.
  const nonMaterial = makeCase({ 'bsi::ifc::presentation::diffuseColor': [0.9, 0.1, 0.1] });
  assert.deepEqual(await report([nonMaterial.nodes], never), [['valve', 'unverified', 'unverified']]);

  // Material node injecting a transform must still be flagged unverified.
  const tamperedMaterial = makeCase({
    'bsi::ifc::material': { code: 'CERAMIC', uri: 'https://example.org/CERAMIC' },
    'usd::xformop': { transform: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [5, 0, 0, 1]] },
  });
  assert.deepEqual(await report([tamperedMaterial.nodes], never), [['valve', 'unverified', 'unverified']]);
});
