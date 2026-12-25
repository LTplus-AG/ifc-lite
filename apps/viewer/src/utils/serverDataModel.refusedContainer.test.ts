/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { ServerEntityIndex, type DataModel } from '@ifc-lite/server-client';
import { IfcTypeEnum } from '@ifc-lite/data';
import { convertServerDataModel, type ServerParseResult } from './serverDataModel';

const parseResult: ServerParseResult = {
  cache_key: 'test',
  metadata: { schema_version: 'IFC4' },
  stats: { total_time_ms: 1, parse_time_ms: 1, geometry_time_ms: 0, total_vertices: 0, total_triangles: 0 },
};

// The server sends a storey too large to read as a row without GlobalId and
// Name when those cannot be read either (`parquet_data_model_refused_tests.rs`).
it('shows what is in a storey the server could not read (#14718)', () => {
  const dataModel: DataModel = {
    entities: ServerEntityIndex.fromRows([
      { entity_id: 1, type_name: 'IFCPROJECT', global_id: 'p', name: 'Project', has_geometry: false },
      { entity_id: 2, type_name: 'IFCBUILDINGSTOREY', global_id: '', name: '', has_geometry: false },
      { entity_id: 10, type_name: 'IFCWALL', global_id: 'w', name: 'Good', has_geometry: true },
    ]),
    propertySets: new Map(),
    quantitySets: new Map(),
    relationships: [
      { rel_type: 'IFCRELAGGREGATES', relating_id: 1, related_id: 2 },
      { rel_type: 'IFCRELCONTAINEDINSPATIALSTRUCTURE', relating_id: 2, related_id: 10 },
    ],
    classifications: [],
    materials: [],
    documents: [],
    spatialHierarchy: {
      nodes: [
        { entity_id: 1, parent_id: 0, level: 0, path: 'Project', type_name: 'IFCPROJECT', name: 'Project', children_ids: [2], element_ids: [] },
        { entity_id: 2, parent_id: 1, level: 1, path: 'Project/IFCBUILDINGSTOREY#2', type_name: 'IFCBUILDINGSTOREY', children_ids: [], element_ids: [10] },
      ],
      project_id: 1,
      element_to_storey: new Map([[10, 2]]),
      element_to_building: new Map(),
      element_to_site: new Map(),
      element_to_space: new Map(),
    },
  };

  const store = convertServerDataModel(dataModel, parseResult, { size: 1 }, []);
  const [storey] = store.spatialHierarchy!.project.children;
  assert.equal(storey.type, IfcTypeEnum.IfcBuildingStorey);
  assert.equal(storey.name, 'IFCBUILDINGSTOREY');
  assert.equal(storey.elevation, undefined);
  assert.deepEqual(storey.elements, [10]);
  assert.equal(store.spatialHierarchy!.elementToStorey.get(10), 2);
  assert.equal(store.spatialHierarchy!.storeyElevations.has(2), false);
  assert.equal(store.entities.getGlobalId(2), '');
  assert.equal(store.entities.getExpressIdByGlobalId(''), -1);
});
