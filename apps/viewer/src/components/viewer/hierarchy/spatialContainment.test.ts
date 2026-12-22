/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { computeVisibilityIsolation } from '@/lib/visibility/effective-empty';
import { useViewerStore } from '@/store';
import { computeIsolationFilterSet, getBasketSelectionRefsFromStore } from '@/store/basketVisibleSet';
import { expandRefToElements } from '@/store/basketVisibleSet.refs';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import {
  FIXTURE_MODEL, FIXTURE_REL_CONTAINED_2, FIXTURE_STOREY_1, FIXTURE_STOREY_2,
  FIXTURE_WALL_A, FIXTURE_WALL_B, FIXTURE_WALL_C, guid, parseFixtureModel,
} from '../anonymized-export/anonymized-export-fixture.test-support';
import { createNodeElementsResolver } from './nodeElements';
import { createSpatialSubtreeResolver } from './nodeVisibility';
import type { TreeNode } from './types';

const row = (type: TreeNode['type'], id: number): TreeNode => ({
  id: String(id), name: String(id), type, modelIds: ['m'], expressIds: [id], globalIds: [],
  depth: 1, isExpanded: false, isVisible: true, hasChildren: true,
});

it('a bridge part eye and basket follow a pending containment move (#14246)', async () => {
  const bridge = FIXTURE_MODEL.replace('IFC4', 'IFC4X3').replace('IFCBUILDING(', 'IFCBRIDGE(')
    .replaceAll('IFCBUILDINGSTOREY(', 'IFCBRIDGEPART(');
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(bridge).buffer);
  const { models } = fixtureModels({ ...fixtureModel('m'), ifcDataStore: store });
  const view = new MutablePropertyView(null, 'm');
  const mutationViews = new Map([['m', view]]);
  const elements = createNodeElementsResolver(models, null, [], () => [], (_, ids) => ids, mutationViews);
  const from = row('IfcBridgePart', FIXTURE_STOREY_2);
  const to = row('IfcBridgePart', FIXTURE_STOREY_1);
  assert.deepEqual(elements(from), [FIXTURE_WALL_B, FIXTURE_WALL_C]);
  view.setAttribute(FIXTURE_REL_CONTAINED_2, 'RelatingStructure', '#' + FIXTURE_STOREY_1);
  assert.deepEqual(elements(from), []);
  assert.deepEqual(elements(to), [FIXTURE_WALL_A, FIXTURE_WALL_B, FIXTURE_WALL_C]);
  const state = { ...useViewerStore.getState(), models, mutationViews };
  const basket = (expressId: number) =>
    expandRefToElements(state, { modelId: 'm', expressId }).map(ref => ref.expressId);
  assert.deepEqual(basket(FIXTURE_STOREY_2), [FIXTURE_STOREY_2]);
  assert.deepEqual(basket(FIXTURE_STOREY_1), [FIXTURE_STOREY_1, FIXTURE_WALL_A, FIXTURE_WALL_B, FIXTURE_WALL_C]);
});

it('storey dimming, viewport and basket isolate edited membership only in its model (#14246)', async (t) => {
  const store = await parseFixtureModel();
  const { models } = fixtureModels(
    { ...fixtureModel('m', { idOffset: 1000 }), ifcDataStore: store },
    { ...fixtureModel('other', { idOffset: 2000 }), ifcDataStore: store },
  );
  const view = new MutablePropertyView(null, 'm');
  view.setAttribute(FIXTURE_REL_CONTAINED_2, 'RelatingStructure', '#' + FIXTURE_STOREY_1);
  const mutationViews = new Map([['m', view]]);
  const original = useViewerStore.getState();
  t.after(() => useViewerStore.setState(original, true));
  useViewerStore.setState({ models, mutationViews, selectedStoreys: new Set([FIXTURE_STOREY_1]) });
  const subtree = createSpatialSubtreeResolver(models, null, id => mutationViews.get(id));
  assert.deepEqual(subtree(row('IfcBuildingStorey', FIXTURE_STOREY_2)), []);
  const moved = [1000 + FIXTURE_WALL_A, 1000 + FIXTURE_WALL_B, 1000 + FIXTURE_WALL_C];
  assert.deepEqual(subtree(row('IfcBuildingStorey', FIXTURE_STOREY_1)), moved);
  const state = useViewerStore.getState();
  const expected = new Set([...moved, 2000 + FIXTURE_WALL_A]);
  assert.deepEqual(computeVisibilityIsolation(state), expected);
  assert.deepEqual(computeIsolationFilterSet(state), expected);
});

it('moving the last members out of an isolated legacy storey keeps the selection empty (#14246)', async () => {
  const ifcDataStore = await parseFixtureModel();
  const view = new MutablePropertyView(null, '__legacy__');
  view.setAttribute(FIXTURE_REL_CONTAINED_2, 'RelatingStructure', '#' + FIXTURE_STOREY_1);
  const state = {
    ...useViewerStore.getState(), ifcDataStore, mutationViews: new Map([['__legacy__', view]]),
    selectedStoreys: new Set([FIXTURE_STOREY_2]),
  };
  assert.deepEqual(computeVisibilityIsolation(state), new Set());
  assert.deepEqual(computeIsolationFilterSet(state), new Set());
});

it('Solo keeps an offset-zero storey distinct and follows a move to a new level (#14246)', async (t) => {
  const store = await parseFixtureModel();
  const { models } = fixtureModels(
    { ...fixtureModel('m'), ifcDataStore: store, maxExpressId: 88 },
    { ...fixtureModel('other', { idOffset: 1000 }), ifcDataStore: store, maxExpressId: 88 },
  );
  const view = new MutablePropertyView(null, 'm');
  view.setExpressIdWatermark(88);
  const level = view.createEntity('IfcBuildingStorey', [guid(89), null, 'New level', null, null, null, null, null, '.ELEMENT.', 6]);
  view.setAttribute(FIXTURE_REL_CONTAINED_2, 'RelatingStructure', '#' + level.expressId);
  const original = useViewerStore.getState();
  t.after(() => useViewerStore.setState(original, true));
  useViewerStore.setState({ models, mutationViews: new Map([['m', view]]), selectedStoreys: new Set([FIXTURE_STOREY_2]) });
  assert.deepEqual(computeVisibilityIsolation(useViewerStore.getState()), new Set());
  assert.deepEqual(getBasketSelectionRefsFromStore(), []);

  useViewerStore.setState({ selectedStoreys: new Set([level.expressId]) });
  const moved = [FIXTURE_WALL_B, FIXTURE_WALL_C];
  assert.deepEqual(computeIsolationFilterSet(useViewerStore.getState()), new Set(moved));
  assert.deepEqual(getBasketSelectionRefsFromStore(), moved.map(expressId => ({ modelId: 'm', expressId })));
});
