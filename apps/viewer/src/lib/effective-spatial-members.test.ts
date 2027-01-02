/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { EMPTY_SOURCE_BYTES, effectiveSpatialMemberIds, IfcParser } from '@ifc-lite/parser';
import {
  FIXTURE_MODEL,
  FIXTURE_REL_CONNECTS_B_C,
  FIXTURE_REL_CONTAINED_1,
  FIXTURE_REL_CONTAINED_2,
  FIXTURE_SITE,
  FIXTURE_STOREY_1,
  FIXTURE_STOREY_2,
  FIXTURE_WALL_A,
  FIXTURE_WALL_B,
  FIXTURE_WALL_C,
  guid,
  parseFixtureModel,
} from '@/components/viewer/anonymized-export/anonymized-export-fixture.test-support';
import { effectiveSpatialMembers } from './effective-spatial-members.js';
import { effectiveMutationRelationships, foldMutationRelated } from '@/sdk/adapters/query-overlay-relations';
import { buildTreeForGrouping } from '@/components/viewer/hierarchy/revealGlobalId';
import { configureMutationView } from '@/utils/configureMutationView';

describe('effective spatial members (#5249)', () => {
  it('builds the tree without reading the base properties of unrelated edits (#15259)', async (t) => {
    const wallIds = Array.from({ length: 40 }, (_, index) => 100 + index);
    const walls = wallIds.map(id => `#${id}=IFCWALL('${guid(id)}',$,'Wall ${id}',$,$,$,$,$,$);`);
    const step = FIXTURE_MODEL.replace(
      'ENDSEC;\nEND-ISO-10303-21;',
      `${walls.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`,
    );
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer, { disableWorkerScan: true });
    const view = new MutablePropertyView(store.properties, 'legacy');
    configureMutationView(view, store);
    for (const id of wallIds) view.setProperty(id, 'Pset_WallCommon', 'ReviewStatus', 'Pending');
    assert.equal(view.getEditedEntityIds().size, wallIds.length);
    const baseReads = t.mock.method(view, 'getBasePropertiesForEntity');
    const sourceReads = t.mock.method(store, 'getEntity');

    const nodes = buildTreeForGrouping('spatial', new Map(), store, { has: () => true }, false, [],
      'elevation-desc', new Set(), new Set(), [], 'all', new Set(), new Map(), new Map([['legacy', view]]));

    assert.equal(nodes.filter(node => node.type === 'IfcBuildingStorey').length, 2);
    assert.ok(nodes.some(node => node.expressIds.includes(FIXTURE_WALL_A)));
    assert.equal(baseReads.mock.callCount(), 0);
    const editedWalls = new Set(wallIds);
    assert.ok(sourceReads.mock.calls.every(({ arguments: [id] }) => !editedWalls.has(id)));
  });

  it('keeps relationship order and excludes undone, aliased, and forgotten edits (#15259)', async () => {
    const store = await parseFixtureModel();
    const view = new MutablePropertyView(null, 'edited');
    view.setExpressIdWatermark(100);
    view.setPositionalAttribute(FIXTURE_REL_CONTAINED_2, 5, `#${FIXTURE_STOREY_1}`);
    view.setPositionalAttribute(FIXTURE_REL_CONTAINED_1, 5, `#${FIXTURE_STOREY_1}`);
    view.setAttribute(FIXTURE_REL_CONNECTS_B_C, 'Name', 'Pending', '');
    view.setAttribute(FIXTURE_REL_CONNECTS_B_C, 'Name', '', '', true);
    view.setEntityAlias(100, FIXTURE_REL_CONNECTS_B_C);
    const forgotten = view.createEntity('IfcRelAggregates', [guid(101), null, null, null, FIXTURE_SITE, [FIXTURE_WALL_A]]);
    view.deleteEntity(forgotten.expressId);

    const orderedIds = [FIXTURE_REL_CONTAINED_1, FIXTURE_REL_CONTAINED_2];
    const readable = effectiveMutationRelationships(store, view);
    assert.deepEqual(readable.relationships.map(rel => rel.relationshipId), orderedIds);
    assert.deepEqual([...readable.supersededSourceIds], orderedIds);
    assert.deepEqual(effectiveSpatialMembers(store, view, FIXTURE_STOREY_1), [FIXTURE_WALL_A, FIXTURE_WALL_B, FIXTURE_WALL_C]);

    const opaque = effectiveMutationRelationships({ ...store, source: EMPTY_SOURCE_BYTES }, view);
    assert.deepEqual(opaque.relationships, []);
    assert.deepEqual([...opaque.supersededSourceIds], orderedIds);

    const relationRef = store.entityIndex.byId.get(FIXTURE_REL_CONTAINED_2);
    assert.ok(relationRef);
    const byId = new Map(store.entityIndex.byId);
    byId.delete(FIXTURE_REL_CONTAINED_2);
    const deferred = {
      ...store,
      entityIndex: { ...store.entityIndex, byId },
      deferredEntityIndex: new Map([[FIXTURE_REL_CONTAINED_2, relationRef]]),
    };
    assert.deepEqual(effectiveMutationRelationships(deferred, view), readable);

    const legacy = view.snapshotForInspection();
    Object.defineProperty(legacy, 'getEditedEntityIds', { value: undefined });
    assert.deepEqual(effectiveMutationRelationships(store, legacy), readable);
  });

  it('folds deleted, created, and retargeted containment for one model only', async () => {
    const store = await parseFixtureModel();
    const view = new MutablePropertyView(null, 'edited');
    view.setExpressIdWatermark(88);
    view.deleteEntity(FIXTURE_WALL_B);
    view.setAttribute(FIXTURE_REL_CONTAINED_2, 'RelatingStructure', `#${FIXTURE_STOREY_1}`);
    const created = view.createEntity('IfcWall', [guid(89), null, 'New Wall', null, null, null, null, null]);
    view.createEntity('IfcRelContainedInSpatialStructure', [
      guid(90), null, null, null, [`#${created.expressId}`], `#${FIXTURE_SITE}`,
    ]);

    assert.deepEqual(effectiveSpatialMembers(store, view, FIXTURE_STOREY_1), [FIXTURE_WALL_A, FIXTURE_WALL_C]);
    assert.deepEqual(effectiveSpatialMembers(store, view, FIXTURE_STOREY_2), []);
    assert.deepEqual(effectiveSpatialMembers(store, view, FIXTURE_SITE), [created.expressId]);
    assert.deepEqual(effectiveSpatialMembers(store, null, FIXTURE_STOREY_2), [FIXTURE_WALL_B, FIXTURE_WALL_C]);
  });

  it('drops deleted relationships and spatial children from direct members', async () => {
    const store = await parseFixtureModel();
    const view = new MutablePropertyView(null, 'edited');
    view.setExpressIdWatermark(88);
    view.deleteEntity(FIXTURE_REL_CONTAINED_2);
    const space = view.createEntity('IfcSpace', [guid(91), null, 'Space', null, null, null, null, null]);
    view.createEntity('IfcRelContainedInSpatialStructure', [
      guid(92), null, null, null, [`#${space.expressId}`, `#${FIXTURE_WALL_A}`], `#${FIXTURE_STOREY_2}`,
    ]);

    assert.deepEqual(effectiveSpatialMembers(store, view, FIXTURE_STOREY_2), [FIXTURE_WALL_A]);
    assert.deepEqual(effectiveSpatialMemberIds(store, FIXTURE_STOREY_2, {
      relationships: effectiveMutationRelationships(store, view),
      isDeleted: (id) => view.isDeleted(id),
      typeName: (id) => id === space.expressId ? 'IFCSPACE' : store.entities.getTypeName(id),
    }), [FIXTURE_WALL_A], 'an uppercase overlay type must still be treated as a spatial child');
  });

  it('caches effectiveMutationRelationships per store and view revision across repeated reads (#16138)', async (t) => {
    const store = await parseFixtureModel();
    const view = new MutablePropertyView(null, 'cached');
    view.setExpressIdWatermark(100);
    view.setAttribute(FIXTURE_REL_CONTAINED_2, 'RelatingStructure', `#${FIXTURE_STOREY_1}`);
    const editedIds = t.mock.method(view, 'getEditedEntityIds');

    for (let i = 0; i < 10; i++) {
      const overlay = effectiveMutationRelationships(store, view);
      assert.equal(overlay.supersededSourceIds.has(FIXTURE_REL_CONTAINED_2), true);
      assert.deepEqual(
        foldMutationRelated(store, view, 'IfcRelContainedInSpatialStructure', 'forward', FIXTURE_STOREY_1),
        [FIXTURE_WALL_B, FIXTURE_WALL_C],
      );
    }
    assert.equal(editedIds.mock.callCount(), 1);

    // An edit invalidates the cached overlay once.
    view.removeAttributeMutation(FIXTURE_REL_CONTAINED_2, 'RelatingStructure');
    for (let i = 0; i < 5; i++) {
      assert.deepEqual(
        foldMutationRelated(store, view, 'IfcRelContainedInSpatialStructure', 'forward', FIXTURE_STOREY_1),
        [],
      );
    }
    assert.equal(editedIds.mock.callCount(), 2);

    // Re-applying the edit advances the revision again and resolves once more.
    view.setAttribute(FIXTURE_REL_CONTAINED_2, 'RelatingStructure', `#${FIXTURE_STOREY_1}`);
    assert.deepEqual(
      foldMutationRelated(store, view, 'IfcRelContainedInSpatialStructure', 'forward', FIXTURE_STOREY_1),
      [FIXTURE_WALL_B, FIXTURE_WALL_C],
    );
    assert.equal(editedIds.mock.callCount(), 3);
  });
});
