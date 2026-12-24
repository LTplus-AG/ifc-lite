/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #14937: a node whose path contains a slash was left out, without a message, when its file was read as a layer.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RelationshipType } from '@ifc-lite/data';
import { addIfcxOverlay, parseFederatedIfcx, parseIfcx } from './index.js';
import type { IfcxNode, IfcxParseResult } from './index.js';
import { readExportScene } from './param/export-scene.js';

const buffer = (data: IfcxNode[]) => new TextEncoder().encode(JSON.stringify({
  header: { id: 'slash', ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author: '', timestamp: '2026-12-24T00:00:00Z' }, imports: [], schemas: {}, data,
})).buffer as ArrayBuffer;
const node = (path: string, code: string, children: Record<string, string | null> = {}, description?: string): IfcxNode => ({
  path, children,
  attributes: {
    'bsi::ifc::class': { code, uri: '' }, 'bsi::ifc::prop::Name': code, ...(description ? { 'bsi::ifc::prop::Description': description } : {}),
    ...(code === 'IfcWall' ? { 'usd::usdgeom::mesh': { points: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faceVertexIndices: [0, 1, 2] } } : {}),
  },
});

/** Every entity with its description, its parents and whether it has a mesh. */
function content({ entities, relationships, idToPath, meshes }: IfcxParseResult): string[] {
  const drawn = new Set(meshes.map((mesh) => mesh.expressId));
  return [...idToPath].map(([id, path]) => {
    const parents = [RelationshipType.ContainsElements, RelationshipType.Aggregates]
      .flatMap((type) => relationships.getRelated(id, type, 'inverse')).map((parent) => idToPath.get(parent)).sort();
    return `${path} ${entities.getTypeName(id)} "${entities.getDescription(id)}" in ${parents.join(' and ') || 'nothing'}${drawn.has(id) ? ', drawn' : ''}`;
  }).sort();
}

/** The layers, weakest first, through every way to load them. */
async function load(...layers: IfcxNode[][]): Promise<[string, string[], IfcxParseResult][]> {
  const files = layers.map((data, i) => ({ name: `layer-${i}.ifcx`, buffer: buffer(data) }));
  let overlaid = await parseFederatedIfcx([files[0]]);
  for (const file of files.slice(1)) overlaid = await addIfcxOverlay(overlaid, file.buffer, file.name);
  const models: [string, IfcxParseResult][] = [['one file', await parseIfcx(buffer(layers.flat()))], ['layers', await parseFederatedIfcx(files)], ['overlays', overlaid]];
  return models.map(([way, model]) => [way, content(model), model]);
}

describe('nodes with a slash in their path (#14937)', () => {
  for (const [name, pathOf] of Object.entries({
    'before the GlobalId, as rooms wrote it': (id: string) => `/${id}`,
    'a room path': (id: string) => `/m0/${id}`,
    'in the middle': (id: string) => `site-1/${id}`,
    'at the end': (id: string) => `${id}/`,
  })) {
    const [project, storey, wall] = ['project', 'storey', 'wall'].map(pathOf);
    const source = [node(project, 'IfcProject', { storey }), node(storey, 'IfcBuildingStorey', { wall }), node(wall, 'IfcWall')];

    it(`${name}: a layer holds what the file alone holds`, async () => {
      const expected = [`${project} IfcProject "" in nothing`, `${storey} IfcBuildingStorey "" in ${project}`, `${wall} IfcWall "" in ${storey}, drawn`].sort();
      for (const [way, found] of await load(source)) assert.deepEqual(found, expected, way);
    });

    it(`${name}: a stronger layer changes a node, and removes one`, async () => {
      for (const [way, found] of await load(source, [node(wall, 'IfcWall', {}, 'edited')])) {
        assert.ok(found.includes(`${wall} IfcWall "edited" in ${storey}, drawn`), `${way}: ${found}`);
        assert.equal(found.length, 3, way);
      }
      for (const [way, found] of await load(source, [{ path: storey, children: { wall: null } }])) assert.equal(found.length, 2, way);
    });

    it(`${name}: the path index finds it`, async () => {
      const { pathIndex } = await parseFederatedIfcx([{ name: 'a.ifcx', buffer: buffer(source) }]);
      assert.equal(pathIndex.resolvePath(wall), wall);
      assert.deepEqual(pathIndex.getEntry(wall)?.hierarchicalPaths.includes(`${storey}/wall`), true);
    });
  }

  it('a path that no node has stays a reference by child names', async () => {
    const source = [node('project', 'IfcProject', { storey: 'storey', again: 'storey/wall' }), node('storey', 'IfcBuildingStorey', { wall: 'wall' }), node('wall', 'IfcWall')];
    for (const [way, found] of await load(source)) {
      assert.deepEqual(found.length, 3, way);
      assert.ok(found.includes('wall IfcWall "" in project and storey, drawn'), `${way}: ${found}`);
    }
  });
});

describe('a layer that names a child by the names that lead to it (#14937)', () => {
  const project = node('project', 'IfcProject', { storey: 'storey' });
  const win = { ...node('win', 'IfcWindow'), attributes: { ...node('win', 'IfcWall').attributes, 'bsi::ifc::class': { code: 'IfcWindow', uri: '' } } };
  const typed = (path: string): IfcxNode => ({ ...node(path, 'IfcWall'), inherits: { type: 'type' } });
  const edit = (path: string): IfcxNode[] => [{ path, attributes: { 'bsi::ifc::prop::Description': 'edited' } }];
  const window = (found: string[]) => found.filter((line) => line.includes('Window'));

  for (const [name, base, holders] of [
    ['nobody else refers to it', [node('storey', 'IfcBuildingStorey', { wall: 'wall' }), node('wall', 'IfcWall', { Window: 'win' })], 'wall'],
    ['another node refers to it by names', [node('storey', 'IfcBuildingStorey', { wall: 'wall', window: 'wall/Window' }), node('wall', 'IfcWall', { Window: 'win' })], 'storey and wall'],
    ['the child comes from the type', [node('storey', 'IfcBuildingStorey', { wall: 'wall', wall2: 'wall2' }), typed('wall'), typed('wall2'), node('type', 'IfcWallType', { Window: 'win' })], 'type and wall and wall2'],
  ] as [string, IfcxNode[], string][]) {
    it(`${name}: the child stays as it is, and the export names what is left out`, async (t) => {
      const warn = t.mock.method(console, 'warn', () => {});
      const source = [project, ...base, win];
      const [[, before]] = await load(source);
      for (const [way, found, model] of await load(source, edit('wall/Window'))) {
        // One file on its own has two nodes then, and the reference leads to the one without a class.
        if (!('pathIndex' in model)) continue;
        assert.deepEqual(window(found), [`win IfcWindow "" in ${holders}, drawn`], way);
        assert.deepEqual(found, before, way);
        assert.equal((model as Awaited<ReturnType<typeof parseFederatedIfcx>>).pathIndex.resolvePath('wall/Window'), 'win', way);
      }
      assert.equal(warn.mock.calls.filter(({ arguments: [text] }) => /1 node\(s\) of the layers are left out.*wall\/Window/.test(String(text))).length, 2, 'layers and overlays say so');
      const files = [source, edit('wall/Window')].map((data) => JSON.parse(new TextDecoder().decode(buffer(data))));
      for (const layers of [files, [{ ...files[0], data: files.flatMap(({ data }) => data) }]]) {
        assert.ok(readExportScene(layers).issues.some(({ path, effect }) => path === 'wall/Window' && effect === 'dropped'));
      }
    });
  }

  it('a longer path through such a child is one too', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const source = [project, node('storey', 'IfcBuildingStorey', { wall: 'wall' }), node('wall', 'IfcWall', { Window: 'win' }), { ...win, children: { Frame: 'frame' } }, node('frame', 'IfcMember')];
    const expected = (await load(source))[0][1];
    for (const [way, found] of await load(source, [...edit('wall/Window/Frame'), ...edit('wall/Window')])) assert.deepEqual(found, expected, way);
  });

  it('a node without a class at the path its own parent gives it is a node, and is drawn', async () => {
    const body: IfcxNode = { path: 'wall/Body', attributes: { 'usd::usdgeom::mesh': node('w', 'IfcWall').attributes!['usd::usdgeom::mesh'] } };
    const wall: IfcxNode = { path: 'wall', children: { Body: 'wall/Body' }, attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: '' } } };
    for (const [way, found] of await load([project, node('storey', 'IfcBuildingStorey', { wall: 'wall' }), wall, body])) {
      assert.ok(found.includes('wall IfcWall "" in storey, drawn'), `${way}: ${found}`);
    }
  });

  it('a deleted node with a slash is not named as left out', () => {
    const files = [[project, node('/wall', 'IfcWall')], [{ path: '/wall', attributes: { 'ifclite::deleted': true } }]].map((data) => JSON.parse(new TextDecoder().decode(buffer(data))));
    assert.deepEqual(readExportScene(files).issues.filter(({ message }) => message.includes('left out')), []);
  });
});
