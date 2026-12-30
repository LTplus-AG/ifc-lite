// SPDX-License-Identifier: MPL-2.0
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { uuidV5 } from '@ifc-lite/encoding';
import { parseIfcx, parseFederatedIfcx, addIfcxOverlay } from '../index.js';
import type { IfcxNode, IfcxParseOptions, ParamDiagnostic } from '../index.js';

// #14289 Rejected geometry remains visible but cannot enter analysis or export.
function assertStoredMeshes(
  model: Pick<Awaited<ReturnType<typeof parseIfcx>>, 'meshes' | 'displayOnlyMeshes'>,
  count: number,
  rejected: boolean,
) {
  assert.equal(model.meshes.length, rejected ? 0 : count);
  assert.equal(model.displayOnlyMeshes?.length ?? 0, rejected ? count : 0);
}

const hash = (s: string) => 'sha256-' + createHash('sha256').update(s).digest('hex');
const doc = '{"id":"example.org/block","inputs":{"n":{"type":"integer"}},"interface":{"envelopes":{"service":{}}},"version":"1.0.0"}';
const digest = hash(doc);
const pin = { digest, definition: 'example.org/block@1.0.0' };
const key = 'ifcxparam::value::org.example::block::n';
const ref = 'ifcxparam::ref';
// SHA-256 of independently sorted, compact UTF-8 JSON. The fixture authors
// the value before the reference and the digest before the definition.
const inputsHash = 'sha256-2fc842a016400e7590d9aeafc65653f4ed1a7f49d9f34d9c27e2fee8270063c5';
const conditionalDoc = doc.replace('"service":{}', '"service":{"when":"= false"}');
const pairedDoc = doc.replace('"service":{}', '"access":{},"service":{}');
const inputDigests = new Map([
  [doc, inputsHash],
  [conditionalDoc, 'sha256-43cc5e3a390b24e25f5559914c95dcf6209a199c566380a92e8d0a1028906759'],
  [pairedDoc, 'sha256-b35c0794b943933abe6da93952c2091d61c8f032b17271a5fcffa752d1157c64'],
]);
const mesh = {
  points: [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
  ],
  faceVertexIndices: [0, 1, 2],
};
const attributes = { 'usd::usdgeom::mesh': mesh };
// Independent SHA-256 of canonical bytes. The mesh above deliberately puts points first.
const outputDigest = 'sha256-d231d88fc35d459d520bd6ca7bf8dc6b748354b401038ff0759b367194ba084a';
const path = uuidV5('6694cf7f-4e93-5e1a-b699-8a6a365d411b', 'baked/' + outputDigest);
const file = (data: IfcxNode[]) =>
  new TextEncoder().encode(
    JSON.stringify({
      header: { ifcxVersion: 'ifcx_alpha' },
      data,
    }),
  ).buffer;
// The digests that `bakeProfileDigest` in spec/vectors/hashes.json of ifcx-param has for these profiles.
const BODY_ONLY = 'sha256-b51dda2865d301599fa2b43f711f4e6fa5b27de79f223886272d6ece65022ff9';
const WITH_CLEARANCE = 'sha256-b4dea6d14225b453a6793c34c47b7ada6c7cf7ce37fdcf4ae0dd98de9d4ccd0b';
function sample() {
  const dependencies = { definition: digest, uses: {}, packages: {} };
  const stamp = {
    language: 'ifcx-param/1.0',
    dependencies,
    inputsHash,
    outputDigest: { Body: outputDigest },
    sourceHash: hash('source'),
    evaluator: 'fixture@1.0.0',
    // The profile it was baked under, as its outputs show. A test whose outputs do not show it sets it.
    get bakeProfileDigest() { return Object.keys(this.outputDigest ?? {}).some(name => name.startsWith('Clearance')) ? WITH_CLEARANCE : BODY_ONLY; },
    set bakeProfileDigest(value) { Object.defineProperty(this, 'bakeProfileDigest', { value, enumerable: true }); },
  };
  const profile = { representations: ['Body'] };
  const body = { path, attributes: { ...structuredClone(attributes), 'ifcxparam::baked': { outputDigest } } };
  const occurrence: IfcxNode = {
    path: 'item',
    inherits: { blockType: 'type' },
    children: { Body: path },
    attributes: { 'bsi::ifc::class': { code: 'IfcBuildingElementProxy' }, 'ifcxparam::derived': stamp },
  };
  const nodes: IfcxNode[] = [
    {
      path: 'project',
      attributes: { 'bsi::ifc::class': { code: 'IfcProject' }, 'ifcxparam::bakeProfile': profile },
      children: { item: 'item', ['definition:' + digest.slice(7)]: 'doc' },
    },
    { path: 'doc', attributes: { 'ifcxparam::definition': doc } },
    { path: 'type', attributes: { [key]: 4, [ref]: pin } },
    occurrence,
    body,
  ];
  const diagnostics: ParamDiagnostic[] = [];
  let calls = 0;
  const options: IfcxParseOptions = {
    // A matching bake is `unverified` without a code (baked-nodes.test.ts). These tests collect the problems.
    onParamDiagnostic: (d) => { if (d.status !== 'unverified' || d.code) diagnostics.push(d); },
    evaluator: {
      evaluate: async () => {
        calls++;
        return { status: 'failed', message: 'unexpected dispatch' };
      },
    },
  };
  return { nodes, occurrence, body, stamp, dependencies, profile, options, diagnostics, calls: () => calls };
}

it('#13035 rejects own type inputs even on cache hits and after layer composition', async () => {
  for (const n of [4, 5, null]) {
    const s = sample();
    const layer = { path: 'item', attributes: { [key]: n } };
    const base = { name: 'base.ifcx', buffer: file(s.nodes) };
    const initial = await parseFederatedIfcx([base], s.options);
    assert.equal(s.diagnostics.length, 0);
    const models = [
      await parseIfcx(file([...s.nodes, layer]), s.options),
      await parseFederatedIfcx([base, { name: 'edit.ifcx', buffer: file([layer]) }], s.options),
      await addIfcxOverlay(initial, file([layer]), 'edit.ifcx', s.options),
    ];
    for (const m of models) assert.equal(m.meshes.length, 1);
    assert.equal(s.calls(), 0);
    assert.deepEqual(
      s.diagnostics.map((d) => d.code),
      Array(3).fill(n === null ? 'nullValue' : 'typeOverride'),
    );
  }
});

it('#13035 reports rejected or unverifiable carriers while retaining stored geometry', async () => {
  for (const [code, mutate] of [
    [
      'outputDigest',
      (s) => {
        s.body.attributes['usd::usdgeom::mesh'].points[0][0] = 0.1;
      },
    ],
    [
      'outputDigest',
      (s) => {
        s.body.path = 'other';
        s.occurrence.children = { Body: 'other' };
      },
    ],
    [
      'dependencies',
      (s) => {
        s.dependencies.definition = hash('other');
      },
    ],
    [
      'unverified',
      (s) => {
        s.dependencies.packages = { name: hash('unknown') };
      },
    ],
    [
      'profile',
      (s) => {
        delete s.options.evaluator;
        s.profile.representations.push('Clearance');
      },
    ],
    [
      'typeOverride',
      (s) => {
        s.occurrence.attributes![ref] = { ...pin, digest: hash('other') };
      },
    ],
    [
      'inheritsMissing',
      (s) => {
        s.occurrence.inherits = { blockType: 'missing' };
      },
    ],
    [
      'inheritsConflict',
      (s) => {
        s.occurrence.inherits = { blockType: 'type', extra: 'type' };
      },
    ],
  ] as [string, (s: ReturnType<typeof sample>) => void][]) {
    const s = sample();
    mutate(s);
    const result = await parseIfcx(file(s.nodes), s.options);
    assertStoredMeshes(result, 1, code === 'outputDigest');
    assert.equal(s.calls(), 0);
    assert.deepEqual(
      s.diagnostics.map((d) => d.code),
      [code],
      code,
    );
  }
});

it('#13344 validates v1 content before relying on incomplete dependency records', async () => {
  const s = sample();
  Reflect.deleteProperty(s.stamp, 'dependencies');
  s.nodes[2].attributes![key] = 5;
  s.body.attributes['usd::usdgeom::mesh'].points[0][0] = 2;
  await parseIfcx(file(s.nodes), s.options);
  assert.deepEqual(s.diagnostics.map(d => d.code), ['outputDigest']);
  assert.equal(s.calls(), 0);
});

it('#13344 refreshes changed profiles with or without simultaneous input changes', async () => {
  for (const count of [4, 5]) {
    const s = sample();
    s.nodes[2].attributes![key] = count;
    s.profile.representations.push('Clearance');
    const requests: string[] = [];
    s.options.evaluator = { evaluate: async r => {
      requests.push(r.valuesJson);
      assert.deepEqual(r.profile, ['Body', 'Clearance']);
      return { status: 'pending', message: 'requested' };
    } };
    await parseIfcx(file(s.nodes), s.options);
    assert.deepEqual(requests, [JSON.stringify({ n: count })]);
    assert.equal(s.diagnostics[0].message, 'requested');
  }
});

it('#13344 hashes composed template values without sending a partial evaluation', async () => {
  const s = sample();
  s.occurrence.inherits = { template: 'type' };
  await parseIfcx(file(s.nodes), s.options);
  assert.equal(s.diagnostics.length, 0);
  s.nodes[2].attributes![key] = 5;
  await parseIfcx(file(s.nodes), s.options);
  s.occurrence.inherits = { blockType: 'type', extra: 'missing' };
  await parseIfcx(file(s.nodes), s.options);
  assert.deepEqual(s.diagnostics.map(d => d.code), ['unverified', 'inheritsMissing']);
  assert.equal(s.calls(), 0);
});

it('ifcx-param#34 a template that a layer takes out of the project is no missing node', async () => {
  for (const [change, status, code] of [
    [{ path: 'project', children: { tpl: null } }, 'unverified', 'unverified'],
    [{ path: 'item', inherits: { extra: 'nowhere' } }, 'invalid', 'inheritsMissing'],
    // A known fault comes first.
    [{ path: 'project', children: { tpl: null } }, 'invalid', 'typeAmbiguous'],
  ] as [IfcxNode, string, string][]) {
    const s = sample();
    s.nodes[0].children!.tpl = 'tpl';
    s.occurrence.inherits = { extra: 'tpl', blockType: 'type', ...(code === 'typeAmbiguous' ? { otherType: 'type' } : {}) };
    s.nodes.push({ path: 'tpl', attributes: { note: 1 } });
    const models = [
      await parseIfcx(file([...s.nodes, change]), s.options),
      await parseFederatedIfcx([{ name: 'a.ifcx', buffer: file(s.nodes) }, { name: 'b.ifcx', buffer: file([change]) }], s.options),
    ];
    for (const model of models) assert.equal(model.meshes.length, 1);
    assert.deepEqual(s.diagnostics.map(d => [d.status, d.code]), Array(2).fill([status, code]));
    assert.equal(s.calls(), 0);
  }
});

it('#13344 hashes the authored baked inheritance path even after federation resolves it', async () => {
  const s = sample();
  const inherits = { material: 'root/steel' };
  const digest = hash(JSON.stringify({ attributes: { 'usd::usdgeom::mesh': { faceVertexIndices: mesh.faceVertexIndices, points: mesh.points } }, inherits }));
  const id = uuidV5('6694cf7f-4e93-5e1a-b699-8a6a365d411b', 'baked/' + digest);
  Object.assign(s.body, { path: id, inherits });
  s.body.attributes['ifcxparam::baked'].outputDigest = digest;
  s.occurrence.children = { Body: id };
  s.stamp.outputDigest.Body = digest;
  s.nodes.push({ path: 'root', children: { steel: 'steel-material' } }, { path: 'steel-material' });
  const buffer = file(s.nodes);
  await parseIfcx(buffer, s.options);
  const result = await parseFederatedIfcx([{ name: 'base.ifcx', buffer }], s.options);
  assert.equal(result.meshes.length, 1);
  assert.deepEqual(s.diagnostics, []);
});

it('#13344 rejects unlisted baked and unmarked mesh edges without dropping readable geometry', async () => {
  for (const marked of [false, true]) {
    const s = sample();
    const extra = structuredClone(s.body);
    extra.path = 'extra';
    extra.attributes['usd::usdgeom::mesh'].points[0][0] = 0.25;
    if (!marked) Reflect.deleteProperty(extra.attributes, 'ifcxparam::baked');
    s.nodes.push(extra);
    s.occurrence.children = { Body: path, 'Body.extra': extra.path };
    const result = await parseIfcx(file(s.nodes), s.options);
    assertStoredMeshes(result, 2, true);
    assert.deepEqual(s.diagnostics.map(d => d.code), ['outputDigest']);
    assert.equal(s.calls(), 0);
  }
});

it('#13344 resolves shared project profiles independently of project order and path depth', async () => {
  for (const first of [true, false]) {
    for (const clearance of [true, false]) {
      const s = sample();
      const other = {
        path: 'other', children: { branch: 'branch' },
        attributes: {
          'bsi::ifc::class': { code: 'IfcProject' },
          'ifcxparam::bakeProfile': { representations: clearance ? ['Body', 'Clearance'] : ['Body'] },
        },
      };
      s.nodes.push({ path: 'branch', children: { shared: 'item' } });
      if (first) s.nodes.unshift(other);
      else s.nodes.push(other);
      const buffer = file(s.nodes);
      await parseIfcx(buffer, s.options);
      await parseFederatedIfcx([{ name: 'shared.ifcx', buffer }], s.options);
      assert.deepEqual(s.diagnostics.map(d => d.code), clearance ? ['profileConflict', 'profileConflict'] : []);
      assert.equal(s.calls(), 0);
    }
  }
});

it('#13344 missing dependency metadata cannot suppress a changed effective profile', async () => {
  const s = sample();
  Reflect.deleteProperty(s.stamp, 'dependencies');
  s.profile.representations.push('Clearance');
  await parseIfcx(file(s.nodes), { onParamDiagnostic: s.options.onParamDiagnostic });
  assert.deepEqual(s.diagnostics.map(d => [d.status, d.code]), [['stale', 'profile']]);
  const profiles: string[][] = [];
  await parseIfcx(file(s.nodes), {
    evaluator: { evaluate: async request => {
      profiles.push([...request.profile]);
      return { status: 'pending', message: 'refresh requested' };
    } },
  });
  assert.deepEqual(profiles, [['Body', 'Clearance']]);
});

it('#13344 missing inputsHash does not hide invalid inputs or altered geometry', async () => {
  for (const code of ['typeOverride', 'outputDigest', 'unverified']) {
    const s = sample();
    Reflect.deleteProperty(s.stamp, 'inputsHash');
    if (code === 'typeOverride') s.occurrence.attributes![key] = 4;
    if (code === 'outputDigest') s.body.attributes['usd::usdgeom::mesh'].points[0][0] = 0.1;
    const buffer = file(s.nodes);
    await parseIfcx(buffer, s.options);
    await parseFederatedIfcx([{ name: 'missing-hash.ifcx', buffer }], s.options);
    const status = code === 'unverified' ? 'unverified' : 'invalid';
    assert.deepEqual(s.diagnostics.map(d => [d.status, d.code]), [[status, code], [status, code]]);
    assert.equal(s.calls(), 0);
  }
});

it('#13344 diagnoses a masked inherited reference even without an inputsHash', async () => {
  const s = sample();
  const base = { name: 'base.ifcx', buffer: file(s.nodes) };
  const initial = await parseFederatedIfcx([base], s.options);
  assert.equal(s.diagnostics.length, 0);
  Reflect.deleteProperty(s.stamp, 'inputsHash');
  const layer = { path: 'item', attributes: { [ref]: null, 'ifcxparam::derived': s.stamp } };
  const models = [
    await parseIfcx(file([...s.nodes, layer]), s.options),
    await parseFederatedIfcx([base, { name: 'mask.ifcx', buffer: file([layer]) }], s.options),
    await addIfcxOverlay(initial, file([layer]), 'mask.ifcx', s.options),
  ];
  for (const model of models) assert.equal(model.meshes.length, 1);
  assert.equal(s.calls(), 0);
  assert.deepEqual(s.diagnostics.map(d => [d.status, d.code]), Array(3).fill(['invalid', 'nullValue']));
});

it('#13344 checks nested output geometry while keeping separate product children independent', async () => {
  for (const branch of ['Body', 'unlisted', 'product', 'metadata']) {
    const s = sample();
    const parent = branch === 'Body' ? s.body : s.occurrence;
    Object.assign(parent, { children: { ...(parent === s.occurrence ? s.occurrence.children : {}), detail: 'group' } });
    s.nodes.push({
      path: 'group',
      attributes: branch === 'product' ? { 'bsi::ifc::class': { code: 'IfcWall' } } : {},
      children: { detail: 'leaf' },
    }, {
      path: 'leaf',
      attributes: branch === 'metadata' ? {} : { 'usd::usdgeom::mesh': mesh },
    });
    const buffer = file(s.nodes);
    const models = [
      await parseIfcx(buffer, s.options),
      await parseFederatedIfcx([{ name: 'nested.ifcx', buffer }], s.options),
    ];
    const invalid = branch === 'Body' || branch === 'unlisted';
    for (const model of models) assertStoredMeshes(model, branch === 'metadata' ? 1 : 2, invalid);
    assert.deepEqual(s.diagnostics.map(d => d.code), invalid ? ['outputDigest', 'outputDigest'] : [], branch);
    assert.equal(s.calls(), 0);
  }
});

it('#13344 separates occurrence-local meshes from a child product’s own mesh', async () => {
  for (const child of [false, true]) {
    const s = sample();
    s.nodes[2].attributes![key] = 5;
    if (child) {
      s.occurrence.children!.wall = 'wall';
      s.nodes.push({ path: 'wall', attributes: {
        'bsi::ifc::class': { code: 'IfcWall' }, 'usd::usdgeom::mesh': mesh,
      } });
    } else {
      s.occurrence.attributes!['usd::usdgeom::mesh'] = mesh;
    }
    const buffer = file(s.nodes);
    const models = [
      await parseIfcx(buffer, s.options),
      await parseFederatedIfcx([{ name: 'direct.ifcx', buffer }], s.options),
    ];
    for (const model of models) assertStoredMeshes(model, 2, !child);
    assert.equal(s.calls(), child ? 2 : 0);
    if (!child) assert.deepEqual(s.diagnostics.map(d => d.code), ['outputDigest', 'outputDigest']);
  }
});

it('ifcx-param#95 dispatches the effective representation set, including the default Body', async () => {
  for (const names of [[], ['Clearance'], ['Clearance', 'Body'], ['Body', 'Body']]) {
    const s = sample();
    s.profile.representations = names;
    const requests: string[][] = [];
    s.options.evaluator = { evaluate: async request => {
      requests.push([...request.profile]);
      return { status: 'pending', message: 'requested' };
    } };
    await parseIfcx(file(s.nodes), s.options);
    const effective = names.includes('Clearance') ? ['Body', 'Clearance'] : ['Body'];
    assert.deepEqual(requests.splice(0), names.includes('Clearance') ? [effective] : []);
    s.nodes[2].attributes![key] = 5;
    await parseIfcx(file(s.nodes), s.options);
    assert.deepEqual(requests, [effective]);
    s.nodes.push({ path: 'second-project', children: { shared: 'item' }, attributes: {
      'bsi::ifc::class': { code: 'IfcProject' }, 'ifcxparam::bakeProfile': { representations: names },
    } });
    await parseIfcx(file(s.nodes), s.options);
    assert.deepEqual(requests, [effective, effective]);
  }
});

it('#13344 never dispatches an explicitly unsupported stamp language', async () => {
  for (const count of [4, 5]) {
    const s = sample();
    s.stamp.language = 'ifcx-param/2.0';
    s.nodes[2].attributes![key] = count;
    s.body.attributes['usd::usdgeom::mesh'].points[0][0] = 0.25;
    const buffer = file(s.nodes);
    const models = [
      await parseIfcx(buffer, s.options),
      await parseFederatedIfcx([{ name: 'future.ifcx', buffer }], s.options),
    ];
    for (const model of models) assert.equal(model.meshes.length, 1);
    assert.equal(s.calls(), 0);
    assert.deepEqual(s.diagnostics.map(d => [d.status, d.code]), Array(2).fill(['unverified', 'unverified']));
  }
});

it('#13344 a successful profile refresh hides the new envelope and makes the occurrence current', async () => {
  const s = sample();
  s.dependencies.packages = { table: hash('unresolved') };
  s.profile.representations.push('Clearance');
  const result = await parseIfcx(file(s.nodes), {
    onParamDiagnostic: s.options.onParamDiagnostic,
    evaluator: { evaluate: async () => ({
      status: 'ok', sourceHash: s.stamp.sourceHash,
      records: { representations: { Body: [{ part: 'frame' }] }, envelopes: { service: {} } },
      meshes: ['Body', 'Clearance.service'].map(name => ({
        name, invisible: name !== 'Body',
        positions: new Float64Array([0, 0, 0, 2, 0, 0, 0, 1, 0]),
        indices: new Uint32Array([0, 1, 2]),
      })),
    }) },
  });
  // #13035: the newly evaluated envelope has no previous edge to copy visibility from.
  assert.equal(result.meshes.length, 1);
  assert.equal(Math.max(...result.meshes[0].positions), 2);
  // Evaluated here, so the stored stamp's unresolved dependency no longer decides its status.
  assert.deepEqual(s.diagnostics, []);
});

it('#13344 checks unversioned output content and effective profiles before dispatch', async () => {
  for (const changed of ['mesh', 'profile']) {
    const s = sample();
    Reflect.deleteProperty(s.stamp, 'language');
    if (changed === 'mesh') {
      s.nodes[2].attributes![key] = 5;
      s.body.attributes['usd::usdgeom::mesh'].points[0][0] = 0.25;
    } else s.profile.representations.push('Clearance');
    const result = await parseIfcx(file(s.nodes), s.options);
    assertStoredMeshes(result, 1, changed === 'mesh');
    assert.equal(s.calls(), changed === 'mesh' ? 0 : 1);
    if (changed === 'mesh') assert.deepEqual(s.diagnostics.map(d => d.code), ['outputDigest']);
  }
});

it('#13344 never invents a profile for distinct authored lists with the same effective outputs', async () => {
  for (const first of [true, false]) {
    const s = sample();
    s.nodes[2].attributes![key] = 5;
    s.profile.representations = [];
    const other = { path: 'other', children: { shared: 'item' }, attributes: {
      'bsi::ifc::class': { code: 'IfcProject' }, 'ifcxparam::bakeProfile': { representations: ['Body', 'Body'] },
    } };
    if (first) s.nodes.unshift(other);
    else s.nodes.push(other);
    const result = await parseIfcx(file(s.nodes), s.options);
    assert.equal(result.meshes.length, 1);
    assert.equal(s.calls(), 0);
    assert.deepEqual(s.diagnostics.map(d => d.code), ['profileConflict']);
  }
});

it('#13344 a representation entity cannot hide an unlisted mesh', async () => {
  const s = sample();
  s.nodes[2].attributes![key] = 5;
  s.occurrence.children!.extra = 'representation';
  s.nodes.push({ path: 'representation', attributes: {
    'bsi::ifc::class': { code: 'IfcShapeRepresentation' }, 'usd::usdgeom::mesh': mesh,
  } });
  const buffer = file(s.nodes);
  await parseIfcx(buffer, s.options);
  await parseFederatedIfcx([{ name: 'shape.ifcx', buffer }], s.options);
  assert.equal(s.calls(), 0);
  assert.deepEqual(s.diagnostics.map(d => d.code), ['outputDigest', 'outputDigest']);
});

it('#13344 refuses a cyclic type chain even when composition supplied a partial input set', async () => {
  for (const first of [true, false]) {
    const s = sample();
    const type = s.nodes[2];
    type.attributes = { [ref]: pin };
    type.inherits = { template: 'source' };
    const source = { path: 'source', inherits: { template: 'type' }, attributes: { [key]: 5 } };
    // Composing source first leaves type with the empty stub in the single-file reader.
    if (first) s.nodes.unshift(source);
    else s.nodes.push(source);
    const buffer = file(s.nodes);
    const models = [
      await parseIfcx(buffer, s.options),
      await parseFederatedIfcx([{ name: 'cycle.ifcx', buffer }], s.options),
    ];
    for (const model of models) assert.equal(model.meshes.length, 1);
    assert.equal(s.calls(), 0);
    assert.deepEqual(s.diagnostics.map(d => [d.status, d.code, d.node]), Array(2).fill(['invalid', 'limitInherits', 'item']));
  }
});

it('#13344 shared input authors survive a diamond but distinct equal opinions conflict', async () => {
  for (const separate of [false, true]) {
    const s = sample();
    delete s.nodes[2].attributes![key];
    s.nodes[2].inherits = { left: 'left', right: 'right' };
    s.nodes.push(
      { path: 'left', inherits: { template: 'shared' } },
      { path: 'right', inherits: { template: 'shared' }, attributes: separate ? { [key]: 5 } : {} },
      { path: 'shared', attributes: { [key]: 5 } },
    );
    const requests: string[] = [];
    s.options.evaluator = { evaluate: async request => {
      requests.push(request.valuesJson);
      return { status: 'pending', message: 'requested' };
    } };
    const buffer = file(s.nodes);
    await parseIfcx(buffer, s.options);
    await parseFederatedIfcx([{ name: 'diamond.ifcx', buffer }], s.options);
    assert.deepEqual(requests, separate ? [] : Array(2).fill('{"n":5}'));
    if (separate) assert.deepEqual(s.diagnostics.map(d => d.code), Array(2).fill('inheritsConflict'));
  }
});

it('#13344 an incomplete profile refresh preserves the original bake', async () => {
  for (const names of [['Body'], ['Clearance.service'], [], ['Body', 'Clearance.service', 'Other']]) {
    const s = sample();
    s.profile.representations.push('Clearance');
    s.options.evaluator = { evaluate: async () => ({
      status: 'ok', sourceHash: s.stamp.sourceHash, records: {},
      meshes: names.map(name => ({
        name, positions: new Float64Array([0, 0, 0, 2, 0, 0, 0, 1, 0]),
        indices: new Uint32Array([0, 1, 2]),
      })),
    }) };
    const buffer = file(s.nodes);
    const models = [
      await parseIfcx(buffer, s.options),
      await parseFederatedIfcx([{ name: 'incomplete.ifcx', buffer }], s.options),
    ];
    for (const model of models) {
      assert.equal(model.meshes.length, 1);
      assert.equal(Math.max(...model.meshes[0].positions), 1);
    }
    assert.deepEqual(s.diagnostics.map(d => [d.status, d.code]), Array(2).fill(['failed', 'profile']));
  }
});

it('#13344 checks ownership before rejecting a malformed derived stamp', async () => {
  for (const illegal of [true, false]) {
    const s = sample();
    s.occurrence.attributes!['ifcxparam::derived'] = 'invalid';
    if (illegal) s.occurrence.attributes![key] = 4;
    const buffer = file(s.nodes);
    const models = [
      await parseIfcx(buffer, s.options),
      await parseFederatedIfcx([{ name: 'malformed.ifcx', buffer }], s.options),
    ];
    for (const model of models) assert.equal(model.meshes.length, 1);
    assert.equal(s.calls(), 0);
    assert.deepEqual(s.diagnostics.map(d => [d.status, d.code]),
      Array(2).fill(['invalid', illegal ? 'typeOverride' : 'invalidStamp']));
  }
});

it('#13344 input-only replacement checks declared outputs and accepts empty evaluator results', async () => {
  for (const mode of ['missing', 'wrong', 'empty', 'hasRecords']) {
    const s = sample();
    s.nodes[2].attributes![key] = 5;
    const records = mode === 'empty' ? { representations: {} }
      : mode === 'hasRecords' ? { representations: { Body: [{ record: 'block' }] } } : {};
    s.options.evaluator = { evaluate: async () => ({
      status: 'ok', sourceHash: hash('new source'), records,
      meshes: mode === 'wrong' ? [{
        name: 'Clearance.service', positions: new Float64Array([0, 0, 0, 2, 0, 0, 0, 1, 0]),
        indices: new Uint32Array([0, 1, 2]),
      }] : [],
    }) };
    const buffer = file(s.nodes);
    const models = [
      await parseIfcx(buffer, s.options),
      await parseFederatedIfcx([{ name: 'input-only.ifcx', buffer }], s.options),
    ];
    const clears = mode === 'missing' || mode === 'empty';
    for (const model of models) {
      assert.equal(model.meshes.length, clears ? 0 : 1, mode);
      if (!clears) assert.equal(Math.max(...model.meshes[0].positions), 1);
    }
    assert.deepEqual(s.diagnostics.map(d => [d.status, d.code]),
      clears ? [] : Array(2).fill(['failed', 'profile']));
  }
});

it('#13344 refuses a truncated federated type input but accepts the complete chain', async () => {
  const s = sample();
  s.nodes[2].attributes = { [ref]: pin };
  s.nodes[2].inherits = { template: 'ancestor0' };
  for (let i = 0; i < 6; i++) {
    s.nodes.push({ path: 'ancestor' + i, inherits: { template: 'ancestor' + (i + 1) } });
  }
  s.nodes.push({ path: 'ancestor6', attributes: { [key]: 5 } });
  const layers = [{ name: 'deep.ifcx', buffer: file(s.nodes) }];
  const requests: string[] = [];
  s.options.evaluator = { evaluate: async r => {
    requests.push(r.valuesJson);
    return { status: 'pending', message: 'requested' };
  } };
  const partial = await parseFederatedIfcx(layers, { ...s.options, maxInheritDepth: 3 });
  assert.equal(partial.meshes.length, 1);
  assert.deepEqual(requests, []);
  assert.deepEqual(s.diagnostics.map(d => [d.status, d.code]), [['unverified', 'unverified']]);
  await parseFederatedIfcx(layers, s.options);
  assert.deepEqual(requests, ['{"n":5}']);
});

it('#13344 each emitted envelope and material part needs its own replacement mesh', async () => {
  for (const omit of ['Clearance.access', 'Body.frame', 'none']) {
    const s = sample();
    s.profile.representations.push('Clearance');
    s.options.evaluator = { evaluate: async () => ({
      status: 'ok', sourceHash: hash('split'), records: {
        representations: { Body: [{ part: 'frame' }, { part: 'panel' }] },
        envelopes: { service: {}, access: {} },
      },
      meshes: ['Body.frame', 'Body.panel', 'Clearance.service', 'Clearance.access']
        .filter(name => name !== omit).map(name => ({
          name, positions: new Float64Array([0, 0, 0, 2, 0, 0, 0, 1, 0]),
          indices: new Uint32Array([0, 1, 2]),
        })),
    }) };
    const result = await parseIfcx(file(s.nodes), s.options);
    assert.equal(result.meshes.length, omit === 'none' ? 4 : 1, omit);
    assert.equal(Math.max(...result.meshes[0].positions), omit === 'none' ? 2 : 1);
    assert.deepEqual(s.diagnostics.map(d => [d.status, d.code]), omit === 'none' ? [] : [['failed', 'profile']]);
  }
});

it('#13344 a stored conditional bake need not have a Body child', async () => {
  for (const envelope of [false, true]) {
    const s = sample();
    if (envelope) s.profile.representations.push('Clearance');
    else s.nodes.pop(); // no orphan mesh in the empty file
    s.occurrence.children = envelope ? { 'Clearance.service': path } : {};
    Reflect.deleteProperty(s.stamp.outputDigest, 'Body');
    if (envelope) Object.assign(s.stamp.outputDigest, { 'Clearance.service': outputDigest });
    const buffer = file(s.nodes);
    await parseIfcx(buffer, s.options);
    await parseFederatedIfcx([{ name: 'conditional.ifcx', buffer }], { onParamDiagnostic: s.options.onParamDiagnostic });
    assert.equal(s.calls(), 0);
    assert.deepEqual(s.diagnostics, []);
  }
});

it('#13344 distinguishes a conditional Body from an unrecorded extra envelope', async () => {
  for (const mode of ['extra', 'legacy', 'conditional']) {
    const s = sample();
    s.profile.representations.push('Clearance');
    const names = ['Clearance.service'];
    if (mode !== 'conditional') names.push('Body');
    if (mode === 'extra') names.push('Clearance.extra');
    s.options.evaluator = { evaluate: async () => ({
      status: 'ok', sourceHash: hash('conditional'),
      records: { envelopes: { service: {} }, ...(mode === 'conditional' ? { representations: {} } : {}) },
      meshes: names.map(name => ({
        name, positions: new Float64Array([0, 0, 0, 2, 0, 0, 0, 1, 0]),
        indices: new Uint32Array([0, 1, 2]),
      })),
    }) };
    const result = await parseIfcx(file(s.nodes), s.options);
    assert.equal(Math.max(...result.meshes[0].positions), mode === 'extra' ? 1 : 2, mode);
    assert.deepEqual(s.diagnostics.map(d => [d.status, d.code]), mode === 'extra' ? [['failed', 'profile']] : []);
  }
});

function setClearanceDefinition(s: ReturnType<typeof sample>, json: string) {
  const definition = hash(json);
  s.nodes[0].children = { item: 'item', ['definition:' + definition.slice(7)]: 'doc' };
  s.nodes[1].attributes!['ifcxparam::definition'] = json;
  const updated = { ...pin, digest: definition };
  s.nodes[2].attributes![ref] = updated;
  s.stamp.dependencies.definition = definition;
  const expected = inputDigests.get(json);
  assert.ok(expected, 'Missing independent input digest for clearance fixture');
  s.stamp.inputsHash = expected;
  s.profile.representations.push('Clearance');
}

it('#13344 an inactive conditional envelope does not force a refresh of a matching Body', async () => {
  const s = sample();
  setClearanceDefinition(s, conditionalDoc);
  s.stamp.bakeProfileDigest = WITH_CLEARANCE;
  const result = await parseIfcx(file(s.nodes), s.options);
  assert.equal(result.meshes.length, 1);
  assert.equal(s.calls(), 0);
  assert.deepEqual(s.diagnostics, []);
});

it('ifcx-param#34 a bake under another profile is stale, also when its outputs are the same', async () => {
  for (const [digest, language, stale] of [
    [BODY_ONLY, 'ifcx-param/1.0', true], [WITH_CLEARANCE, 'ifcx-param/1.0', false],
    // What counts to the profile of a later release is not known here.
    [BODY_ONLY, 'ifcx-param/1.1', false],
  ] as const) {
    const s = sample();
    setClearanceDefinition(s, conditionalDoc);
    s.stamp.bakeProfileDigest = digest;
    s.stamp.language = language;
    delete s.options.evaluator;
    const buffer = file(s.nodes);
    for (const model of [await parseIfcx(buffer, s.options), await parseFederatedIfcx([{ name: 'a.ifcx', buffer }], s.options)]) {
      assert.equal(model.meshes.length, 1);
    }
    assert.deepEqual(s.diagnostics.map(d => [d.status, d.code]).filter(([, code]) => code === 'profile'), stale ? Array(2).fill(['stale', 'profile']) : []);
  }
});

it('ifcx-param#34 the record of an older release has no profile: its geometry shows, with a message', async () => {
  const s = sample();
  Object.defineProperty(s.stamp, 'bakeProfileDigest', { enumerable: false });
  const buffer = file(s.nodes);
  assert.ok(!new TextDecoder().decode(buffer).includes('bakeProfileDigest'));
  for (const evaluator of [s.options.evaluator, undefined]) {
    const options = { ...s.options, evaluator };
    for (const model of [await parseIfcx(buffer, options), await parseFederatedIfcx([{ name: 'a.ifcx', buffer }], options)]) {
      assert.equal(model.meshes.length, 1);
      assert.equal(model.displayOnlyMeshes, undefined);
    }
  }
  assert.equal(s.calls(), 0);
  assert.deepEqual(s.diagnostics.map(d => [d.status, d.code]), Array(4).fill(['unverified', 'unverified']));
  // Its outputs still tell another profile.
  s.profile.representations.push('Clearance');
  delete s.options.evaluator;
  s.diagnostics.length = 0;
  await parseIfcx(file(s.nodes), s.options);
  assert.deepEqual(s.diagnostics.map(d => [d.status, d.code]), [['stale', 'profile']]);
});

it('#13344 a legacy input refresh can clear the stored Body without representation records', async () => {
  const s = sample();
  Reflect.deleteProperty(s.stamp, 'language');
  s.nodes[2].attributes![key] = 5;
  s.options.evaluator = { evaluate: async () => ({
    status: 'ok', sourceHash: hash('changed'), records: {}, meshes: [],
  }) };
  const model = await parseIfcx(file(s.nodes), s.options);
  assert.equal(model.meshes.length, 0);
  assert.deepEqual(s.diagnostics, []);
});

it('#13344 explicit empty envelopes cannot clear a Body-only bake', async () => {
  const s = sample();
  s.nodes[2].attributes![key] = 5;
  s.options.evaluator = { evaluate: async () => ({
    status: 'ok', sourceHash: hash('changed'), records: { representations: {}, envelopes: {} }, meshes: [],
  }) };
  const model = await parseIfcx(file(s.nodes), s.options);
  assert.equal(model.meshes.length, 1);
  assert.equal(Math.max(...model.meshes[0].positions), 1);
  assert.deepEqual(s.diagnostics.map(d => [d.status, d.code]), [['failed', 'profile']]);
});

it('#13344 unversioned target-view meshes still require a digest', async () => {
  for (const name of ['Body@extra', 'Clearance@extra']) {
    const s = sample();
    Reflect.deleteProperty(s.stamp, 'language');
    s.nodes[2].attributes![key] = 5;
    s.nodes.push({ path: 'extra', attributes: { 'usd::usdgeom::mesh': mesh } });
    s.occurrence.children![name] = 'extra';
    const result = await parseIfcx(file(s.nodes), s.options);
    assertStoredMeshes(result, 2, true);
    assert.equal(s.calls(), 0);
    assert.deepEqual(s.diagnostics.map(d => d.code), ['outputDigest']);
  }
});

it('#13344 one stored clearance cannot satisfy two unconditional envelopes', async () => {
  const s = sample();
  setClearanceDefinition(s, pairedDoc);
  s.occurrence.children!['Clearance.service'] = path;
  Object.assign(s.stamp.outputDigest, { 'Clearance.service': outputDigest });
  const requests: string[][] = [];
  s.options.evaluator = { evaluate: async request => {
    requests.push([...request.profile]);
    return { status: 'ok', sourceHash: hash('new'), records: {}, meshes: ['Body', 'Clearance.service'].map(name => ({
      name, positions: new Float64Array([0, 0, 0, 2, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]),
    })) };
  } };
  const result = await parseIfcx(file(s.nodes), s.options);
  assert.deepEqual(requests, [['Body', 'Clearance']]);
  assert.deepEqual(s.diagnostics.map(d => [d.status, d.code]), [['failed', 'profile']]);
  assert.equal(Math.max(...result.meshes[0].positions), 1);

  s.occurrence.children!['Clearance.access'] = path;
  Object.assign(s.stamp.outputDigest, { 'Clearance.access': outputDigest });
  await parseIfcx(file(s.nodes), s.options);
  assert.equal(requests.length, 1, 'the complete stored bake needs no second refresh');
  assert.equal(s.diagnostics.length, 1);
});

it('#13344 resolves hierarchical type edges consistently across standalone and federated reads', async () => {
  for (const target of ['root/t', 'root/group/t']) {
    const s = sample();
    s.nodes[2].attributes![key] = 5;
    s.occurrence.inherits = { blockType: target };
    s.nodes.push({ path: 'root', children: { t: 'type', group: 'branch' } },
      { path: 'branch', children: { t: 'type' } });
    const requests: string[] = [];
    s.options.evaluator = { evaluate: async request => {
      requests.push(request.valuesJson);
      return { status: 'pending', message: 'requested' };
    } };
    const buffer = file(s.nodes);
    await parseIfcx(buffer, s.options);
    await parseFederatedIfcx([{ name: 'hierarchy.ifcx', buffer }], s.options);
    assert.deepEqual(requests, ['{"n":5}', '{"n":5}']);
    assert.deepEqual(s.diagnostics.map(d => d.message), ['requested', 'requested']);
  }
});

it('#13344 replacing or clearing a Body preserves nested products at their occurrence placement', async () => {
  for (const clear of [false, true]) {
    const s = sample();
    s.nodes[2].attributes![key] = 5;
    s.occurrence.attributes!['usd::xformop'] = { transform: [
      [1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [10, 0, 0, 1],
    ] };
    Object.assign(s.body, { children: { product: 'wall' } });
    s.nodes.push({ path: 'wall', attributes: {
      'bsi::ifc::class': { code: 'IfcWall' }, 'usd::usdgeom::mesh': mesh,
    } });
    s.options.evaluator = { evaluate: async () => ({
      status: 'ok', sourceHash: hash('replacement'), records: clear ? { representations: {} } : {},
      meshes: clear ? [] : [{
        name: 'Body', positions: new Float64Array([0, 0, 0, 2, 0, 0, 0, 1, 0]),
        indices: new Uint32Array([0, 1, 2]),
      }],
    }) };
    const buffer = file(s.nodes);
    const models = [
      await parseIfcx(buffer, s.options),
      await parseFederatedIfcx([{ name: 'product.ifcx', buffer }], s.options),
    ];
    for (const model of models) {
      const widths = (id: string) => model.meshes.filter(m => m.expressId === model.pathToId.get(id))
        .map(m => Math.max(...m.positions.filter((_, i) => i % 3 === 0)));
      assert.deepEqual(widths('wall'), [11]);
      assert.deepEqual(widths('item'), clear ? [] : [12]);
    }
    assert.deepEqual(s.diagnostics, []);
  }
});

it('#13344 a correctly hashed but meshless child cannot satisfy required Clearance.service', async () => {
  const s = sample();
  s.profile.representations.push('Clearance');
  const empty = hash('{"attributes":{},"inherits":{}}');
  const id = uuidV5('6694cf7f-4e93-5e1a-b699-8a6a365d411b', 'baked/' + empty);
  s.nodes.push({ path: id, attributes: { 'ifcxparam::baked': { outputDigest: empty } } });
  s.occurrence.children!['Clearance.service'] = id;
  Object.assign(s.stamp.outputDigest, { 'Clearance.service': empty });
  const buffer = file(s.nodes);
  const stored = await parseIfcx(buffer, { onParamDiagnostic: s.options.onParamDiagnostic });
  assert.equal(stored.meshes.length, 1);
  assert.deepEqual(s.diagnostics.map(d => [d.status, d.code]), [['stale', 'profile']]);
  await parseFederatedIfcx([{ name: 'missing.ifcx', buffer }], s.options);
  assert.equal(s.calls(), 1);
});

it('#13344 a Body-only refresh without records may omit conditional but not required Clearance', async () => {
  for (const conditional of [true, false]) {
    const s = sample();
    setClearanceDefinition(s, conditional ? conditionalDoc : doc);
    s.nodes[2].attributes![key] = 5;
    s.options.evaluator = { evaluate: async () => ({
      status: 'ok', sourceHash: hash('changed'), records: {},
      meshes: [{ name: 'Body', positions: new Float64Array([0, 0, 0, 2, 0, 0, 0, 1, 0]),
        indices: new Uint32Array([0, 1, 2]) }],
    }) };
    const buffer = file(s.nodes);
    for (const model of [await parseIfcx(buffer, s.options),
      await parseFederatedIfcx([{ name: 'refresh.ifcx', buffer }], s.options)]) {
      assert.equal(model.meshes.length, 1);
      assert.equal(Math.max(...model.meshes[0].positions), conditional ? 2 : 1);
    }
    assert.deepEqual(s.diagnostics.map(d => [d.status, d.code]), conditional ? [] : Array(2).fill(['failed', 'profile']));
  }
});

it('#13344 an empty named envelope cannot replace the stored Body during profile refresh', async () => {
  for (const noPoints of [true, false]) {
    const s = sample();
    s.profile.representations.push('Clearance');
    const positions = new Float64Array([0, 0, 0, 2, 0, 0, 0, 1, 0]);
    s.options.evaluator = { evaluate: async () => ({
      status: 'ok', sourceHash: hash('changed'), records: {},
      meshes: [
        { name: 'Body', positions, indices: new Uint32Array([0, 1, 2]) },
        { name: 'Clearance.service', positions: noPoints ? new Float64Array(0) : positions, indices: new Uint32Array(0) },
      ],
    }) };
    const buffer = file(s.nodes);
    for (const model of [await parseIfcx(buffer, s.options),
      await parseFederatedIfcx([{ name: 'empty.ifcx', buffer }], s.options)]) {
      assert.equal(model.meshes.length, 1);
      assert.equal(Math.max(...model.meshes[0].positions), 1);
    }
    assert.deepEqual(s.diagnostics.map(d => d.status), ['failed', 'failed']);
  }
});

it('#13344 hierarchical type paths follow inherited children and respect stronger opinions', async () => {
  for (const mode of ['inherited', 'masked', 'own']) {
    const s = sample();
    s.nodes[2].attributes![key] = 5;
    s.occurrence.inherits = { blockType: 'root/t' };
    s.nodes.push(
      { path: 'root', inherits: { first: 'weak', last: 'group/template' },
        children: mode === 'inherited' ? {} : { t: mode === 'masked' ? null : 'other' } },
      { path: 'weak', children: { t: 'other' } },
      { path: 'group', children: { template: 'template' } },
      { path: 'template', inherits: { parent: 'strong', loop: 'template' } },
      { path: 'strong', children: { t: 'type' } },
      { path: 'other', attributes: { [ref]: pin, [key]: 6 } },
    );
    const requests: string[] = [];
    s.options.evaluator = { evaluate: async request => {
      requests.push(request.valuesJson);
      return { status: 'pending', message: 'requested' };
    } };
    const buffer = file(s.nodes);
    await parseIfcx(buffer, s.options);
    await parseFederatedIfcx([{ name: 'template.ifcx', buffer }], s.options);
    assert.deepEqual(requests, mode === 'masked' ? [] : Array(2).fill(mode === 'own' ? '{"n":6}' : '{"n":5}'));
    if (mode === 'masked') assert.deepEqual(s.diagnostics.map(d => d.code), ['inheritsMissing', 'inheritsMissing']);
  }
});

it('#13344 a correctly hashed envelope needs an indexed face, not just points', async () => {
  for (const [faceVertexCounts, faceVertexIndices, valid] of [
    [undefined, [], false], [undefined, [0, 1], false], [[2, 1], [0, 1, 2], false],
    [undefined, [0, 1, 3], false], [[3], [0, 1, 2], true],
  ] as const) {
    const s = sample();
    s.profile.representations.push('Clearance');
    const geometry = { 'usd::usdgeom::mesh': { faceVertexCounts, faceVertexIndices, points: mesh.points } };
    const output = hash(JSON.stringify({ attributes: geometry, inherits: {} }));
    const id = uuidV5('6694cf7f-4e93-5e1a-b699-8a6a365d411b', 'baked/' + output);
    s.nodes.push({ path: id, attributes: { ...geometry, 'ifcxparam::baked': { outputDigest: output } } });
    s.occurrence.children!['Clearance.service'] = id;
    Object.assign(s.stamp.outputDigest, { 'Clearance.service': output });
    const buffer = file(s.nodes);
    await parseIfcx(buffer, { onParamDiagnostic: s.options.onParamDiagnostic });
    assert.deepEqual(s.diagnostics.map(d => [d.status, d.code]), valid ? [] : [['stale', 'profile']]);
    await parseFederatedIfcx([{ name: 'faces.ifcx', buffer }], s.options);
    assert.equal(s.calls(), valid ? 0 : 1);
  }
});

it('#13344 hierarchical type edges resolve intermediate and final child references', async () => {
  for (const cycle of [false, true]) {
    const s = sample();
    s.nodes[2].attributes![key] = 5;
    s.occurrence.inherits = { blockType: 'root/group/t' };
    s.nodes.push(
      { path: 'root', children: { group: 'other/group' } },
      { path: 'other', children: { group: cycle ? 'root/group' : 'branch', actual: 'type' } },
      { path: 'branch', children: { t: 'other/actual' } },
    );
    const buffer = file(s.nodes);
    await parseIfcx(buffer, s.options);
    await parseFederatedIfcx([{ name: 'nested.ifcx', buffer }], s.options);
    assert.equal(s.calls(), cycle ? 0 : 2);
    if (cycle) assert.deepEqual(s.diagnostics.map(d => d.code), ['inheritsMissing', 'inheritsMissing']);
  }
});

it('#13344 hierarchical Body edges verify and refresh the addressed bake in both readers', async () => {
  for (const mode of ['current', 'stale', 'altered', 'masked']) {
    const s = sample();
    s.occurrence.children = { Body: 'root/body' };
    s.nodes.push({ path: 'root', children: { body: path } });
    if (mode === 'masked') s.nodes.push({ path: 'root', children: { body: null } });
    if (mode !== 'current') s.nodes[2].attributes![key] = 5;
    if (mode === 'altered') s.body.attributes['usd::usdgeom::mesh'].points[1][0] = 3;
    const requests: string[] = [];
    s.options.evaluator = { evaluate: async request => {
      requests.push(request.valuesJson);
      return { status: 'ok', sourceHash: hash('changed'), records: {}, meshes: [{
        name: 'Body', positions: new Float64Array([0, 0, 0, 2, 0, 0, 0, 1, 0]),
        indices: new Uint32Array([0, 1, 2]),
      }] };
    } };
    const buffer = file(s.nodes);
    for (const model of [await parseIfcx(buffer, s.options),
      await parseFederatedIfcx([{ name: 'address.ifcx', buffer }], s.options)]) {
      const id = model.pathToId.get('item');
      const item = model.meshes.filter(m => m.expressId === id);
      const inspection = (model.displayOnlyMeshes ?? []).filter(m => m.expressId === id);
      assert.deepEqual(inspection.map(m => Math.max(...m.positions)), mode === 'altered' ? [3] : [], mode);
      assert.deepEqual(item.map(m => Math.max(...m.positions)),
        mode === 'masked' || mode === 'altered' ? [] : [mode === 'stale' ? 2 : 1], mode);
    }
    assert.deepEqual(requests, mode === 'stale' ? ['{"n":5}', '{"n":5}'] : []);
    assert.deepEqual(s.diagnostics.map(d => d.code),
      mode === 'altered' || mode === 'masked' ? ['outputDigest', 'outputDigest'] : []);
  }
});

it('#13344 the authored bake digest cannot verify a mesh supplied by a mutable template', async () => {
  const s = sample();
  const inherits = { geometry: 'template' };
  const digest = hash(JSON.stringify({ attributes: {}, inherits }));
  const id = uuidV5('6694cf7f-4e93-5e1a-b699-8a6a365d411b', 'baked/' + digest);
  s.nodes.pop();
  s.nodes.push({ path: id, inherits, attributes: { 'ifcxparam::baked': { outputDigest: digest } } },
    { path: 'template', attributes });
  s.occurrence.children = { Body: id };
  s.stamp.outputDigest.Body = digest;
  const base = file(s.nodes);
  const altered = structuredClone(mesh);
  altered.points[1][0] = 3;
  const change = { path: 'template', attributes: { 'usd::usdgeom::mesh': altered } };
  const models = [
    await parseIfcx(file([...s.nodes, change]), s.options),
    await parseFederatedIfcx([{ name: 'base.ifcx', buffer: base },
      { name: 'change.ifcx', buffer: file([change]) }], s.options),
  ];
  for (const model of models) {
    const item = model.meshes.filter(m => m.expressId === model.pathToId.get('item'));
    assert.deepEqual(item.map(m => Math.max(...m.positions)), [3]);
  }
  assert.deepEqual(s.diagnostics.map(d => [d.status, d.code]), Array(2).fill(['unverified', 'unverified']));
  assert.equal(s.calls(), 0);
});

it('#13344 a stronger type value restores a masked template input without hiding other masks', async () => {
  for (const mode of ['restored', 'missing', 'second-mask']) {
    const s = sample();
    const type = s.nodes[2];
    type.inherits = { template: 'weak' };
    if (mode === 'missing') delete type.attributes![key];
    else type.attributes![key] = 5;
    const masks: Record<string, null> = { [key]: null };
    if (mode === 'second-mask') masks['ifcxparam::value::org.example::block::other'] = null;
    s.nodes.push({ path: 'weak', inherits: { template: 'original' }, attributes: masks },
      { path: 'original', attributes: { [key]: 3 } });
    const requests: string[] = [];
    s.options.evaluator = { evaluate: async request => {
      requests.push(request.valuesJson);
      return { status: 'pending', message: 'requested' };
    } };
    const buffer = file(s.nodes);
    await parseIfcx(buffer, s.options);
    await parseFederatedIfcx([{ name: 'masks.ifcx', buffer }], s.options);
    assert.deepEqual(requests, mode === 'restored' ? Array(2).fill('{"n":5}') : [], mode);
    if (mode !== 'restored') assert.deepEqual(s.diagnostics.map(d => d.code), ['nullValue', 'nullValue']);
  }
});

for (const name of ['Body', 'Body.frame', 'Body@steel']) {
  it('#13344 empty ' + name + ' buffers clear the prior bake on an input change', async () => {
    const s = sample();
    s.nodes[2].attributes![key] = 5;
    s.options.evaluator = { evaluate: async () => ({
      status: 'ok', sourceHash: hash('empty'), records: {},
      meshes: [{ name, positions: new Float64Array(0), indices: new Uint32Array(0) }],
    }) };
    const buffer = file(s.nodes);
    for (const model of [await parseIfcx(buffer, s.options),
      await parseFederatedIfcx([{ name: 'empty-body.ifcx', buffer }], s.options)]) {
      assert.deepEqual(model.meshes.map(m => [m.positions.length, m.indices.length]), [[0, 0]]);
    }
    assert.deepEqual(s.diagnostics, []);
  });
}

it('#13344 a missing output map differs from a valid empty conditional bake', async () => {
  for (const missing of [true, false]) {
    const s = sample();
    s.nodes.pop();
    s.occurrence.children = {};
    if (missing) Reflect.deleteProperty(s.stamp, 'outputDigest');
    else Reflect.deleteProperty(s.stamp.outputDigest, 'Body');
    const buffer = file(s.nodes);
    await parseIfcx(buffer, s.options);
    await parseFederatedIfcx([{ name: 'stamp.ifcx', buffer }], s.options);
    assert.equal(s.calls(), 0);
    assert.deepEqual(s.diagnostics.map(d => d.code), missing ? ['outputDigest', 'outputDigest'] : []);
  }
});

it('#13344 a stronger sibling mask removes a weaker type input before dispatch in both readers', async () => {
  for (const mode of ['direct', 'nested', 'restored']) {
    const s = sample();
    s.nodes[2].attributes![key] = 5;
    s.nodes.push({ path: 'mask', attributes: { [key]: null } },
      { path: 'wrapped', inherits: { template: 'mask' } });
    s.occurrence.inherits = mode === 'restored' ? { template: 'wrapped', blockType: 'type' }
      : { blockType: 'type', template: mode === 'nested' ? 'wrapped' : 'mask' };
    const requests: string[] = [];
    s.options.evaluator = { evaluate: async request => {
      requests.push(request.valuesJson);
      return { status: 'pending', message: 'requested' };
    } };
    const buffer = file(s.nodes);
    for (const model of [await parseIfcx(buffer, s.options),
      await parseFederatedIfcx([{ name: 'mask.ifcx', buffer }], s.options)]) {
      assert.equal(model.meshes.length, 1);
    }
    assert.deepEqual(requests, mode === 'restored' ? Array(2).fill('{"n":5}') : [], mode);
    if (mode !== 'restored') assert.deepEqual(s.diagnostics.map(d => d.code), ['nullValue', 'nullValue']);
  }
});

it('#13344 a mesh digest cannot certify an inherited transform after a template edit', async () => {
  const transform = (x: number) => ({ transform: [
    [1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [x, 0, 0, 1],
  ] });
  for (const [removed, local, changed] of [
    [false, false, false], [false, true, false], [true, true, false],
    [true, false, false], [true, false, true],
  ]) {
    const s = sample();
    if (changed) s.nodes[2].attributes![key] = 5;
    const inherits = { placement: 'template' };
    const payload = { 'usd::usdgeom::mesh': { faceVertexIndices: mesh.faceVertexIndices, points: mesh.points },
      ...(local ? { 'usd::xformop': transform(2) } : {}) };
    const digest = hash(JSON.stringify({ attributes: payload, inherits }));
    const id = uuidV5('6694cf7f-4e93-5e1a-b699-8a6a365d411b', 'baked/' + digest);
    s.nodes.pop();
    s.nodes.push({ path: id, inherits, attributes: { ...payload, 'ifcxparam::baked': { outputDigest: digest } } },
      { path: 'template', attributes: { 'usd::xformop': transform(1) } });
    s.occurrence.children = { Body: id };
    s.stamp.outputDigest.Body = digest;
    const change = { path: 'template', attributes: { 'usd::xformop': removed ? null : transform(7) } };
    const models = [
      await parseIfcx(file([...s.nodes, change]), s.options),
      await parseFederatedIfcx([{ name: 'base.ifcx', buffer: file(s.nodes) },
        { name: 'change.ifcx', buffer: file([change]) }], s.options),
    ];
    for (const model of models) {
      assert.deepEqual(model.meshes.map(m => Math.max(...m.positions)), [local ? 3 : removed ? 1 : 8]);
    }
    assert.deepEqual(s.diagnostics.map(d => [d.status, d.code]), local ? [] : Array(2).fill(['unverified', 'unverified']));
    assert.equal(s.calls(), 0);
  }
});

it('#13344 reopening a hashed empty Body is current but an empty required envelope is stale', async () => {
  for (const name of ['Body', 'Body.frame', 'Body@steel', 'Clearance.service']) {
    const s = sample();
    const empty = { 'usd::usdgeom::mesh': { faceVertexIndices: [], points: [] } };
    const digest = hash(JSON.stringify({ attributes: empty, inherits: {} }));
    const id = uuidV5('6694cf7f-4e93-5e1a-b699-8a6a365d411b', 'baked/' + digest);
    if (name.startsWith('Body')) {
      s.nodes.pop();
      s.occurrence.children = {};
      Reflect.deleteProperty(s.stamp.outputDigest, 'Body');
    }
    else s.profile.representations.push('Clearance');
    s.nodes.push({ path: id, attributes: { ...empty, 'ifcxparam::baked': { outputDigest: digest } } });
    s.occurrence.children![name] = id;
    Object.assign(s.stamp.outputDigest, { [name]: digest });
    const buffer = file(s.nodes);
    await parseIfcx(buffer, { onParamDiagnostic: s.options.onParamDiagnostic });
    assert.deepEqual(s.diagnostics.map(d => [d.status, d.code]), name.startsWith('Body') ? [] : [['stale', 'profile']]);
    await parseFederatedIfcx([{ name: 'empty.ifcx', buffer }], s.options);
    assert.equal(s.calls(), name.startsWith('Body') ? 0 : 1);
  }
});

it('#13344 hashes authored null masks before refresh, including on a child without templates', async () => {
  for (const template of [false, true]) for (const altered of [false, true]) {
    const s = sample();
    const inherits: Record<string, string> = template ? { placement: 'template' } : {};
    const payload = { 'usd::usdgeom::mesh': { faceVertexIndices: mesh.faceVertexIndices, points: mesh.points },
      'usd::xformop': null };
    const digest = hash(JSON.stringify({ attributes: payload, inherits }));
    const id = uuidV5('6694cf7f-4e93-5e1a-b699-8a6a365d411b', 'baked/' + digest);
    s.nodes.pop();
    s.nodes.push({ path: id, inherits, attributes: { ...payload, 'ifcxparam::baked': { outputDigest: digest } } },
      { path: 'template', attributes: { 'usd::xformop': { transform: [
        [1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [9, 0, 0, 1],
      ] } } });
    if (altered) s.nodes.push({ path: id, attributes: { 'usd::visibility': null } });
    s.occurrence.children = { Body: id };
    s.stamp.outputDigest.Body = digest;
    s.nodes[2].attributes![key] = 5;
    const requests: string[] = [];
    s.options.evaluator = { evaluate: async request => {
      requests.push(request.valuesJson);
      return { status: 'ok', sourceHash: hash('updated'), records: {}, meshes: [{
        name: 'Body', positions: new Float64Array([0, 0, 0, 2, 0, 0, 0, 1, 0]),
        indices: new Uint32Array([0, 1, 2]),
      }] };
    } };
    const buffer = file(s.nodes);
    for (const model of [await parseIfcx(buffer, s.options),
      await parseFederatedIfcx([{ name: 'mask.ifcx', buffer }], s.options)]) {
      assert.deepEqual(model.meshes.map(m => Math.max(...m.positions)), altered ? [] : [2]);
      assert.deepEqual((model.displayOnlyMeshes ?? []).map(m => Math.max(...m.positions)), altered ? [1] : []);
    }
    assert.deepEqual(requests, altered ? [] : ['{"n":5}', '{"n":5}']);
    assert.deepEqual(s.diagnostics.map(d => d.code), altered ? ['outputDigest', 'outputDigest'] : []);
  }
});

it('#13344 follows long child aliases without dropping the stored Body', async () => {
  const s = sample();
  s.occurrence.children = { Body: 'n0/body' };
  for (let i = 0; i < 128; i++) {
    s.nodes.push({ path: 'n' + i, children: { body: i === 127 ? path : 'n' + (i + 1) + '/body' } });
  }
  const buffer = file(s.nodes);
  for (const model of [await parseIfcx(buffer, s.options),
    await parseFederatedIfcx([{ name: 'chain.ifcx', buffer }], s.options)]) {
    const item = model.meshes.filter(m => m.expressId === model.pathToId.get('item'));
    assert.deepEqual(item.map(m => Math.max(...m.positions)), [1]);
  }
  assert.deepEqual(s.diagnostics, []);
  assert.equal(s.calls(), 0);
});

it('#13344 unresolved baked placement keeps the owned mesh without dispatch', async () => {
  for (const mode of ['missing', 'indirect', 'cycle', 'truncated', 'usd::usdgeom::visibility', 'usd::visibility', 'resolved']) {
    const s = sample();
    const inherits = { placement: 'template' };
    const payload = { 'usd::usdgeom::mesh': { faceVertexIndices: mesh.faceVertexIndices, points: mesh.points } };
    const digest = hash(JSON.stringify({ attributes: payload, inherits }));
    const id = uuidV5('6694cf7f-4e93-5e1a-b699-8a6a365d411b', 'baked/' + digest);
    Object.assign(s.body, { path: id, inherits });
    s.body.attributes['ifcxparam::baked'].outputDigest = digest;
    s.occurrence.children = { Body: id };
    s.stamp.outputDigest.Body = digest;
    s.nodes[2].attributes![key] = 5;
    if (mode !== 'missing') s.nodes.push({ path: 'template', inherits: { next: 'ancestor' } });
    if (mode === 'cycle') s.nodes.push({ path: 'ancestor', inherits: { back: 'template' } });
    if (mode === 'resolved') s.nodes.push({ path: 'ancestor' });
    if (mode.startsWith('usd::')) s.nodes.push({ path: 'ancestor', attributes: { [mode]: null } });
    if (mode === 'truncated') {
      s.nodes.push({ path: 'ancestor', inherits: { next: 'level0' } });
      for (let i = 0; i < 12; i++)
        s.nodes.push({ path: 'level' + i, inherits: { next: 'level' + (i + 1) } });
      s.nodes.push({ path: 'level12', attributes: { 'bsi::ifc::presentation::opacity': 0.5 } });
    }
    const buffer = file(s.nodes);
    for (const model of [await parseIfcx(buffer, s.options),
      await parseFederatedIfcx([{ name: 'placement.ifcx', buffer }], { ...s.options, maxInheritDepth: 0 })]) {
      assert.deepEqual(model.meshes.map(m => Math.max(...m.positions)), [1], mode);
    }
    assert.equal(s.calls(), mode === 'resolved' ? 2 : 0, mode);
    if (mode !== 'resolved') assert.deepEqual(s.diagnostics.map(d => [d.status, d.code]),
      Array(2).fill(['unverified', 'unverified']), mode);
  }
});

it('#13344 explicit path segments do not consume the template expansion budget', async () => {
  const s = sample();
  s.occurrence.children = { Body: 'loop' + '/next'.repeat(65_537) + '/body' };
  s.nodes.push({ path: 'loop', children: { next: 'loop', body: path } });
  const buffer = file(s.nodes);
  for (const model of [await parseIfcx(buffer, s.options),
    await parseFederatedIfcx([{ name: 'direct.ifcx', buffer }], s.options)]) {
    const item = model.meshes.filter(m => m.expressId === model.pathToId.get('item'));
    assert.deepEqual(item.map(m => Math.max(...m.positions)), [1]);
  }
  assert.deepEqual(s.diagnostics, []);
  assert.equal(s.calls(), 0);
});
