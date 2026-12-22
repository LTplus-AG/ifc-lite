/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14428: the hierarchy panel lists each storey under the container that holds
 * it this session, and lists Buildings created this session. Every case also
 * checks the panel against the collector behind the eye, isolation and basket.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { beforeEach, it } from 'node:test';
import { IfcTypeEnum, type SpatialNode } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { createVisibilityAdapter } from '@/sdk/adapters/visibility-adapter';
import { useViewerStore } from '@/store';
import { expandRefToElements } from '@/store/basketVisibleSet.refs';
import { commitStoreyOp } from '@/store/slices/mutation-storey';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { FIXTURE_MODEL, guid } from '../anonymized-export/anonymized-export-fixture.test-support';
import { effectiveSpatialProject, liveStoreyRows } from './effectiveStoreyNodes';
import { indexSpatialNodes } from './spatialElements';
import { buildTreeData } from './treeDataBuilder';
import { buildUnifiedStoreys } from './unifiedStoreys';

// Fixture: Project 1 > Site 2 > Building 3 > Storeys 4 (wall 6) and 5 (walls 7, 17); #87 aggregates the storeys.
const SITE = 2, BUILDING = 3, STOREY_1 = 4, STOREY_2 = 5, REL_BUILDING = 86, REL_STOREYS = 87, ANNEX = 89, MAX_ID = 90;
const SOURCE = FIXTURE_MODEL.replace('ENDSEC;\nEND-ISO', `#${ANNEX}=IFCBUILDING('${guid(ANNEX)}',$,'Annex',$,$,$,$,$,.ELEMENT.,$,$,$);
#90=IFCRELAGGREGATES('${guid(90)}',$,$,$,#${SITE},(#${ANNEX}));
ENDSEC;\nEND-ISO`);

let store: IfcDataStore;
let view: MutablePropertyView;
let nextGuid = 300;

beforeEach(async () => {
  store = await new IfcParser().parseColumnar(new TextEncoder().encode(SOURCE).buffer);
  view = new MutablePropertyView(null, 'm');
  view.setExpressIdWatermark(MAX_ID);
  const { models } = fixtureModels({ ...fixtureModel('m'), ifcDataStore: store, maxExpressId: MAX_ID });
  useViewerStore.setState({ models, mutationViews: new Map([['m', view]]), editEnabled: true, storeEditors: new Map(), undoStacks: new Map(), redoStacks: new Map() });
});

const aggregate = (parent: number, children: number[]) => view.createEntity('IfcRelAggregates',
  [guid(nextGuid++), null, null, null, `#${parent}`, children.map(child => `#${child}`)]).expressId;
const newBuilding = (Name = 'New building') => view.createEntity('IfcBuilding',
  [guid(nextGuid++), null, Name, null, null, null, null, null, '.ELEMENT.', null, null, null]).expressId;
const setStoreys = (storeys: number[]) => view.setPositionalAttribute(REL_STOREYS, 5, storeys.map(id => `#${id}`));

const project = () => effectiveSpatialProject(store, view)!;
const storeyRows = () => liveStoreyRows(store, view, store.spatialHierarchy!, project(), indexSpatialNodes(project()))
  .map(row => row.storeyId).sort((a, b) => a - b);
function nodesOf(root: SpatialNode): SpatialNode[] {
  const nodes: SpatialNode[] = [];
  const stack = [root];
  for (let node = stack.pop(); node; node = stack.pop()) {
    nodes.push(node);
    assert.ok(nodes.length < 50, 'the tree is finite');
    stack.push(...node.children);
  }
  return nodes;
}

/** Child ids per container that has any, as the panel lists them. Asserts the invariants of every case. */
function panel(): Record<number, number[]> {
  const nodes = nodesOf(project());
  assert.equal(new Set(nodes.map(node => node.expressId)).size, nodes.length, 'no container is listed twice');
  const state = useViewerStore.getState();
  for (const building of nodes.filter(node => node.type === IfcTypeEnum.IfcBuilding || node.type === IfcTypeEnum.IfcSite)) {
    const listed = new Set(nodesOf(building).flatMap(node => node.elements));
    const collected = expandRefToElements(state, { modelId: 'm', expressId: building.expressId })
      .map(ref => ref.expressId).filter(id => id !== building.expressId);
    assert.deepEqual([...listed].sort((a, b) => a - b), collected.sort((a, b) => a - b), `panel and collector agree on #${building.expressId}`);
    useViewerStore.setState({ isolatedEntities: null }); // isolating the same set twice clears it
    createVisibilityAdapter({ getState: useViewerStore.getState, subscribe: useViewerStore.subscribe }).isolate([{ modelId: 'm', expressId: building.expressId }]);
    assert.deepEqual([...useViewerStore.getState().isolatedEntities ?? []].sort((a, b) => a - b),
      collected.length ? collected : [building.expressId], `isolation agrees on #${building.expressId}`);
  }
  return Object.fromEntries(nodes.filter(node => node.children.length)
    .map(node => [node.expressId, node.children.map(child => child.expressId).sort((a, b) => a - b)]));
}

const PARSED = { 1: [SITE], [SITE]: [BUILDING, ANNEX], [BUILDING]: [STOREY_1, STOREY_2] };

it('no pending edits keep the parsed project object (#14428)', () => {
  assert.strictEqual(project(), store.spatialHierarchy!.project);
  assert.deepEqual(panel(), PARSED);
  view.setAttribute(6, 'Name', 'Renamed wall');
  assert.strictEqual(project(), store.spatialHierarchy!.project, 'an unrelated edit changes no node');
});

it('a storey moved to another Building is listed there (#14428)', () => {
  setStoreys([STOREY_1]);
  aggregate(ANNEX, [STOREY_2]);
  const moved = { 1: [SITE], [SITE]: [BUILDING, ANNEX], [BUILDING]: [STOREY_1], [ANNEX]: [STOREY_2] };
  assert.deepEqual(panel(), moved);
  const edited = project();
  view.setAttribute(6, 'Name', 'Renamed wall');
  assert.strictEqual(project(), edited, 'an unrelated edit reuses the derived tree');
});

it('moving a storey back restores the parsed structure (#14428)', () => {
  setStoreys([STOREY_1]);
  const rel = aggregate(ANNEX, [STOREY_2]);
  assert.deepEqual(panel()[ANNEX], [STOREY_2]);
  view.deleteEntity(rel);
  view.removePositionalMutation(REL_STOREYS, 5);
  assert.deepEqual(panel(), PARSED);
});

it('a Building created this session is listed, with the storeys under it (#14428)', () => {
  const created = newBuilding();
  aggregate(SITE, [created]);
  assert.deepEqual(panel(), { ...PARSED, [SITE]: [BUILDING, ANNEX, created] });
  const node = nodesOf(project()).find(candidate => candidate.expressId === created)!;
  assert.equal(node.name, 'New building');
  assert.equal(node.type, IfcTypeEnum.IfcBuilding);

  // A parsed storey moved under it, and one created under it.
  setStoreys([STOREY_1]);
  const level = view.createEntity('IfcBuildingStorey', [guid(nextGuid++), null, 'New level', null, null, null, null, null, '.ELEMENT.', 6]).expressId;
  const rel = aggregate(created, [STOREY_2, level]);
  assert.deepEqual(panel(), { 1: [SITE], [SITE]: [BUILDING, ANNEX, created], [BUILDING]: [STOREY_1], [created]: [STOREY_2, level] });

  // The rows the panel renders for a single model, all expanded.
  const { models, mutationViews } = useViewerStore.getState();
  const rows = buildTreeData(models, null, { has: () => true }, false, [], undefined, undefined, undefined, undefined, id => mutationViews.get(id));
  const depth = new Map(rows.filter(row => row.type !== 'element').map(row => [row.expressIds[0], row.depth]));
  assert.equal(depth.get(STOREY_2), depth.get(created)! + 1);
  assert.ok(rows.findIndex(row => row.expressIds[0] === STOREY_2) > rows.findIndex(row => row.expressIds[0] === created));

  view.deleteEntity(rel);
  view.deleteEntity(created);
  view.removePositionalMutation(REL_STOREYS, 5);
  assert.deepEqual(panel(), PARSED, 'deleted again');
});

it('undoing or deleting an added storey removes its row (#14428)', () => {
  const add = () => {
    const outcome = commitStoreyOp(useViewerStore, 'm', { kind: 'add', params: { Name: 'New level', Elevation: 6, referenceStoreyId: STOREY_2 } });
    assert.ok(outcome.ok && outcome.storeyId !== null, JSON.stringify(outcome));
    return outcome.storeyId;
  };
  assert.deepEqual(panel(), PARSED);
  const first = add();
  assert.deepEqual(panel()[BUILDING], [STOREY_1, STOREY_2, first]);
  useViewerStore.getState().undo('m');
  assert.deepEqual(panel(), PARSED);
  const second = add();
  assert.ok(commitStoreyOp(useViewerStore, 'm', { kind: 'delete', storeyId: second, mode: { kind: 'empty' } }).ok);
  assert.deepEqual(panel(), PARSED);
});

it('a deleted Building is not listed, and its storeys leave with it unless moved (#14428)', () => {
  view.deleteEntity(BUILDING);
  assert.deepEqual(panel(), { 1: [SITE], [SITE]: [ANNEX] });
  aggregate(ANNEX, [STOREY_1]);
  assert.deepEqual(panel(), { 1: [SITE], [SITE]: [ANNEX], [ANNEX]: [STOREY_1] });
});

it('an aggregation cycle neither hangs nor duplicates rows (#14428)', () => {
  aggregate(STOREY_1, [BUILDING]);
  assert.deepEqual(panel(), PARSED);
  // Two new Buildings holding each other are not reachable from the project.
  const [a, b] = [newBuilding('A'), newBuilding('B')];
  aggregate(a, [b]);
  aggregate(b, [a]);
  assert.deepEqual(panel(), PARSED);
});

/** A source whose tree nests containers with no relationship behind them. */
function usePartialSource(): void {
  const graph = store.relationships;
  const spatial = new Set([1, SITE, BUILDING, ANNEX, STOREY_1, STOREY_2]);
  const strip = (direction: typeof graph.forward) => Object.assign(Object.create(Object.getPrototypeOf(direction)), direction, {
    getEdges: (id: number, type?: never) => direction.getEdges(id, type).filter(edge => !(spatial.has(id) && spatial.has(edge.target))),
  }) as typeof graph.forward;
  store = { ...store, relationships: Object.assign(Object.create(Object.getPrototypeOf(graph)), graph, {
    forward: strip(graph.forward), inverse: strip(graph.inverse),
  }) };
  const { models } = fixtureModels({ ...fixtureModel('m'), ifcDataStore: store, maxExpressId: MAX_ID });
  useViewerStore.setState({ models });
}

it('containers a partial source nests without relationships stay put (#14428)', () => {
  usePartialSource();
  view.setAttribute(6, 'Name', 'Renamed wall');
  assert.deepEqual(panel(), PARSED);
  aggregate(ANNEX, [STOREY_2]);
  assert.deepEqual(panel(), { 1: [SITE], [SITE]: [BUILDING, ANNEX], [BUILDING]: [STOREY_1], [ANNEX]: [STOREY_2] });
});

it('a project root retyped to a container stays the root (#14428)', () => {
  // One storey in the annex, so a walk climbing through the root would leave the Building.
  setStoreys([STOREY_1]);
  const moved = aggregate(ANNEX, [STOREY_2]);
  const expected = { 1: [SITE], [SITE]: [BUILDING, ANNEX], [BUILDING]: [STOREY_1], [ANNEX]: [STOREY_2] };
  view.setEntityType(1, 'IfcBuilding');
  assert.deepEqual(panel(), expected);
  const held = aggregate(STOREY_1, [1]);
  assert.deepEqual(panel(), expected);
  assert.deepEqual(storeyRows(), [STOREY_1, STOREY_2]);

  for (const rel of [held, moved]) view.deleteEntity(rel);
  view.removeTypeMutation(1);
  view.removePositionalMutation(REL_STOREYS, 5);
  assert.strictEqual(project(), store.spatialHierarchy!.project, 'undone');
});

/** Children and elements per listed container, without comparing the collector. */
const tree = () => Object.fromEntries(nodesOf(project()).map(node =>
  [node.expressId, { children: node.children.map(child => child.expressId), elements: node.elements }]));

it('a parsed container retyped to a product keeps its place and contents in the tree (#14428)', () => {
  const parsed = tree();
  for (const id of [SITE, BUILDING, ANNEX]) {
    view.setEntityType(id, 'IfcWall');
    assert.deepEqual(tree(), parsed, `#${id} retyped`);
    assert.deepEqual(storeyRows(), [STOREY_1, STOREY_2]);
    view.removeTypeMutation(id);
    assert.strictEqual(project(), store.spatialHierarchy!.project, `#${id} undone`);
  }
});

it('a parsed container retyped to a product and moved takes its contents along (#14428)', () => {
  const parsed = tree();
  view.deleteEntity(REL_BUILDING);
  aggregate(ANNEX, [BUILDING]);
  view.setEntityType(BUILDING, 'IfcWall');
  assert.deepEqual(tree(), { ...parsed, [SITE]: { children: [ANNEX], elements: [] }, [ANNEX]: { children: [BUILDING], elements: [] } });
});

const sorted = (ids: Iterable<number>) => [...ids].sort((a, b) => a - b);
/** What isolate() through the SDK adapter and the basket make of one entity. */
function expansion(expressId: number): { isolated: number[]; basket: number[] } {
  useViewerStore.setState({ isolatedEntities: null }); // isolating the same set twice clears it
  createVisibilityAdapter({ getState: useViewerStore.getState, subscribe: useViewerStore.subscribe }).isolate([{ modelId: 'm', expressId }]);
  return {
    isolated: sorted(useViewerStore.getState().isolatedEntities ?? []),
    basket: sorted(expandRefToElements(useViewerStore.getState(), { modelId: 'm', expressId }).map(ref => ref.expressId)),
  };
}

for (const route of ['edit view', 'app action'] as const) {
  // The app's retype action also overrides the class the entity table reports.
  const retype = (id: number, type: string) => {
    view.setEntityType(id, type);
    if (route === 'app action') store.entities.setTypeOverride(id, type);
  };

  it(`isolate and the basket still expand a parsed container retyped to a product or room, ${route} (#14428)`, () => {
    for (const [id, contents] of [[SITE, [6, 7, 17]], [BUILDING, [6, 7, 17]], [STOREY_1, [6]], [STOREY_2, [7, 17]]] as const) {
      for (const type of ['IfcWall', 'IfcSpace']) {
        retype(id, type);
        assert.deepEqual(expansion(id), { isolated: [...contents], basket: sorted([id, ...contents]) }, `#${id} as ${type}`);
        view.removeTypeMutation(id);
        store.entities.setTypeOverride(id, null);
      }
    }
  });

  it(`isolate and the basket expand a product retyped to a Building as the panel lists it, ${route} (#14428)`, () => {
    retype(6, 'IfcBuilding');
    aggregate(SITE, [6]);
    setStoreys([STOREY_1]);
    aggregate(6, [STOREY_2]);
    const node = nodesOf(project()).find(({ expressId }) => expressId === 6)!;
    assert.deepEqual(sorted(nodesOf(node).flatMap(({ elements }) => elements)), [7, 17]);
    // The wall's own geometry stays with it (#14441).
    assert.deepEqual(expansion(6), { isolated: [6, 7, 17], basket: [6, 7, 17] });
    view.deleteEntity(6);
    assert.deepEqual(expansion(6), { isolated: [6], basket: [6] }, 'deleted');
  });
}

it('isolate and the basket expand a created container until it is deleted, and nothing under a deleted one (#14428)', () => {
  const created = newBuilding();
  aggregate(SITE, [created]);
  setStoreys([STOREY_1]);
  aggregate(created, [STOREY_2]);
  assert.deepEqual(expansion(created), { isolated: [7, 17], basket: sorted([created, 7, 17]) });
  view.deleteEntity(created);
  assert.deepEqual(expansion(created), { isolated: [created], basket: [created] });
  view.deleteEntity(BUILDING);
  assert.deepEqual(expansion(BUILDING), { isolated: [BUILDING], basket: [BUILDING] });
});

it('containers that hold themselves or each other are listed at most once (#14428)', () => {
  aggregate(ANNEX, [ANNEX]);
  assert.deepEqual(panel(), PARSED, 'a parsed Building holding itself');
  const [a, b] = [newBuilding('A'), newBuilding('B')];
  aggregate(SITE, [a]);
  aggregate(a, [b]);
  aggregate(b, [a]);
  assert.deepEqual(panel(), { ...PARSED, [SITE]: [BUILDING, ANNEX, a], [a]: [b] }, 'two new Buildings holding each other');
});

it('a container two parents claim is listed once (#14428)', () => {
  aggregate(ANNEX, [STOREY_2]);
  assert.deepEqual(panel(), PARSED, 'the parsed parent keeps it');
  const created = newBuilding();
  aggregate(ANNEX, [created]);
  aggregate(SITE, [created]);
  assert.deepEqual(panel(), { ...PARSED, [ANNEX]: [created] }, 'the first declared parent wins otherwise');
});

it('storeys in a loop cut off from the project keep their rows (#14428)', () => {
  view.deleteEntity(REL_BUILDING);
  aggregate(STOREY_1, [BUILDING]);
  assert.deepEqual(panel(), { 1: [SITE], [SITE]: [ANNEX] });
  assert.deepEqual(storeyRows(), [STOREY_1, STOREY_2]);
});

it('a loop closed through nesting a partial source gives no relationship for ends (#14428)', () => {
  usePartialSource();
  view.setEntityType(1, 'IfcBuilding');
  aggregate(STOREY_1, [1]);
  assert.deepEqual(panel(), PARSED);
  aggregate(STOREY_1, [BUILDING]);
  assert.deepEqual(panel(), { 1: [SITE], [SITE]: [ANNEX] });
  assert.deepEqual(storeyRows(), [STOREY_1, STOREY_2]);
});

it('a storey no container holds any more keeps its row among the unified storeys (#14428)', () => {
  const other = { ...fixtureModel('other', { idOffset: 1000 }), ifcDataStore: store, maxExpressId: MAX_ID };
  const { models } = fixtureModels({ ...fixtureModel('m'), ifcDataStore: store, maxExpressId: MAX_ID }, other);
  const listed = () => buildUnifiedStoreys(models, undefined, undefined, undefined, undefined, id => id === 'm' ? view : null)
    .flatMap(unified => unified.storeys).filter(row => row.modelId === 'm').map(row => row.storeyId).sort();
  assert.deepEqual(listed(), [STOREY_1, STOREY_2]);
  setStoreys([STOREY_1]);
  assert.deepEqual(panel()[BUILDING], [STOREY_1]);
  assert.deepEqual(listed(), [STOREY_1, STOREY_2]);
  view.deleteEntity(STOREY_2);
  assert.deepEqual(listed(), [STOREY_1]);
});

it('every kind of structural edit refreshes a structure already worked out (#14428)', () => {
  view.setAttribute(6, 'Name', 'Renamed wall');
  assert.deepEqual(panel(), PARSED);
  const created = newBuilding();
  const rel = aggregate(SITE, [created]);
  assert.deepEqual(panel(), { ...PARSED, [SITE]: [BUILDING, ANNEX, created] }, 'created');
  view.setEntityType(created, 'IfcBuildingElementProxy');
  assert.deepEqual(panel(), PARSED, 'retyped to a product');
  for (const id of [rel, created]) view.deleteEntity(id);
  setStoreys([STOREY_2]);
  assert.deepEqual(panel(), { ...PARSED, [BUILDING]: [STOREY_2] }, 'edited relationship');
  setStoreys([STOREY_1, STOREY_2]);
  assert.deepEqual(panel(), PARSED, 'edited back');
  view.deleteEntity(REL_STOREYS);
  assert.deepEqual(panel(), { 1: [SITE], [SITE]: [BUILDING, ANNEX] }, 'deleted relationship');
});
