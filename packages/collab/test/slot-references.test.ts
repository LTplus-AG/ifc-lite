/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14951: a model rebuilt from its slot of a room resolves the same references
 * as the original file, those by child names and those in attributes included.
 */

import { describe, expect, it } from 'vitest';
import { RelationshipType } from '@ifc-lite/data';
import { encodeIfcxImage, parseIfcx, type IfcxParseResult } from '@ifc-lite/ifcx';
import { getAttribute } from '../src/doc/entity.js';
import { createCollabDoc } from '../src/doc/schema.js';
import { createModelSlot, getModelSlot, type ModelSlotRef } from '../src/doc/model-slot.js';
import { seedFromIfcx } from '../src/snapshot/from-ifcx.js';
import { snapshotToIfcx } from '../src/snapshot/to-ifcx.js';

const ofClass = (code: string) => ({ 'bsi::ifc::class': { code, uri: '' }, 'bsi::ifc::prop::Name': code });
const triangle = (x: number) => ({ 'usd::usdgeom::mesh': { points: [[x, 0, 0], [x + 1, 0, 0], [x, 1, 0]], faceVertexIndices: [0, 1, 2] } });
const pixels = { width: 1, height: 1, rgba: new Uint8Array([10, 20, 30, 255]), repeatS: true, repeatT: false };

/** The file, with every path and every reference in it spelled by `at`. */
const fileOf = (at: (path: string) => string): string => JSON.stringify({
  header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: 't' }, imports: [], schemas: {},
  data: [
    { path: at('project'), attributes: ofClass('IfcProject'), children: { storey: at('storey') } },
    // `wall/Window` is the node `win`. `wall/Part` is a node of its own without a `Bolt`, so `wall/Part/Bolt` goes by the names below `wall`.
    { path: at('storey'), attributes: ofClass('IfcBuildingStorey'), children: { wall: at('wall'), window: at('wall/Window'), bolt: at('wall/Part/Bolt'), space: at('space') } },
    { path: at('wall'), inherits: { type: at('library/Type') }, children: { Window: at('win'), Part: at('part') }, attributes: {
      ...ofClass('IfcWall'), ...triangle(0),
      'ifclite::appearance::v1': { image: { ref: at('image') }, uvs: [0, 0, 1, 0, 0, 1], repeatS: true, repeatT: false },
      'custom::note': { ref: 'wall' },
    } },
    { path: at('win'), attributes: { ...ofClass('IfcWindow'), ...triangle(5), 'bsi::ifc::system::partofsystem': [{ ref: at('system') }] } },
    { path: at('wall/Part'), attributes: ofClass('IfcBuildingElementPart') },
    { path: at('part'), attributes: ofClass('IfcMember'), children: { Bolt: at('bolt') } },
    { path: at('bolt'), attributes: { ...ofClass('IfcMechanicalFastener'), 'bsi::ifc::system::partofsystem': { ref: at('system') } } },
    { path: at('space'), attributes: ofClass('IfcSpace'), children: { boundary: at('boundary') } },
    { path: at('boundary'), attributes: { 'bsi::ifc::spaceBoundary': { relatedelement: { ref: at('wall') }, relatingspace: { ref: at('space') } } } },
    { path: at('library'), children: { Type: at('type') } },
    { path: at('type'), attributes: { 'custom::made-by': 'type' } },
    { path: at('system'), attributes: ofClass('IfcDistributionSystem') },
    { path: at('image'), attributes: { 'ifclite::image::v1': encodeIfcxImage(pixels).value } },
  ],
});

interface SpatialNode { expressId: number; children: SpatialNode[]; elements: number[] }

/** Everything the references of the file decide, by the paths of the file. */
async function content(text: string, pathInFile: (path: string) => string = (path) => path) {
  const model: IfcxParseResult = await parseIfcx(new TextEncoder().encode(text).buffer as ArrayBuffer);
  const pathOf = (id: number): string => pathInFile(model.idToPath.get(id) ?? '');
  const relations = [RelationshipType.Aggregates, RelationshipType.ContainsElements, RelationshipType.AssignsToGroup];
  const tree = (node: SpatialNode): unknown => ({ path: pathOf(node.expressId), elements: node.elements.map(pathOf).sort(), children: node.children.map(tree) });
  return {
    elements: Object.fromEntries([...model.idToPath.keys()].map((id) => [pathOf(id), {
      type: model.entities.getTypeName(id),
      heldBy: relations.map((relation) => model.relationships.getRelated(id, relation, 'inverse').map(pathOf).sort()),
    }])),
    tree: tree(model.spatialHierarchy.project as SpatialNode),
    meshes: model.meshes.map((mesh) => [pathOf(mesh.expressId), mesh.positions[0], mesh.texture ? Array.from(mesh.texture.rgba) : null]),
  };
}

/** The model of `slot` as someone who joins the room reads it. */
const rebuilt = (doc: ReturnType<typeof createCollabDoc>, slot: ModelSlotRef): string => JSON.stringify(snapshotToIfcx(doc, { slot }));

describe('references of an IFCX model in a room (#14951)', () => {
  for (const [name, at] of Object.entries({
    'paths as they are': (path: string) => path,
    'paths with a leading slash': (path: string) => `/${path}`,
  })) {
    it(`${name}: both copies resolve every reference as the file does`, async () => {
      const file = fileOf(at);
      const original = await content(file);
      // The file itself holds what the references say. Without this the comparison could be of two empty models.
      expect(original.elements[at('win')].heldBy.flat()).toEqual(expect.arrayContaining([at('storey'), at('system')]));
      expect(original.elements[at('bolt')].heldBy.flat()).toEqual(expect.arrayContaining([at('storey'), at('system')]));
      expect(JSON.stringify(original.tree)).toContain(`{"path":"${at('space')}","elements":["${at('wall')}"]`);
      expect(original.meshes).toContainEqual([at('wall'), 0, [10, 20, 30, 255]]);

      const doc = createCollabDoc();
      for (const [order, slotId] of ['m0', 'm1'].entries()) {
        seedFromIfcx(doc, file, { slot: createModelSlot(doc, slotId, { name: slotId, order, paths: 'verbatim' }) });
      }
      for (const slotId of ['m0', 'm1']) {
        const text = rebuilt(doc, getModelSlot(doc, slotId)!);
        expect(await content(text, (path) => path.slice(`/${slotId}/`.length))).toEqual(original);
        const wall = JSON.parse(text).data.find((node: { path: string }) => node.path === `/${slotId}/${at('wall')}`);
        expect(wall.attributes['ifclite::appearance::v1']).toEqual({ image: { ref: `/${slotId}/${at('image')}` }, uvs: [0, 0, 1, 0, 0, 1], repeatS: true, repeatT: false });
        expect(wall.attributes['custom::note'], 'nobody knows that this is a path').toEqual({ ref: 'wall' });
      }
    });
  }

  it('a slot from before, which drops a leading slash, resolves them too', async () => {
    const doc = createCollabDoc();
    const slot = createModelSlot(doc, 'm0', { name: 'before', order: 0 });
    seedFromIfcx(doc, fileOf((path) => `/${path}`), { slot });
    expect(await content(rebuilt(doc, slot), (path) => path.slice('/m0'.length))).toEqual(await content(fileOf((path) => `/${path}`)));
  });

  it('only the places the readers follow are changed, and the rest may be nested as deep as it likes', () => {
    const doc = createCollabDoc();
    const slot = createModelSlot(doc, 'm0', { name: 'deep', order: 0, paths: 'verbatim' });
    const deep = `${'['.repeat(50_000)}{"ref":"image"}${']'.repeat(50_000)}`;
    const data = `[{"path":"wall","attributes":{"ifclite::appearance::v1":{"image":{"ref":"image"},"vendor":{"ref":"image"},"extension":${deep}}}}]`;
    seedFromIfcx(doc, `{"header":{"id":"x","ifcxVersion":"ifcx_alpha","dataVersion":"1","author":"a","timestamp":"t"},"imports":[],"schemas":{},"data":${data}}`, { slot });
    const appearance = getAttribute(doc, '/m0/wall', 'ifclite::appearance::v1') as Record<string, unknown>;
    expect(appearance.image).toEqual({ ref: '/m0/image' });
    expect(appearance.vendor).toEqual({ ref: 'image' });
    expect(Array.isArray(appearance.extension)).toBe(true);
  });

  it('a child and a template that are called `__proto__` stay', () => {
    const doc = createCollabDoc();
    const slot = createModelSlot(doc, 'm0', { name: 'names', order: 0, paths: 'verbatim' });
    const node = (rest: object) => ({ path: 'wall', attributes: ofClass('IfcWall'), ...rest });
    const file = (data: object[]) => JSON.stringify({ header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: 't' }, imports: [], schemas: {}, data });
    seedFromIfcx(doc, file([node({ children: { ['__proto__']: 'win' }, inherits: { ['__proto__']: 'type' } }), node({ children: { Door: 'door' } }), { path: 'win' }, { path: 'type' }, { path: 'door' }]), { slot });
    const [wall] = JSON.parse(rebuilt(doc, slot)).data;
    expect(Object.entries(wall.children)).toEqual([['__proto__', '/m0/win'], ['Door', '/m0/door']]);
    expect(Object.entries(wall.inherits)).toEqual([['__proto__', '/m0/type']]);
  });
});
