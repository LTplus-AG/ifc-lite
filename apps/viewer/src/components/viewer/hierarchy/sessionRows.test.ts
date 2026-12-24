/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14441: after a session edit, the rows of the hierarchy panel and the
 * collector behind the eye, isolation and basket list the same contents.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { beforeEach, it } from 'node:test';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { createVisibilityAdapter } from '@/sdk/adapters/visibility-adapter';
import { useViewerStore } from '@/store';
import { expandRefToElements, getSelectedStoreyElementRefs } from '@/store/basketVisibleSet.refs';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { registerAuthoredElement } from '@/utils/spatialHierarchy';
import { unregisterAuthoredElement } from '@/store/slices/authoredTreeEntry';
import { FIXTURE_MODEL, guid } from '../anonymized-export/anonymized-export-fixture.test-support';
import { createNodeElementsResolver } from './nodeElements';
import { createSpatialSubtreeResolver } from './nodeVisibility';
import { buildTreeData } from './treeDataBuilder';
import type { TreeNode } from './types';
import { buildUnifiedStoreys, getUnifiedStoreyElements } from './unifiedStoreys';

// Site 2 > Building 3 > storey 4 (wall 6, room 95 by containment) and storey 5 (walls 7, 17, room 91 with wall 92).
// Site 2 > empty Building 89. Building 97 > storey 98 (wall 99) has no parent, so the tree does not list it.
const SITE = 2, BUILDING = 3, STOREY_1 = 4, STOREY_2 = 5, WALL = 6, REL_STOREYS = 87, ANNEX = 89, ROOM = 91, ROOM_WALL = 92;
const REL_ROOM = 93, CONTAINED_ROOM = 95, OUTSIDE = 97, OUTSIDE_STOREY = 98, OUTSIDE_WALL = 99, MAX_ID = 110;
const building = (id: number) => `#${id}=IFCBUILDING('${guid(id)}',$,'B${id}',$,$,$,$,$,.ELEMENT.,$,$,$);`;
const wall = (id: number) => `#${id}=IFCWALL('${guid(id)}',$,'W${id}',$,$,$,$,$);`;
const room = (id: number) => `#${id}=IFCSPACE('${guid(id)}',$,'R${id}',$,$,$,$,$,.ELEMENT.,$,$);`;
const aggregates = (id: number, parent: number, child: number) => `#${id}=IFCRELAGGREGATES('${guid(id)}',$,$,$,#${parent},(#${child}));`;
const contains = (id: number, parent: number, child: number) => `#${id}=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(id)}',$,$,$,(#${child}),#${parent});`;
const SOURCE = FIXTURE_MODEL.replace('ENDSEC;\nEND-ISO', `${[
  building(ANNEX), aggregates(90, SITE, ANNEX),
  room(ROOM), wall(ROOM_WALL), aggregates(REL_ROOM, STOREY_2, ROOM), contains(94, ROOM, ROOM_WALL),
  room(CONTAINED_ROOM), contains(96, STOREY_1, CONTAINED_ROOM),
  building(OUTSIDE), `#${OUTSIDE_STOREY}=IFCBUILDINGSTOREY('${guid(OUTSIDE_STOREY)}',$,'Outside',$,$,$,$,$,.ELEMENT.,9000.);`,
  wall(OUTSIDE_WALL), aggregates(100, OUTSIDE, OUTSIDE_STOREY), contains(101, OUTSIDE_STOREY, OUTSIDE_WALL),
].join('\n')}\nENDSEC;\nEND-ISO`);

let store: IfcDataStore;
let view: MutablePropertyView;
let nextGuid = 300;

beforeEach(() => load(SOURCE));

async function load(source: string): Promise<void> {
  store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer);
  view = new MutablePropertyView(null, 'm');
  view.setExpressIdWatermark(MAX_ID);
  const { models } = fixtureModels({ ...fixtureModel('m'), ifcDataStore: store, maxExpressId: MAX_ID });
  useViewerStore.setState({ selectedStoreys: new Set(), models, mutationViews: new Map([['m', view]]), editEnabled: true, storeEditors: new Map(), undoStacks: new Map(), redoStacks: new Map() });
}

const sorted = (ids: Iterable<number>) => [...ids].sort((a, b) => a - b);
/** As the app does it: the class the entity table reports changes too. */
const retype = (id: number, type: string) => {
  view.setEntityType(id, type);
  store.entities.setTypeOverride(id, type);
};
const aggregate = (parent: number, child: number) => view.createEntity('IfcRelAggregates',
  [guid(nextGuid++), null, null, null, `#${parent}`, [`#${child}`]]);
const treeRows = () => buildTreeData(useViewerStore.getState().models, null, { has: () => true }, false, [],
  undefined, undefined, undefined, undefined, () => view);

/** With a second model open: the ids in the shared storey list, and the Site and Building rows below the models. */
function federated(): { storeys: number[]; levels: number[] } {
  const models = new Map([...useViewerStore.getState().models, ['empty', fixtureModel('empty')]]);
  const overlay = (modelId: string) => modelId === 'm' ? view : null;
  const unified = buildUnifiedStoreys(models, undefined, undefined, undefined, undefined, overlay);
  const rows = buildTreeData(models, null, { has: () => true }, true, [], undefined, undefined, undefined, undefined, overlay);
  return {
    storeys: sorted(unified.flatMap(level => level.storeys.map(storey => storey.storeyId))),
    levels: sorted(rows.filter(row => row.type === 'IfcSite' || row.type === 'IfcBuilding').flatMap(row => row.expressIds)),
  };
}

/** Global ids the row's eye hides and shows. */
function eye(row: TreeNode): number[] {
  const { models, mutationViews } = useViewerStore.getState();
  return sorted(createNodeElementsResolver(models, null, [], () => [], (_modelId, ids) => ids, mutationViews)(row));
}

function isolate(expressId: number, modelId = 'm'): number[] {
  useViewerStore.setState({ isolatedEntities: null }); // isolating the same set twice clears it
  createVisibilityAdapter({ getState: useViewerStore.getState, subscribe: useViewerStore.subscribe }).isolate([{ modelId, expressId }]);
  return sorted(useViewerStore.getState().isolatedEntities ?? []);
}

/** Row ids under each Site, Building and storey, by id. Asserts what must hold after every edit. */
function panel(): Record<number, number[]> {
  const rows = treeRows();
  const ids = rows.flatMap(row => row.expressIds);
  assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), [], 'nothing is listed twice');
  const subtree = createSpatialSubtreeResolver(useViewerStore.getState().models, null, () => view);
  const isLevel = (row: TreeNode) => ['IfcSite', 'IfcBuilding', 'IfcBuildingStorey'].includes(row.type);
  const contents: Record<number, number[]> = {};
  rows.forEach((row, i) => {
    if (!isLevel(row)) return;
    const [id] = row.expressIds;
    let end = i + 1;
    while (end < rows.length && rows[end].depth > row.depth) end++;
    const listed = contents[id] = sorted(rows.slice(i + 1, end).filter(below => !isLevel(below)).flatMap(below => below.expressIds));
    const basket = expandRefToElements(useViewerStore.getState(), { modelId: 'm', expressId: id }).map(ref => ref.expressId);
    assert.deepEqual(sorted(basket.filter(other => other !== id)), listed, `basket of #${id}`);
    assert.deepEqual(isolate(id), listed.length ? listed : [id], `isolate #${id}`);
    assert.deepEqual(eye(row), listed, `eye of #${id}`);
    if (row.type === 'IfcBuildingStorey') assert.deepEqual(sorted(subtree(row)), listed, `isolation dimming of #${id}`);
  });
  return contents;
}

const LEVEL_1 = [WALL, CONTAINED_ROOM], LEVEL_2 = [7, 17, ROOM, ROOM_WALL], ALL = sorted([...LEVEL_1, ...LEVEL_2]);
const PARSED = { [SITE]: ALL, [BUILDING]: ALL, [STOREY_1]: LEVEL_1, [STOREY_2]: LEVEL_2, [ANNEX]: [] };

it('an unrelated edit leaves the rows and the collector as parsed (#14441)', () => {
  assert.deepEqual(panel(), PARSED);
  view.setAttribute(WALL, 'Name', 'Renamed');
  assert.deepEqual(panel(), PARSED);
});

it('a retyped Site, Building, storey or room keeps its row and contents, once (#14441)', () => {
  for (const id of [SITE, BUILDING, ANNEX, STOREY_1, STOREY_2, ROOM, CONTAINED_ROOM]) {
    for (const type of ['IfcWall', 'IfcSpace']) {
      retype(id, type);
      assert.deepEqual(panel(), PARSED, `#${id} as ${type}`);
      view.removeTypeMutation(id);
      store.entities.setTypeOverride(id, null);
    }
  }
  assert.deepEqual(panel(), PARSED, 'undone');
});

it('a storey retyped to IfcBuilding is a Building row with its contents (#14441)', () => {
  retype(STOREY_1, 'IfcBuilding');
  assert.deepEqual(panel(), PARSED);
  assert.equal(treeRows().find(row => row.expressIds[0] === STOREY_1)?.type, 'IfcBuilding');
});

it('a Building retyped to IfcBuildingStorey is a storey row, in the storey list too (#14441)', () => {
  retype(ANNEX, 'IfcBuildingStorey');
  assert.deepEqual(panel(), PARSED);
  assert.equal(treeRows().find(row => row.expressIds[0] === ANNEX)?.type, 'IfcBuildingStorey');
  assert.deepEqual(federated(), { storeys: [STOREY_1, STOREY_2, ANNEX], levels: [SITE, BUILDING] });
});

it('a container retyped to IfcBuildingStorey keeps its row and its eye if it holds containers or is a room (#14441)', () => {
  for (const [id, row] of [[BUILDING, 'IfcBuilding'], [SITE, 'IfcSite'], [ROOM, 'IfcSpace'], [CONTAINED_ROOM, 'IfcSpace']] as const) {
    const before = eye(treeRows().find(({ expressIds }) => expressIds[0] === id)!);
    retype(id, 'IfcBuildingStorey');
    assert.deepEqual(panel(), PARSED, `#${id}`);
    const after = treeRows().find(({ expressIds }) => expressIds[0] === id)!;
    assert.equal(after.type, row, `#${id}`);
    assert.deepEqual(eye(after), before, `eye of #${id}`);
    assert.ok(before.length, `#${id} has an eye`);
    assert.deepEqual(federated(), { storeys: [STOREY_1, STOREY_2], levels: [SITE, BUILDING, ANNEX] }, `#${id} with two models`);
    view.removeTypeMutation(id);
    store.entities.setTypeOverride(id, null);
  }
});

it('a Building retyped to IfcBuildingStorey is not in the storey list as well once a storey is added (#14441)', () => {
  retype(BUILDING, 'IfcBuildingStorey');
  const { expressId } = view.createEntity('IfcBuildingStorey', [guid(nextGuid++), null, 'New', null, null, null, null, null, '.ELEMENT.', 6]);
  assert.deepEqual(federated().storeys, [STOREY_1, STOREY_2, expressId], 'not in the tree');
  aggregate(BUILDING, expressId);
  assert.deepEqual(federated(), { storeys: [STOREY_1, STOREY_2, expressId], levels: [SITE, BUILDING, ANNEX] });
});

it('every storey eye and the basket of a solo storey cover its rooms and assembly parts (#14441)', () => {
  const PART = view.createEntity('IfcWall', [guid(nextGuid++), null, 'Part', null, null, null, null, null]).expressId;
  aggregate(7, PART);
  const contents = sorted([...LEVEL_2, PART]);
  const models = new Map([...useViewerStore.getState().models, ['empty', fixtureModel('empty')]]);
  const overlay = (modelId: string) => modelId === 'm' ? view : null;
  const unified = buildUnifiedStoreys(models, undefined, undefined, undefined, undefined, overlay);
  const rows = buildTreeData(models, null, { has: () => true }, true, unified, undefined, undefined, undefined, undefined, overlay);
  const eyeOf = createNodeElementsResolver(models, null, unified, level => getUnifiedStoreyElements(level, models), (_modelId, ids) => ids, new Map([['m', view]]));
  const storeyRows = rows.filter(row => row.expressIds[0] === STOREY_2);
  assert.deepEqual(storeyRows.map(row => row.type), ['unified-storey', 'model-header']);
  for (const row of storeyRows) assert.deepEqual(sorted(eyeOf(row)), contents, row.type);
  assert.deepEqual(eye(treeRows().find(row => row.expressIds[0] === STOREY_2)!), contents);
  assert.deepEqual(isolate(STOREY_2), contents);
  useViewerStore.setState({ selectedStoreys: new Set([STOREY_2]) });
  assert.deepEqual(sorted(getSelectedStoreyElementRefs(useViewerStore.getState()).map(ref => ref.expressId)), contents);
});

it('a spatial zone counts with its own geometry, as a room does (#14441)', async () => {
  const ZONE = 105;
  await load(SOURCE.replace('ENDSEC;\nEND-ISO', `#${ZONE}=IFCSPATIALZONE('${guid(ZONE)}',$,'Z',$,$,$,$,$,$);\n${aggregates(106, STOREY_1, ZONE)}\nENDSEC;\nEND-ISO`));
  const all = sorted([...ALL, ZONE]);
  const parsed = { ...PARSED, [SITE]: all, [BUILDING]: all, [STOREY_1]: [...LEVEL_1, ZONE] };
  assert.deepEqual(panel(), parsed);
  view.setAttribute(WALL, 'Name', 'Renamed');
  assert.deepEqual(panel(), parsed, 'after an edit');
  retype(WALL, 'IfcSpatialZone');
  assert.deepEqual(panel(), parsed, 'a wall retyped to a zone');
});

it('an empty Building retyped to IfcBuildingStorey stays a storey row when a room is drawn in it (#14441)', () => {
  retype(ANNEX, 'IfcBuildingStorey');
  const { expressId } = view.createEntity('IfcSpace', [guid(nextGuid++), null, 'New', null, null, null, null, null, '.ELEMENT.', null, null]);
  aggregate(ANNEX, expressId);
  const all = sorted([...ALL, expressId]);
  assert.deepEqual(panel(), { ...PARSED, [SITE]: all, [ANNEX]: [expressId] });
  assert.equal(treeRows().find(row => row.expressIds[0] === ANNEX)?.type, 'IfcBuildingStorey');
  assert.deepEqual(federated(), { storeys: [STOREY_1, STOREY_2, ANNEX], levels: [SITE, BUILDING] });
});

it('a wall retyped to IfcBuildingStorey hides and shows with its own row (#14441)', () => {
  retype(WALL, 'IfcBuildingStorey');
  aggregate(BUILDING, WALL);
  const row = treeRows().find(({ expressIds }) => expressIds[0] === WALL)!;
  assert.equal(row.type, 'IfcBuildingStorey');
  assert.deepEqual(eye(row), [WALL]);
});

it('with several models open, a retyped storey is in the storey list or the tree, not both (#14441)', () => {
  assert.deepEqual(federated(), { storeys: [STOREY_1, STOREY_2], levels: [SITE, BUILDING, ANNEX] });
  retype(STOREY_1, 'IfcBuilding');
  assert.deepEqual(federated(), { storeys: [STOREY_2], levels: [SITE, BUILDING, STOREY_1, ANNEX] });
  retype(STOREY_1, 'IfcWall');
  assert.deepEqual(federated(), { storeys: [STOREY_1, STOREY_2], levels: [SITE, BUILDING, ANNEX] });
});

it('with several models open, a contained room retyped to a wall has one row in the storey list (#14441)', () => {
  const contributed = () => {
    const models = new Map([...useViewerStore.getState().models, ['empty', fixtureModel('empty')]]);
    const overlay = (modelId: string) => modelId === 'm' ? view : null;
    const unified = buildUnifiedStoreys(models, undefined, undefined, undefined, undefined, overlay);
    const storey = unified.flatMap(level => level.storeys).find(({ storeyId }) => storeyId === STOREY_1)!;
    const rows = buildTreeData(models, null, { has: () => true }, true, unified, undefined, undefined, undefined, undefined, overlay);
    return {
      rows: sorted(rows.filter(row => LEVEL_1.includes(row.expressIds[0])).flatMap(row => row.expressIds)),
      counted: storey.objects.counted,
    };
  };
  assert.deepEqual(contributed(), { rows: [WALL], counted: 1 }, 'the storey list shows no rooms');
  retype(CONTAINED_ROOM, 'IfcWall');
  assert.deepEqual(contributed(), { rows: LEVEL_1, counted: 2 });
});

it('a wall retyped to IfcSpace counts as a room of its storey (#14441)', () => {
  retype(WALL, 'IfcSpace');
  assert.deepEqual(panel(), PARSED);
});

it('undo and redo of a retype give the answers from before and after it (#14441)', () => {
  const state = useViewerStore.getState;
  for (const [id, type] of [[STOREY_1, 'IfcBuilding'], [BUILDING, 'IfcWall'], [CONTAINED_ROOM, 'IfcWall'], [WALL, 'IfcSpace']] as const) {
    assert.ok(state().setEntityType('m', id, type));
    assert.deepEqual(panel(), PARSED, `#${id} as ${type}`);
    state().undo('m');
    assert.deepEqual(panel(), PARSED, `#${id} undone`);
    assert.notEqual(treeRows().find(row => row.expressIds[0] === id)?.type, type);
  }
  assert.ok(state().setEntityType('m', OUTSIDE, 'IfcSite'));
  assert.deepEqual(isolate(OUTSIDE), [OUTSIDE_WALL]);
  state().undo('m');
  assert.deepEqual(isolate(OUTSIDE), [OUTSIDE], 'a retype that was undone does not count');
  state().redo('m');
  assert.deepEqual(isolate(OUTSIDE), [OUTSIDE_WALL]);
});

it('a storey retyped to IfcBuilding lists the same contents after export and reload (#14441)', async () => {
  retype(STOREY_1, 'IfcBuilding');
  const { content } = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  store = await new IfcParser().parseColumnar(new Uint8Array(bytes).buffer);
  view = new MutablePropertyView(null, 'm');
  const { models } = fixtureModels({ ...fixtureModel('m'), ifcDataStore: store, maxExpressId: MAX_ID });
  useViewerStore.setState({ models, mutationViews: new Map([['m', view]]) });
  assert.deepEqual(panel(), PARSED);
  assert.equal(treeRows().find(row => row.expressIds[0] === STOREY_1)?.type, 'IfcBuilding');
});

it('a wall retyped to a container keeps its own geometry under its row and its storey (#14441)', () => {
  retype(WALL, 'IfcBuilding');
  aggregate(STOREY_1, WALL);
  const rows = treeRows().filter(row => row.expressIds[0] === WALL);
  assert.deepEqual(rows.map(row => row.type), ['IfcBuilding'], 'one row');
  assert.deepEqual(eye(rows[0]), [WALL]);
  assert.deepEqual(isolate(STOREY_1), sorted(LEVEL_1));
  assert.deepEqual(isolate(BUILDING), ALL);
});

it('a room retyped to a wall hides and shows with its own row (#14441)', () => {
  retype(CONTAINED_ROOM, 'IfcWall');
  assert.deepEqual(eye(treeRows().find(row => row.expressIds[0] === CONTAINED_ROOM)!), [CONTAINED_ROOM]);
});

it('a room drawn and undone in the app is listed once, then not at all (#14441)', () => {
  view.setAttribute(WALL, 'Name', 'Renamed');
  assert.deepEqual(panel(), PARSED);
  const { expressId } = view.createEntity('IfcSpace', [guid(nextGuid++), null, 'New', null, null, null, null, null, '.ELEMENT.', null, null]);
  aggregate(STOREY_1, expressId);
  registerAuthoredElement(store.spatialHierarchy!, STOREY_1, expressId, 'IFCSPACE', 'New'); // edits the parsed tree in place
  assert.deepEqual(panel()[STOREY_1], sorted([...LEVEL_1, expressId]));
  retype(expressId, 'IfcWall');
  assert.deepEqual(panel()[STOREY_1], sorted([...LEVEL_1, expressId]));
  view.deleteEntity(expressId);
  unregisterAuthoredElement(store.spatialHierarchy!, expressId);
  assert.deepEqual(panel(), PARSED);
});

it('two models with the same local ids do not mix (#14441)', async () => {
  const OFFSET = 1000;
  const other = await new IfcParser().parseColumnar(new TextEncoder().encode(SOURCE).buffer);
  const otherView = new MutablePropertyView(null, 'n');
  otherView.setExpressIdWatermark(MAX_ID);
  const { models } = fixtureModels(
    { ...fixtureModel('m'), ifcDataStore: store, maxExpressId: MAX_ID },
    { ...fixtureModel('n', { idOffset: OFFSET }), ifcDataStore: other, maxExpressId: MAX_ID });
  useViewerStore.setState({ models, mutationViews: new Map([['m', view], ['n', otherView]]) });
  otherView.setEntityType(BUILDING, 'IfcWall');
  otherView.setEntityType(STOREY_1, 'IfcBuilding');
  view.setEntityType(CONTAINED_ROOM, 'IfcWall');
  const global = (ids: number[]) => ids.map(id => id + OFFSET);
  assert.deepEqual(isolate(SITE), ALL);
  assert.deepEqual(isolate(SITE, 'n'), global(ALL));
  assert.deepEqual(isolate(STOREY_1), sorted(LEVEL_1));
  assert.deepEqual(isolate(STOREY_1, 'n'), global(sorted(LEVEL_1)));
  const overlay = (modelId: string) => modelId === 'm' ? view : otherView;
  const unified = buildUnifiedStoreys(models, undefined, undefined, undefined, undefined, overlay)
    .flatMap(level => level.storeys.map(({ modelId, storeyId }) => `${modelId}:${storeyId}`)).sort();
  assert.deepEqual(unified, [`m:${STOREY_1}`, `m:${STOREY_2}`, `n:${STOREY_2}`]);
});

it('a storey that also aggregates itself follows its other parent (#14441)', () => {
  view.setPositionalAttribute(REL_STOREYS, 5, [`#${STOREY_1}`]);
  aggregate(STOREY_2, STOREY_2);
  aggregate(ANNEX, STOREY_2);
  assert.deepEqual(panel(), { ...PARSED, [BUILDING]: LEVEL_1, [ANNEX]: LEVEL_2 });
});

it('a Building outside the project tree isolates as itself until the session attaches it (#14441)', () => {
  assert.deepEqual(isolate(OUTSIDE), [OUTSIDE]);
  view.setAttribute(WALL, 'Name', 'Renamed');
  assert.deepEqual(isolate(OUTSIDE), [OUTSIDE], 'an unrelated edit changes nothing');
  aggregate(SITE, OUTSIDE);
  assert.deepEqual(panel(), {
    ...PARSED, [SITE]: sorted([...ALL, OUTSIDE_WALL]), [OUTSIDE]: [OUTSIDE_WALL], [OUTSIDE_STOREY]: [OUTSIDE_WALL],
  });
});

it('an assembly retyped to a container or room keeps its parts, also after undo and redo (#14577)', () => {
  const state = useViewerStore.getState;
  const part = view.createEntity('IfcWall', [guid(nextGuid++), null, 'Part', null, null, null, null, null]).expressId;
  const nested = view.createEntity('IfcWall', [guid(nextGuid++), null, 'Nested', null, null, null, null, null]).expressId;
  aggregate(7, part);
  aggregate(part, nested);
  const assembly = [7, part, nested];
  const check = (label: string, isContainer: boolean) => {
    const rows = treeRows();
    const at = rows.findIndex(row => row.expressIds[0] === 7);
    const below = rows.slice(at + 1).findIndex(row => row.depth <= rows[at].depth);
    assert.deepEqual(sorted(rows.slice(at, at + 1 + below).flatMap(row => row.expressIds)), assembly, `rows, ${label}`);
    assert.equal(rows.filter(row => assembly.includes(row.expressIds[0])).length, 3, `each once, ${label}`);
    assert.deepEqual(eye(rows[at]), assembly, `eye, ${label}`);
    for (const [id, own] of [[SITE, LEVEL_1], [STOREY_2, []]] as const) {
      const contents = sorted([...LEVEL_2, ...own, part, nested]);
      assert.deepEqual(eye(rows.find(row => row.expressIds[0] === id)!), contents, `eye of #${id}, ${label}`);
      assert.deepEqual(isolate(id), contents, `isolate #${id}, ${label}`);
    }
    if (!isContainer) return;
    assert.deepEqual(isolate(7), assembly, `isolate, ${label}`);
    assert.deepEqual(sorted(expandRefToElements(state(), { modelId: 'm', expressId: 7 }).map(ref => ref.expressId)), assembly, `basket, ${label}`);
  };
  check('before', false);
  for (const type of ['IfcSpace', 'IfcBuilding', 'IfcBuildingStorey']) {
    const isContainer = type !== 'IfcSpace'; // isolation and the basket take a room as itself
    assert.ok(state().setEntityType('m', 7, type));
    check(type, isContainer);
    state().undo('m');
    check(`${type} undone`, false);
    state().redo('m');
    check(`${type} redone`, isContainer);
    state().undo('m');
  }
});

it("a room's eye covers the parts of an assembly in it, without edits too (#14577)", async () => {
  await load(SOURCE.replace('ENDSEC;\nEND-ISO', `${wall(105)}\n${aggregates(106, ROOM_WALL, 105)}\nENDSEC;\nEND-ISO`));
  const roomEye = () => eye(treeRows().find(row => row.expressIds[0] === ROOM)!);
  assert.deepEqual(roomEye(), [ROOM, ROOM_WALL, 105]);
  view.setAttribute(WALL, 'Name', 'Renamed');
  assert.deepEqual(roomEye(), [ROOM, ROOM_WALL, 105], 'after an edit');
});

it('with several models open, an assembly retyped to a storey lists its parts in the storey list (#14577)', () => {
  const part = view.createEntity('IfcWall', [guid(nextGuid++), null, 'Part', null, null, null, null, null]).expressId;
  aggregate(7, part);
  retype(7, 'IfcBuildingStorey');
  const models = new Map([...useViewerStore.getState().models, ['empty', fixtureModel('empty')]]);
  const unified = buildUnifiedStoreys(models, undefined, undefined, undefined, undefined, modelId => modelId === 'm' ? view : null);
  const storey = unified.flatMap(level => level.storeys).find(({ storeyId }) => storeyId === 7);
  assert.deepEqual(storey?.elements, [part]);
});

it('a storey moved under a wall leaves the tree as it does after export and reload (#14577)', async () => {
  view.setPositionalAttribute(REL_STOREYS, 5, [`#${STOREY_2}`]);
  aggregate(OUTSIDE_WALL, STOREY_1);
  const moved = { [SITE]: LEVEL_2, [BUILDING]: LEVEL_2, [STOREY_2]: LEVEL_2, [ANNEX]: [] };
  assert.deepEqual(panel(), moved);
  assert.deepEqual(isolate(STOREY_1), sorted(LEVEL_1), 'its contents can still be isolated');
  const { content } = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
  await load(typeof content === 'string' ? content : new TextDecoder().decode(content));
  assert.deepEqual(panel(), moved, 'reloaded');
});
