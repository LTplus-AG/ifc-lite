/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14614: which container or whole an element belongs to is decided once. The
 * parsed model, the one restored from the cache and an edited session must give
 * the same storey, also for files that name an element twice. So must the Rust
 * data model, which runs the same cases.
 */

import { readFileSync } from 'node:fs';
import { RelationshipType } from '@ifc-lite/data';
import { describe, expect, it } from 'vitest';
import {
  effectiveSpatialMemberIds, effectiveSpatialMembersOf, effectiveStoreyResolver, IfcParser, SpatialHierarchyBuilder, type EffectiveSpatialContext, type IfcDataStore,
} from '../src/index.js';

const guid = (id: number) => `'${String(id).padStart(22, '0')}'`;
const refs = (ids: number[]) => ids.map((id) => `#${id}`).join();
const holds = (id: number, parent: number, ...parts: number[]) => `#${id}=IFCRELAGGREGATES(${guid(id)},$,$,$,#${parent},(${refs(parts)}));`;
const nests = (id: number, parent: number, ...parts: number[]) => `#${id}=IFCRELNESTS(${guid(id)},$,$,$,#${parent},(${refs(parts)}));`;
const contains = (id: number, container: number, ...elements: number[]) =>
  `#${id}=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(id)},$,$,$,(${refs(elements)}),#${container});`;
const beam = (id: number) => `#${id}=IFCBEAM(${guid(id)},$,'B${id}',$,$,$,$,$,$);`;

// Project 1 > building 2 > storey 3 (A) > room 5, and storey 4 (B) > room 6. Elements are 20 and up.
const PROJECT = 1, A = 3, B = 4, BUILDINGS = [2, 7], STOREYS = [A, B], ROOMS = [5, 6];
const SPATIAL = [
  `#1=IFCPROJECT(${guid(1)},$,'Project',$,$,$,$,$,$);`,
  ...BUILDINGS.map((id) => `#${id}=IFCBUILDING(${guid(id)},$,'B${id}',$,$,$,$,$,.ELEMENT.,$,$,$);`),
  ...STOREYS.map((id) => `#${id}=IFCBUILDINGSTOREY(${guid(id)},$,'S${id}',$,$,$,$,$,.ELEMENT.,0.);`),
  ...ROOMS.map((id) => `#${id}=IFCSPACE(${guid(id)},$,'R${id}',$,$,$,$,$,.ELEMENT.,$,$);`),
  holds(10, 1, 2), holds(11, 2, 3, 4), holds(12, A, 5), holds(13, B, 6),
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

type Link = ['aggregates' | 'nests' | 'contains', number, ...number[]];
/** The Rust data model answers for the same files (`spatial_owner_parity.rs`). */
const { cases } = JSON.parse(readFileSync(new URL('../../../rust/processing/tests/fixtures/element_owner_vectors.json', import.meta.url), 'utf8')) as {
  cases: Array<{ name: string; storey: number | null; lists: Record<string, number[]>; links: Link[] }>;
};

describe('an element has one storey and one container, before and after an unrelated edit (#14614)', () => {
  it.each(cases)('$name', async ({ storey, lists, links }) => {
    const store = await parse([20, 21, 22, 23, 24].map(beam).concat(links.map(([kind, whole, ...parts], at) =>
      ({ aggregates: holds, nests, contains })[kind](30 + at, whole, ...parts))));
    const edited = renamed(store);
    const members = (of: (containerId: number) => readonly number[]) =>
      Object.fromEntries([PROJECT, ...BUILDINGS, ...STOREYS, ...ROOMS].map((id) => [id, [...of(id)]] as const).filter(([, ids]) => ids.length > 0));
    for (const [when, hierarchy] of [
      ['parsed', store.spatialHierarchy!],
      ['cached', new SpatialHierarchyBuilder().buildFromCache(store.entities, store.relationships)!],
    ] as const) {
      expect(hierarchy.elementToStorey.get(20) ?? null, when).toBe(storey);
      expect(members((id) => effectiveSpatialMemberIds({ ...store, spatialHierarchy: hierarchy }, id)), when).toEqual(lists);
    }
    expect(effectiveStoreyResolver(store, edited)(20) ?? null, 'edited').toBe(storey);
    expect(members((id) => effectiveSpatialMemberIds(store, id, edited)), 'edited').toEqual(lists);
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
      edited: reads(store, (counted) => {
        expect(effectiveSpatialMemberIds(counted, A, renamed(counted))).toEqual(ids);
        const storeyOf = effectiveStoreyResolver(counted, renamed(counted));
        expect(ids.every((id) => storeyOf(id) === A)).toBe(true);
      }),
    };
  };
  const [short, long] = [await chain(100), await chain(400)];
  expect(long.parsed / short.parsed, `parsed: ${short.parsed} reads for 100 links, ${long.parsed} for 400`).toBeLessThan(5);
  expect(long.edited / short.edited, `edited: ${short.edited} reads for 100 links, ${long.edited} for 400`).toBeLessThan(5);
});

it('a storey that aggregates every part of a ring holds them all (#14614)', async () => {
  const ids = Array.from({ length: 1500 }, (_, i) => 1000 + i);
  const store = await parse([...ids.map(beam), ...ids.map((id, i) => holds(10_000 + id, id, ids[(i + 1) % ids.length])), holds(30, A, ...ids)]);
  expect(store.spatialHierarchy!.byStorey.get(A)).toEqual(ids);
  expect(effectiveSpatialMemberIds(store, A, renamed(store))).toEqual(ids);
});

it('a shared part aggregated by many containers resolves its whole once in an edited session (#14614)', async () => {
  const rooms = Array.from({ length: 200 }, (_, i) => 1000 + i);
  const store = await parse([
    beam(20),
    ...rooms.map((id) => `#${id}=IFCSPACE(${guid(id)},$,'R${id}',$,$,$,$,$,.ELEMENT.,$,$);`),
    holds(30, A, ...rooms),
    ...rooms.map((room, i) => holds(10_000 + i, room, 20)),
  ]);
  let decompositionReadsForBeam = 0;
  const { inverse } = store.relationships;
  const counted: IfcDataStore = {
    ...store,
    relationships: {
      ...store.relationships,
      inverse: {
        ...inverse,
        offsets: inverse.offsets,
        getEdges: (id, type) => {
          if (id === 20 && (type === RelationshipType.Aggregates || type === RelationshipType.Nests)) {
            decompositionReadsForBeam++;
          }
          return inverse.getEdges(id, type);
        },
      },
    },
  };
  const membersOf = effectiveSpatialMembersOf(counted, renamed(counted));
  const owners = rooms.filter((room) => membersOf(room).includes(20));
  expect(owners).toEqual([rooms[0]]);
  // Two inverse lookups per decomposition kind (`Aggregates`, `Nests`) — once
  // in `aggregateParentChooser` and once in `aggregationLoops` — cached across
  // all 200 aggregating rooms rather than re-scanned once per room.
  expect(decompositionReadsForBeam).toBe(4);
});
