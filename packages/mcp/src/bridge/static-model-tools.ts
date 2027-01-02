/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Static descriptors for the model read and edit tools served by the ifc-lite
 * browser viewer over `--bridge` (#15949). Registered at startup so MCP
 * clients that do not refresh after `notifications/tools/list_changed` still
 * expose them; until a tab pairs they return `VIEWER_NOT_CONNECTED`.
 */

import type { BridgeToolDescriptor } from './protocol.js';

const MODEL_ID_PROPERTY = {
  type: 'string',
  description: 'Id of the model, from model_list. Optional when exactly one model is loaded.',
};

const ENTITY_REF_PROPERTIES = {
  global_id: { type: 'string', description: 'IFC GlobalId. Supply this or express_id.' },
  express_id: { type: 'integer', minimum: 1, description: 'STEP entity id. Supply this or global_id.' },
  model_id: MODEL_ID_PROPERTY,
};

const EDIT_TARGET_PROPERTIES = {
  global_id: { type: 'string', description: 'GlobalId of the entity to change. Give this or express_id.' },
  express_id: { type: 'integer', minimum: 1, description: 'Express id of the entity to change. Give this or global_id.' },
  model_id: MODEL_ID_PROPERTY,
};

const EXPECTED_NOTE =
  'Optional: the value you read before deciding on this edit (null when absent). ' +
  'The edit is refused with STATE_CHANGED if the model holds anything else now, e.g. because the user changed it meanwhile.';

const MODEL_ONLY_SCHEMA = {
  type: 'object',
  properties: { model_id: MODEL_ID_PROPERTY },
};

const ENTITY_REF_SCHEMA = {
  type: 'object',
  properties: ENTITY_REF_PROPERTIES,
};

const IDS_XML_PROPERTY = {
  type: 'string',
  description: 'The IDS document as XML text. File paths cannot be read from the viewer.',
};

/** The 27 read-only model tools and 3 edit tools offered by the main viewer tab. */
export const STATIC_MODEL_BRIDGE_TOOLS: readonly BridgeToolDescriptor[] = [
  {
    name: 'model_info',
    description: 'Schema, entity counts, units, georeferencing — the at-a-glance summary of a loaded IFC.',
    inputSchema: MODEL_ONLY_SCHEMA,
    readOnly: true,
  },
  {
    name: 'model_list',
    description: 'List every model loaded in the current MCP session.',
    inputSchema: { type: 'object', properties: {} },
    readOnly: true,
  },
  {
    name: 'schema_describe',
    description: 'Attributes, parent class, and inheritance for any IfcType — useful before mutating.',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string' },
        include_inherited: { type: 'boolean' },
      },
      required: ['type'],
    },
    readOnly: true,
  },
  {
    name: 'query_entities',
    description: 'Type + property filters with pagination. Returns expressId, GlobalId, name, type for each match.',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string' },
        limit: { description: 'Page size. Numbers and numeric strings are truncated and clamped to 0–200. Other values use 50.' },
        offset: { description: 'Matches to skip. Numbers and numeric strings are truncated and clamped to a nonnegative safe integer. Other values use 0.' },
        model_id: MODEL_ID_PROPERTY,
      },
    },
    readOnly: true,
  },
  {
    name: 'count_entities',
    description: 'Group counts by type, storey, or material — histogram form, not the full set.',
    inputSchema: {
      type: 'object',
      properties: {
        group_by: { type: 'string', enum: ['type', 'storey', 'material'] },
        type: { type: 'string', description: 'Restrict the count to one IFC type.' },
        model_id: MODEL_ID_PROPERTY,
      },
    },
    readOnly: true,
  },
  {
    name: 'get_entity',
    description: 'Full attributes + property sets for one entity by GlobalId or expressId.',
    inputSchema: ENTITY_REF_SCHEMA,
    readOnly: true,
  },
  {
    name: 'get_entities_bulk',
    description: 'Batched get_entity for up to 200 ids at once.',
    inputSchema: {
      type: 'object',
      properties: {
        global_ids: { type: 'array', items: { type: 'string' } },
        model_id: MODEL_ID_PROPERTY,
      },
      required: ['global_ids'],
    },
    readOnly: true,
  },
  {
    name: 'spatial_hierarchy',
    description: 'Project → site → building → storey → space tree, with element counts at each node.',
    inputSchema: MODEL_ONLY_SCHEMA,
    readOnly: true,
  },
  {
    name: 'containment_chain',
    description: 'Walk up the spatial chain for one entity (storey + parent + grandparent…).',
    inputSchema: ENTITY_REF_SCHEMA,
    readOnly: true,
  },
  {
    name: 'relationships',
    description: 'Voids, fills, groups, connections — every IfcRel touching this entity.',
    inputSchema: ENTITY_REF_SCHEMA,
    readOnly: true,
  },
  {
    name: 'properties_unique',
    description: 'Unique values + counts for one property across a type set (perfect for filter UIs).',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', description: 'IFC type to scan, e.g. "IfcWall".' },
        pset: { type: 'string', description: 'Property set name (e.g. "Pset_WallCommon").' },
        name: { type: 'string', description: 'Property name within the pset.' },
        property: { type: 'string', description: 'Property name within the pset.' },
        model_id: MODEL_ID_PROPERTY,
      },
      required: ['type', 'pset', 'property'],
    },
    readOnly: true,
  },
  {
    name: 'materials_list',
    description: 'Distinct materials across the model with usage counts.',
    inputSchema: MODEL_ONLY_SCHEMA,
    readOnly: true,
  },
  {
    name: 'classifications_list',
    description: 'Distinct classification references (system + identification) and how often each is used.',
    inputSchema: MODEL_ONLY_SCHEMA,
    readOnly: true,
  },
  {
    name: 'georeferencing',
    description: 'MapConversion, projected CRS, project north, true north — the geo handshake.',
    inputSchema: MODEL_ONLY_SCHEMA,
    readOnly: true,
  },
  {
    name: 'units',
    description: 'Length unit scale + the unit assignments declared in the file.',
    inputSchema: MODEL_ONLY_SCHEMA,
    readOnly: true,
  },
  {
    name: 'geometry_bbox',
    description: 'Per-entity axis-aligned bounding box (read from quantity sets when available).',
    inputSchema: ENTITY_REF_SCHEMA,
    readOnly: true,
  },
  {
    name: 'geometry_volume',
    description: 'Net/gross volume in m³ for a single entity or a type aggregate.',
    inputSchema: ENTITY_REF_SCHEMA,
    readOnly: true,
  },
  {
    name: 'geometry_area',
    description: 'Surface area for an entity (front/side/footprint depending on what the IFC carries).',
    inputSchema: ENTITY_REF_SCHEMA,
    readOnly: true,
  },
  {
    name: 'model_audit',
    description: 'Out-of-the-box health score + a list of issues (missing GlobalIds, broken refs, orphan entities).',
    inputSchema: MODEL_ONLY_SCHEMA,
    readOnly: true,
  },
  {
    name: 'ids_explain',
    description: 'Parse and summarize an IDS document, passed inline as ids_xml, in plain language: what each spec asks for, in what order.',
    inputSchema: {
      type: 'object',
      properties: { ids_xml: IDS_XML_PROPERTY },
      required: ['ids_xml'],
    },
    readOnly: true,
  },
  {
    name: 'ids_validate',
    description: 'Run a buildingSMART IDS spec, passed inline as ids_xml, against a model open in the viewer, including its unsaved edits. Per-spec pass/fail with offending entities.',
    inputSchema: {
      type: 'object',
      properties: {
        ids_xml: IDS_XML_PROPERTY,
        model_id: MODEL_ID_PROPERTY,
      },
      required: ['ids_xml'],
    },
    readOnly: true,
  },
  {
    name: 'bsdd_search',
    description: 'Full-text search the buildingSMART Data Dictionary for classes by keyword.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Free-text search across all bSDD dictionaries.' },
      },
      required: ['query'],
    },
    readOnly: true,
  },
  {
    name: 'bsdd_class',
    description: 'Full bSDD class info for an IFC entity name (definition, parent, properties).',
    inputSchema: {
      type: 'object',
      properties: {
        ifc_type: { type: 'string', description: 'IFC entity name, e.g. "IfcWall".' },
      },
      required: ['ifc_type'],
    },
    readOnly: true,
  },
  {
    name: 'bsdd_property_sets',
    description: 'Pset_* groups for an IFC type (Pset_WallCommon for IfcWall, etc.).',
    inputSchema: {
      type: 'object',
      properties: {
        ifc_type: { type: 'string' },
      },
      required: ['ifc_type'],
    },
    readOnly: true,
  },
  {
    name: 'bsdd_match',
    description: 'Suggest matching bSDD classes for an entity in the loaded model.',
    inputSchema: {
      type: 'object',
      properties: {
        global_id: { type: 'string', description: 'IFC GlobalId. Either this or express_id is required.' },
        express_id: { type: 'integer', description: 'STEP express id. Either this or global_id is required.' },
        model_id: { type: 'string', description: 'Optional when only one model is loaded.' },
      },
    },
    readOnly: true,
  },
  {
    name: 'cost_data',
    description: 'Canonical IFC 5D cost graph from the loaded source snapshot.',
    inputSchema: MODEL_ONLY_SCHEMA,
    readOnly: true,
  },
  {
    name: 'cost_evaluate',
    description: 'Evaluate one IfcCostItem or IfcCostValue from the loaded source snapshot with decimal arithmetic and diagnostics.',
    inputSchema: {
      type: 'object',
      properties: {
        model_id: MODEL_ID_PROPERTY,
        target: { type: 'string', enum: ['item', 'value'] },
        express_id: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
        precision: { type: 'integer', minimum: 1, maximum: 10000 },
      },
      required: ['target', 'express_id'],
    },
    readOnly: true,
  },
  {
    name: 'entity_set_property',
    description:
      'Set one property value in a property set on one entity of the model open in the viewer, creating the property (and set) when absent. ' +
      'Requires the user to have allowed edits in the tab. The change is unsaved, appears in the viewer\'s undo history as one step labelled as the agent\'s, and the user decides whether to export or save it. ' +
      'A property that already holds the same value is left alone (changed: false), even when data_type differs: to change only the type, delete the property, then set it.',
    inputSchema: {
      type: 'object',
      properties: {
        ...EDIT_TARGET_PROPERTIES,
        pset: { type: 'string', description: 'Property set name, e.g. Pset_WallCommon.' },
        name: { type: 'string', description: 'Property name, e.g. FireRating.' },
        value: { type: ['string', 'number', 'boolean'], description: 'The new value. Numbers are written as integers or reals, text as IfcLabel, unless data_type says otherwise.' },
        data_type: { type: 'string', description: 'Optional IFC value type, e.g. IfcLengthMeasure or IfcText.' },
        expected: { type: ['string', 'number', 'boolean', 'null'], description: EXPECTED_NOTE },
      },
      required: ['pset', 'name', 'value'],
    },
    readOnly: false,
  },
  {
    name: 'entity_delete_property',
    description:
      'Delete one property from a property set on one entity of the model open in the viewer. ' +
      'Requires the user to have allowed edits in the tab. One undo step in the viewer, labelled as the agent\'s.',
    inputSchema: {
      type: 'object',
      properties: {
        ...EDIT_TARGET_PROPERTIES,
        pset: { type: 'string', description: 'Property set name.' },
        name: { type: 'string', description: 'Property name.' },
        expected: {
          type: ['string', 'number', 'boolean'],
          description: 'Optional: the value you read before deciding to delete it. The delete is refused with STATE_CHANGED if the model holds anything else now (including no value), e.g. because the user changed it meanwhile.',
        },
      },
      required: ['pset', 'name'],
    },
    readOnly: false,
  },
  {
    name: 'entity_set_attribute',
    description:
      'Set Name, Description, ObjectType or Tag on one entity of the model open in the viewer. ' +
      'Requires the user to have allowed edits in the tab. One undo step in the viewer, labelled as the agent\'s. GlobalId cannot be changed.',
    inputSchema: {
      type: 'object',
      properties: {
        ...EDIT_TARGET_PROPERTIES,
        attribute: { type: 'string', enum: ['Name', 'Description', 'ObjectType', 'Tag'], description: 'The attribute to set.' },
        value: { type: 'string', description: 'The new text. An empty string clears the attribute.' },
        expected: { type: ['string', 'null'], description: EXPECTED_NOTE },
      },
      required: ['attribute', 'value'],
    },
    readOnly: false,
  },
];
