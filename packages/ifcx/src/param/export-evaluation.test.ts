/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// What an evaluator is asked for, and what its answers do to an export scene.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { composeIfcx } from '../composition.js';
import type { IfcxFile, IfcxNode } from '../types.js';
import { bakedDigest, bakedPath } from './carrier.js';
import { ifcxParamEvaluator, type DefinitionEvaluator, type DefinitionRequest, type DefinitionResult, type IfcxParamModule } from './definition-evaluator.js';
import { readEvaluatedExportScene, readExportScene } from './export-scene.js';
import { sha256Digest, storedInputsHash } from './inputs-hash.js';
import { jcsCanonicalString } from './jcs.js';

const catalog = JSON.parse(readFileSync(new URL('../../../../tests/vectors/ifcx-param/catalog-products.ifcx', import.meta.url), 'utf8')) as IfcxFile;
const nodeOf = (file: IfcxFile, name: string): IfcxNode => {
  const path = file.data.map(({ children }) => children?.[name]).find(Boolean);
  return file.data.find(node => node.path === path)!;
};
const recordOf = (node: IfcxNode) => node.attributes!['ifcxparam::derived'] as { sourceHash: string; dependencies: Record<string, unknown> };
const block = (path = '#/representations/0/ops/0') => ({ record: 'extrude', path, frames: [], block: { x: [0, 1], y: [0, 1], z: [0, 1] } });
const instance = (sourceHash: string, ...body: object[]) => ({ sourceHash, records: { representations: { Body: body } }, sharedChildren: {} });

/** The answer of `answer`, or the hash that the record of the asked instance has. */
function evaluator(file: IfcxFile, answer: (request: DefinitionRequest) => DefinitionResult | undefined = () => undefined) {
  const requests: DefinitionRequest[] = [];
  const evaluate: DefinitionEvaluator['evaluate'] = async request => {
    requests.push(request);
    const name = request.definitionJson.includes('copper-elbow') ? 'Elbow_1' : request.values.width === 0.5 ? 'Basin_3' : 'Basin_1';
    return answer(request) ?? { status: 'ok', ...instance(recordOf(nodeOf(file, name)).sourceHash, block()) };
  };
  return { requests, evaluate };
}

it('asks once for each set of values, with the packages that the record names and the profile of the project', async () => {
  const asked = evaluator(catalog);
  const { elements, issues } = await readEvaluatedExportScene([catalog], asked);
  assert.equal(asked.requests.length, 3);
  assert.deepEqual(asked.requests.map(({ representations }) => representations), [['Body', 'Clearance'], ['Body', 'Clearance'], ['Body']]);
  assert.deepEqual(asked.requests.map(({ documents }) => documents.map(json => JSON.parse(json).id)), [[], [], ['example.org/pipe/copper-elbow-dims']]);
  assert.deepEqual(asked.requests.map(({ values }) => values.width), [0.6, 0.5, undefined]);
  for (const { meshes, path } of elements) assert.equal(meshes.find(({ name }) => name === 'Body')!.solids?.length, 1, path);
  // The answer has no envelope, so those stay as they are stored, with one line for each element.
  assert.deepEqual(issues.filter(({ message }) => message.startsWith('Clearance is written as a mesh')).map(({ message }) => message.replaceAll(/Clearance\.\w+/g, '*')),
    Array(3).fill('Clearance is written as a mesh, as a whole, with the triangles that the file stores: the evaluation has no record of * that can be read, the evaluation has no record of * that can be read'));
});

it('has solids for all meshes of a representation or for none', async () => {
  const envelopes = (functional: object) => ({ representations: { Body: [block()] }, envelopes: { functional, installation: block() } });
  const read = async (functional: object) => {
    const { elements, issues } = await readEvaluatedExportScene([catalog], evaluator(catalog, ({ values }) => (values.width === 0.5
      ? { status: 'ok', sourceHash: recordOf(nodeOf(catalog, 'Basin_3')).sourceHash, records: envelopes(functional), sharedChildren: {} } : undefined)));
    const { path, meshes } = elements.find(({ name }) => name === 'Basin_3')!;
    return [meshes.map(({ name, solids }) => [name, solids?.length]), issues.filter(issue => issue.path === path && issue.code === 'storedGeometry').map(({ message }) => message)];
  };
  assert.deepEqual(await read(block()), [[['Body', 1], ['Clearance.functional', 1], ['Clearance.installation', 1]], []]);
  const cut = { record: 'boolean', path: '#/clearance/0', frames: [], operation: 'difference', operands: [block(), block()] };
  assert.deepEqual(await read(cut), [[['Body', 1], ['Clearance.functional', undefined], ['Clearance.installation', undefined]],
    ['Clearance is written as a mesh, as a whole, with the triangles that the file stores: difference at #/clearance/0']]);
});

it('keeps stored triangles for hollow walls at or below IFC precision (ifcx-param#95)', async () => {
  const elbow = nodeOf(catalog, 'Elbow_1');
  const stored = readExportScene([catalog]).elements.find(item => item.path === elbow.path)!.meshes;
  for (const profile of [{ profile: 'rectangleHollow', x: 1, y: 2 }, { profile: 'circleHollow', radius: 0.5 }]) {
    // An 8 µm wall has a corner diagonal over 10 µm, but the sides are only 8 µm apart.
    for (const wall of [8e-6, 1e-5, 1.2e-5]) {
      const body = { record: 'extrude', path: '#/duct', frames: [], profile: { ...profile, origin: [0, 0], wall }, depth: 2 };
      const asked = evaluator(catalog, ({ definitionJson }) => definitionJson.includes('copper-elbow')
        ? { status: 'ok', ...instance(recordOf(elbow).sourceHash, body) } : undefined);
      const { elements, issues } = await readEvaluatedExportScene([catalog], asked);
      const { meshes, fault } = elements.find(item => item.path === elbow.path)!;
      const notices = issues.filter(issue => issue.path === elbow.path);
      assert.equal(fault, undefined);
      if (wall <= 1e-5) {
        assert.deepEqual(meshes, stored);
        assert.deepEqual(notices.map(({ code, effect }) => [code, effect]), [['storedGeometry', 'notice']]);
        assert.match(notices[0].message, /extrude at #\/duct/);
      } else {
        assert.equal(meshes[0].solids?.[0].outlines.length, 2);
        assert.deepEqual(notices, []);
      }
    }
  }
});

it('may not write an instance that evaluates to another source hash', async () => {
  const { elements } = await readEvaluatedExportScene([catalog], evaluator(catalog, ({ values }) =>
    (values.width === 0.5 ? { status: 'ok', ...instance('sha256-other', block()) } : undefined)));
  assert.deepEqual(elements.map(({ name, fault }) => [name, fault?.code]), [
    ['Basin_1', undefined], ['Basin_2', undefined], ['Basin_3', 'instanceStatus'], ['Elbow_1', undefined],
  ]);
});

it('keeps the stored triangles, and says why, when there is no evaluation', async () => {
  const failing = evaluator(catalog, ({ values }) => {
    if (values.width === 0.5) throw new Error('out of order');
    return values.width === 0.6 ? { status: 'failed', message: 'not supported yet' } : undefined;
  });
  const { elements, issues } = await readEvaluatedExportScene([catalog], failing);
  assert.deepEqual(elements.map(({ meshes, fault }) => [meshes.some(({ solids }) => solids), fault]), [[false, undefined], [false, undefined], [false, undefined], [true, undefined]]);
  assert.deepEqual(issues.filter(({ code }) => code === 'storedGeometry').map(({ effect, message }) => [effect, message.split(': ')[1]]),
    [['notice', 'not supported yet'], ['notice', 'not supported yet'], ['notice', 'out of order']]);
});

it('keeps the stored triangles of a mesh that the file moves within its element', async () => {
  const file = structuredClone(catalog);
  const elbow = nodeOf(file, 'Elbow_1');
  const body = file.data.find(({ path }) => path === elbow.children!.Body)!;
  const { 'ifcxparam::baked': _, ...own } = body.attributes!;
  const attributes = { ...own, 'usd::xformop': { transform: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 3, 1]] } };
  // The digest of a baked node covers its transform.
  const outputDigest = bakedDigest({ attributes, inherits: body.inherits as Record<string, string> ?? {} });
  body.attributes = { ...attributes, 'ifcxparam::baked': { outputDigest } };
  body.path = elbow.children!.Body = bakedPath(outputDigest);
  Object.assign(recordOf(elbow), { outputDigest: { Body: outputDigest } });
  const { elements, issues } = await readEvaluatedExportScene([file], evaluator(file));
  const [mesh] = elements.find(({ name }) => name === 'Elbow_1')!.meshes;
  assert.deepEqual([mesh.name, mesh.solids], ['Body', undefined]);
  assert.ok(issues.some(({ code, message }) => code === 'storedGeometry' && message === 'Body is written as a mesh, as a whole, with the triangles that the file stores: the file moves Body within the element'));
});

it('takes the records of a generated child from the evaluation of its host', async () => {
  const file = structuredClone(catalog);
  const [host, elbow] = [nodeOf(file, 'Basin_1'), nodeOf(file, 'Elbow_1')];
  recordOf(host).dependencies.uses = { 'group/Trap': recordOf(elbow).dependencies.definition };
  host.children!['group~Trap'] = elbow.path;
  for (const { children } of file.data) if (children?.Elbow_1) delete children.Elbow_1;
  const answer = (sourceHash: string) => evaluator(file, ({ values }) => (values.width === 0.6
    ? { status: 'ok', ...instance(recordOf(host).sourceHash, block()), sharedChildren: { 'group/Trap': instance(sourceHash, block(), block('#/second')) } } : undefined));
  const trapOf = async (sourceHash: string) => {
    const asked = answer(sourceHash);
    const { elements } = await readEvaluatedExportScene([file], asked);
    assert.ok(!asked.requests.some(({ definitionJson }) => definitionJson.includes('copper-elbow')), 'the child is not evaluated by itself');
    return elements.find(({ generated }) => generated)!;
  };
  assert.equal((await trapOf(recordOf(elbow).sourceHash)).meshes[0].solids?.length, 2);
  assert.equal((await trapOf('sha256-other')).fault?.code, 'instanceStatus');
  const { issues } = await readEvaluatedExportScene([file], evaluator(file, () => ({ status: 'failed', message: 'out of order' })));
  assert.ok(issues.some(({ path, message }) => path === elbow.path && message.endsWith(`: ${host.path}, which makes it, is not evaluated`)));
});

/** A definition with these ops, as canonical JSON. */
const document = (name: string, ...ops: object[]) =>
  jcsCanonicalString({ id: `example.org/${name}`, version: '1.0.0', inputs: {}, representations: [{ identifier: 'Body', ops }] });
const digestOf = (json: string) => sha256Digest(new TextEncoder().encode(json));
const opUsing = (name: string, json: string, more: object = {}) =>
  ({ op: 'use', id: name, ref: { definition: `example.org/${name}@1.0.0`, digest: digestOf(json) }, ...more });

/** The catalog, whose basins have these ops too, and with these documents. The record of an evaluation lists `uses`. */
function basinsWith(ops: object[], uses: Record<string, string>, documents: string[], options: {
  slot?: { definition: string; digest: string };
  context?: Record<string, object>;
} = {}): IfcxFile {
  const { slot, context } = options;
  const old = recordOf(nodeOf(catalog, 'Basin_1')).dependencies.definition as string;
  const json = catalog.data.find(({ attributes }) => String(attributes?.['ifcxparam::definition']).includes('"id":"example.org/sanitary/wall-basin",'))!.attributes!['ifcxparam::definition'] as string;
  const definition = JSON.parse(json);
  definition.representations[0].ops.push(...ops);
  if (context) definition.context = context;
  if (slot) definition.inputs.trap = { type: { slot: 'trap' }, scope: 'instance' };
  const changed = jcsCanonicalString(definition);
  const file = JSON.parse(JSON.stringify(catalog).replaceAll(old.slice(7), digestOf(changed).slice(7))) as IfcxFile;
  const project = file.data.find(({ children }) => children?.Level_1)!;
  for (const [i, text] of [changed, ...documents].entries()) {
    const path = `document-${i}`;
    project.children![`definition:${digestOf(text).slice(7)}`] = path;
    file.data.push({ path, attributes: { 'ifcxparam::definition': text } });
  }
  const basins = ['Basin_1', 'Basin_2', 'Basin_3'];
  if (slot) for (const name of basins) nodeOf(file, name).attributes!['ifcxparam::slot::org.example::sanitary.wall-basin::trap'] = slot;
  const composed = composeIfcx(file);
  for (const name of basins) {
    const { path } = nodeOf(file, name);
    const record = recordOf(nodeOf(file, name));
    record.dependencies.uses = uses;
    // The pin of the definition is one of the inputs.
    Object.assign(record, { inputsHash: storedInputsHash(composed.get(path)!.attributes) });
  }
  return file;
}

const c = document('c');
const b = document('b', opUsing('c', c));
const unused = document('unused');
const idsFor = async (file: IfcxFile) => {
  const asked = evaluator(file);
  await readEvaluatedExportScene([file], asked);
  return asked.requests.filter(({ definitionJson }) => definitionJson.includes('wall-basin')).map(({ documents }) => documents.map(json => JSON.parse(json).id));
};

it('gives the evaluator what a used definition uses in turn', async () => {
  const mesh = `sha256-${'5'.repeat(64)}`;
  const withMesh = document('b', opUsing('c', c), { op: 'mesh', digest: mesh });
  // A record lists what the definition uses itself: what a shared child uses is in the record of the child.
  const file = basinsWith([opUsing('b', withMesh, { shared: true })], { b: digestOf(withMesh) }, [withMesh, c, unused]);
  assert.deepEqual(await idsFor(file), Array(2).fill(['example.org/b', 'example.org/c']));
  file.data.find(({ children }) => children?.Level_1)!.children![`mesh:${mesh.slice(7)}`] = 'mesh';
  file.data.push({ path: 'mesh', attributes: { 'ifcxparam::mesh': 'the mesh' } });
  const asked = evaluator(file);
  await readEvaluatedExportScene([file], asked);
  assert.deepEqual(asked.requests.map(({ meshes }) => meshes), [['the mesh'], ['the mesh'], []]);
});

it('gives the evaluator what stands behind a condition that is false', async () => {
  const file = basinsWith([opUsing('c', c, { when: { op: 'lit', args: [false] } })], {}, [unused, c]);
  assert.deepEqual(await idsFor(file), Array(2).fill(['example.org/c']));
});

it('gives the evaluator what a value names, and what that uses in turn', async () => {
  // The record does not list it, since the op that reads the slot is behind a condition that is false.
  const { ref } = opUsing('b', b);
  const file = basinsWith([{ op: 'use', id: 'trap', slot: 'trap', when: { op: 'lit', args: [false] } }], {}, [b, c, unused], { slot: ref });
  assert.deepEqual(await idsFor(file), Array(2).fill(['example.org/b', 'example.org/c']));
});

it('names the document that the file does not hold as the reason', async () => {
  // The record lists it as well, and there it has no name.
  const file = basinsWith([opUsing('b', b, { shared: true })], { b: digestOf(b), 'b/c': digestOf(c) }, [b]);
  const failing = evaluator(file, ({ values }) => (values.width === undefined ? undefined : { status: 'failed', message: 'b fails to load' }));
  const { issues } = await readEvaluatedExportScene([file], failing);
  assert.deepEqual([...new Set(issues.filter(({ message }) => message.startsWith('Not evaluated')).map(({ message }) => message))],
    ['Not evaluated, so its geometry keeps the triangles that the file stores: the file does not hold example.org/c@1.0.0 (b fails to load)']);
});

it('does not say that triangles are kept for an instance whose stored geometry is left out', async () => {
  const file = structuredClone(catalog);
  const basin = nodeOf(file, 'Basin_3');
  delete (recordOf(basin) as { outputDigest?: unknown }).outputDigest;
  const { issues } = await readEvaluatedExportScene([file], evaluator(file, () => ({ status: 'failed', message: 'out of order' })));
  const messages = issues.filter(({ path }) => path === basin.path).map(({ message }) => message);
  assert.ok(messages.some(message => message.startsWith('The stored geometry is left out')), messages.join());
  assert.ok(messages.includes('Not evaluated: out of order'), messages.join());
  assert.ok(!messages.some(message => message.includes('keeps the triangles')), messages.join());
});

it('loads a definition into the package once, and again when the file has more of what it reads', async () => {
  const loads: (readonly string[])[] = [];
  const module: IfcxParamModule = {
    load: (_, documents) => {
      loads.push(documents);
      if (!documents.length) return { ok: false, diagnostics: [{ message: 'unresolved' }], unsupported: [{ message: 'b' }] };
      return { ok: true, document: { flex: values => ({ diagnostics: [], unsupported: [], ...(values.width === 1 ? instance('sha256-1') : {}) }) } };
    },
  };
  const { evaluate } = ifcxParamEvaluator(module);
  const ask = (documents: string[], width: number) =>
    evaluate({ definitionJson: '{}', definitionDigest: 'sha256-d', documents, meshes: [], values: { width }, representations: ['Body'] });
  assert.deepEqual(await ask([], 1), { status: 'failed', message: 'unresolved, and 1 more' });
  assert.deepEqual(await ask(['a'], 1), { status: 'ok', ...instance('sha256-1') });
  assert.deepEqual(await ask(['a'], 2), { status: 'failed', message: 'no reason given' });
  assert.deepEqual(loads, [[], ['a']]);
});

it('retains triangles on diagnostic, unsupported, pending or truncated answers even with matching records (ifcx-param#95)', async () => {
  const basin = nodeOf(catalog, 'Basin_1');
  for (const name of ['diagnostics', 'unsupported', 'pending', 'truncated']) {
    const detail = name === 'truncated' ? { '/diagnostics': 2 } : [{ message: 'partial result' }];
    const evaluator = ifcxParamEvaluator({
      load: () => ({
        ok: true, document: {
          flex: () => ({
            ...instance(recordOf(basin).sourceHash, block()),
            diagnostics: [], unsupported: [], [name]: detail,
          }),
        },
      }),
    });
    const { elements, issues } = await readEvaluatedExportScene([catalog], evaluator);
    const item = elements.find(({ path }) => path === basin.path)!;
    assert.equal(item.fault, undefined);
    assert.ok(item.meshes.length && item.meshes.every(mesh => !mesh.solids));
    const notice = issues.find(({ path, code }) => path === basin.path && code === 'storedGeometry');
    assert.match(notice!.message, name === 'truncated' ? /truncated report/ : /partial result/);
  }
});

it('keeps the record context in the evaluation key and refuses a malformed stamp', async () => {
  const file = structuredClone(catalog);
  const second = nodeOf(file, 'Basin_2');
  Object.assign(recordOf(second), { context: { handedness: 'mirrored' } });
  const third = nodeOf(file, 'Basin_3');
  Object.assign(recordOf(third), { context: { handedness: 'invalid' } });
  const asked = evaluator(file);
  const { issues } = await readEvaluatedExportScene([file], asked);
  assert.deepEqual(asked.requests.filter(r => r.values.width === 0.6).map(r => r.handedness), ['normal', 'mirrored']);
  assert.ok(issues.some(issue => issue.path === third.path && issue.message.includes('Invalid derived record at /context')));
});

it('ifcx-param#95 excludes only the occurrence with a missing, malformed or mismatched profile stamp', async () => {
  for (const stamp of [undefined, 'malformed', `sha256-${'0'.repeat(64)}`]) {
    const file = structuredClone(catalog);
    const target = nodeOf(file, 'Basin_3');
    if (stamp === undefined) Reflect.deleteProperty(recordOf(target), 'bakeProfileDigest');
    else Object.assign(recordOf(target), { bakeProfileDigest: stamp });
    const asked = evaluator(file);
    for (const scene of [readExportScene([file]), await readEvaluatedExportScene([file], asked)]) {
      assert.deepEqual(scene.elements.filter(e => e.fault).map(e => [e.path, e.fault?.code]), [[target.path, 'instanceStatus']]);
      assert.match(scene.elements.find(e => e.path === target.path)!.fault!.message, /bake profile/);
    }
    assert.deepEqual(asked.requests.map(r => r.values.width), [0.6, undefined]);
  }
});

it('ifcx-param#95 defaults an absent project profile to Body and checks each definition before dispatch', async () => {
  const file = structuredClone(catalog);
  const project = file.data.find(node => node.attributes?.['ifcxparam::bakeProfile'])!;
  delete project.attributes!['ifcxparam::bakeProfile'];
  const asked = evaluator(file);
  const scene = await readEvaluatedExportScene([file], asked);
  assert.deepEqual(scene.elements.filter(e => e.fault).map(e => e.name), ['Basin_1', 'Basin_2', 'Basin_3']);
  assert.deepEqual(asked.requests.map(r => r.representations), [['Body']]);
});

it('#15934 checks 1.0 stamps against representation names even with a project cut height', async () => {
  const file = basinsWith([], {}, [], { context: { cut: { kind: 'viewCut' } } });
  const project = file.data.find(node => node.attributes?.['ifcxparam::bakeProfile'])!;
  project.attributes!['ifcxparam::bakeProfile'] = { representations: ['Body', 'Clearance'], cutHeight: 1 };
  const asked = evaluator(file);
  for (const scene of [readExportScene([file]), await readEvaluatedExportScene([file], asked)]) {
    assert.equal(scene.elements.length, 4);
    assert.deepEqual(scene.elements.flatMap(e => e.fault ? [e.fault] : []), []);
  }
  const basins = asked.requests.filter(r => r.definitionJson.includes('viewCut'));
  assert.deepEqual(basins.map(r => r.representations), [['Body', 'Clearance'], ['Body', 'Clearance']]);
});

it('#15934 refuses a missing unconditional clearance even if the stored output names agree', async () => {
  const file = structuredClone(catalog);
  const target = nodeOf(file, 'Basin_3');
  const { outputDigest } = target.attributes!['ifcxparam::derived'] as { outputDigest: Record<string, string> };
  const key = 'Clearance.installation';
  assert.ok(target.children![key] && outputDigest[key]);
  delete target.children![key];
  delete outputDigest[key];
  const asked = evaluator(file);
  for (const scene of [readExportScene([file]), await readEvaluatedExportScene([file], asked)]) {
    assert.deepEqual(scene.elements.filter(e => e.fault).map(e => [e.path, e.fault?.code]), [[target.path, 'instanceStatus']]);
  }
  assert.deepEqual(asked.requests.map(r => r.values.width), [0.6, undefined]);
});

it('#15934 requires a valid profile stamp even if the pinned definition is unavailable', async () => {
  const file = structuredClone(catalog);
  const elbow = nodeOf(file, 'Elbow_1');
  const type = file.data.find(({ path }) => path === Object.values(elbow.inherits!)[0])!;
  const { digest } = type.attributes!['ifcxparam::ref'] as { digest: string };
  const embedded = nodeOf(file, `definition:${digest.slice(7)}`);
  file.data = file.data.filter(node => node !== embedded);
  const fault = (scene: ReturnType<typeof readExportScene>) => scene.elements.find(e => e.path === elbow.path)!.fault;
  assert.equal(fault(readExportScene([file])), undefined);
  for (const stamp of [undefined, 'bad']) {
    if (stamp === undefined) Reflect.deleteProperty(recordOf(elbow), 'bakeProfileDigest');
    else Object.assign(recordOf(elbow), { bakeProfileDigest: stamp });
    for (const scene of [readExportScene([file]), await readEvaluatedExportScene([file], evaluator(file))]) {
      assert.match(fault(scene)!.message, /bake profile/);
    }
  }
});

it('#15934 refuses a mixed representation array before dispatching any evaluations', async () => {
  const file = structuredClone(catalog);
  const project = file.data.find(node => node.attributes?.['ifcxparam::bakeProfile'])!;
  project.attributes!['ifcxparam::bakeProfile'] = { representations: ['Clearance', 7, null] };
  const asked = evaluator(file);
  for (const scene of [readExportScene([file]), await readEvaluatedExportScene([file], asked)]) {
    assert.equal(scene.elements.filter(e => e.fault?.code === 'instanceStatus').length, 4);
  }
  assert.equal(asked.requests.length, 0);
});

it('#15934 a dangling edge cannot hide conflicting authors with identical inherited values', async () => {
  for (const shared of [true, false]) {
    const file = structuredClone(catalog);
    const elbow = nodeOf(file, 'Elbow_1');
    const type = file.data.find(({ path }) => path === Object.values(elbow.inherits!)[0])!;
    const key = 'ifcxparam::value::org.example::pipe.copper-elbow::angle';
    const value = type.attributes![key];
    assert.ok(value !== undefined);
    file.data.push(shared ? { path: 'extra', inherits: { base: type.path } } : { path: 'extra', attributes: { [key]: value } });
    Object.assign(elbow.inherits!, { missing: 'nowhere', extra: 'extra' });
    const asked = evaluator(file);
    for (const scene of [readExportScene([file]), await readEvaluatedExportScene([file], asked)]) {
      const { fault } = scene.elements.find(e => e.path === elbow.path)!;
      if (shared) assert.equal(fault, undefined);
      else assert.match(fault?.message ?? '', /inheritsConflict.*angle/);
    }
    if (!shared) assert.ok(asked.requests.every(r => !r.definitionJson.includes('copper-elbow')));
  }
});
