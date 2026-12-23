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

/** The storey of each id on every path: parsed, rebuilt from cache tables, and with an unrelated edit pending. */
async function storeysOnEveryPath(source: string, ids: number[]) {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer as ArrayBuffer);
  const cached = new SpatialHierarchyBuilder().buildFromCache(store.entities, store.relationships);
  const storeyOf = effectiveStoreyResolver(store, {
    relationships: { relationships: [], supersededSourceIds: new Set() },
    isDeleted: () => false,
    typeName: (id) => store.entities.getTypeName(id),
  });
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
  ] as Array<[string, number[], number[], string[]]>)('malformed file: %s', async (_name, ids, storeys, records) => {
    expect(await storeysOnEveryPath(nestedModel(...records), ids))
      .toEqual({ parsed: storeys, cached: storeys, edited: storeys });
  });
});
