/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import { IfcTypeEnum, RelationshipType, type SpatialNode } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { FederatedModel } from '@/store';
import { createNodeElementsResolver } from './nodeElements.js';
import { hierarchyNodeVisibility } from './nodeVisibility.js';
import type { TreeNode } from './types.js';

const node = (expressId: number, type: IfcTypeEnum, children: SpatialNode[], elements: number[]): SpatialNode =>
  ({ expressId, type, name: `#${expressId}`, children, elements });

// IFC4.3 bridge (#14231): deck #10 sits in the bridge itself, pier #11 in a
// bridge part, and bearing #12 is aggregated under the pier. The part's
// containment also names #999, which the file does not define.
const roadPart = node(5, IfcTypeEnum.IfcRoadPart, [], [13]);
const road = node(4, IfcTypeEnum.IfcRoad, [roadPart], []);
const bridgePart = node(3, IfcTypeEnum.IfcBridgePart, [], [11, 999]);
const bridge = node(2, IfcTypeEnum.IfcBridge, [bridgePart], [10]);
const project = node(1, IfcTypeEnum.IfcProject, [bridge, road], []);
const store = {
  spatialHierarchy: { project },
  entityIndex: { byId: new Map([1, 2, 3, 4, 5, 10, 11, 12, 13].map((id) => [id, {}])) },
  relationships: {
    getRelated: (id: number, type: RelationshipType, direction: string) =>
      type === RelationshipType.Aggregates && direction === 'forward' && id === 11 ? [12] : [],
  },
} as unknown as IfcDataStore;

const OFFSET = 1000;
const row = (type: TreeNode['type'], expressId: number, modelId = 'm1'): TreeNode =>
  ({ id: `${modelId}-${expressId}`, type, expressIds: [expressId], modelIds: [modelId], globalIds: [] } as unknown as TreeNode);
const resolverFor = (models: Map<string, FederatedModel>, legacy: IfcDataStore | null = null) => createNodeElementsResolver(
  models, legacy, [], () => [],
  (modelId, ids) => modelId === 'legacy' ? ids : ids.map((id) => id + OFFSET),
  new Map(),
);

it('a facility row stands for its whole spatial subtree, so its eye hides the contained elements (#14231)', () => {
  const elementsOf = resolverFor(new Map([['m1', { ifcDataStore: store } as unknown as FederatedModel]]));

  assert.deepEqual([...elementsOf(row('IfcBridge', 2))].sort(), [1010, 1011, 1012],
    'the bridge brings its own deck, its part\'s pier and the pier\'s aggregated bearing, not the dangling #999');
  assert.deepEqual([...elementsOf(row('IfcBridgePart', 3))].sort(), [1011, 1012]);
  assert.deepEqual([...elementsOf(row('IfcRoad', 4))], [1013]);
  assert.deepEqual([...elementsOf(row('IfcRoadPart', 5))], [1013]);

  const visible = hierarchyNodeVisibility(row('IfcBridge', 2), elementsOf(row('IfcBridge', 2)), new Set());
  assert.equal(visible.visibilityAction, 'hide', 'a drawn bridge offers Hide');
  const hidden = hierarchyNodeVisibility(row('IfcBridge', 2), elementsOf(row('IfcBridge', 2)), new Set([1010, 1011, 1012]));
  assert.deepEqual(hidden, { nodeHidden: true, visibilityAction: 'show' }, 'a hidden bridge reads as hidden and offers Show');
});

it('a single-file (legacy) facility row resolves from the loose data store (#14231)', () => {
  const elementsOf = resolverFor(new Map(), store);
  assert.deepEqual([...elementsOf(row('IfcBridge', 2, 'legacy'))].sort(), [10, 11, 12]);
});

it('the Project row still stands for nothing (#14231 changes only facility rows)', () => {
  const elementsOf = resolverFor(new Map([['m1', { ifcDataStore: store } as unknown as FederatedModel]]));
  assert.deepEqual(elementsOf(row('IfcProject', 1)), []);
});
