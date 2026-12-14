/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CatalogTool } from './types';

// ── example invocations ─────────────────────────────────────────────────────
//
// One realistic example arg payload per tool. Used by the catalog page to
// show "this is what an agent would actually send" — far more useful than
// dumping the JSON Schema verbatim.

export const EXAMPLES: Record<string, Record<string, unknown>> = {
  model_info: {},
  model_list: {},
  model_load: { file_path: '/abs/path/to/arch.ifc' },
  model_unload: { model_id: 'arch' },
  schema_describe: { type: 'IfcWall' },
  query_entities: { type: 'IfcWall', limit: 25 },
  count_entities: { group_by: 'type' },
  get_entity: { global_id: '1AQAupaRP1txwK1AGiN61V' },
  get_entities_bulk: { global_ids: ['1AQAupaRP1txwK1AGiN61V', '0u4wgLe6n0ABVaiXyikbkA'] },
  spatial_hierarchy: {},
  containment_chain: { global_id: '1AQAupaRP1txwK1AGiN61V' },
  relationships: { global_id: '1AQAupaRP1txwK1AGiN61V' },
  properties_unique: { type: 'IfcWall', pset: 'Pset_WallCommon', property: 'IsExternal' },
  materials_list: {},
  classifications_list: {},
  georeferencing: {},
  units: {},
  geometry_bbox: { global_id: '1AQAupaRP1txwK1AGiN61V' },
  geometry_volume: { global_id: '1AQAupaRP1txwK1AGiN61V' },
  geometry_area: { global_id: '1AQAupaRP1txwK1AGiN61V' },
  clash_check: { a: 'IfcDuct*|IfcPipe*', b: 'IfcWall*|IfcSlab*' },
  clash_matrix: { mode: 'hard' },
  clash_bcf_export: { group_by: 'cluster' },
  model_audit: {},
  ids_validate: { ids_path: './specs/lod350-walls.ids' },
  ids_explain: { ids_path: './specs/lod350-walls.ids' },
  entity_set_property: { global_id: '1AQAupaRP1txwK1AGiN61V', pset: 'Pset_WallCommon', name: 'FireRating', value: 'EI60' },
  entity_delete_property: { global_id: '1AQAupaRP1txwK1AGiN61V', pset: 'Pset_WallCommon', name: 'FireRating' },
  entity_set_attribute: { global_id: '1AQAupaRP1txwK1AGiN61V', attribute: 'Description', value: 'Touched by MCP suite' },
  entity_create: { type: 'IfcBuildingElementProxy', attributes: [] },
  entity_delete: { express_id: 981 },
  mutation_batch: { operations: [{ tool: 'entity_set_property', args: { global_id: '...', pset: 'Pset_WallCommon', name: 'FireRating', value: 'EI60' } }] },
  mutation_diff: {},
  mutation_undo: { n: 1 },
  model_save: { file_path: '/tmp/audited.ifc' },
  bcf_topic_list: {},
  bcf_topic_create: { title: 'Missing fire rating', priority: 'Major' },
  bcf_topic_update: { guid: '7e87d7f4-...', comment: 'Confirmed with the structural team.' },
  bcf_topic_close: { guid: '7e87d7f4-...' },
  bcf_viewpoint_create: { guid: '7e87d7f4-...', selection_global_ids: ['1AQAupaRP1txwK1AGiN61V'] },
  bcf_export: { file_path: '/tmp/topics.bcf' },
  bsdd_search: { query: 'wall' },
  bsdd_class: { ifc_type: 'IfcWall' },
  bsdd_property_sets: { ifc_type: 'IfcWall' },
  bsdd_match: { global_id: '1AQAupaRP1txwK1AGiN61V' },
  model_diff: { a: 'arch_v3', b: 'arch_v4' },
  quantity_diff: { a: 'arch_v3', b: 'arch_v4', type: 'IfcWall', quantity: 'Volume' },
  export_ifc: { file_path: '/tmp/audited.ifc' },
  export_csv: { file_path: '/tmp/walls.csv', type: 'IfcWall', columns: ['GlobalId', 'Name', 'Pset_WallCommon.IsExternal'] },
  export_json: { file_path: '/tmp/walls.json', type: 'IfcWall' },
  export_glb: { file_path: '/tmp/scene.glb' },
  export_ifcx: { file_path: '/tmp/scene.ifcx' },
  viewer_ask: { reason: 'to highlight failing fire-rated doors' },
  viewer_open: {},
  viewer_close: {},
  viewer_status: {},
  viewer_colorize: { type: 'IfcWall', color: '#d6ff3f' },
  viewer_isolate: { type: 'IfcWall' },
  viewer_hide: { global_ids: ['1AQAupaRP1txwK1AGiN61V'] },
  viewer_show: { global_ids: ['1AQAupaRP1txwK1AGiN61V'] },
  viewer_reset: {},
  viewer_fly_to: { global_ids: ['1AQAupaRP1txwK1AGiN61V'] },
  viewer_set_section: { axis: 'z', position: 1.5 },
  viewer_clear_section: {},
  viewer_color_by_storey: {},
  viewer_color_by_property: { type: 'IfcWall', pset: 'Pset_WallCommon', property: 'IsExternal' },
  viewer_get_selection: { include: ['attributes', 'properties', 'materials'] },
  viewer_describe_selection: {},
  viewer_wait_for_selection: { timeout_ms: 60000 },
};

/** Build the JSON-RPC tools/call envelope for a given tool example. */
export function exampleCall(tool: CatalogTool): string {
  return JSON.stringify(
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: tool.name, arguments: EXAMPLES[tool.name] ?? {} },
    },
    null,
    2,
  );
}
