/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14240: a Site or Building row stands for its subtree as edited, so storeys
 * added, removed or moved this session count. The eye, SDK isolation and the
 * basket share one collector and must name the same elements.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { beforeEach, it } from 'node:test';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { createVisibilityAdapter } from '@/sdk/adapters/visibility-adapter';
import { useViewerStore } from '@/store';
import { expandRefToElements } from '@/store/basketVisibleSet.refs';
import { toGlobalIdFromModels } from '@/store/globalId';
import { commitStoreyOp } from '@/store/slices/mutation-storey';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import {
  FIXTURE_BUILDING, FIXTURE_MODEL, FIXTURE_REL_AGGREGATES_BUILDING_STOREYS, FIXTURE_REL_AGGREGATES_SITE_BUILDING,
  FIXTURE_REL_CONTAINED_2, FIXTURE_SITE,
  FIXTURE_STOREY_1, FIXTURE_STOREY_2, FIXTURE_WALL_A, FIXTURE_WALL_B, FIXTURE_WALL_C, guid, parseFixtureModel,
} from '../anonymized-export/anonymized-export-fixture.test-support';
import { createNodeElementsResolver } from './nodeElements';
import type { TreeNode } from './types';

const ALL = [FIXTURE_WALL_A, FIXTURE_WALL_B, FIXTURE_WALL_C];
const ROOM = 89;
const ROOM_WALL = 90;
const REL_ROOM = 91;
const MAX_ID = 92;
/** The shared fixture plus a parsed room, holding one wall, on storey 2. */
const WITH_ROOM = FIXTURE_MODEL.replace('ENDSEC;\nEND-ISO', `#${ROOM}=IFCSPACE('${guid(ROOM)}',$,'Room',$,$,$,$,$,.ELEMENT.,$,$);
#${ROOM_WALL}=IFCWALL('${guid(ROOM_WALL)}',$,'Room wall',$,$,$,$,$);
#${REL_ROOM}=IFCRELAGGREGATES('${guid(REL_ROOM)}',$,$,$,#${FIXTURE_STOREY_2},(#${ROOM}));
#92=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(92)}',$,$,$,(#${ROOM_WALL}),#${ROOM});
ENDSEC;\nEND-ISO`);
let store: IfcDataStore;
let view: MutablePropertyView;

beforeEach(async () => seed(await parseFixtureModel()));

/** Model `m` (edited) at offset 1000 and an unedited copy at 2000. */
function seed(parsed: IfcDataStore): void {
  store = parsed;
  view = new MutablePropertyView(null, 'm');
  view.setExpressIdWatermark(MAX_ID);
  const { models } = fixtureModels(
    { ...fixtureModel('m', { idOffset: 1000 }), ifcDataStore: store, maxExpressId: MAX_ID },
    { ...fixtureModel('other', { idOffset: 2000 }), ifcDataStore: store, maxExpressId: MAX_ID },
  );
  useViewerStore.setState({ models, mutationViews: new Map([['m', view]]), isolatedEntities: null, editEnabled: true, storeEditors: new Map(), undoStacks: new Map(), redoStacks: new Map() });
}

const sorted = (ids: Iterable<number>) => [...ids].sort((a, b) => a - b);

/** The model-local elements of a container, asserted equal for all three readers. */
function elementsOf(type: TreeNode['type'], id: number, modelId = 'm'): number[] {
  const state = useViewerStore.getState();
  const { models, mutationViews } = state;
  const offset = modelId === 'm' ? 1000 : 2000;
  const row: TreeNode = {
    id: `${modelId}-${id}`, name: String(id), type, modelIds: [modelId], expressIds: [id], globalIds: [],
    depth: 1, isExpanded: false, isVisible: true, hasChildren: true,
  };
  const eye = sorted(createNodeElementsResolver(models, null, [], () => [],
    (model, ids) => ids.map(local => toGlobalIdFromModels(models, model, local)), mutationViews)(row));
  const basket = expandRefToElements(state, { modelId, expressId: id });
  assert.ok(basket.every(ref => ref.modelId === modelId));
  assert.deepEqual(sorted(basket.map(ref => ref.expressId + offset).filter(ref => ref !== id + offset)), eye, 'basket matches the eye');
  useViewerStore.setState({ isolatedEntities: null }); // isolating the same set twice clears it
  createVisibilityAdapter({ getState: useViewerStore.getState, subscribe: useViewerStore.subscribe }).isolate([{ modelId, expressId: id }]);
  // With nothing inside, isolation falls back to the container itself.
  assert.deepEqual(sorted(useViewerStore.getState().isolatedEntities ?? []), eye.length ? eye : [id + offset], 'isolation matches the eye');
  return eye.map(global => global - offset);
}

function addLevel(): number {
  const outcome = commitStoreyOp(useViewerStore, 'm', { kind: 'add', params: { Name: 'New level', Elevation: 6, referenceStoreyId: FIXTURE_STOREY_2 } });
  assert.ok(outcome.ok, JSON.stringify(outcome));
  assert.ok(outcome.storeyId !== null);
  return outcome.storeyId;
}

const aggregate = (id: number, parent: number, children: number[]) =>
  view.createEntity('IfcRelAggregates', [guid(id), null, null, null, `#${parent}`, children.map(child => `#${child}`)]);

it('no pending edits: Building and Site keep the parsed subtree (#14240)', () => {
  assert.deepEqual(elementsOf('IfcBuilding', FIXTURE_BUILDING), ALL);
  assert.deepEqual(elementsOf('IfcSite', FIXTURE_SITE), ALL);
  // An unrelated edit takes the session path and must resolve the same.
  view.setAttribute(FIXTURE_WALL_A, 'Name', 'Renamed');
  assert.deepEqual(elementsOf('IfcBuilding', FIXTURE_BUILDING), ALL);
  assert.deepEqual(elementsOf('IfcSite', FIXTURE_SITE), ALL);
});

it('a storey added this session counts for its Building and Site, in its own model only (#14240)', () => {
  const level = addLevel();
  view.setAttribute(FIXTURE_REL_CONTAINED_2, 'RelatingStructure', `#${level}`);
  assert.deepEqual(elementsOf('IfcBuilding', FIXTURE_BUILDING), ALL);
  assert.deepEqual(elementsOf('IfcSite', FIXTURE_SITE), ALL);
  assert.deepEqual(elementsOf('IfcBuilding', FIXTURE_BUILDING, 'other'), ALL);
});

it('a new storey undone or deleted leaves no trace in its Building and Site (#14240)', () => {
  const undone = addLevel();
  useViewerStore.getState().undo('m');
  assert.equal(view.getNewEntity(undone), null, 'the storey is gone');
  assert.deepEqual(elementsOf('IfcBuilding', FIXTURE_BUILDING), ALL);

  const level = addLevel();
  const wall = view.createEntity('IfcWall', [guid(200), null, 'New wall', null, null, null, null, null]).expressId;
  view.createEntity('IfcRelContainedInSpatialStructure', [guid(201), null, null, null, [`#${wall}`], `#${level}`]);
  assert.deepEqual(elementsOf('IfcBuilding', FIXTURE_BUILDING), [...ALL, wall]);
  const deleted = commitStoreyOp(useViewerStore, 'm', { kind: 'delete', storeyId: level, mode: { kind: 'deleteContents' } });
  assert.ok(deleted.ok, JSON.stringify(deleted));
  assert.deepEqual(elementsOf('IfcBuilding', FIXTURE_BUILDING), ALL);
  assert.deepEqual(elementsOf('IfcSite', FIXTURE_SITE), ALL);
});

it('a parsed storey deleted this session is not walked, nor the parsed room it held (#14240)', async () => {
  seed(await new IfcParser().parseColumnar(new TextEncoder().encode(WITH_ROOM).buffer));
  assert.deepEqual(elementsOf('IfcBuilding', FIXTURE_BUILDING), [...ALL, ROOM, ROOM_WALL]);
  view.deleteEntity(FIXTURE_STOREY_2);
  assert.deepEqual(elementsOf('IfcBuilding', FIXTURE_BUILDING), [FIXTURE_WALL_A]);
  assert.deepEqual(elementsOf('IfcSite', FIXTURE_SITE), [FIXTURE_WALL_A]);
});

it('deleting a parsed storey but moving its contents keeps them in the Building (#14240)', async () => {
  seed(await new IfcParser().parseColumnar(new TextEncoder().encode(WITH_ROOM).buffer));
  view.setAttribute(FIXTURE_REL_CONTAINED_2, 'RelatingStructure', `#${FIXTURE_STOREY_1}`);
  view.setAttribute(REL_ROOM, 'RelatingObject', `#${FIXTURE_STOREY_1}`);
  view.deleteEntity(FIXTURE_STOREY_2);
  assert.deepEqual(elementsOf('IfcBuilding', FIXTURE_BUILDING), [...ALL, ROOM, ROOM_WALL]);
  assert.deepEqual(elementsOf('IfcSite', FIXTURE_SITE), [...ALL, ROOM, ROOM_WALL]);
});

it('a room added to a storey this session counts for its Building (#14240)', () => {
  const room = view.createEntity('IfcSpace', [guid(210), null, 'Room', null, null, null, null, null, '.ELEMENT.']).expressId;
  aggregate(211, FIXTURE_STOREY_2, [room]);
  assert.deepEqual(elementsOf('IfcBuilding', FIXTURE_BUILDING), [...ALL, room]);
});

it('a storey moved to another Building counts once, there (#14240)', () => {
  const annex = view.createEntity('IfcBuilding', [guid(220), null, 'Annex', null, null, null, null, null, '.ELEMENT.', null, null, null]).expressId;
  aggregate(221, FIXTURE_SITE, [annex]);
  view.setPositionalAttribute(FIXTURE_REL_AGGREGATES_BUILDING_STOREYS, 5, [`#${FIXTURE_STOREY_1}`]);
  aggregate(222, annex, [FIXTURE_STOREY_2]);
  assert.deepEqual(elementsOf('IfcBuilding', FIXTURE_BUILDING), [FIXTURE_WALL_A]);
  assert.deepEqual(elementsOf('IfcSite', FIXTURE_SITE), ALL);
});

it('an aggregation cycle ends the walk (#14240)', () => {
  const level = addLevel();
  view.setAttribute(FIXTURE_REL_CONTAINED_2, 'RelatingStructure', `#${level}`);
  // Off its Site, the Building's only parent is the storey it holds itself.
  view.deleteEntity(FIXTURE_REL_AGGREGATES_SITE_BUILDING);
  aggregate(230, level, [FIXTURE_BUILDING]);
  assert.deepEqual(elementsOf('IfcBuilding', FIXTURE_BUILDING), ALL);
  // The Site aggregates nothing any more and contains no element itself.
  assert.deepEqual(elementsOf('IfcSite', FIXTURE_SITE), []);
});

/** Storeys #4 and #5 with placements; #5 holds wall #6 and room #7, which holds wall #8. */
const placed = (rels: string) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('rooms.ifc','2020-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);
#2=IFCSITE('${guid(2)}',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#3=IFCBUILDING('${guid(3)}',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#20=IFCCARTESIANPOINT((0.,0.,0.));
#21=IFCAXIS2PLACEMENT3D(#20,$,$);
#22=IFCLOCALPLACEMENT($,#21);
#23=IFCCARTESIANPOINT((0.,0.,3.));
#24=IFCAXIS2PLACEMENT3D(#23,$,$);
#25=IFCLOCALPLACEMENT($,#24);
#26=IFCLOCALPLACEMENT(#25,#21);
#27=IFCLOCALPLACEMENT(#25,#21);
#28=IFCLOCALPLACEMENT(#25,#21);
#4=IFCBUILDINGSTOREY('${guid(4)}',$,'One',$,$,#22,$,$,$,0.);
#5=IFCBUILDINGSTOREY('${guid(5)}',$,'Two',$,$,#25,$,$,$,3.);
#6=IFCWALL('${guid(6)}',$,'Wall',$,$,#26,$,$);
#7=IFCSPACE('${guid(7)}',$,'Room',$,$,#27,$,$,.ELEMENT.,$,$);
#8=IFCWALL('${guid(8)}',$,'Room wall',$,$,#28,$,$);
#30=IFCRELAGGREGATES('${guid(30)}',$,$,$,#1,(#2));
#31=IFCRELAGGREGATES('${guid(31)}',$,$,$,#2,(#3));
#32=IFCRELAGGREGATES('${guid(32)}',$,$,$,#3,(#4,#5));
#34=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(34)}',$,$,$,(#8),#7);
${rels}
ENDSEC;
END-ISO-10303-21;
`;
const contained = (id: number, ids: string, parent: number) => `#${id}=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(id)}',$,$,$,(${ids}),#${parent});`;
const aggregated = (id: number, ids: string, parent: number) => `#${id}=IFCRELAGGREGATES('${guid(id)}',$,$,$,#${parent},(${ids}));`;

const seedPlaced = async (rels: string) =>
  seed(await new IfcParser().parseColumnar(new TextEncoder().encode(placed(rels)).buffer));

/** A storey's whole subtree. Its eye covers direct members only, so this reads the basket. */
const storeySubtree = (id: number) => sorted(expandRefToElements(useViewerStore.getState(), { modelId: 'm', expressId: id })
  .map(ref => ref.expressId).filter(local => local !== id));

for (const [how, rels, roomRel, attribute] of [
  ['containment', contained(33, '#6,#7', 5), 33, 'RelatingStructure'],
  ['aggregation', contained(33, '#6', 5) + aggregated(35, '#7', 5), 35, 'RelatingObject'],
] as const) {
  it(`a room held by ${how} moves with its storey's contents when the storey is deleted (#14240)`, async () => {
    await seedPlaced(rels);
    assert.deepEqual(elementsOf('IfcBuilding', 3), [6, 7, 8]);
    const outcome = commitStoreyOp(useViewerStore, 'm', { kind: 'delete', storeyId: 5, mode: { kind: 'move', targetStoreyId: 4 } });
    assert.ok(outcome.ok, JSON.stringify(outcome));
    assert.deepEqual(elementsOf('IfcBuilding', 3), [6, 7, 8]);
    assert.deepEqual(elementsOf('IfcSite', 2), [6, 7, 8]);
    assert.deepEqual(storeySubtree(4), [6, 7, 8]);
  });

  it(`a room held by ${how} follows a re-pointed relationship (#14240)`, async () => {
    await seedPlaced(rels);
    view.setAttribute(roomRel, attribute, '#4');
    assert.deepEqual(elementsOf('IfcBuilding', 3), [6, 7, 8]);
    assert.deepEqual(storeySubtree(5), how === 'containment' ? [] : [6]);
    assert.deepEqual(storeySubtree(4), how === 'containment' ? [6, 7, 8] : [7, 8]);
  });
}

it('a room related to two storeys stays with the one the parser chose (#14240)', async () => {
  for (const [rels, owner, other] of [
    // Aggregation wins over containment; the first declared aggregation wins a tie.
    [contained(33, '#7', 5) + aggregated(35, '#7', 4), 4, 5],
    [aggregated(35, '#7', 5) + aggregated(36, '#7', 4), 5, 4],
  ] as const) {
    await seedPlaced(rels);
    assert.deepEqual([storeySubtree(owner), storeySubtree(other)], [[7, 8], []], 'parsed');
    view.setAttribute(6, 'Name', 'Renamed');
    assert.deepEqual([storeySubtree(owner), storeySubtree(other)], [[7, 8], []], 'after an unrelated edit');
  }
});
