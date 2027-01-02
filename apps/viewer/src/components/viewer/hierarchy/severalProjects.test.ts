/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #16085: the panel lists every `IfcProject` of a file, with its storeys and
 * walls, whether the model was parsed, came back from the cache or from the
 * server, before and after an edit.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { ServerEntityIndex, type DataModel } from '@ifc-lite/server-client';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { createListDataProvider } from '@/lib/lists/adapter';
import { PayloadPacker } from '@/services/opfs-cache/opfs-format';
import { packSpatialHierarchy, unpackSpatialHierarchy } from '@/services/opfs-cache/opfs-spatial-codec';
import { useViewerStore } from '@/store';
import { collectSpatialSubtreeElementsWithIfcSpace } from '@/store/basketVisibleSet.refs';
import '@/store/slices/mutation-storey';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { convertServerDataModel } from '@/utils/serverDataModel';
import { registerAuthoredElement } from '@/utils/spatialHierarchy';
import { applyStatedStoreyElevations } from '@/utils/statedStoreyElevations';
import { buildTreeData } from './treeDataBuilder';
import { buildUnifiedStoreys } from './unifiedStoreys';

const guid = (id: number) => `'${String(id).padStart(22, '0')}'`;
const everything = { has: () => true };

/** Project n01 > building n03 > storey n04 with walls n10 and up, and an empty storey n05 on top. */
const project = (n: number, unit: string, elevations: [string, string], walls: number): string => {
  const id = (k: number) => n * 100 + k;
  const wallIds = Array.from({ length: walls }, (_, i) => id(10 + i));
  return [
    `#${id(1)}=IFCPROJECT(${guid(id(1))},$,'P${n}',$,$,$,$,$,#${id(2)});`,
    `#${id(2)}=IFCUNITASSIGNMENT((#${id(9)}));`,
    `#${id(9)}=IFCSIUNIT(*,.LENGTHUNIT.,${unit},.METRE.);`,
    `#${id(3)}=IFCBUILDING(${guid(id(3))},$,'B${n}',$,$,$,$,$,.ELEMENT.,$,$,$);`,
    ...[4, 5].map((k, i) => `#${id(k)}=IFCBUILDINGSTOREY(${guid(id(k))},$,'S${id(k)}',$,$,$,$,$,.ELEMENT.,${elevations[i]});`),
    `#${id(6)}=IFCRELAGGREGATES(${guid(id(6))},$,$,$,#${id(1)},(#${id(3)}));`,
    `#${id(7)}=IFCRELAGGREGATES(${guid(id(7))},$,$,$,#${id(3)},(#${id(4)},#${id(5)}));`,
    ...wallIds.map((wall) => `#${wall}=IFCWALL(${guid(wall)},$,'W${wall}',$,$,$,$,$,$);`),
    `#${id(8)}=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(id(8))},$,$,$,(${wallIds.map((wall) => `#${wall}`).join()}),#${id(4)});`,
  ].join('\n');
};
const SOURCE = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('m','2027',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
${project(1, '$', ['0.', '3.'], 2)}
${project(2, '.MILLI.', ['1000.', '5000.'], 3)}
ENDSEC;END-ISO-10303-21;`;

let store: IfcDataStore;
beforeEach(async () => {
  store = await new IfcParser().parseColumnar(new TextEncoder().encode(SOURCE).buffer as ArrayBuffer, { disableWorkerScan: true });
});

/** The ids of the rows of one model, by depth. */
const rows = (of: IfcDataStore, view?: MutablePropertyView) => buildTreeData(
  new Map(), of, everything, false, [], 'elevation-asc', undefined, undefined, undefined, () => view,
).map(({ depth, expressIds: [id] }) => [depth, id]);

const FIRST = [[0, 101], [1, 103], [2, 104], [3, 110], [3, 111], [2, 105]];
const SECOND = [[0, 201], [1, 203], [2, 204], [3, 210], [3, 211], [3, 212], [2, 205]];

describe('a file with two projects (#16085)', () => {
  it('lists both in the tree, one below the other', () => {
    assert.deepEqual(rows(store), [...FIRST, ...SECOND]);
  });

  it('lists both for a model next to another one, and the storeys of both', () => {
    const { models } = fixtureModels(
      { ...fixtureModel('m'), ifcDataStore: store, maxExpressId: 300 },
      { ...fixtureModel('n'), ifcDataStore: null, maxExpressId: 1 },
    );
    useViewerStore.setState({ models });
    const unified = buildUnifiedStoreys(models, 'elevation-asc');
    assert.deepEqual(unified.map((row) => [row.storeys.map((storey) => storey.storeyId), row.elevation, row.totalElements]),
      [[[104], 0, 2], [[204], 1, 3], [[105], 3, 0], [[205], 5, 0]]);
    const tree = buildTreeData(models, null, everything, true, [], 'elevation-asc');
    assert.deepEqual(tree.filter((row) => row.type === 'IfcProject').map((row) => row.expressIds[0]), [101, 201]);
  });

  it('shows an edit of the second project, and drops that project when it is deleted', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setExpressIdWatermark(300);
    view.setAttribute(204, 'Name', 'Renamed');
    view.deleteEntity(212);
    const named = buildTreeData(new Map(), store, everything, false, [], 'elevation-asc', undefined, undefined, undefined, () => view);
    assert.equal(named.find((row) => row.expressIds[0] === 204)?.name, 'Renamed');
    assert.deepEqual(rows(store, view), [...FIRST, ...SECOND.filter(([, id]) => id !== 212)]);
    view.deleteEntity(201);
    assert.deepEqual(rows(store, view), FIRST);
  });

  it('isolates a storey of the second project and takes a room drawn on it', () => {
    const hierarchy = store.spatialHierarchy!;
    registerAuthoredElement(hierarchy, 204, 290, 'IfcSpace', 'Room');
    assert.deepEqual(collectSpatialSubtreeElementsWithIfcSpace(hierarchy, 204), [210, 211, 212, 290]);
  });

  it('names the project, building and storey of each element in a list', () => {
    const provider = createListDataProvider(store);
    const places = (id: number) => [provider.getProjectName?.(id), provider.getBuildingName?.(id), provider.getStoreyName?.(id)];
    assert.deepEqual([places(110), places(210)], [['P1', 'B1', 'S104'], ['P2', 'B2', 'S204']]);
    assert.equal(provider.getProjectName?.(), 'P1', 'without an element: the first project');
  });

  it('names the project of a part whose assembly is in a bridge part, which is on no storey', async () => {
    const bridge = `#220=IFCBRIDGE(${guid(220)},$,'Bridge',$,$,$,$,$,.ELEMENT.,$);
#221=IFCBRIDGEPART(${guid(221)},$,'Deck',$,$,$,$,$,.ELEMENT.,.LONGITUDINAL.,.DECK.);
#222=IFCELEMENTASSEMBLY(${guid(222)},$,'Assembly',$,$,$,$,$,$,$);
#223=IFCBEAM(${guid(223)},$,'Beam',$,$,$,$,$,$);
#224=IFCRELAGGREGATES(${guid(224)},$,$,$,#201,(#220));
#225=IFCRELAGGREGATES(${guid(225)},$,$,$,#220,(#221));
#226=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(226)},$,$,$,(#222),#221);
#227=IFCRELAGGREGATES(${guid(227)},$,$,$,#222,(#223));
ENDSEC;END-ISO`;
    const text = SOURCE.replace("'IFC4'", "'IFC4X3_ADD2'").replace('ENDSEC;END-ISO', bridge);
    const provider = createListDataProvider(
      await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true }));
    assert.deepEqual([222, 223].map((id) => [provider.getProjectName?.(id), provider.getContainerName?.(id)]), [['P2', 'Deck'], ['P2', 'Deck']]);
  });

  it('comes back whole from a saved snapshot', () => {
    const packer = new PayloadPacker();
    const meta = JSON.parse(JSON.stringify(packSpatialHierarchy(packer, store.spatialHierarchy!)));
    const bytes = new Uint8Array(packer.totalBytes);
    let at = 0;
    for (const chunk of packer.chunks) { bytes.set(chunk, at); at += chunk.byteLength; }
    const spatialHierarchy = unpackSpatialHierarchy(bytes.buffer, 0, bytes.byteLength, meta)!;
    assert.deepEqual(rows({ ...store, spatialHierarchy }), [...FIRST, ...SECOND]);
    assert.deepEqual(spatialHierarchy.getPath(212).map((node) => node.expressId), [201, 203, 204]);
  });

  it('takes the height of a storey from the next one of its own project', () => {
    const hierarchy = store.spatialHierarchy!;
    applyStatedStoreyElevations(hierarchy, new Map([[104, 0], [105, 3], [204, 1], [205, 5]]));
    assert.deepEqual([...hierarchy.storeyHeights].sort(([a], [b]) => a - b), [[104, 3], [204, 4]]);
  });

  it('lists both for a model from the server', () => {
    const node = (entity_id: number, parent_id: number, type_name: string, children_ids: number[], element_ids: number[] = [], elevation?: number) =>
      ({ entity_id, parent_id, level: 0, path: '', type_name, name: `N${entity_id}`, children_ids, element_ids, ...(elevation === undefined ? {} : { elevation }) });
    const nodes = [
      node(201, 0, 'IFCPROJECT', [203]), node(203, 201, 'IFCBUILDING', [204, 205]),
      node(204, 203, 'IFCBUILDINGSTOREY', [], [210, 211, 212], 1), node(205, 203, 'IFCBUILDINGSTOREY', [], [], 5),
      node(101, 0, 'IFCPROJECT', [103]), node(103, 101, 'IFCBUILDING', [104, 105]),
      node(104, 103, 'IFCBUILDINGSTOREY', [], [110, 111], 0), node(105, 103, 'IFCBUILDINGSTOREY', [], [], 3),
    ];
    const walls = [110, 111, 210, 211, 212];
    const dataModel: DataModel = {
      entities: ServerEntityIndex.fromRows([
        ...nodes.map(({ entity_id, type_name, name }) => ({ entity_id, type_name, global_id: String(entity_id), name, has_geometry: false })),
        ...walls.map((entity_id) => ({ entity_id, type_name: 'IFCWALL', global_id: String(entity_id), name: `W${entity_id}`, has_geometry: true })),
      ]),
      propertySets: new Map(), quantitySets: new Map(),
      relationships: [
        ...nodes.flatMap(({ entity_id, children_ids }) => children_ids.map((related_id) => ({ rel_type: 'IFCRELAGGREGATES', relating_id: entity_id, related_id }))),
        ...nodes.flatMap(({ entity_id, element_ids }) => element_ids.map((related_id) => ({ rel_type: 'IFCRELCONTAINEDINSPATIALSTRUCTURE', relating_id: entity_id, related_id }))),
      ],
      classifications: [], materials: [], documents: [],
      spatialHierarchy: {
        nodes, project_id: 101, element_to_storey: new Map(walls.map((id) => [id, id < 200 ? 104 : 204])),
        element_to_building: new Map(), element_to_site: new Map(), element_to_space: new Map(),
      },
    };
    const converted = convertServerDataModel(dataModel, {
      cache_key: 't', metadata: { schema_version: 'IFC4' },
      stats: { total_time_ms: 1, parse_time_ms: 1, geometry_time_ms: 0, total_vertices: 0, total_triangles: 0 },
    }, { size: 1 }, []);
    assert.deepEqual(rows(converted), [...FIRST, ...SECOND]);
    assert.deepEqual([...converted.spatialHierarchy!.storeyHeights].sort(([a], [b]) => a - b), [[104, 3], [204, 4]]);
    assert.deepEqual(converted.spatialHierarchy!.getPath(212).map((entry) => entry.expressId), [201, 203, 204]);
  });
});
