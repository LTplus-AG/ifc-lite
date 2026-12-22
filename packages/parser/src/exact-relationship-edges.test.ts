/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { parseIfcx } from '@ifc-lite/ifcx';
import { buildIfcxDataStore } from './ifcx-data-store.js';
import {
  EntityTableBuilder,
  RelationshipGraphBuilder,
  RelationshipType,
  StringTable,
} from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import { extractExactRelatedIds, extractExactRelationshipEdges } from './exact-relationship-edges.js';

describe('exact relationship edge display data (#4205)', () => {
  it('uses the graph class when IFCX relationship ids collide with entity ids (#14267)', async () => {
    const buffer = new TextEncoder().encode(JSON.stringify({
      header: { ifcxVersion: 'ifcx_alpha' }, imports: [], schemas: {},
      data: [
        { path: 'storey', attributes: { 'bsi::ifc::class': { code: 'IfcBuildingStorey' } }, children: { wall: 'wall' } },
        { path: 'brick', attributes: { 'bsi::ifc::material': { code: 'BRICK' } } },
        { path: 'type', attributes: { 'bsi::ifc::class': { code: 'IfcWall' } } },
        { path: 'wall', attributes: { 'bsi::ifc::class': { code: 'IfcWall' } }, inherits: { wallType: 'type', material: 'brick' } },
      ],
    })).buffer;
    const parsed = await parseIfcx(buffer);
    const store = buildIfcxDataStore(parsed, buffer);
    const wall = parsed.pathToId.get('wall')!;
    const edges = extractExactRelationshipEdges(store, wall);
    expect(edges).toHaveLength(3);
    expect(Object.fromEntries(edges.map(e => [parsed.idToPath.get(e.entity.id), e.relationshipType]))).toEqual({
      brick: 'IfcRelAssociatesMaterial',
      storey: 'IfcRelContainedInSpatialStructure',
      type: 'IfcRelDefinesByType',
    });
    expect(extractExactRelatedIds(store, parsed.pathToId.get('type')!, 'IfcRelDefinesByType', 'forward')).toEqual([wall]);
  });

  it('canonicalizes an endpoint available only through its raw STEP ref', () => {
    const graph = new RelationshipGraphBuilder();
    graph.addEdge(10, 20, RelationshipType.AssociatesMaterial, 30);
    const entities = new EntityTableBuilder(0, new StringTable()).build();
    const store = {
      entities,
      entityIndex: {
        byId: new Map([[10, {
          expressId: 10,
          type: 'IFCMATERIAL',
          byteOffset: 0,
          byteLength: 0,
          lineNumber: 1,
        }]]),
        byType: new Map(),
      },
      relationships: graph.build(),
    } as unknown as IfcDataStore;

    expect(extractExactRelationshipEdges(store, 20)).toEqual([{
      relationshipId: 30,
      relationshipType: 'IfcRelAssociatesMaterial',
      direction: 'inverse',
      entity: { id: 10, type: 'IfcMaterial' },
    }]);
  });

  it('preserves the declared endpoint subtype when the entity table groups it', () => {
    const graph = new RelationshipGraphBuilder();
    graph.addEdge(10, 20, RelationshipType.Aggregates, 30);
    const strings = new StringTable();
    const builder = new EntityTableBuilder(1, strings);
    builder.add(10, 'IFCDOORSTANDARDCASE', '', 'Door', '', '', false, false);
    const store = {
      entities: builder.build(),
      entityIndex: { byId: new Map(), byType: new Map() },
      relationships: graph.build(),
    } as unknown as IfcDataStore;

    expect(extractExactRelationshipEdges(store, 20)[0]?.entity.type).toBe('IfcDoorStandardCase');
  });

  it('keeps distinct legacy-server rows while suppressing compatibility aliases', () => {
    const graph = new RelationshipGraphBuilder();
    graph.addEdge(10, 20, RelationshipType.Aggregates, 0);
    // A legacy-server IfcRelNests row occupies both buckets with id 0.
    graph.addEdge(10, 20, RelationshipType.Aggregates, 0);
    graph.addEdge(10, 20, RelationshipType.Nests, 0);
    graph.addEdge(10, 20, RelationshipType.ConnectsElements, 0);
    const entities = new EntityTableBuilder(0, new StringTable()).build();
    const store = {
      entities,
      entityIndex: { byId: new Map(), byType: new Map() },
      relationships: graph.build(),
    } as unknown as IfcDataStore;

    expect(extractExactRelationshipEdges(store, 10).map((edge) => edge.relationshipType)).toEqual([
      'IfcRelAggregates',
      'IfcRelNests',
      'IfcRelConnectsElements',
    ]);
  });

  it('separates exact queries from broad compatibility buckets', () => {
    const graph = new RelationshipGraphBuilder();
    graph.addEdge(10, 20, RelationshipType.Aggregates, 101);
    graph.addEdge(10, 30, RelationshipType.Aggregates, 102);
    graph.addEdge(10, 30, RelationshipType.Nests, 102);
    // A STEP record still supplies the exact class when only the broad edge is present (#14267).
    graph.addEdge(10, 40, RelationshipType.Aggregates, 103);
    const strings = new StringTable();
    const builder = new EntityTableBuilder(3, strings);
    builder.add(101, 'IFCRELAGGREGATES', '', '', '', '', false, false);
    builder.add(102, 'IFCRELNESTS', '', '', '', '', false, false);
    builder.add(103, 'IFCRELNESTS', '', '', '', '', false, false);
    const store = {
      schemaVersion: 'IFC4',
      entities: builder.build(),
      entityIndex: { byId: new Map(), byType: new Map() },
      relationships: graph.build(),
    } as unknown as IfcDataStore;

    expect(extractExactRelatedIds(store, 10, 'IfcRelAggregates', 'forward')).toEqual([20]);
    expect(extractExactRelatedIds(store, 10, 'IfcRelNests', 'forward')).toEqual([30, 40]);
    expect(extractExactRelatedIds(store, 10, 'IfcRelNests', 'forward', (id) => id === 102)).toEqual([40]);
  });

  it('infers exact aliases when a server payload omits relationship entity rows', () => {
    const graph = new RelationshipGraphBuilder();
    graph.addEdge(10, 20, RelationshipType.Aggregates, 101);
    graph.addEdge(10, 30, RelationshipType.Aggregates, 102);
    graph.addEdge(10, 30, RelationshipType.Nests, 102);
    graph.addEdge(10, 40, RelationshipType.AssignsToGroup, 103);
    graph.addEdge(10, 40, RelationshipType.AssignsToGroupByFactor, 103);
    const store = {
      entities: new EntityTableBuilder(0, new StringTable()).build(),
      entityIndex: { byId: new Map(), byType: new Map() },
      relationships: graph.build(),
    } as unknown as IfcDataStore;

    expect(extractExactRelationshipEdges(store, 10).map((edge) => edge.relationshipType)).toEqual([
      'IfcRelAggregates',
      'IfcRelNests',
      'IfcRelAssignsToGroupByFactor',
    ]);
    expect(extractExactRelatedIds(store, 10, 'IfcRelAggregates', 'forward')).toEqual([20]);
    expect(extractExactRelatedIds(store, 10, 'IfcRelNests', 'forward')).toEqual([30]);
    expect(extractExactRelatedIds(store, 10, 'IfcRelAssignsToGroupByFactor', 'forward')).toEqual([40]);
  });
});
