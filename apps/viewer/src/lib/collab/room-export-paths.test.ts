/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which models an IFCX export un-homes from their room slot (#4444): the
 * recipient's reconstructed `room:<roomId>:<slotId>` models and nothing else.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { LEGACY_ROOM_SLOT, roomModelIdFor, roomSlotRef } from './model-slot-ref.js';
import { roomExportPathPrefix } from './room-export-paths.js';
import { createCollabDoc, seedFromIfcx, seedFromStep, snapshotToIfcx } from '@ifc-lite/collab';
import { RelationshipType } from '@ifc-lite/data';
import { Ifc5Exporter } from '@ifc-lite/export';
import { parseFederatedIfcx } from '@ifc-lite/ifcx';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { buildIfcxDataStore, IfcParser, parseIfcx, type IfcDataStore } from '@ifc-lite/parser';
import { buildStepSeedSource } from './step-seed.js';

describe('roomExportPathPrefix (#4444)', () => {
  it('names the slot prefix for a recipient room model, in every slot', () => {
    const roomId = 'ab12cd34ef56';
    const models = new Map([
      [roomModelIdFor(roomId, 'm0'), roomSlotRef(0)],
      [roomModelIdFor(roomId, 'm1'), roomSlotRef(1)],
      [roomModelIdFor(roomId, 'm10'), roomSlotRef(10)],
    ]);
    const state = { collabRoomId: roomId, collabRoomModels: models };
    assert.equal(roomExportPathPrefix(state, 'room:ab12cd34ef56:m0'), '/m0');
    assert.equal(roomExportPathPrefix(state, 'room:ab12cd34ef56:m1'), '/m1');
    assert.equal(roomExportPathPrefix(state, 'room:ab12cd34ef56:m10'), '/m10');
  });

  it("leaves an owner's own models alone even though they are in a room slot", () => {
    // The owner shared two files: the loader's ids, seeded into m0 and m1.
    const state = {
      collabRoomId: 'r1',
      collabRoomModels: new Map([
        ['model-1712345678-1', roomSlotRef(0)],
        ['model-1712345678-2', roomSlotRef(1)],
      ]),
    };
    assert.equal(roomExportPathPrefix(state, 'model-1712345678-1'), undefined);
    assert.equal(roomExportPathPrefix(state, 'model-1712345678-2'), undefined);
  });

  it('has nothing to strip for the legacy slot of a room shared before slots existed', () => {
    const state = { collabRoomId: 'old', collabRoomModels: new Map([[roomModelIdFor('old', 'm0'), LEGACY_ROOM_SLOT]]) };
    assert.equal(roomExportPathPrefix(state, 'room:old:m0'), undefined);
  });

  it('is undefined off a session and for a model the room does not hold', () => {
    const live = { collabRoomId: 'r1', collabRoomModels: new Map([[roomModelIdFor('r1', 'm0'), roomSlotRef(0)]]) };
    assert.equal(roomExportPathPrefix(live, 'model-private'), undefined);
    assert.equal(roomExportPathPrefix(live, roomModelIdFor('other-room', 'm0')), undefined);
    const off = { collabRoomId: null, collabRoomModels: new Map([[roomModelIdFor('r1', 'm0'), roomSlotRef(0)]]) };
    assert.equal(roomExportPathPrefix(off, 'room:r1:m0'), undefined);
  });
});

describe('a change saved from a room is laid over the original file (#14937)', () => {
  const roomId = 'ab12cd34ef56';
  const slot = roomSlotRef(1);
  const bytes = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer as ArrayBuffer;
  const read = async (text: string): Promise<IfcDataStore> => buildIfcxDataStore(await parseIfcx(bytes(text)), bytes(text));

  /** Path, class, description and parents of every element. */
  const elements = ({ entities, relationships }: Pick<IfcDataStore, 'entities' | 'relationships'>): string[] =>
    Array.from(entities.expressId).slice(0, entities.count).map((id) => {
      const parents = [RelationshipType.ContainsElements, RelationshipType.Aggregates].flatMap((type) => relationships.getRelated(id, type, 'inverse'));
      return `${entities.getGlobalId(id)} ${entities.getTypeName(id)} "${entities.getDescription(id)}" in ${parents.map((parent) => entities.getGlobalId(parent)).join(' and ')}`;
    }).sort();

  /** What a recipient saves after describing the element `path` of the room's second model. */
  async function savedFromRoom(seed: (doc: ReturnType<typeof createCollabDoc>) => void, path: string): Promise<string> {
    const doc = createCollabDoc();
    seed(doc);
    const store = await read(JSON.stringify(snapshotToIfcx(doc, { slot })));
    const id = Array.from(store.entities.expressId).find((row) => store.entities.getGlobalId(row) === `${slot.pathPrefix}/${path}`);
    assert.ok(id, `${path} is in the room`);
    const view = new MutablePropertyView(store.properties, 'm');
    view.setAttribute(id, 'Description', 'edited');
    const modelId = roomModelIdFor(roomId, slot.slotId);
    const stripPathPrefix = roomExportPathPrefix({ collabRoomId: roomId, collabRoomModels: new Map([[modelId, slot]]) }, modelId);
    return new Ifc5Exporter(store, null, view).export({ visibleOnly: true, isolatedEntityIds: new Set([id]), stripPathPrefix }).content;
  }
  async function check(original: string, seed: (doc: ReturnType<typeof createCollabDoc>) => void, path: string): Promise<void> {
    const changes = await savedFromRoom(seed, path);
    const over = await parseFederatedIfcx([{ name: 'original.ifcx', buffer: bytes(original) }, { name: 'changes.ifcx', buffer: bytes(changes) }]);
    const before = elements(await read(original));
    assert.deepEqual(elements(over), before.map((line) => line.startsWith(`${path} `) ? line.replace('""', '"edited"') : line));
    assert.equal(before.filter((line) => line.startsWith(`${path} `)).length, 1);
  }

  const node = (path: string, code: string, children: Record<string, string> = {}) =>
    ({ path, children, attributes: { 'bsi::ifc::class': { code, uri: '' }, 'bsi::ifc::prop::Name': path } });
  // `wall` and `/wall` are two elements, and so are `a/wall` and `/a/wall`.
  const walls = ['wall', '/wall', 'a/wall', '/a/wall', 'wall/', '0aBcDeFgHiJkLmNoPqRsT1'];
  const ifcx = JSON.stringify({
    header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: 't' }, imports: [], schemas: {},
    data: [node('project', 'IfcProject', { storey: '/storey' }), node('/storey', 'IfcBuildingStorey', Object.fromEntries(walls.map((path, i) => [`wall ${i}`, path]))),
      ...walls.map((path) => node(path, 'IfcWall'))],
  });
  for (const path of walls) {
    it(`IFCX: ${path}`, () => check(ifcx, (doc) => { seedFromIfcx(doc, ifcx, { slot: roomSlotRef(0) }); seedFromIfcx(doc, ifcx, { slot }); }, path));
  }

  it('a complete model exported from the room has every path of the original, once', async () => {
    const doc = createCollabDoc();
    seedFromIfcx(doc, ifcx, { slot: roomSlotRef(0) });
    seedFromIfcx(doc, ifcx, { slot });
    const store = await read(JSON.stringify(snapshotToIfcx(doc, { slot })));
    const { content } = new Ifc5Exporter(store).export({ stripPathPrefix: slot.pathPrefix });
    const paths = (JSON.parse(content) as { data: { path: string }[] }).data.map((entry) => entry.path);
    assert.equal(new Set(paths).size, paths.length);
    assert.deepEqual(paths.filter((path) => !['project', '/storey', ...walls].includes(path)).length, 1, 'the document root');
    assert.deepEqual(elements(await read(content)), elements(await read(ifcx)));
  });

  it('STEP: over the full IFCX export of the original', async () => {
    const guid = (n: number): string => `0aBcDeFgHiJkLmNoPqRsT${n}`;
    const store = await new IfcParser().parseColumnar(bytes(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('o','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);
#2=IFCBUILDINGSTOREY('${guid(2)}',$,'Storey',$,$,$,$,$,$,$);
#3=IFCWALL('${guid(3)}',$,'Wall',$,$,$,$,$,$);
#4=IFCWALL('${guid(4)}',$,'Wall',$,$,$,$,$,$);
#5=IFCRELAGGREGATES('${guid(5)}',$,$,$,#1,(#2));
#6=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(6)}',$,$,$,(#3,#4),#2);
ENDSEC;
END-ISO-10303-21;`), { disableWorkerScan: true });
    await check(new Ifc5Exporter(store).export().content, (doc) => seedFromStep(doc, buildStepSeedSource(store, 'model', slot), { slot }), guid(3));
  });
});
