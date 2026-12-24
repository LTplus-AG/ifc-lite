/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14614: which container or whole an element belongs to is decided once. The
 * parsed model, the one restored from the cache and an edited session must give
 * the same storey, also for files that name an element twice.
 */

import { describe, expect, it } from 'vitest';
import {
  effectiveSpatialMemberIds, effectiveStoreyResolver, IfcParser, SpatialHierarchyBuilder, type EffectiveSpatialContext, type IfcDataStore,
} from '../src/index.js';

const guid = (id: number) => `'${String(id).padStart(22, '0')}'`;
const holds = (id: number, parent: number, ...parts: number[]) =>
  `#${id}=IFCRELAGGREGATES(${guid(id)},$,$,$,#${parent},(${parts.map((part) => `#${part}`).join()}));`;
const nests = (id: number, parent: number, part: number) => `#${id}=IFCRELNESTS(${guid(id)},$,$,$,#${parent},(#${part}));`;
const contains = (id: number, container: number, element: number) =>
  `#${id}=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(id)},$,$,$,(#${element}),#${container});`;
const beam = (id: number) => `#${id}=IFCBEAM(${guid(id)},$,'B${id}',$,$,$,$,$,$);`;

// Project 1 > building 2 > storey 3 (A) > room 5, and storey 4 (B) > room 6. Elements are 20 and up.
const A = 3, B = 4, ROOM_A = 5, ROOM_B = 6, BUILDING = 2;
const SPATIAL = [
  `#1=IFCPROJECT(${guid(1)},$,'Project',$,$,$,$,$,$);`,
  `#2=IFCBUILDING(${guid(2)},$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);`,
  ...[A, B].map((id) => `#${id}=IFCBUILDINGSTOREY(${guid(id)},$,'S${id}',$,$,$,$,$,.ELEMENT.,0.);`),
  ...[ROOM_A, ROOM_B].map((id) => `#${id}=IFCSPACE(${guid(id)},$,'R${id}',$,$,$,$,$,.ELEMENT.,$,$);`),
  holds(10, 1, 2), holds(11, 2, 3, 4), holds(12, A, ROOM_A), holds(13, B, ROOM_B),
];

const parse = (records: string[]): Promise<IfcDataStore> => new IfcParser().parseColumnar(new TextEncoder().encode(`ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('m','2026',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
${[...SPATIAL, ...records].join('\n')}
ENDSEC;END-ISO-10303-21;`).buffer as ArrayBuffer);

/** A session whose one edit, such as a new name, changes no relationship. */
const renamed = (store: IfcDataStore): EffectiveSpatialContext => ({
  relationships: { relationships: [], supersededSourceIds: new Set() },
  isDeleted: () => false,
  typeName: (id) => store.entities.getTypeName(id),
});

describe('an element is on one storey, before and after an unrelated edit (#14614)', () => {
  // 20 is the element asked about; 21 and 22 are the wholes that name it.
  it.each([
    ['in a room on A, aggregated by storey B', A, [contains(30, ROOM_A, 20), holds(31, B, 20)]],
    ['aggregated by a room on A, then by storey B', A, [holds(30, ROOM_A, 20), holds(31, B, 20)]],
    ['aggregated by storey B, then by a room on A', B, [holds(30, B, 20), holds(31, ROOM_A, 20)]],
    ['contained in the building, aggregated by storey A', undefined, [contains(30, BUILDING, 20), holds(31, A, 20)]],
    ['part of 22 on B, then of 21 on A', B, [holds(30, 22, 20), holds(31, 21, 20), contains(32, A, 21), contains(33, B, 22)]],
    ['part of 21 on A, then of 22 on B', A, [holds(30, 21, 20), holds(31, 22, 20), contains(32, A, 21), contains(33, B, 22)]],
    ['aggregated by a room on B, then part of 21 on A', B, [holds(30, ROOM_B, 20), holds(31, 21, 20), contains(32, A, 21)]],
    ['part of 21, which is nowhere, then of 22 on B', B, [holds(30, 21, 20), holds(31, 22, 20), contains(33, B, 22)]],
    ['part of 21, which is part of 22 on A and contained in B', B, [holds(30, 21, 20), holds(31, 22, 21), contains(32, A, 22), contains(33, B, 21)]],
    ['part of 21 on B, and contained in a room on A', B, [contains(30, ROOM_A, 20), holds(31, 21, 20), contains(32, B, 21)]],
    ['in a loop with 21, aggregated by storey B', B, [holds(30, 21, 20), holds(31, 20, 21), holds(32, B, 20)]],
    ['nested by 21 on A before storey B aggregates it', A, [nests(30, 21, 20), holds(31, B, 20), contains(32, A, 21)]],
  ] as Array<[string, number | undefined, string[]]>)('%s', async (_name, storeyId, records) => {
    const store = await parse([beam(20), beam(21), beam(22), ...records]);
    const cached = new SpatialHierarchyBuilder().buildFromCache(store.entities, store.relationships)!;
    expect(store.spatialHierarchy!.elementToStorey.get(20), 'parsed').toBe(storeyId);
    expect(cached.elementToStorey.get(20), 'cached').toBe(storeyId);
    expect(effectiveStoreyResolver(store, renamed(store))(20), 'edited').toBe(storeyId);
  });
});

/** How often the graph is read while `work` runs on it. */
function reads(store: IfcDataStore, work: (counted: IfcDataStore) => void): number {
  let count = 0;
  const { forward, inverse } = store.relationships;
  const counting = (edges: typeof forward): typeof forward => ({ ...edges, offsets: edges.offsets,
    getEdges: (...args: Parameters<typeof forward.getEdges>) => { count++; return edges.getEdges(...args); } });
  const counted = { ...store.relationships, forward: counting(forward), inverse: counting(inverse),
    getRelated: (...args: Parameters<typeof store.relationships.getRelated>) => { count++; return store.relationships.getRelated(...args); } };
  work({ ...store, relationships: counted });
  return count;
}

it('a storey that aggregates every link of a chain is read in linear work (#14614)', async () => {
  const chain = async (length: number) => {
    const ids = Array.from({ length }, (_, i) => 1000 + i);
    const store = await parse([...ids.map(beam), holds(30, A, ...ids), ...ids.slice(1).map((id) => holds(10_000 + id, id - 1, id))]);
    return {
      parsed: reads(store, (counted) => {
        const hierarchy = new SpatialHierarchyBuilder().buildFromCache(counted.entities, counted.relationships)!;
        expect(hierarchy.elementToStorey.get(ids[length - 1])).toBe(A);
        expect(hierarchy.elementToContainer!.get(ids[length - 1])).toBe(A);
      }),
      edited: reads(store, (counted) => expect(effectiveSpatialMemberIds(counted, A, renamed(counted))).toEqual(ids)),
    };
  };
  const [short, long] = [await chain(100), await chain(400)];
  expect(long.parsed / short.parsed, `parsed: ${short.parsed} reads for 100 links, ${long.parsed} for 400`).toBeLessThan(5);
  expect(long.edited / short.edited, `edited: ${short.edited} reads for 100 links, ${long.edited} for 400`).toBeLessThan(5);
});
