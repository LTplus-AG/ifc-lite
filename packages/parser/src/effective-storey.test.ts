/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcParser, SpatialHierarchyBuilder } from './index.js';
import { effectiveStoreyId, effectiveStoreyResolver } from './effective-storey.js';
import type { EffectiveSpatialContext } from './effective-spatial-members.js';
import type { EffectiveRelationship } from './effective-relationship-overlay.js';

const IFC = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('m','2026',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Project',$,$,$,$,$,$);
#2=IFCBUILDING('0000000000000000000002',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#3=IFCBUILDINGSTOREY('0000000000000000000003',$,'L0',$,$,$,$,$,.ELEMENT.,0.);
#4=IFCSPACE('0000000000000000000004',$,'Room',$,$,$,$,$,.ELEMENT.,.INTERNAL.,$);
#5=IFCWALL('0000000000000000000005',$,'Wall',$,$,$,$,$,$);
#10=IFCRELAGGREGATES('0000000000000000000010',$,$,$,#1,(#2));
#11=IFCRELAGGREGATES('0000000000000000000011',$,$,$,#2,(#3));
#12=IFCRELAGGREGATES('0000000000000000000012',$,$,$,#3,(#4));
#13=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000013',$,$,$,(#5),#3);
ENDSEC;END-ISO-10303-21;`;

describe('effectiveStoreyId', () => {
  // #6232 M4: with any edit pending, a space its storey aggregates resolved to
  // no storey, though the parsed model maps it to that storey (#1075), so
  // Split and the Room tool's Update refused every IfcSpace of an edited model.
  it('puts a space its storey aggregates on that storey, with or without pending edits', async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(IFC).buffer as ArrayBuffer);
    const edited: EffectiveSpatialContext = {
      relationships: { relationships: [], supersededSourceIds: new Set() },
      isDeleted: () => false,
      typeName: (id) => store.entities.getTypeName(id),
    };
    expect(effectiveStoreyId(store, 4)).toBe(3);
    expect(effectiveStoreyId(store, 4, edited)).toBe(3);
    expect(effectiveStoreyId(store, 5, edited)).toBe(3);
    expect(effectiveStoreyId(store, 3, edited), 'a storey is on no storey').toBeUndefined();
  });

  it('never puts a space on a storey that is deleted in the same edit', async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(IFC).buffer as ArrayBuffer);
    const storeyDeleted: EffectiveSpatialContext = {
      relationships: { relationships: [], supersededSourceIds: new Set() },
      isDeleted: (id) => id === 3,
      typeName: (id) => store.entities.getTypeName(id),
    };
    expect(effectiveStoreyId(store, 4, storeyDeleted)).toBeUndefined();
  });

  // #9668: the structural derivation resolves every element under one context.
  it('resolves many products under one context with the edited relationships read once', async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(IFC).buffer as ArrayBuffer);
    let reads = 0;
    // An edit moves the wall from the storey into the space, which the storey aggregates.
    const relationships: EffectiveRelationship[] = [{ relationshipId: 20, relationshipType: 'IfcRelContainedInSpatialStructure', relating: [4], related: [5] }];
    const edited: EffectiveSpatialContext = {
      relationships: { get relationships() { reads++; return relationships; }, supersededSourceIds: new Set([13]) },
      isDeleted: () => false,
      typeName: (id) => store.entities.getTypeName(id),
    };
    const storeyOf = effectiveStoreyResolver(store, edited);
    expect([3, 4, 5].map(storeyOf)).toEqual([undefined, 3, 3]);
    expect([3, 4, 5].map((id) => effectiveStoreyId(store, id, edited))).toEqual([undefined, 3, 3]);
    expect(reads, 'one read for the resolver, one per effectiveStoreyId call').toBe(4);
  });
});

// #14643: a space inside another space had no storey until any edit was pending.
const guid = (id: number) => `'${String(id).padStart(22, '0')}'`;
const space = (id: number, type = 'IFCSPACE') => type === 'IFCSPACE'
  ? `#${id}=IFCSPACE(${guid(id)},$,'S${id}',$,$,$,$,$,.ELEMENT.,.INTERNAL.,$);`
  : `#${id}=IFCSPATIALZONE(${guid(id)},$,'Z${id}',$,$,$,$,$,$);`;
const furniture = (id: number) => `#${id}=IFCFURNISHINGELEMENT(${guid(id)},$,'F${id}',$,$,$,$,$);`;
const aggregates = (id: number, parent: number, ...children: number[]) =>
  `#${id}=IFCRELAGGREGATES(${guid(id)},$,$,$,#${parent},(${children.map((child) => `#${child}`).join(',')}));`;
const nests = (id: number, parent: number, child: number) => `#${id}=IFCRELNESTS(${guid(id)},$,$,$,#${parent},(#${child}));`;
const storey = (id: number) => `#${id}=IFCBUILDINGSTOREY(${guid(id)},$,'L${id}',$,$,$,$,$,.ELEMENT.,9.);`;
const contains = (id: number, container: number, element: number) =>
  `#${id}=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(id)},$,$,$,(#${element}),#${container});`;

/** Storey #3 holds space #5, which holds zone #6, which holds space #7. Storey #4 holds space #8. */
const nestedModel = (...extra: string[]) => `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('m','2026',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
${[
    `#1=IFCPROJECT(${guid(1)},$,'Project',$,$,$,$,$,$);`,
    `#2=IFCBUILDING(${guid(2)},$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);`,
    `#3=IFCBUILDINGSTOREY(${guid(3)},$,'L0',$,$,$,$,$,.ELEMENT.,0.);`,
    `#4=IFCBUILDINGSTOREY(${guid(4)},$,'L1',$,$,$,$,$,.ELEMENT.,3.);`,
    space(5), space(6, 'IFCSPATIALZONE'), space(7), space(8),
    aggregates(10, 1, 2), aggregates(11, 2, 3, 4), aggregates(12, 3, 5), aggregates(13, 5, 6), aggregates(14, 6, 7), aggregates(15, 4, 8),
    ...extra,
  ].join('\n')}
ENDSEC;END-ISO-10303-21;`;

const parse = (source: string) => new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer as ArrayBuffer);
/** `store` with these relationships queued, and nothing deleted. */
const queued = (
  store: Awaited<ReturnType<typeof parse>>, ...relationships: EffectiveRelationship[]
): EffectiveSpatialContext => ({
  relationships: { relationships, supersededSourceIds: new Set() },
  isDeleted: () => false,
  typeName: (id) => store.entities.getTypeName(id),
});

/** The storey of each id on every path: parsed, rebuilt from cache tables, and with an unrelated edit pending. */
async function storeysOnEveryPath(source: string, ids: number[]) {
  const store = await parse(source);
  const cached = new SpatialHierarchyBuilder().buildFromCache(store.entities, store.relationships);
  const storeyOf = effectiveStoreyResolver(store, queued(store));
  return {
    parsed: ids.map((id) => effectiveStoreyId(store, id)),
    cached: ids.map((id) => cached?.elementToStorey.get(id)),
    edited: ids.map(storeyOf),
  };
}

describe('storey of a space nested in other spaces (#14643)', () => {
  it('is the storey above them, at any depth and through an IfcSpatialZone', async () => {
    const storeys = [3, 3, 3, 4];
    expect(await storeysOnEveryPath(nestedModel(), [5, 6, 7, 8]))
      .toEqual({ parsed: storeys, cached: storeys, edited: storeys });
  });

  it.each([
    ['a space in rooms on two storeys follows the first parent declared', [20], [4],
      [space(20), aggregates(30, 8, 20), aggregates(31, 5, 20)]],
    ['also when the second parent is a storey', [20], [3],
      [space(20), aggregates(30, 6, 20), aggregates(31, 4, 20)]],
    ['a parent that would close a cycle is passed over', [20, 21], [3, 3],
      [space(20), space(21), aggregates(30, 21, 20), aggregates(31, 5, 20), aggregates(32, 20, 21)]],
    ['an element in rooms on two storeys goes to the lowest storey id', [20], [3],
      [furniture(20), contains(30, 8, 20), contains(31, 7, 20)]],
    ['direct storey containment wins over a room', [20], [4],
      [furniture(20), contains(30, 7, 20), contains(31, 4, 20)]],
    ['a storey outside the project never wins, neither directly nor through its room', [22, 23, 21], [4, 4, undefined],
      [storey(20), space(21), furniture(22), furniture(23), aggregates(30, 20, 21),
        contains(31, 21, 22), contains(32, 8, 22), contains(33, 20, 23), contains(34, 8, 23)]],
    ['a storey id below every other does not win from outside the project', [22], [40],
      [storey(40), space(41), storey(20), space(21), furniture(22), aggregates(30, 2, 40), aggregates(31, 40, 41),
        aggregates(32, 20, 21), contains(33, 41, 22), contains(34, 21, 22)]],
    ['a nesting parent that would close a cycle is passed over', [20, 21], [3, 3],
      [space(20), space(21), nests(30, 21, 20), aggregates(31, 5, 20), nests(32, 20, 21)]],
  ] as Array<[string, number[], Array<number | undefined>, string[]]>)('malformed file: %s', async (_name, ids, storeys, records) => {
    expect(await storeysOnEveryPath(nestedModel(...records), ids))
      .toEqual({ parsed: storeys, cached: storeys, edited: storeys });
  });

  // #14636 splits such a room; a storey below the building is where people find it.
  it('is the storey that contains a space of the building, for what is in it too', async () => {
    const ids = [20, 21, 22], building = [space(20), space(21), furniture(22), aggregates(30, 2, 20), aggregates(31, 20, 21), contains(32, 21, 22)];
    const expectStoreys = async (storeys: Array<number | undefined>, ...records: string[]) =>
      expect(await storeysOnEveryPath(nestedModel(...building, ...records), ids)).toEqual({ parsed: storeys, cached: storeys, edited: storeys });
    await expectStoreys([undefined, undefined, undefined]);
    await expectStoreys([4, 4, 4], contains(33, 4, 20));
    // Contained in two storeys: the first declared. One outside the project does not count.
    await expectStoreys([4, 4, 4], contains(33, 4, 20), contains(34, 3, 20));
    await expectStoreys([4, 4, 4], storey(40), contains(33, 40, 20), contains(34, 4, 20));
  });

  it('is the storey above a space that another storey only contains', async () => {
    expect(await storeysOnEveryPath(nestedModel(contains(30, 4, 5), contains(31, 4, 6)), [5, 6, 7]))
      .toEqual({ parsed: [3, 3, 3], cached: [3, 3, 3], edited: [3, 3, 3] });
  });

  it('follows an unsaved IfcRelNests as it does the saved one', async () => {
    const room = [space(20), furniture(21), contains(31, 20, 21)];
    const store = await parse(nestedModel(...room));
    const edited = queued(store, { relationshipId: 99, relationshipType: 'IfcRelNests', relating: [7], related: [20] });
    expect([20, 21].map(effectiveStoreyResolver(store, edited))).toEqual([3, 3]);
    expect(await storeysOnEveryPath(nestedModel(...room, nests(99, 7, 20)), [20, 21]))
      .toEqual({ parsed: [3, 3], cached: [3, 3], edited: [3, 3] });
  });

  it('passes over an unsaved nesting that would close a cycle', async () => {
    const store = await parse(nestedModel(space(20), space(21), aggregates(30, 21, 20), aggregates(31, 5, 20)));
    const edited = queued(store, { relationshipId: 99, relationshipType: 'IFCRELNESTS', relating: [20], related: [21] });
    expect([20, 21].map(effectiveStoreyResolver(store, edited))).toEqual([3, 3]);
  });

  it('counts a storey as soon as an unsaved relationship attaches it to the project', async () => {
    const store = await parse(nestedModel(storey(20), furniture(21), contains(30, 20, 21)));
    const attach: EffectiveRelationship = { relationshipId: 99, relationshipType: 'IfcRelAggregates', relating: [2], related: [20] };
    expect(effectiveStoreyId(store, 21, queued(store))).toBeUndefined();
    expect(effectiveStoreyId(store, 21, queued(store, attach))).toBe(20);
  });

  // 20: the wall's storey, 21: the building above it; #2 is the file's attached building, #40 a loose one.
  const held = (parent: number, child: number): EffectiveRelationship =>
    ({ relationshipId: 90 + child, relationshipType: 'IfcRelAggregates', relating: [parent], related: [child] });
  const BUILDING = `#40=IFCBUILDING(${guid(40)},$,'Loose',$,$,$,$,$,.ELEMENT.,$,$,$);`;
  it.each([
    ['a new storey without a parent counts', [20], [], [], 20],
    ['a loose storey of the file does not', [], [], [], undefined],
    ['a new storey in a new building that is not attached yet counts', [20, 21], [held(21, 20)], [], 20],
    ['a new storey in a loose building of the file does not', [20], [held(40, 20)], [], undefined],
    ['a loose storey of the file in a new building counts', [21], [held(21, 20)], [], 20],
    ['new storeys in a loop do not', [20, 21], [held(21, 20), held(20, 21)], [], undefined],
    ['a new storey whose building was deleted counts', [20], [held(2, 20)], [2], 20],
    ['a storey of the file whose building was deleted does not', [], [held(2, 20)], [2], undefined],
  ] as Array<[string, number[], EffectiveRelationship[], number[], number | undefined]>)('%s', async (_name, created, relationships, deleted, expected) => {
    const store = await parse(nestedModel(storey(20), BUILDING, furniture(22), contains(30, 20, 22)));
    const context: EffectiveSpatialContext = {
      ...queued(store, ...relationships),
      isDeleted: (id) => deleted.includes(id),
      typeName: (id) => id === 21 ? 'IfcBuilding' : store.entities.getTypeName(id),
      isCreated: (id) => created.includes(id),
    };
    expect(effectiveStoreyId(store, 22, context)).toBe(expected);
  });

  // Each space of the chain also has a second, unrelated parent, so every step has to rule out a cycle.
  it('reads a long chain of doubly held spaces in linear work', async () => {
    const readsFor = async (length: number) => {
      const records: string[] = [];
      for (let i = 0; i < length; i++) {
        const id = 1000 + i;
        records.push(space(id), aggregates(10_000 + i, i === 0 ? 7 : id - 1, id), aggregates(20_000 + i, 8, id));
      }
      const store = await parse(nestedModel(...records));
      const inverse = store.relationships.inverse;
      const getEdges = inverse.getEdges.bind(inverse);
      let reads = 0;
      const counted = { ...store, relationships: { ...store.relationships, inverse: {
        ...inverse, getEdges: (...args: Parameters<typeof getEdges>) => { reads++; return getEdges(...args); },
      } } };
      expect(effectiveStoreyId(counted, 1000 + length - 1, queued(store))).toBe(3);
      return reads;
    };
    const [short, long] = [await readsFor(100), await readsFor(400)];
    expect(short).toBeGreaterThan(100);
    expect(long / short, `${short} reads for 100 spaces, ${long} for 400`).toBeLessThan(5);
  });
});
