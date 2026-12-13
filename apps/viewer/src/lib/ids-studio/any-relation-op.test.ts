/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { commit, createStudioDocument, createStudioState } from '@ifc-lite/ids-authoring';
import { addFacetOps, addSpecOps, anyRelationOp, setRelationOp } from './ops';
import { studioXml } from './xml';

const xmlOf = (doc: Parameters<typeof studioXml>[0]): string => {
  const out = studioXml(doc);
  assert.ok(out.ok);
  return out.xml;
};

describe('the partOf relation select', () => {
  it('"Any relation" writes no relation, and picking one writes it again', () => {
    const spec = addSpecOps({ name: 'Walls', ifcVersions: ['IFC4'] });
    const partOf = addFacetOps(spec.specId, 'requirements', { type: 'partOf', relation: 'IfcRelAggregates', entity: { name: { kind: 'equals', value: 'IFCBUILDINGSTOREY' } } }, 'required');
    let state = commit(createStudioState(createStudioDocument({ title: 'T' })), [...spec.ops, ...partOf.ops]).state;
    state = commit(state, [anyRelationOp(partOf.facetId)]).state;
    assert.equal(state.doc.ids.specifications[0].requirements[0].facet.type === 'partOf' && state.doc.ids.specifications[0].requirements[0].facet.anyRelation, true);
    assert.doesNotMatch(xmlOf(state.doc), /relation="/);
    state = commit(state, [setRelationOp(partOf.facetId, 'IfcRelContainedInSpatialStructure')]).state;
    assert.match(xmlOf(state.doc), /relation="IFCRELCONTAINEDINSPATIALSTRUCTURE"/);
  });
});
