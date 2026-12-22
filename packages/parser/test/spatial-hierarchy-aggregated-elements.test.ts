/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import type { SpatialNode } from '@ifc-lite/data';
import { effectiveSpatialMemberIds, IfcParser, SpatialHierarchyBuilder, type IfcDataStore } from '../src/index.js';

const guid = (id: number) => `0GUID${String(id).padStart(17, '0')}`;
const parts = (id: number, parent: number, ...children: number[]) =>
  `#${id}=IFCRELAGGREGATES('${guid(id)}',$,$,$,#${parent},(${children.map((child) => `#${child}`).join()}));`;
const contents = (id: number, container: number, ...elements: number[]) =>
  `#${id}=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(id)}',$,$,$,(${elements.map((element) => `#${element}`).join()}),#${container});`;
const nests = (id: number, parent: number, child: number) => `#${id}=IFCRELNESTS('${guid(id)}',$,$,$,#${parent},(#${child}));`;

// Project 1 > Site 2 > Building 3 > storey 4 > room 5, and bridge 6 > bridge part 7. Elements are 20 and up.
const SPATIAL = [
  `#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);`,
  `#2=IFCSITE('${guid(2)}',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);`,
  `#3=IFCBUILDING('${guid(3)}',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);`,
  `#4=IFCBUILDINGSTOREY('${guid(4)}',$,'Storey',$,$,$,$,$,.ELEMENT.,0.);`,
  `#5=IFCSPACE('${guid(5)}',$,'Room',$,$,$,$,$,.ELEMENT.,$,$);`,
  `#6=IFCBRIDGE('${guid(6)}',$,'Bridge',$,$,$,$,$,.ELEMENT.,$);`,
  `#7=IFCBRIDGEPART('${guid(7)}',$,'Deck',$,$,$,$,$,.ELEMENT.,.DECK.,.LONGITUDINAL.);`,
  parts(100, 1, 2), parts(101, 2, 3, 6), parts(102, 3, 4), parts(103, 4, 5), parts(104, 6, 7),
];
const beam = (id: number) => `#${id}=IFCBEAM('${guid(id)}',$,'Beam ${id}',$,$,$,$,$,$);`;

function parse(...records: string[]): Promise<IfcDataStore> {
  const source = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('m','2026',(''),(''),'','','');FILE_SCHEMA(('IFC4X3_ADD2'));ENDSEC;
DATA;
${[...SPATIAL, ...records].join('\n')}
ENDSEC;END-ISO-10303-21;`;
  return new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer as ArrayBuffer);
}

/** The elements each container lists, containers without any left out. */
function listed(hierarchy: IfcDataStore['spatialHierarchy']): Record<number, number[]> {
  const out: Record<number, number[]> = {};
  const visit = (node: SpatialNode) => {
    if (node.elements.length) out[node.expressId] = node.elements;
    node.children.forEach(visit);
  };
  visit(hierarchy!.project);
  return out;
}

/** The same question asked of a session with an edit that changes nothing here. */
function listedInSession(store: IfcDataStore): Record<number, number[]> {
  const session = {
    relationships: { relationships: [], supersededSourceIds: new Set<number>() },
    isDeleted: () => false,
    typeName: (id: number) => store.entities.getTypeName(id),
  };
  return Object.fromEntries([1, 2, 3, 4, 5, 6, 7]
    .map((id) => [id, effectiveSpatialMemberIds(store, id, session)] as const).filter(([, ids]) => ids.length));
}

/** Parsed, restored from the cached tables, and in an edited session. */
async function expectListed(records: string[], expected: Record<number, number[]>): Promise<IfcDataStore> {
  const store = await parse(...records);
  expect(listed(store.spatialHierarchy), 'parsed').toEqual(expected);
  expect(listed(new SpatialHierarchyBuilder().buildFromCache(store.entities, store.relationships)), 'cached').toEqual(expected);
  expect(listedInSession(store), 'edited session').toEqual(expected);
  return store;
}

describe('elements a container aggregates directly (#14614)', () => {
  it('lists them under a site, building, storey, room and facility part', async () => {
    const containers = [2, 3, 4, 5, 6, 7];
    const store = await expectListed(
      containers.flatMap((id) => [beam(20 + id), parts(110 + id, id, 20 + id)]),
      Object.fromEntries(containers.map((id) => [id, [20 + id]])),
    );
    const { bySite, byBuilding, byStorey, bySpace, elementToStorey, elementToContainer, getContainingSpace } = store.spatialHierarchy!;
    expect([bySite.get(2), byBuilding.get(3), byStorey.get(4), bySpace.get(5)]).toEqual([[22], [23], [24], [25]]);
    expect([elementToStorey.get(24), elementToStorey.get(25), elementToStorey.get(23)]).toEqual([4, 4, undefined]);
    expect(containers.map((id) => elementToContainer!.get(20 + id))).toEqual(containers);
    expect(getContainingSpace(25)).toBe(5);
  });

  it('lists an element that is contained as well once, where it is contained', async () => {
    await expectListed([beam(20), beam(21), parts(110, 4, 20, 21), contents(111, 4, 20), contents(112, 5, 21)], { 4: [20], 5: [21] });
  });

  it('lists contained elements first, and one named by two relationships once', async () => {
    await expectListed([beam(20), beam(21), parts(110, 4, 20), parts(111, 4, 20), contents(112, 4, 21)], { 4: [21, 20] });
  });

  it('lists an element two containers aggregate under the first', async () => {
    await expectListed([beam(20), parts(110, 5, 20), parts(111, 4, 20)], { 5: [20] });
  });

  it('leaves the parts of an assembly to the assembly, whichever way it is held', async () => {
    const store = await expectListed([beam(20), beam(21), beam(22), beam(23),
      parts(110, 20, 21), contents(111, 4, 20), parts(112, 22, 23), parts(113, 5, 22), parts(114, 4, 23)], { 4: [20], 5: [22] });
    expect([21, 23].map((id) => store.spatialHierarchy!.elementToStorey.get(id))).toEqual([4, 4]);
  });

  it('lists what a container nests, which this graph reads as aggregation', async () => {
    await expectListed([beam(20), nests(110, 4, 20)], { 4: [20] });
  });
});

describe('aggregated elements in an edited session (#14614)', () => {
  const RECORDS = [beam(20), beam(21), parts(110, 4, 20)];
  const session = (store: IfcDataStore, edit: {
    superseded?: number[]; deleted?: number[]; types?: Record<number, string>;
    relationships?: Array<[type: string, parent: number, child: number]>;
  }) => ({
    relationships: {
      supersededSourceIds: new Set(edit.superseded),
      relationships: (edit.relationships ?? []).map(([relationshipType, parent, child], i) =>
        ({ relationshipId: 500 + i, relationshipType, relating: [parent], related: [child] })),
    },
    isDeleted: (id: number) => edit.deleted?.includes(id) ?? false,
    typeName: (id: number) => edit.types?.[id] ?? store.entities.getTypeName(id),
  });

  it('follows created, moved and deleted relationships', async () => {
    const store = await parse(...RECORDS);
    const members = (id: number, edit: Parameters<typeof session>[1]) => effectiveSpatialMemberIds(store, id, session(store, edit));
    expect(members(4, { relationships: [['IfcRelAggregates', 4, 21]] })).toEqual([20, 21]);
    expect(members(4, { superseded: [110], relationships: [['IFCRELAGGREGATES', 5, 20]] })).toEqual([]);
    expect(members(5, { superseded: [110], relationships: [['IFCRELAGGREGATES', 5, 20]] })).toEqual([20]);
    expect(members(4, { deleted: [110] })).toEqual([]);
    expect(members(4, { deleted: [20] })).toEqual([]);
    expect(members(4, { deleted: [4] })).toEqual([]);
  });

  it('lets containment made in the session win, unless its container is deleted', async () => {
    const store = await parse(...RECORDS);
    const contained: Array<[string, number, number]> = [['IfcRelContainedInSpatialStructure', 5, 20]];
    expect(effectiveSpatialMemberIds(store, 4, session(store, { relationships: contained }))).toEqual([]);
    expect(effectiveSpatialMemberIds(store, 5, session(store, { relationships: contained }))).toEqual([20]);
    expect(effectiveSpatialMemberIds(store, 4, session(store, { relationships: contained, deleted: [5] }))).toEqual([20]);
  });

  it('gives an assembly retyped to a room its parts, and a part retyped to a room no element row', async () => {
    const store = await parse(...RECORDS, parts(111, 21, 20), contents(112, 4, 21));
    // Two wholes: the storey is declared first, so the assembly has the beam only once the storey lets go.
    expect(effectiveSpatialMemberIds(store, 21, session(store, { types: { 21: 'IfcSpace' }, superseded: [110] }))).toEqual([20]);
    expect(effectiveSpatialMemberIds(store, 4, session(store, { types: { 20: 'IfcSpace' } }))).toEqual([21]);
    // Room 5 retyped to a wall keeps its row in the tree and is no element of the storey.
    expect(effectiveSpatialMemberIds(store, 4, session(store, { types: { 5: 'IfcWall' } }))).toEqual([21, 20]);
  });
});
