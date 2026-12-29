/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14614: a room, building or storey also holds what it aggregates directly, so
 * its row, eye and isolation include those elements, and the geometry it has of
 * its own. An assembly whose class was changed to a container is such a one.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { beforeEach, it } from 'node:test';
import { BinaryCacheWriter, toCacheDataStore } from '@ifc-lite/cache';
import { StepExporter } from '@ifc-lite/export';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { decodeCachedMetadata } from '@/hooks/ifcCacheDecode';
import { createVisibilityAdapter } from '@/sdk/adapters/visibility-adapter';
import { decodeOpfsMeta, encodeOpfsMeta } from '@/services/opfs-cache/opfs-meta-codec';
import { useViewerStore } from '@/store';
import { collectSpatialSubtreeElementsWithIfcSpace, entityWithRoomParts, expandRefToElements, spatialSubtreeRelationships } from '@/store/basketVisibleSet.refs';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { FIXTURE_MODEL, guid } from '../anonymized-export/anonymized-export-fixture.test-support';
import { effectiveSpatialProject, liveStoreyRows } from './effectiveStoreyNodes';
import { createNodeElementsResolver } from './nodeElements';
import { indexSpatialNodes } from './spatialElements';
import { buildTreeData } from './treeDataBuilder';
import type { TreeNode } from './types';

// Site 2 > Building 3 > storey 4 (wall 6 and assembly 20 by containment) and storey 5 (walls 7, 17).
// The assembly has geometry of its own (30) and the parts 21 and 22.
const SITE = 2, BUILDING = 3, STOREY_1 = 4, STOREY_2 = 5, WALL = 6, WALL_2 = 7, WALL_3 = 17;
const ASSEMBLY = 20, BEAM = 21, PLATE = 22, LOOSE = 23, MAX_ID = 110;
const CONTAINERS = ['IfcSpace', 'IfcBuilding', 'IfcBuildingStorey'];
const SOURCE = FIXTURE_MODEL.replace('ENDSEC;\nEND-ISO', `${[
  `#${ASSEMBLY}=IFCELEMENTASSEMBLY('${guid(ASSEMBLY)}',$,'Truss',$,$,$,#30,$,$,$);`,
  `#${BEAM}=IFCBEAM('${guid(BEAM)}',$,'Beam',$,$,$,$,$,$);`,
  `#${PLATE}=IFCPLATE('${guid(PLATE)}',$,'Plate',$,$,$,$,$,$);`,
  '#30=IFCPRODUCTDEFINITIONSHAPE($,$,());',
  `#100=IFCRELAGGREGATES('${guid(100)}',$,$,$,#${ASSEMBLY},(#${BEAM},#${PLATE}));`,
  `#101=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(101)}',$,$,$,(#${ASSEMBLY}),#${STOREY_1});`,
].join('\n')}\nENDSEC;\nEND-ISO`);

let store: IfcDataStore;
let view: MutablePropertyView;

const bytesOf = (source: string) => new TextEncoder().encode(source).buffer as ArrayBuffer;
const parse = (source: string) => new IfcParser().parseColumnar(bytesOf(source));

function open(next: IfcDataStore): void {
  store = next;
  view = new MutablePropertyView(null, 'm');
  view.setExpressIdWatermark(MAX_ID);
  const { models } = fixtureModels({ ...fixtureModel('m'), ifcDataStore: store, maxExpressId: MAX_ID });
  useViewerStore.setState({ selectedStoreys: new Set(), models, mutationViews: new Map([['m', view]]), editEnabled: true, storeEditors: new Map(), undoStacks: new Map(), redoStacks: new Map() });
}

beforeEach(async () => open(await parse(SOURCE)));

const sorted = (ids: Iterable<number>) => [...ids].sort((a, b) => a - b);

/** What the row of a container lists below it, and what its eye, isolation and basket take. */
function holds(id: number): { rows: number[]; eye: number[]; isolated: number[]; basket: number[] } {
  const { models, mutationViews } = useViewerStore.getState();
  const rows = buildTreeData(models, null, { has: () => true }, false, [], undefined, undefined, undefined, undefined, () => view);
  const ids = rows.flatMap((row) => row.expressIds);
  assert.deepEqual(ids.filter((other, i) => ids.indexOf(other) !== i), [], 'nothing is listed twice');
  const at = rows.findIndex((row) => row.expressIds[0] === id);
  assert.ok(at >= 0, `#${id} has a row`);
  let end = at + 1;
  while (end < rows.length && rows[end].depth > rows[at].depth) end++;
  const eye = (row: TreeNode) => createNodeElementsResolver(models, null, [], () => [], (_modelId, local) => local, mutationViews)(row);
  useViewerStore.setState({ isolatedEntities: null }); // isolating the same set twice clears it
  createVisibilityAdapter({ getState: useViewerStore.getState, subscribe: useViewerStore.subscribe }).isolate([{ modelId: 'm', expressId: id }]);
  return {
    rows: sorted(rows.slice(at + 1, end).flatMap((row) => row.expressIds)),
    eye: sorted(eye(rows[at])),
    isolated: sorted(useViewerStore.getState().isolatedEntities ?? []),
    basket: sorted(expandRefToElements(useViewerStore.getState(), { modelId: 'm', expressId: id }).map((ref) => ref.expressId)),
  };
}

/** The assembly's row lists its parts; its eye, isolation and basket take them and its own geometry. */
function assertHoldsItsParts(type: string, when: string): void {
  const own = [ASSEMBLY, BEAM, PLATE];
  const { rows, eye, isolated, basket } = holds(ASSEMBLY);
  assert.deepEqual(rows, [BEAM, PLATE], `${type} ${when}: rows`);
  assert.deepEqual(eye, own, `${type} ${when}: eye`);
  assert.deepEqual(isolated, own, `${type} ${when}: isolation`);
  assert.deepEqual(basket, own, `${type} ${when}: basket`);
  assert.deepEqual(holds(STOREY_1).isolated, sorted([WALL, ...own]), `${type} ${when}: isolation of its storey`);
}

/** Saves the session to a file and opens that file. */
async function reopen(): Promise<string> {
  const { content } = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
  const source = typeof content === 'string' ? content : new TextDecoder().decode(content);
  open(await parse(source));
  return source;
}

for (const type of CONTAINERS) {
  it(`an assembly changed to ${type} holds its parts after saving and reopening (#14614)`, async () => {
    view.setEntityType(ASSEMBLY, type);
    const source = await reopen();
    assert.equal(store.entities.getTypeName(ASSEMBLY), type);
    assertHoldsItsParts(type, 'reopened');

    view.setAttribute(WALL, 'Name', 'Renamed');
    assertHoldsItsParts(type, 'reopened, after an unrelated edit');

    // The next opening reads the browser's cache instead of the file.
    const sourceBuffer = bytesOf(source);
    const buffer = await new BinaryCacheWriter().write(toCacheDataStore(await parse(source)), undefined, sourceBuffer, { includeGeometry: false, omitSourceHash: true });
    open((await decodeCachedMetadata({ buffer, sourceBuffer }, undefined, NOOP_LOAD_TRACE)).dataStore);
    assertHoldsItsParts(type, 'from the cache');
  });
}

it('isolating a room takes what it aggregates, with parts, and leaves out what it or another contains (#14614)', async () => {
  const ROOM = 60, CHAIR = 61, INNER_ROOM = 62, BOLT = 63;
  open(await parse(SOURCE.replace('ENDSEC;\nEND-ISO', `${[
    ...[ROOM, INNER_ROOM].map((id) => `#${id}=IFCSPACE('${guid(id)}',$,'R${id}',$,$,$,$,$,.ELEMENT.,$,$);`),
    ...[CHAIR, BOLT, LOOSE].map((id) => `#${id}=IFCBUILDINGELEMENTPROXY('${guid(id)}',$,'P${id}',$,$,$,$,$,$);`),
    `#102=IFCRELAGGREGATES('${guid(102)}',$,$,$,#${STOREY_2},(#${ROOM}));`,
    // The room also names a wall that storey 5 contains; the wall stays with the storey.
    `#103=IFCRELAGGREGATES('${guid(103)}',$,$,$,#${ROOM},(#${LOOSE},#${INNER_ROOM},#${WALL_2}));`,
    `#104=IFCRELAGGREGATES('${guid(104)}',$,$,$,#${LOOSE},(#${BOLT}));`,
    `#105=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(105)}',$,$,$,(#${CHAIR}),#${ROOM});`,
  ].join('\n')}\nENDSEC;\nEND-ISO`)));
  const check = (when: string) => {
    const { eye, isolated, basket } = holds(ROOM);
    assert.deepEqual(eye, sorted([ROOM, CHAIR, INNER_ROOM, LOOSE, BOLT]), `eye, ${when}`);
    assert.deepEqual(isolated, sorted([ROOM, LOOSE, BOLT]), `isolation, ${when}`);
    assert.deepEqual(basket, isolated, `basket, ${when}`);
  };
  check('as opened');
  view.setAttribute(WALL, 'Name', 'Renamed');
  check('after an unrelated edit');
});

it('a saved snapshot keeps the aggregated elements, and one from before them is not used (#14614)', async () => {
  const parsed = await parse(SOURCE.replace('ENDSEC;\nEND-ISO', `${[
    `#${LOOSE}=IFCBEAM('${guid(LOOSE)}',$,'Loose',$,$,$,$,$,$);`,
    `#102=IFCRELAGGREGATES('${guid(102)}',$,$,$,#${STOREY_2},(#${LOOSE}));`,
  ].join('\n')}\nENDSEC;\nEND-ISO`));
  const box = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
  const snapshot = encodeOpfsMeta(parsed, {
    totalVertices: 0, totalTriangles: 0, meshCount: 0, maxExpressId: MAX_ID,
    coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: box, shiftedBounds: box, hasLargeCoordinates: false },
  });
  const restored = decodeOpfsMeta(snapshot, parsed.source, () => {}, true);
  assert.deepEqual(restored?.dataStore.spatialHierarchy?.byStorey.get(STOREY_2), [WALL_2, WALL_3, LOOSE]);

  new DataView(snapshot).setUint32(4, 4, true); // the format whose tree lacks them
  assert.equal(decodeOpfsMeta(snapshot, parsed.source, () => {}, true), null);
});

it('a storey created in the session lists what it aggregates (#14614)', () => {
  const { expressId } = view.createEntity('IfcBuildingStorey', [guid(300), null, 'New', null, null, null, null, null, '.ELEMENT.', 6]);
  view.createEntity('IfcRelAggregates', [guid(301), null, null, null, `#${BUILDING}`, [`#${expressId}`]]);
  view.deleteEntity(100);
  view.createEntity('IfcRelAggregates', [guid(302), null, null, null, `#${expressId}`, [`#${BEAM}`]]);
  assert.deepEqual(holds(expressId), { rows: [BEAM], eye: [BEAM], isolated: [BEAM], basket: sorted([BEAM, expressId]) });
});

it('the edited tree lists what a container aggregates where it is now, once (#14614)', () => {
  const elementsOf = (id: number) => indexSpatialNodes(effectiveSpatialProject(store, view)!).get(id)?.elements;
  view.deleteEntity(100); // the assembly lets go of its parts
  const aggregate = (id: number, parent: number, ...children: number[]) => view.createEntity('IfcRelAggregates',
    [guid(id), null, null, null, `#${parent}`, children.map((child) => `#${child}`)]).expressId;
  const first = aggregate(300, SITE, BEAM);
  aggregate(301, STOREY_2, BEAM, PLATE, WALL);
  assert.deepEqual([SITE, STOREY_1, STOREY_2].map(elementsOf), [[BEAM], [WALL, ASSEMBLY], [WALL_2, WALL_3, PLATE]]);
  view.deleteEntity(first);
  assert.deepEqual([SITE, STOREY_2].map(elementsOf), [[], [WALL_2, WALL_3, BEAM, PLATE]]);
});

it('a storey created outside the project tree lists what it aggregates too (#14614)', () => {
  const { expressId } = view.createEntity('IfcBuildingStorey', [guid(300), null, 'New', null, null, null, null, null, '.ELEMENT.', 6]);
  view.deleteEntity(100);
  view.createEntity('IfcRelAggregates', [guid(301), null, null, null, `#${expressId}`, [`#${BEAM}`]]);
  const project = effectiveSpatialProject(store, view)!;
  const row = liveStoreyRows(store, view, store.spatialHierarchy!, project, indexSpatialNodes(project)).find(({ storeyId }) => storeyId === expressId);
  assert.deepEqual(row?.elements, [BEAM]);
});

it('the terrain of a Site belongs to its eye and isolation (#14614)', async () => {
  open(await parse(SOURCE.replace(/^(#2=IFCSITE\('[^']*',\$,'[^']*',\$,\$,\$),\$/m, '$1,#30')));
  const all = sorted([SITE, WALL, WALL_2, WALL_3, ASSEMBLY, BEAM, PLATE]);
  assert.deepEqual(holds(SITE).eye, all);
  assert.deepEqual(holds(SITE).isolated, all);
  view.setAttribute(WALL, 'Name', 'Renamed');
  assert.deepEqual(holds(SITE).eye, all);
});

it('an element whose only relationship is deleted leaves the row of the storey that held it (#14614)', async () => {
  open(await parse(SOURCE.replace('ENDSEC;\nEND-ISO', `${[
    `#${LOOSE}=IFCBEAM('${guid(LOOSE)}',$,'Loose',$,$,$,$,$,$);`,
    `#102=IFCRELAGGREGATES('${guid(102)}',$,$,$,#${STOREY_2},(#${LOOSE}));`,
  ].join('\n')}\nENDSEC;\nEND-ISO`)));
  assert.deepEqual(holds(STOREY_2).rows, [WALL_2, WALL_3, LOOSE]);
  view.deleteEntity(102);
  const { rows, eye, isolated } = holds(STOREY_2);
  assert.deepEqual([rows, eye, isolated], [[WALL_2, WALL_3], [WALL_2, WALL_3], [WALL_2, WALL_3]]);
  assert.deepEqual(indexSpatialNodes(effectiveSpatialProject(store, view)!).get(STOREY_2)?.elements, [WALL_2, WALL_3], 'the tree itself');
});

it('an element a partial source lists with no relationship behind it stays until one places it (#14614)', async () => {
  open(await parse(SOURCE.replace('ENDSEC;\nEND-ISO', `#${LOOSE}=IFCBEAM('${guid(LOOSE)}',$,'Loose',$,$,$,$,$,$);\nENDSEC;\nEND-ISO`)));
  store.spatialHierarchy!.byStorey.get(STOREY_1)!.push(LOOSE);
  view.setAttribute(WALL, 'Name', 'Renamed');
  const elementsOf = (id: number) => indexSpatialNodes(effectiveSpatialProject(store, view)!).get(id)?.elements;
  assert.deepEqual(elementsOf(STOREY_1), [WALL, ASSEMBLY, LOOSE]);
  view.createEntity('IfcRelAggregates', [guid(300), null, null, null, `#${STOREY_2}`, [`#${LOOSE}`]]);
  assert.deepEqual([STOREY_1, STOREY_2].map(elementsOf), [[WALL, ASSEMBLY], [WALL_2, WALL_3, LOOSE]]);
});

it('an assembly changed to a room leaves out a part another storey contains, as after reopening (#14614)', async () => {
  open(await parse(SOURCE.replace('ENDSEC;\nEND-ISO',
    `#102=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(102)}',$,$,$,(#${PLATE}),#${STOREY_2});\nENDSEC;\nEND-ISO`)));
  view.setEntityType(ASSEMBLY, 'IfcSpace');
  const own = [ASSEMBLY, BEAM];
  const check = (when: string) => {
    const { isolated, basket } = holds(ASSEMBLY);
    assert.deepEqual([isolated, basket], [own, own], when);
  };
  check('retyped');
  await reopen();
  check('reopened');
});

it('a room that aggregates every link of a chain is walked once (#14614)', async () => {
  const ROOM = 60, CHAIN = Array.from({ length: 300 }, (_, i) => 1000 + i);
  open(await parse(SOURCE.replace('ENDSEC;\nEND-ISO', `${[
    `#${ROOM}=IFCSPACE('${guid(ROOM)}',$,'R',$,$,$,$,$,.ELEMENT.,$,$);`,
    ...CHAIN.map((id) => `#${id}=IFCBEAM('${guid(id)}',$,'B',$,$,$,$,$,$);`),
    `#102=IFCRELAGGREGATES('${guid(102)}',$,$,$,#${STOREY_2},(#${ROOM}));`,
    `#103=IFCRELAGGREGATES('${guid(103)}',$,$,$,#${ROOM},(${CHAIN.map((id) => `#${id}`).join()}));`,
    ...CHAIN.slice(1).map((id) => `#${id + 1000}=IFCRELAGGREGATES('${guid(id + 1000)}',$,$,$,#${id - 1},(#${id}));`),
  ].join('\n')}\nENDSEC;\nEND-ISO`)));
  const { getRelated } = store.relationships;
  let reads = 0;
  store.relationships.getRelated = (...args) => { reads++; return getRelated.apply(store.relationships, args); };
  const all = sorted([ROOM, ...CHAIN]);
  for (const [what, ids] of [
    ['basket', () => entityWithRoomParts(store, null, ROOM)],
    ['isolation', () => collectSpatialSubtreeElementsWithIfcSpace(store.spatialHierarchy, ROOM, spatialSubtreeRelationships(store, null))!],
  ] as const) {
    reads = 0;
    assert.deepEqual(sorted(ids()), all, what);
    assert.ok(reads < 5 * CHAIN.length, `${what}: ${reads} reads for ${CHAIN.length} links`);
  }
});

it('isolating a room includes parts attached by an unsaved IfcRelNests, with nested sub-parts (#14614)', async () => {
  const ROOM = 60, CHAIR = 61, PART = 62, SUBPART = 63;
  open(await parse(SOURCE.replace('ENDSEC;\nEND-ISO', `${[
    `#${ROOM}=IFCSPACE('${guid(ROOM)}',$,'R',$,$,$,$,$,.ELEMENT.,$,$);`,
    ...[CHAIR, PART, SUBPART].map((id) => `#${id}=IFCBUILDINGELEMENTPROXY('${guid(id)}',$,'P${id}',$,$,$,$,$,$);`),
    `#102=IFCRELAGGREGATES('${guid(102)}',$,$,$,#${STOREY_2},(#${ROOM}));`,
    `#103=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(103)}',$,$,$,(#${CHAIR}),#${ROOM});`,
  ].join('\n')}\nENDSEC;\nEND-ISO`)));
  view.createEntity('IfcRelNests', [guid(300), null, null, null, `#${ROOM}`, [`#${PART}`]]);
  view.createEntity('IfcRelNests', [guid(301), null, null, null, `#${PART}`, [`#${SUBPART}`]]);
  const check = (when: string) => {
    const { rows, eye, isolated, basket } = holds(ROOM);
    assert.deepEqual(rows, sorted([CHAIR, PART, SUBPART]), `rows, ${when}`);
    assert.deepEqual(eye, sorted([ROOM, CHAIR, PART, SUBPART]), `eye, ${when}`);
    assert.deepEqual(isolated, sorted([ROOM, PART, SUBPART]), `isolation, ${when}`);
    assert.deepEqual(basket, sorted([ROOM, PART, SUBPART]), `basket, ${when}`);
  };
  check('unsaved');
  await reopen();
  check('reopened');
});
