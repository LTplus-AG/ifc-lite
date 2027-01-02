/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// What an exporter reads from a composed file. What becomes of it in IFC is tested in @ifc-lite/create.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import type { IfcxFile, IfcxNode } from '../types.js';
import { readExportScene } from './export-scene.js';
import { sha256Digest, storedInputsHash } from './inputs-hash.js';
import { jcsCanonicalString } from './jcs.js';

const vector = (name: string) => JSON.parse(readFileSync(new URL(`../../../../tests/vectors/ifcx-param/${name}`, import.meta.url), 'utf8'));
const catalog = vector('catalog-products.ifcx') as IfcxFile;
const REF = 'ifcxparam::ref';
const nodeOf = (file: IfcxFile, name: string): IfcxNode => {
  const path = file.data.map(({ children }) => children?.[name]).find(Boolean);
  return file.data.find(node => node.path === path)!;
};
const layer = (...data: IfcxNode[]): IfcxFile => ({ ...catalog, data });

it('reads places, types, checked meshes and envelope kinds of the catalogue example', () => {
  const scene = readExportScene([catalog]);
  assert.deepEqual(scene.spatial.map(({ name, elevation }) => [name, elevation]), [['Level_1', undefined]]);
  assert.deepEqual(scene.types.map(({ name, catalog, className }) => [name, catalog.articleNumber, className]), [
    ['B600', 'WB-600-450', 'IfcSanitaryTerminal'], ['B500', 'WB-500-400', 'IfcSanitaryTerminal'], ['DN25-90', undefined, 'IfcPipeFitting'],
  ]);
  assert.deepEqual(scene.types.map(({ tag }) => tag), ['WB-600-450', 'WB-500-400', undefined]);
  const [basin, second] = scene.elements;
  assert.deepEqual(basin.meshes.map(({ name }) => name), ['Body', 'Clearance.functional', 'Clearance.installation']);
  assert.deepEqual(basin.meshes.map(({ key }) => key), second.meshes.map(({ key }) => key));
  assert.deepEqual([...basin.envelopeKinds].sort(), [['functional', 'functional'], ['installation', 'installation']]);
  assert.deepEqual(scene.elements.map(({ fault, parametric }) => [fault, parametric]), Array(4).fill([undefined, true]));
});

it('hashes the stored inputs without the definition as the published vectors do', () => {
  for (const { name, type, occurrence, digest } of vector('inputs-hash.json').inputsHash) {
    assert.equal(storedInputsHash(new Map([...Object.entries(type), ...Object.entries(occurrence)])), digest, name);
  }
});

it('still sees changed inputs when the pinned definition is not in the file', () => {
  const file = structuredClone(catalog);
  const elbow = nodeOf(file, 'Elbow_1');
  const type = file.data.find(({ path }) => path === Object.values(elbow.inherits!)[0])!;
  const { digest } = type.attributes![REF] as { digest: string };
  file.data = file.data.filter(({ path }) => path !== nodeOf(file, `definition:${digest.slice(7)}`).path);
  const read = () => readExportScene([file]);
  const issues = (scene = read()) => scene.issues.filter(({ path, code }) => path === elbow.path && code === 'unresolvedDefinition').length;
  assert.equal(issues(), 1);
  assert.equal(read().elements.at(-1)!.fault, undefined);
  type.attributes!['ifcxparam::value::org.example::pipe.copper-elbow::angle'] = 1;
  assert.equal(read().elements.at(-1)!.fault?.code, 'instanceStatus');
});

it('gives the reason an instance may not be written', () => {
  const { path } = nodeOf(catalog, 'Basin_1');
  const fault = (attributes: Record<string, unknown>) => readExportScene([catalog, layer({ path, attributes })]).elements[0].fault;
  assert.equal(fault({}), undefined);
  for (const status of ['stale', 'failed']) assert.match(fault({ 'ifcxparam::stale': { status } })!.message, new RegExp(status));
  assert.match(fault({ 'ifcxparam::derived': null })!.message, /never evaluated/);
  assert.match(fault({ 'ifcxparam::value::org.example::sanitary.wall-basin::typo': 1 })!.message, /typo/);
});

it('writes a node once, and names the second place', () => {
  const { path } = nodeOf(catalog, 'Elbow_1');
  const storey = nodeOf(catalog, 'Level_1');
  const scene = readExportScene([catalog, layer({ path: storey.path, children: { Again: path } })]);
  assert.equal(scene.elements.filter(element => element.path === path).length, 1);
  assert.deepEqual(scene.issues.filter(({ code }) => code === 'sharedNode').map(issue => [issue.path, issue.effect]), [[path, 'dropped']]);
});

it('gives each entry a place that sorts its list as it stands, by child name and not by the file', () => {
  const at = (path: string, className: string, children = {}): IfcxNode => ({ path, children, attributes: { 'bsi::ifc::class': { code: className } } });
  const { spatial, elements } = readExportScene([layer(at('b', 'IfcWall'), at('c', 'IfcWall'), at('a', 'IfcWall'), at('s', 'IfcBuildingStorey', { 2: 'b', 10: 'a' }),
    at('t', 'IfcBuildingStorey', { X: 'c' }), at('project', 'IfcProject', { Upper: 't', Lower: 's' }))]);
  assert.deepEqual([spatial, elements].map(list => list.map(({ path }) => path)), [['s', 't'], ['a', 'b', 'c']]);
  for (const list of [spatial, elements, readExportScene([catalog]).types]) assert.deepEqual([...list].reverse().sort((a, b) => a.order - b.order), list);
  // A storey comes before what stands in it, and that before the next storey.
  assert.deepEqual([...elements, ...spatial].sort((a, b) => a.order - b.order).map(({ path }) => path), ['s', 'a', 'b', 't', 'c']);
});

it('leaves out the one output whose digest is wrong or whose node is missing, and keeps the others', () => {
  const names = (file: IfcxFile) => {
    const { elements, issues } = readExportScene([file]);
    const element = elements.find(({ name }) => name === 'Basin_3')!;
    return [element.meshes.map(({ name }) => name), issues.filter(({ path, code }) => path === element.path && code === 'geometryNotVerified').length];
  };
  assert.deepEqual(names(catalog), [['Body', 'Clearance.functional', 'Clearance.installation'], 0]);
  const body = (file: IfcxFile) => file.data.find(({ path }) => path === nodeOf(file, 'Basin_3').children!.Body)!;
  const changed = structuredClone(catalog);
  (body(changed).attributes!['usd::usdgeom::mesh'] as { points: number[][] }).points[0][0] += 0.001;
  assert.deepEqual(names(changed), [['Clearance.functional', 'Clearance.installation'], 1]);
  const missing = structuredClone(catalog);
  missing.data = missing.data.filter(({ path }) => path !== body(catalog).path);
  assert.deepEqual(names(missing), [['Clearance.functional', 'Clearance.installation'], 1]);
});

it('names each node that has no place in the tree, no class or no target, and nothing the elements use', () => {
  const at = (file: IfcxFile) => readExportScene([file]).issues.filter(({ message }) => !message.startsWith('Not written'));
  // Ports without a digest, as in files of ifcx-param 0.4.0.
  const undigested = structuredClone(catalog);
  for (const { attributes } of undigested.data) delete (attributes?.['ifcxparam::derived'] as { portsDigest?: string } | undefined)?.portsDigest;
  assert.deepEqual(at(undigested).map(({ code }) => code), Array(4).fill('port'));
  const code = (code: string) => ({ attributes: { 'bsi::ifc::class': { code } } });
  const file = layer(
    { path: 'project', children: { Group: 'group', Again: 'group', Gone: 'gone' }, ...code('IfcProject') },
    { path: 'group', children: { W: 'wall' } }, { path: 'wall', ...code('IfcWall') }, { path: 'loose', attributes: { 'org.example::note': 1 } });
  assert.deepEqual(at(file).map(({ path, code, effect }) => [path, code, effect]).sort(), [
    ['group', 'sharedNode', 'dropped'], ['group', 'unsupportedClass', 'dropped'], ['loose', 'notInProject', 'dropped'], ['project', 'notMapped', 'loss'],
  ]);
});

it('names a type edge that does not follow from the class of the occurrence', () => {
  const { path } = nodeOf(catalog, 'Basin_1');
  const scene = readExportScene([catalog, layer({ path, attributes: { 'bsi::ifc::class': { code: 'IfcTank' } } })]);
  const element = scene.elements.find(element => element.path === path)!;
  assert.equal(element.typePath, undefined);
  assert.match(element.fault!.message, /IfcTank.*sanitaryTerminalType.*IfcSanitaryTerminal/);
  const [issue] = scene.issues.filter(({ code }) => code === 'typeNotWritten');
  assert.deepEqual([issue.path, issue.effect], [path, 'loss']);
  assert.match(issue.message, /sanitaryTerminalType/);
});

it('reports georeferencing and imports, which the output does not have', () => {
  const site: IfcxNode = { path: 'site', attributes: { 'bsi::ifc::class': { code: 'IfcSite' }, 'ifclite::georeference::v1': {} } };
  const file = layer({ path: 'project', children: { S: 'site' }, attributes: { 'bsi::ifc::class': { code: 'IfcProject' } } }, site);
  file.imports = [{ uri: 'https://example.org/other.ifcx' }];
  assert.deepEqual(readExportScene([file]).issues.map(({ path, code }) => [path, code]), [['project', 'notMapped'], ['site', 'notMapped']]);
});

it('drops an instance whose record cannot match, also when its pin is gone', () => {
  const faultAfter = (name: string, edit: (node: IfcxNode, file: IfcxFile) => void) => {
    const file = structuredClone(catalog);
    const node = nodeOf(file, name);
    edit(node, file);
    return readExportScene([file]).elements.find(({ path }) => path === node.path)!.fault?.code;
  };
  assert.equal(faultAfter('Elbow_1', () => {}), undefined);
  assert.equal(faultAfter('Elbow_1', node => { delete node.inherits; }), 'instanceStatus');
  assert.equal(faultAfter('Elbow_1', node => {
    delete node.inherits;
    node.attributes!['ifcxparam::value::org.example::pipe.copper-elbow::angle'] = 9;
  }), 'instanceStatus');
  assert.equal(faultAfter('Basin_1', (node, file) => {
    file.data = file.data.filter(({ path }) => path !== Object.values(node.inherits!)[0]);
  }), 'instanceStatus');
});

it('says so when nothing tells whether stored geometry is current', () => {
  const file = structuredClone(catalog);
  const node = nodeOf(file, 'Elbow_1');
  delete node.inherits;
  delete (node.attributes!['ifcxparam::derived'] as { inputsHash?: string }).inputsHash;
  const { elements, issues } = readExportScene([file]);
  const element = elements.find(({ path }) => path === node.path)!;
  assert.deepEqual([element.fault, element.meshes.map(({ name }) => name)], [undefined, ['Body']]);
  assert.deepEqual(issues.filter(({ path, code }) => path === node.path && code === 'instanceStatus').map(({ effect }) => effect), ['notice']);
});

it('names an edge that a stronger layer leads nowhere, or back to a node above', () => {
  const storey = nodeOf(catalog, 'Level_1');
  const overlay = layer({ path: storey.path, children: { Lost: 'nowhere', Self: storey.path }, inherits: { common: 'nowhere' } });
  const { issues } = readExportScene([catalog, overlay]);
  const messages = issues.filter(({ path }) => path === storey.path).map(({ message }) => message);
  for (const expected of [/^Lost leads to nowhere/, /^common leads to nowhere/, /stands above itself/]) {
    assert.equal(messages.filter(message => expected.test(message)).length, 1, String(expected));
  }
});

it('keeps an instance and its geometry when a node is missing that its hashes do not need', () => {
  const file = structuredClone(catalog);
  const elbow = nodeOf(file, 'Elbow_1');
  const type = file.data.find(({ path }) => path === Object.values(elbow.inherits!)[0])!;
  const body = file.data.find(({ path }) => path === elbow.children!.Body)!;
  type.inherits = { layer: 'nowhere' };
  file.data.find(({ path }) => path === body.inherits!.material)!.inherits = { other: 'nowhere' };
  const { elements, issues } = readExportScene([file]);
  const element = elements.find(({ path }) => path === elbow.path)!;
  assert.deepEqual([element.fault, element.meshes.map(({ name }) => name)], [undefined, ['Body']]);
  assert.deepEqual(issues.filter(({ path, code }) => path === elbow.path && code === 'geometryNotVerified').length, 1);
  type.attributes!['ifcxparam::value::org.example::pipe.copper-elbow::angle'] = 1;
  assert.equal(readExportScene([file]).elements.find(({ path }) => path === elbow.path)!.fault?.code, 'instanceStatus');
});

it('takes a child for a part when its name ends in the id of an element op of the definition around it', () => {
  const file = structuredClone(catalog);
  const basin = nodeOf(file, 'Basin_1');
  const type = file.data.find(({ path }) => path === Object.values(basin.inherits!)[0])!;
  const document = { id: 'example.org/railing', version: '1.0.0', representations: { Body: [{ op: 'loop', do: [{ id: 'post', op: 'element' }] }] } };
  const json = jcsCanonicalString(document);
  const digest = sha256Digest(new TextEncoder().encode(json));
  const project = file.data.find(({ attributes }) => (attributes?.['bsi::ifc::class'] as { code: string })?.code === 'IfcProject')!;
  project.children![`definition:${digest.slice(7)}`] = 'railing';
  type.attributes![REF] = { definition: 'example.org/railing@1.0.0', digest };
  basin.children = { ...basin.children, 'post:P1': 'part', Post: 'hosted' };
  const element = (path: string): IfcxNode => ({ path, attributes: { 'bsi::ifc::class': { code: 'IfcMember' } } });
  file.data.push({ path: 'railing', attributes: { 'ifcxparam::definition': json } }, element('part'), element('hosted'));
  const made = readExportScene([file]).elements.filter(({ className }) => className === 'IfcMember').map(({ name, generated }) => [name, generated]);
  assert.deepEqual(made, [['Post', false], ['post:P1', true]]);
});

it('takes a mesh without a bake as its name says, and leaves out one that its transform makes flat', () => {
  const mesh = { points: [[0, 0, 0], [1, 0, 0], [0, 2, 0], [0, 0, 3]], faceVertexIndices: [0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2] };
  const shape = (path: string, z: number): IfcxNode => ({ path, attributes: {
    'usd::usdgeom::mesh': mesh, 'usd::xformop': { transform: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, z, 0], [0, 0, 0, 1]] },
  } });
  const code = (code: string) => ({ attributes: { 'bsi::ifc::class': { code } } });
  const { elements: [wall], issues } = readExportScene([layer(
    { path: 'project', children: { W: 'wall' }, ...code('IfcProject') },
    { path: 'wall', children: { Void: 'a', 'Clearance.service': 'b', Core: 'c', Air: 'd', Flat: 'e' }, ...code('IfcWall') },
    ...['a', 'b', 'c', 'd'].map(path => shape(path, 1)), shape('e', 0),
  )]);
  assert.deepEqual(wall.meshes.map(({ name, part }) => [name, part]), [['Clearance.service', undefined], ['Void', undefined], ['Body', 'Air'], ['Body', 'Core']]);
  assert.deepEqual(issues.map(({ path, code }) => [path, code]), [['wall', 'geometryNotWritten']]);
});

it('leaves out a mesh whose face counts do not cover its indices, and takes an empty list of counts as triangles', () => {
  const points = [[0, 0, 0], [1, 0, 0], [0, 2, 0], [0, 0, 3]];
  const faceVertexIndices = [0, 2, 1, 0, 1, 3];
  const code = (code: string) => ({ 'bsi::ifc::class': { code } });
  const wall = (path: string, mesh: object): IfcxNode => ({ path, attributes: { ...code('IfcWall'), 'usd::usdgeom::mesh': mesh } });
  const { elements, issues } = readExportScene([layer(
    { path: 'project', children: { A: 'few', B: 'many', C: 'hollow', D: 'none', E: 'bare', F: 'empty', G: 'all' }, attributes: code('IfcProject') },
    wall('few', { points, faceVertexIndices, faceVertexCounts: [3] }),
    wall('many', { points, faceVertexIndices, faceVertexCounts: [3, 3, 3] }),
    wall('hollow', { points: [], faceVertexIndices: [], faceVertexCounts: [3, 3] }),
    wall('none', { points: [], faceVertexIndices: [], faceVertexCounts: [] }),
    wall('bare', { points: [], faceVertexIndices: [] }),
    wall('empty', { points, faceVertexIndices, faceVertexCounts: [] }),
    wall('all', { points, faceVertexIndices, faceVertexCounts: [3, 3] }),
  )]);
  assert.deepEqual(elements.map(({ path, meshes }) => [path, meshes.length]), [['few', 0], ['many', 0], ['hollow', 0], ['none', 0], ['bare', 0], ['empty', 1], ['all', 1]]);
  assert.deepEqual(issues.map(({ path, code }) => [path, code]), ['few', 'many', 'hollow'].map(path => [path, 'geometryNotWritten']));
});

it('drops an occurrence with another pin than its type, and keeps one that repeats it', () => {
  for (const [pinOf, faults] of [['Elbow_1', ['instanceStatus']], ['Basin_3', []]] as const) {
    const file = structuredClone(catalog);
    const basin = nodeOf(file, 'Basin_1');
    const other = file.data.find(({ path }) => path === Object.values(nodeOf(file, pinOf).inherits!)[0])!;
    basin.attributes![REF] = other.attributes![REF];
    // The record fits what the occurrence reads, so that the pin alone is wrong.
    const type = file.data.find(({ path }) => path === basin.inherits!.sanitaryTerminalType)!;
    const inputs = new Map(Object.entries({ ...type.attributes, ...basin.attributes }).filter(([key]) => /^ifcxparam::(ref$|row$|value::)/.test(key)));
    (basin.attributes!['ifcxparam::derived'] as Record<string, unknown>).inputsHash = storedInputsHash(inputs);
    const { fault } = readExportScene([file]).elements.find(({ name }) => name === 'Basin_1')!;
    assert.deepEqual(fault ? [fault.code] : [], faults, pinOf);
    if (fault) assert.match(fault.message, /pins another definition than its type/);
  }
});

it('takes the inputs, pin, row and catalogue entry of a type from its edges, and nothing else', () => {
  const file = structuredClone(catalog);
  const path = nodeOf(file, 'Basin_1').inherits!.sanitaryTerminalType!;
  const type = file.data.find(node => node.path === path)!;
  const own = type.attributes!;
  const ofBase = Object.fromEntries(Object.entries(own).filter(([key]) => key !== 'bsi::ifc::class'));
  type.attributes = { 'bsi::ifc::class': own['bsi::ifc::class'] };
  type.inherits = { base: 'base' };
  file.data.push({ path: 'base', attributes: { ...ofBase, 'bsi::ifc::prop::TypeName': 'Other', 'bsi::ifc::prop::Colour': 'red', 'ifcxparam::ifc': { type: { ElementType: 'x' } } } });
  const typeOf = (layers: IfcxFile): ReturnType<typeof readExportScene>['types'][number] | undefined => readExportScene([layers]).types.find(entry => entry.path === path);
  const read = typeOf(file)!;
  assert.deepEqual([read.name, read.row, read.catalog.articleNumber], ['B600', 'B600', 'WB-600-450']);
  assert.ok(read.library && read.values.some(({ source }) => source === 'width'));
  assert.deepEqual([read.classifications, read.attributes, read.values.filter(({ source }) => source.includes('Colour'))], [[], {}, []]);
  // A class that only the base has makes it no type.
  delete type.attributes['bsi::ifc::class'];
  file.data.at(-1)!.attributes!['bsi::ifc::class'] = own['bsi::ifc::class'];
  assert.equal(typeOf(file), undefined);
});

it('ifcx-param#34 a missing node above an instance hides no fault of its type edge', () => {
  const elbow = nodeOf(catalog, 'Elbow_1');
  const [[edge, type]] = Object.entries(elbow.inherits!);
  assert.ok(type);
  const read = (change: IfcxNode[]) => {
    const element = readExportScene([catalog, layer(...change)]).elements.find(({ path }) => path === elbow.path)!;
    return [element.fault?.message, element.typePath];
  };
  const above = (path: string): IfcxNode => ({ path, inherits: { layer: 'gone' } });
  // The stored inputs still have the hash of the record in each case.
  assert.deepEqual(read([above(elbow.path)]), [undefined, type]);
  assert.deepEqual(read([above(type)]), [undefined, type]);
  assert.match(read([above(type), { path: 'other' }, { path: elbow.path, inherits: { otherType: 'other' } }])[0]!, /typeAmbiguous.*otherType/);
  const file = structuredClone(catalog);
  const node = nodeOf(file, 'Elbow_1');
  const { attributes } = file.data.find(({ path }) => path === type)!;
  node.attributes = { ...Object.fromEntries(Object.entries(attributes!).filter(([key]) => key.startsWith('ifcxparam::'))), ...node.attributes };
  node.inherits = { layer: 'gone', [edge]: 'gone too' };
  assert.match(readExportScene([file]).elements.find(({ path }) => path === node.path)!.fault!.message, new RegExp(`inheritsMissing.*${edge}`));
});
