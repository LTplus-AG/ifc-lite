/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #14937: a node whose path contains a slash was left out, without a message, when its file was read as a layer.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RelationshipType } from '@ifc-lite/data';
import { addIfcxOverlay, parseFederatedIfcx, parseIfcx } from './index.js';
import type { IfcxNode, IfcxParseResult } from './index.js';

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
