/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Query tools (spec §7.2).
 *
 * Read-only entity discovery via the existing `bim` query API. We try to
 * keep the structured-content shape as close to the SDK shapes as we can,
 * because anything an agent wants to feed back into another tool comes
 * straight from these results.
 */

import { georeferencingReadTool } from './georef.js';
import { georeferencingCheckTool } from './georef-doctor.js';
import type { ComparisonOp, EntityData, QueryFilter } from '@ifc-lite/sdk';
import type { Tool } from './types.js';
import { fmtInt, okResult, paginate, resolveModel } from './util.js';
import { materialFallbackName } from '../material-naming.js';
import { sanitizeQuantitySetsForJson, sanitizeTypePropertiesForJson } from '../quantity-json.js';
import { pendingMutationsField, pendingOverlay } from '@ifc-lite/sdk/headless';
import { ToolErrorCode, ToolExecutionError } from '../errors.js';
import { READ_ONLY } from './annotations.js';
import {
  classificationsList,
  containmentChain,
  getEntitiesBulk,
  materialsList,
  propertiesUnique,
  relationships,
  resolveExpressId,
  spatialHierarchy,
  units,
} from './query-inspect.js';

const COMPARISON_OPS: ComparisonOp[] = ['=', '!=', '>', '<', '>=', '<=', 'contains', 'exists', 'matches'];

const queryEntities: Tool = {
  name: 'query_entities', title: 'Query entities', annotations: READ_ONLY,
  description:
    'Filter entities by IFC type, property, material, or spatial container. Returns matching IDs and minimal metadata. ' +
    '`selector` (an IfcOpenShell-style selector string, e.g. "IfcWall, Pset_WallCommon.FireRating=2HR") composes with ' +
    '`type`/`types`/`property` — classes union in the same type list; property comparisons AND in the same filter list. ' +
    'Only a lossless subset of the selector grammar is supported here (exact-name Pset_/Qto_ comparisons and class terms, ' +
    'not regex pset/property names, attribute terms, material=/classification=/location=, parent=, query:, "!*=", or "!" class ' +
    'negation) — an unsupported construct is rejected with an error naming it, never silently dropped or run as an empty filter.',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      model_id: { type: 'string' },
      type: { type: 'string', description: 'IFC entity type, e.g. "IfcWall". Includes subtypes by default.' },
      types: { type: 'array', items: { type: 'string' }, description: 'Filter to multiple types. Combined with `type` if both supplied.' },
      property: {
        type: 'object',
        properties: {
          pset: { type: 'string' },
          name: { type: 'string' },
          op: { type: 'string', enum: COMPARISON_OPS as readonly unknown[] },
          value: {},
        },
        required: ['pset', 'name', 'op'],
        additionalProperties: false,
      },
      selector: {
        type: 'string',
        description:
          'IfcOpenShell-style selector, e.g. "IfcWall, Pset_WallCommon.FireRating=2HR" or "Qto_WallBaseQuantities.NetVolume>1". ' +
          'Classes union with type/types; property comparisons AND with property. See this tool\'s description for the supported subset.',
      },
      in_storey: { type: 'string', description: 'GlobalId of containing storey.' },
      limit: { type: 'integer', default: 1000, minimum: 1, maximum: 10000 },
      offset: { type: 'integer', default: 0, minimum: 0 },
      fields: {
        type: 'array',
        items: { type: 'string' },
        default: ['globalId', 'type', 'name'],
        description: 'Subset of EntityData fields to return. Use [] for full data.',
      },
    },
    additionalProperties: false,
  },
  handler(input, ctx) {
    const m = resolveModel(ctx, input.model_id as string | undefined);
    const types: string[] = [];
    if (typeof input.type === 'string') types.push(input.type);
    if (Array.isArray(input.types)) for (const t of input.types as string[]) types.push(t);

    const filters: QueryFilter[] = [];
    if (input.property) {
      const p = input.property as { pset: string; name: string; op: ComparisonOp; value?: unknown };
      filters.push({ psetName: p.pset, propName: p.name, operator: p.op, value: p.value as string | number | boolean | undefined });
    }

    const limit = (input.limit as number | undefined) ?? 1000;
    const offset = (input.offset as number | undefined) ?? 0;
    // The rows themselves already fold the session's queued edits in — that
    // happens in the query backend, so the property filter above matches against
    // written values rather than parsed ones (#2004). This only reports it.
    const pending = pendingMutationsField(pendingOverlay(m));

    let results = m.bim.query()
      .byType(...types);
    if (filters.length > 0) {
      for (const f of filters) results = results.where(f.psetName, f.propName, f.operator, f.value);
    }
    if (typeof input.selector === 'string' && input.selector.length > 0) {
      // Reuses the SDK's QueryBuilder.select() (itself the shared @ifc-lite/
      // query translator) rather than re-parsing selector text here. A
      // SelectorUnsupportedError (or a parse failure) propagates as a thrown
      // Error — the server's tool-call dispatch (`server.ts`) already turns
      // any thrown Error into a clean `isError` result, so there is no need
      // to catch it in this handler (#4094).
      results = results.select(input.selector);
    }
    const storeyGid = input.in_storey as string | undefined;
    const all = results.toArray();
    let page: ReturnType<typeof paginate<EntityData>>;
    if (storeyGid) {
      // No native byStorey on QueryBuilder — filter post-hoc against containment chain.
      //
      // Through `m.bim`, never `new EntityNode(m.store, …)`: the SDK's `storey()`
      // walks the backend's `related()`, which folds the session's queued
      // relationships and drops tombstoned ones, while a raw EntityNode reads
      // the parsed graph and knows nothing about either (#2014). Reading the
      // store here dropped every entity the fold had just added to `results`,
      // which reads as a wrong storey rather than as a missing fold.
      const matches = (entity: EntityData) => {
        const storey = m.bim.storey(entity.ref);
        return storey !== null && storey.globalId === storeyGid;
      };
      page = storeyPage(all, matches, limit, offset);
    } else {
      page = paginate(all, limit, offset);
    }
    const shaped = shapeEntities(page.items, input.fields as string[] | undefined);
    return okResult(
      formatQueryResult(page.total, page.truncated, page.items),
      { count: page.total, truncated: page.truncated, entities: shaped, ...pending },
    );
  },
};

function storeyPage(all: EntityData[], matches: (entity: EntityData) => boolean, limit: number, offset: number) {
  // Direct handler callers can bypass the schema. Leave unusual slice bounds
  // (including negative indices relative to the final total) to paginate.
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 0) {
    return paginate(all.filter(matches), limit, offset);
  }
  const end = offset + limit;
  const items: EntityData[] = [];
  let total = 0;
  // Still resolve every candidate, even past the page, for errors and count.
  all.forEach(entity => {
    if (!matches(entity)) return;
    if (total >= offset && total < end) items.push(entity);
    total++;
  });
  return { items, truncated: end < total, total };
}

function formatQueryResult(total: number, truncated: boolean, items: EntityData[]): string {
  const head = `Found ${fmtInt(total)} matching entit${total === 1 ? 'y' : 'ies'}${truncated ? ` (showing ${items.length})` : ''}.`;
  if (items.length === 0) return head;
  const lines = items.slice(0, 25).map((e) => {
    const name = e.name ? ` '${e.name}'` : '';
    const gid = e.globalId ? ` GlobalId=${e.globalId}` : '';
    return `  • ${e.type ?? '?'} #${e.ref.expressId}${name}${gid}`;
  });
  if (items.length > 25) lines.push(`  • … +${items.length - 25} more in this page`);
  return [head, ...lines].join('\n');
}

function shapeEntities(entities: EntityData[], fields?: string[]): unknown[] {
  if (!fields || fields.length === 0) {
    // Default response: surface expressId at the top level so downstream tools
    // (viewer_*, mutate_*, BCF, etc.) get a stable handle without the caller
    // having to navigate `entity.ref.expressId`.
    return entities.map((e) => ({
      expressId: e.ref.expressId,
      modelId: e.ref.modelId,
      globalId: e.globalId,
      name: e.name,
      type: e.type,
      description: e.description,
      objectType: e.objectType,
    }));
  }
  const fieldSet = new Set(fields);
  const modelId = fieldSet.has('modelId');
  const globalId = fieldSet.has('globalId');
  const name = fieldSet.has('name');
  const type = fieldSet.has('type');
  const description = fieldSet.has('description');
  const objectType = fieldSet.has('objectType');
  return entities.map((e) => {
    // `expressId` always, whatever `fields` asks for. It is the only handle
    // every row is guaranteed to have, and since queued entities join the result
    // set (#2014) a row can legitimately carry an empty GlobalId — the default
    // `fields` of globalId/type/name would render it unaddressable.
    const out: Record<string, unknown> = { expressId: e.ref.expressId };
    if (modelId) out.modelId = e.ref.modelId;
    if (globalId) out.globalId = e.globalId;
    if (name) out.name = e.name;
    if (type) out.type = e.type;
    if (description) out.description = e.description;
    if (objectType) out.objectType = e.objectType;
    return out;
  });
}

const countEntities: Tool = {
  name: 'count_entities', title: 'Count entities', annotations: READ_ONLY,
  description: 'Count BIM entities (the same set `query_entities` returns), optionally grouped by a key (type, storey, material). Returns aggregates rather than the full set. For raw STEP record counts use `model_info`.',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      model_id: { type: 'string' },
      type: { type: 'string' },
      group_by: { type: 'string', enum: ['type', 'storey', 'material'] },
    },
    additionalProperties: false,
  },
  handler(input, ctx) {
    const m = resolveModel(ctx, input.model_id as string | undefined);
    const groupBy = input.group_by as 'type' | 'storey' | 'material' | undefined;
    const typeFilter = input.type as string | undefined;
    const overlay = pendingOverlay(m);

    // One universe of "entity" for every grouping key (#3765): the BIM products
    // `bim.query()` yields, which is what `query_entities`, `get_entity` and the
    // CLI's `query --count` / `query --group-by type` all mean by "entity".
    // `group_by: 'type'` and the ungrouped total used to fold
    // `store.entityIndex.byType` instead — every raw STEP record,
    // IfcCartesianPoint and IfcPropertySingleValue included — so the same tool
    // answered 44,249 by type and 128 by storey on AC20-FZK-Haus. The raw-STEP
    // count is still right for the file-stats tools (`model_info`,
    // `model_audit`, CLI `info`), which keep `foldedTypeCounts`.
    const entities = typeFilter
      ? m.bim.query().byType(typeFilter).toArray()
      : m.bim.query().toArray();

    if (!groupBy) {
      const total = entities.length;
      return okResult(
        `${fmtInt(total)} entities${typeFilter ? ` of type ${typeFilter}` : ''}.`,
        { total, ...pendingMutationsField(overlay) },
      );
    }

    const groups = new Map<string, number>();

    if (groupBy === 'type') {
      // `byType` already expanded subtypes above, so asking for IfcWall still
      // counts every IFCWALLSTANDARDCASE. Keys come off `EntityData.type`, the
      // same field `query_entities` reports and the CLI's `--group-by type`
      // groups on.
      for (const e of entities) {
        const key = e.type || '(unknown)';
        groups.set(key, (groups.get(key) ?? 0) + 1);
      }
    } else if (groupBy === 'storey') {
      for (const e of entities) {
        // `m.bim.storey`, for the reason `in_storey` uses it: the raw EntityNode
        // walk reads the parsed graph and would file every entity this session
        // created under '(none)' even when it also queued the relationship that
        // places it.
        const storey = m.bim.storey(e.ref);
        const key = storey ? (storey.name || `Storey ${storey.ref.expressId}`) : '(none)';
        groups.set(key, (groups.get(key) ?? 0) + 1);
      }
    } else if (groupBy === 'material') {
      for (const e of entities) {
        const mat = m.bim.materials(e.ref);
        const key = materialFallbackName(mat) ?? '(no material)';
        groups.set(key, (groups.get(key) ?? 0) + 1);
      }
    }

    const sorted = Array.from(groups.entries()).sort((a, b) => b[1] - a[1]).map(([key, count]) => ({ key, count }));

    return okResult(
      `Counted ${sorted.length} groups by ${groupBy}.`,
      {
        groupBy,
        groups: sorted,
        total: sorted.reduce((s, g) => s + g.count, 0),
        ...pendingMutationsField(overlay),
      },
    );
  },
};

const getEntity: Tool = {
  name: 'get_entity', title: 'Get entity', annotations: READ_ONLY,
  description: 'Full data for a single entity: attributes, properties, quantities, classifications, materials, relationships.',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      model_id: { type: 'string' },
      global_id: { type: 'string' },
      express_id: { type: 'integer', minimum: 1 },
      include: {
        type: 'array',
        items: { type: 'string', enum: ['attributes', 'properties', 'quantities', 'classifications', 'materials', 'documents', 'relationships', 'type_properties'] },
        default: ['attributes', 'properties', 'quantities', 'classifications', 'materials'],
      },
    },
    additionalProperties: false,
  },
  handler(input, ctx) {
    const m = resolveModel(ctx, input.model_id as string | undefined);
    const expressId = resolveExpressId(m, input);
    const ref = { modelId: m.id, expressId };
    const data = m.bim.entity(ref);
    if (!data) {
      throw new ToolExecutionError({
        code: ToolErrorCode.ENTITY_NOT_FOUND,
        message: `Entity not found in model '${m.id}'`,
        details: { model_id: m.id, express_id: expressId },
      });
    }
    const include = new Set((input.include as string[] | undefined) ?? ['attributes', 'properties', 'quantities', 'classifications', 'materials']);
    const out: Record<string, unknown> = {
      ref: data.ref,
      globalId: data.globalId,
      name: data.name,
      type: data.type,
      description: data.description,
      objectType: data.objectType,
    };
    if (include.has('attributes')) out.attributes = m.bim.attributes(ref);
    if (include.has('properties')) out.properties = m.bim.properties(ref);
    if (include.has('quantities')) out.quantities = sanitizeQuantitySetsForJson(m.bim.quantities(ref));
    if (include.has('classifications')) out.classifications = m.bim.classifications(ref);
    if (include.has('materials')) out.materials = m.bim.materials(ref);
    if (include.has('documents')) out.documents = m.bim.documents(ref);
    if (include.has('relationships')) out.relationships = m.bim.relationships(ref);
    if (include.has('type_properties')) out.typeProperties = sanitizeTypePropertiesForJson(m.bim.typeProperties(ref));
    // Everything above already reflects this session's queued edits; the field
    // says the state is not on disk yet, and is absent when there is nothing
    // queued (#2004).
    Object.assign(out, pendingMutationsField(pendingOverlay(m)));
    return okResult(`${data.type} '${data.name || data.globalId}' (#${expressId})`, out);
  },
};

export const entityQueryTools: Tool[] = [
  queryEntities,
  countEntities,
  getEntity,
  getEntitiesBulk,
  spatialHierarchy,
  containmentChain,
  relationships,
  propertiesUnique,
  materialsList,
  classificationsList,
  georeferencingReadTool,
  georeferencingCheckTool,
  units,
];
