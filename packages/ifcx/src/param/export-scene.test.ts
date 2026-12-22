/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// What an exporter reads from a composed file. What becomes of it in IFC is tested in @ifc-lite/create.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import type { IfcxFile, IfcxNode } from '../types.js';
import { readExportScene } from './export-scene.js';
import { storedInputsHash } from './inputs-hash.js';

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
  assert.deepEqual(scene.types.map(({ name, tag, className }) => [name, tag, className]), [
    ['B600', 'WB-600-450', 'IfcSanitaryTerminal'], ['B500', 'WB-500-400', 'IfcSanitaryTerminal'], ['DN25-90', undefined, 'IfcPipeFitting'],
  ]);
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
  assert.deepEqual(at(catalog), []);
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
  assert.equal(scene.elements.find(element => element.path === path)?.typePath, undefined);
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
