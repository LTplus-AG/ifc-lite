/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CatalogTool } from './types';

// ── parameter introspection ─────────────────────────────────────────────────
//
// The hand-seeded catalog only carries `type` + `required` for many tools
// (a richer schema dump will land once the CLI flag is wired). The catalog
// page still has to *show* something useful per tool, so we fall back to a
// curated map of parameter descriptions per tool — the agent-facing docs.
// When the live catalog gains real `properties` entries, the page prefers
// those and the fallback only fills in the gaps.

export interface ParamRow {
  name: string;
  type: string;
  required: boolean;
  description?: string;
}

const PARAM_FALLBACKS: Record<string, Array<Omit<ParamRow, 'required'>> & { required?: string[] }> = (() => {
  type Row = Omit<ParamRow, 'required'>;
  function pset(includeName = true): Row[] {
    const r: Row[] = [
      { name: 'pset', type: 'string', description: 'Property set name (e.g. "Pset_WallCommon").' },
    ];
    if (includeName) r.push({ name: 'name', type: 'string', description: 'Property name within the pset.' });
    return r;
  }
  function refLocators(): Row[] {
    return [
      { name: 'global_id', type: 'string', description: 'IFC GlobalId. Either this or express_id is required.' },
      { name: 'express_id', type: 'integer', description: 'STEP express id. Either this or global_id is required.' },
      { name: 'model_id', type: 'string', description: 'Optional when only one model is loaded.' },
    ];
  }
  return {
    model_info: [{ name: 'model_id', type: 'string', description: 'Optional; defaults to the only loaded model.' }],
    model_load: [
      { name: 'file_path', type: 'string', description: 'Absolute path to the .ifc file.' },
      { name: 'model_id', type: 'string', description: 'Optional explicit ID; defaults to a slug of the file name.' },
    ],
    model_unload: [{ name: 'model_id', type: 'string', description: 'Model to drop from the registry.' }],
    schema_describe: [
      { name: 'type', type: 'string', description: 'IFC entity name, e.g. "IfcWall".' },
      { name: 'include_inherited', type: 'boolean', description: 'Include attributes from parent classes (default true).' },
    ],
    query_entities: [
      { name: 'type', type: 'string', description: 'IFC entity type filter (e.g. "IfcWall").' },
      { name: 'limit', type: 'integer', description: 'Cap the result count. Default 100.' },
      { name: 'offset', type: 'integer', description: 'Skip this many matches before returning.' },
      { name: 'fields', type: 'string[]', description: 'Whitelist of fields per result (default returns the full shape).' },
      { name: 'in_storey', type: 'string', description: 'GlobalId of an IfcBuildingStorey to scope the query.' },
      { name: 'model_id', type: 'string' },
    ],
    count_entities: [
      { name: 'group_by', type: '"type" | "storey" | "material"' },
      { name: 'type', type: 'string', description: 'Restrict the count to one IFC type.' },
      { name: 'model_id', type: 'string' },
    ],
    get_entity: [...refLocators()],
    get_entities_bulk: [
      { name: 'global_ids', type: 'string[]', description: 'Up to 200 GlobalIds to resolve.' },
      { name: 'model_id', type: 'string' },
    ],
    properties_unique: [
      { name: 'type', type: 'string', description: 'IFC type to scan, e.g. "IfcWall".' },
      ...pset(),
      { name: 'property', type: 'string', description: 'Property name within the pset.' },
      { name: 'model_id', type: 'string' },
    ],
    relationships: refLocators(),
    containment_chain: refLocators(),
    geometry_bbox: refLocators(),
    geometry_volume: refLocators(),
    geometry_area: refLocators(),
    ids_validate: [
      { name: 'ids_path', type: 'string', description: 'Path to the .ids XML file to validate against.' },
      { name: 'model_id', type: 'string' },
    ],
    ids_explain: [{ name: 'ids_path', type: 'string', description: 'Path to the .ids XML to summarise in plain language.' }],
    entity_set_property: [
      ...refLocators(),
      ...pset(),
      { name: 'value', type: 'string | number | boolean', description: 'New value to write.' },
    ],
    entity_delete_property: [...refLocators(), ...pset()],
    entity_set_attribute: [
      ...refLocators(),
      { name: 'attribute', type: '"Name" | "Description" | "ObjectType" | "Tag"' },
      { name: 'value', type: 'string' },
    ],
    entity_create: [
      { name: 'type', type: 'string', description: 'IFC entity to create, e.g. "IfcBuildingElementProxy".' },
      { name: 'attributes', type: 'unknown[]', description: 'Positional STEP attributes (strings, numbers, refs as "#42").' },
      { name: 'model_id', type: 'string' },
    ],
    entity_delete: refLocators(),
    mutation_batch: [
      { name: 'operations', type: '{ tool: string; args: object }[]', description: 'List of sub-tool ops to apply in order.' },
      { name: 'model_id', type: 'string' },
    ],
    mutation_undo: [{ name: 'n', type: 'integer', description: 'Pop the last N pending mutations (default 1).' }],
    model_save: [
      { name: 'file_path', type: 'string', description: 'Output .ifc path.' },
      { name: 'schema', type: '"IFC2X3" | "IFC4" | "IFC4X3"' },
      { name: 'model_id', type: 'string' },
    ],
    bcf_topic_list: [{ name: 'status', type: 'string', description: 'Optional status filter (e.g. "Open").' }],
    bcf_topic_create: [
      { name: 'title', type: 'string' },
      { name: 'description', type: 'string' },
      { name: 'priority', type: 'string' },
      { name: 'assigned_to', type: 'string' },
      { name: 'labels', type: 'string[]' },
    ],
    bcf_topic_update: [
      { name: 'guid', type: 'string', description: 'BCF topic GUID.' },
      { name: 'status', type: 'string' },
      { name: 'priority', type: 'string' },
      { name: 'comment', type: 'string', description: 'Append a comment.' },
    ],
    bcf_topic_close: [{ name: 'guid', type: 'string' }],
    bcf_viewpoint_create: [
      { name: 'guid', type: 'string', description: 'Topic to attach the viewpoint to.' },
      { name: 'selection_global_ids', type: 'string[]' },
    ],
    bcf_export: [{ name: 'file_path', type: 'string', description: 'Output BCF archive path (.bcf recommended for Solibri).' }],
    bsdd_search: [{ name: 'query', type: 'string', description: 'Free-text search across all bSDD dictionaries.' }],
    bsdd_class: [{ name: 'ifc_type', type: 'string', description: 'IFC entity name, e.g. "IfcWall".' }],
    bsdd_property_sets: [{ name: 'ifc_type', type: 'string' }],
    bsdd_match: refLocators(),
    model_diff: [
      { name: 'a', type: 'string', description: 'model_id of the base.' },
      { name: 'b', type: 'string', description: 'model_id of the head.' },
      { name: 'by_entity', type: 'boolean', description: 'Include per-entity GlobalId additions/removals (default true).' },
    ],
    quantity_diff: [
      { name: 'a', type: 'string' },
      { name: 'b', type: 'string' },
      { name: 'type', type: 'string', description: 'Default "IfcWall".' },
      { name: 'quantity', type: 'string', description: 'Default "Volume".' },
      { name: 'group_by', type: '"storey" | "type"' },
    ],
    export_ifc: [
      { name: 'file_path', type: 'string' },
      { name: 'schema', type: '"IFC2X3" | "IFC4" | "IFC4X3"' },
      { name: 'global_ids', type: 'string[]', description: 'Optional GlobalId allowlist; defaults to the whole model.' },
    ],
    export_csv: [
      { name: 'file_path', type: 'string' },
      { name: 'type', type: 'string', description: 'Filter by IFC type. Default: all products.' },
      { name: 'columns', type: 'string[]', description: 'Plain attributes or "Pset_X.Property" / "Qto_X.Quantity" paths.' },
      { name: 'separator', type: 'string', description: 'Default ",".' },
    ],
    export_json: [
      { name: 'file_path', type: 'string' },
      { name: 'type', type: 'string' },
      { name: 'columns', type: 'string[]' },
    ],
    viewer_open: [{ name: 'model_id', type: 'string' }],
    viewer_colorize: [
      { name: 'global_ids', type: 'string[]' },
      { name: 'express_ids', type: 'integer[]' },
      { name: 'type', type: 'string' },
      { name: 'color', type: 'string | [r,g,b] | [r,g,b,a]', description: 'Hex (#ff8800), [0–1] tuple, or named colour.' },
      { name: 'model_id', type: 'string' },
    ],
    viewer_isolate: [
      { name: 'global_ids', type: 'string[]' },
      { name: 'express_ids', type: 'integer[]' },
      { name: 'type', type: 'string' },
      { name: 'model_id', type: 'string' },
    ],
    viewer_hide: [
      { name: 'global_ids', type: 'string[]' },
      { name: 'express_ids', type: 'integer[]' },
      { name: 'type', type: 'string' },
    ],
    viewer_show: [
      { name: 'global_ids', type: 'string[]' },
      { name: 'express_ids', type: 'integer[]' },
      { name: 'type', type: 'string' },
    ],
    viewer_fly_to: [
      { name: 'global_ids', type: 'string[]' },
      { name: 'express_ids', type: 'integer[]' },
    ],
    viewer_set_section: [
      { name: 'axis', type: '"x" | "y" | "z"' },
      { name: 'position', type: 'number', description: 'Section plane offset along the chosen axis.' },
      { name: 'flipped', type: 'boolean' },
      { name: 'enabled', type: 'boolean' },
    ],
    viewer_color_by_property: [
      { name: 'type', type: 'string' },
      { name: 'pset', type: 'string' },
      { name: 'property', type: 'string' },
      { name: 'missing_color', type: 'string', description: 'Colour for entities lacking the property. Default "gray".' },
    ],
    viewer_get_selection: [
      { name: 'include', type: '("attributes"|"properties"|"quantities"|"classifications"|"materials")[]', description: 'Default ["attributes","classifications","materials"].' },
    ],
    viewer_describe_selection: [],
    viewer_wait_for_selection: [
      { name: 'timeout_ms', type: 'integer', description: 'Default 60000.' },
      { name: 'include', type: 'string[]' },
    ],
    viewer_ask: [
      { name: 'reason', type: 'string', description: 'Why the agent wants the viewer open (used in the suggested wording).' },
      { name: 'model_id', type: 'string' },
    ],
  };
})();

/**
 * Build a parameter table for a tool. Merges fields declared on the live
 * `inputSchema.properties` with the curated `PARAM_FALLBACKS` map, so a
 * partially-enriched schema (a few typed fields, no descriptions) still
 * picks up the curated descriptions instead of rendering blank cells.
 *
 * Schema is the source of truth for `type`, `enum`, and `required`; the
 * fallback only fills gaps in `description` and supplies any rows the
 * schema didn't declare at all.
 */
export function paramsFor(tool: CatalogTool): ParamRow[] {
  const schema = tool.inputSchema as { properties?: Record<string, { type?: string; description?: string; enum?: string[] }>; required?: string[] };
  const required = new Set(schema?.required ?? []);
  const fallback = PARAM_FALLBACKS[tool.name] ?? [];
  const fallbackByName = new Map(fallback.map((row) => [row.name, row]));

  const seen = new Set<string>();
  const rows: ParamRow[] = [];

  if (schema?.properties) {
    for (const [name, def] of Object.entries(schema.properties)) {
      const fb = fallbackByName.get(name);
      const type = def?.enum
        ? def.enum.map((v) => JSON.stringify(v)).join(' | ')
        : (def?.type ?? fb?.type ?? 'unknown');
      rows.push({
        name,
        type,
        required: required.has(name),
        description: def?.description ?? fb?.description,
      });
      seen.add(name);
    }
  }

  // Append fallback-only rows (schemas that haven't enumerated every
  // parameter yet — mostly the v0.5 stubs).
  for (const row of fallback) {
    if (seen.has(row.name)) continue;
    rows.push({ ...row, required: required.has(row.name) });
  }

  return rows;
}
