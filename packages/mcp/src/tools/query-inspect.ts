/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { extractLengthUnitScale } from '@ifc-lite/parser';
import { pendingMutationsField, pendingOverlay } from '@ifc-lite/sdk/headless';
import { ToolErrorCode, ToolExecutionError } from '../errors.js';
import { materialFallbackName } from '../material-naming.js';
import { sanitizeQuantitySetsForJson } from '../quantity-json.js';
import { buildSpatialTree } from '../spatial-tree.js';
import { READ_ONLY } from './annotations.js';
import type { Tool } from './types.js';
import { findByGlobalId, okResult, resolveGlobalIds, resolveModel } from './util.js';

export function resolveExpressId(m: ReturnType<typeof resolveModel>, input: Record<string, unknown>): number {
  if (typeof input.express_id === 'number') return input.express_id;
  if (typeof input.global_id === 'string') {
    const gid = input.global_id;
    const found = findByGlobalId(m, gid);
    if (found !== null) return found;
    throw new ToolExecutionError({
      code: ToolErrorCode.ENTITY_NOT_FOUND,
      message: `No entity with GlobalId '${gid}' in this model.`,
    });
  }
  throw new ToolExecutionError({
    code: ToolErrorCode.INVALID_INPUT,
    message: 'Provide either `global_id` or `express_id`.',
  });
}

export const getEntitiesBulk: Tool = {
  name: 'get_entities_bulk', title: 'Get entities in bulk', annotations: READ_ONLY,
  description: 'Batch version of get_entity. Up to 1000 IDs per call. Returns a map keyed by globalId, resolved the same way '
    + '`get_entity` resolves one: an entity this session created wins over a same-GlobalId entity in the file, and deleted '
    + 'entities are never returned. A GlobalId naming more than one entity is listed in `ambiguousGlobalIds`.',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      model_id: { type: 'string' },
      global_ids: { type: 'array', items: { type: 'string' }, maxItems: 1000 },
      express_ids: { type: 'array', items: { type: 'integer' }, maxItems: 1000 },
      include: {
        type: 'array',
        items: { type: 'string' },
        default: ['attributes'],
      },
    },
    additionalProperties: false,
  },
  handler(input, ctx) {
    const m = resolveModel(ctx, input.model_id as string | undefined);
    const include = new Set((input.include as string[] | undefined) ?? ['attributes']);
    // Reject oversized requests up front, before materializing the id list or
    // scanning the byType store for global_ids.
    const requestedCount =
      (Array.isArray(input.express_ids) ? input.express_ids.length : 0) +
      (Array.isArray(input.global_ids) ? input.global_ids.length : 0);
    if (requestedCount > 1000) {
      throw new ToolExecutionError({
        code: ToolErrorCode.INVALID_INPUT,
        message: 'Bulk call exceeds 1000 IDs.',
        hint: 'Page using `query_entities` with offset.',
      });
    }
    // Requested GlobalIds are resolved through the shared rule — queued entities
    // first, tombstoned ones never — so `entities[gid]` is the same entity
    // `get_entity(global_id: gid)` returns (#2015). It used to be whichever id
    // this loop happened to visit last, which is the parsed store's, so bulk and
    // single readback disagreed after a session duplicate.
    const carriers = Array.isArray(input.global_ids)
      ? resolveGlobalIds(m, input.global_ids as string[])
      : new Map<string, number[]>();

    const ids: number[] = [];
    const seenIds = new Set<number>();
    const pushId = (id: number): void => {
      if (seenIds.has(id)) return;
      seenIds.add(id);
      ids.push(id);
    };
    // GlobalId winners first: the map is keyed by GlobalId, so the value under a
    // key has to be the entity that key resolves to, even when the caller also
    // named a different entity by express id that happens to share it. The
    // displaced one is reported below rather than dropped in silence.
    for (const [, list] of carriers) pushId(list[0]);
    if (Array.isArray(input.express_ids)) for (const id of input.express_ids as number[]) pushId(id);

    if (ids.length > 1000) {
      throw new ToolExecutionError({
        code: ToolErrorCode.INVALID_INPUT,
        message: 'Bulk call exceeds 1000 entities.',
        hint: 'Page using `query_entities` with offset.',
      });
    }

    const entities: Record<string, unknown> = {};
    // Every live entity this call saw per GlobalId, so a key naming more than one is reported, not silently resolved.
    // resolveGlobalIds returns fresh ordered lists. Keep those lists intact
    // (including any repeated carriers) and index only contested keys.
    const byGlobalId = carriers;
    const membership = new Map<string, Set<number>>();
    for (const id of ids) {
      const ref = { modelId: m.id, expressId: id };
      const data = m.bim.entity(ref);
      if (!data) continue;
      // The map is keyed by GlobalId, so an entity without one has no key here.
      // Queued entities can lack one (#2014); keying them all on '' would let
      // one silently overwrite the rest. `get_entity(express_id)` reaches them.
      if (!data.globalId) continue;
      const known = byGlobalId.get(data.globalId);
      if (!known) byGlobalId.set(data.globalId, [id]);
      else if (known[0] !== id) {
        let seen = membership.get(data.globalId);
        if (!seen) {
          seen = new Set(known);
          membership.set(data.globalId, seen);
        }
        if (!seen.has(id)) {
          seen.add(id);
          known.push(id);
        }
      }
      // First write wins, and the first write is the resolved one.
      if (Object.prototype.hasOwnProperty.call(entities, data.globalId)) continue;
      const e: Record<string, unknown> = { ...data }; // identity only; attributes need their own call, like get_entity
      if (include.has('attributes')) e.attributes = m.bim.attributes(ref);
      if (include.has('properties')) e.properties = m.bim.properties(ref);
      if (include.has('quantities')) e.quantities = sanitizeQuantitySetsForJson(m.bim.quantities(ref));
      if (include.has('classifications')) e.classifications = m.bim.classifications(ref);
      if (include.has('materials')) e.materials = m.bim.materials(ref);
      entities[data.globalId] = e;
    }

    // A GlobalId is supposed to be unique and in practice is not. Returning one
    // of two without saying so is how this stayed hidden, and it is the same
    // refusal-to-guess `model_diff` makes when it reports `duplicated` groups
    // rather than pairing them.
    const ambiguous = [...byGlobalId]
      .filter(([globalId, list]) => list.length > 1 && globalId in entities)
      .map(([globalId, list]) => ({
        globalId,
        expressIds: list,
        returned: (entities[globalId] as { ref: { expressId: number } }).ref.expressId,
      }));

    const summary = `Resolved ${Object.keys(entities).length} entities.`
      + (ambiguous.length > 0 ? ` ${ambiguous.length} GlobalId(s) name more than one entity.` : '');
    return okResult(summary, {
      entities,
      ...(ambiguous.length > 0 ? { ambiguousGlobalIds: ambiguous } : {}),
      ...pendingMutationsField(pendingOverlay(m)),
    });
  },
};

export const spatialHierarchy: Tool = {
  name: 'spatial_hierarchy', title: 'Spatial hierarchy', annotations: READ_ONLY,
  description: 'Project → Site → Building → Storey → Space tree. Compact form by default (set `include_elements` to expand).',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      model_id: { type: 'string' },
      include_elements: { type: 'boolean', default: false, description: 'Include expressIds of contained elements per spatial node.' },
    },
    additionalProperties: false,
  },
  handler(input, ctx) {
    const m = resolveModel(ctx, input.model_id as string | undefined);
    const includeElements = (input.include_elements as boolean | undefined) ?? false;
    // One walk, shared with the `…/spatial-tree` resource (`spatial-tree.ts`):
    // aggregation-only children, a visited set so a cyclic file cannot hang the
    // server, and one rule for which IfcProject the tree hangs from.
    const tree = buildSpatialTree(m, { includeElements });
    return okResult(`Spatial hierarchy for '${m.name}'.`, { tree, ...pendingMutationsField(pendingOverlay(m)) });
  },
};

export const containmentChain: Tool = {
  name: 'containment_chain', title: 'Containment chain', annotations: READ_ONLY,
  description: 'For an entity, return its spatial containment chain from the entity up to the project root.',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      model_id: { type: 'string' },
      global_id: { type: 'string' },
      express_id: { type: 'integer' },
    },
    additionalProperties: false,
  },
  handler(input, ctx) {
    const m = resolveModel(ctx, input.model_id as string | undefined);
    const expressId = resolveExpressId(m, input);
    const ref = { modelId: m.id, expressId };
    const path = m.bim.path(ref);
    return okResult(`${path.length}-step containment path.`, {
      path: path.map((p) => ({ expressId: p.ref.expressId, globalId: p.globalId, type: p.type, name: p.name })),
      ...pendingMutationsField(pendingOverlay(m)),
    });
  },
};

export const relationships: Tool = {
  name: 'relationships', title: 'Entity relationships', annotations: READ_ONLY,
  description: 'Inbound and outbound relationships of an entity (voids, fills, groups, connections, …).',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      model_id: { type: 'string' },
      global_id: { type: 'string' },
      express_id: { type: 'integer' },
    },
    additionalProperties: false,
  },
  handler(input, ctx) {
    const m = resolveModel(ctx, input.model_id as string | undefined);
    const expressId = resolveExpressId(m, input);
    return okResult('Relationships', { ...m.bim.relationships({ modelId: m.id, expressId }) });
  },
};

export const propertiesUnique: Tool = {
  name: 'properties_unique', title: 'Unique property values', annotations: READ_ONLY,
  description: 'Unique values for a single property across a type set. Useful for filter UIs and stats.',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      model_id: { type: 'string' },
      type: { type: 'string' },
      pset: { type: 'string' },
      property: { type: 'string' },
    },
    required: ['type', 'pset', 'property'],
    additionalProperties: false,
  },
  handler(input, ctx) {
    const m = resolveModel(ctx, input.model_id as string | undefined);
    const type = input.type as string;
    const psetName = input.pset as string;
    const propName = input.property as string;
    const counts = new Map<string, number>();
    let total = 0;
    for (const e of m.bim.query().byType(type).toArray()) {
      const v = m.bim.property(e.ref, psetName, propName);
      const key = v == null ? '(missing)' : String(v);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      total++;
    }
    const values = Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([value, count]) => ({ value, count }));
    // Rich text content so MCP clients that only forward content[].text to the
    // model still get the actual histogram, not just the count.
    const head = `${values.length} unique value(s) for ${type}.${psetName}.${propName} across ${total} entit${total === 1 ? 'y' : 'ies'}:`;
    const lines = values.slice(0, 50).map((v) => `  • ${v.value} — ${v.count}`);
    if (values.length > 50) lines.push(`  • … +${values.length - 50} more`);
    return okResult([head, ...lines].join('\n'), { values, total, ...pendingMutationsField(pendingOverlay(m)) });
  },
};

export const materialsList: Tool = {
  name: 'materials_list', title: 'List materials', annotations: READ_ONLY,
  description: 'All materials present in the model with usage counts.',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: { model_id: { type: 'string' } },
    additionalProperties: false,
  },
  handler(input, ctx) {
    const m = resolveModel(ctx, input.model_id as string | undefined);
    const counts = new Map<string, number>();
    for (const e of m.bim.query().toArray()) {
      const mat = m.bim.materials(e.ref);
      if (!mat) continue;
      const key = materialFallbackName(mat) ?? '(unnamed)';
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const list = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count }));
    const head = `${list.length} distinct material(s) in use:`;
    const lines = list.slice(0, 50).map((m) => `  • ${m.name} — ${m.count}`);
    if (list.length > 50) lines.push(`  • … +${list.length - 50} more`);
    return okResult([head, ...lines].join('\n'), { materials: list, ...pendingMutationsField(pendingOverlay(m)) });
  },
};

export const classificationsList: Tool = {
  name: 'classifications_list', title: 'List classifications', annotations: READ_ONLY,
  description: 'All classification references in the model with usage counts.',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: { model_id: { type: 'string' } },
    additionalProperties: false,
  },
  handler(input, ctx) {
    const m = resolveModel(ctx, input.model_id as string | undefined);
    const counts = new Map<string, number>();
    for (const e of m.bim.query().toArray()) {
      for (const c of m.bim.classifications(e.ref)) {
        const key = `${c.system ?? '?'}:${c.identification ?? c.name ?? '?'}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    const list = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]).map(([key, count]) => ({ key, count }));
    const head = `${list.length} distinct classification reference(s):`;
    const lines = list.slice(0, 50).map((c) => `  • ${c.key} — ${c.count}`);
    if (list.length > 50) lines.push(`  • … +${list.length - 50} more`);
    return okResult([head, ...lines].join('\n'), { classifications: list, ...pendingMutationsField(pendingOverlay(m)) });
  },
};

export const units: Tool = {
  name: 'units', title: 'Model units', annotations: READ_ONLY,
  description: 'Length unit scale (factor that converts stored lengths to meters) and other unit metadata.',
  scope: 'read',
  inputSchema: { type: 'object', properties: { model_id: { type: 'string' } }, additionalProperties: false },
  handler(input, ctx) {
    const m = resolveModel(ctx, input.model_id as string | undefined);
    const scale = m.store.source && m.store.entityIndex
      ? extractLengthUnitScale(m.store.source, m.store.entityIndex)
      : 1.0;
    return okResult(`Length unit scale: ${scale} (lengths × ${scale} → meters).`, { lengthUnitScale: scale });
  },
};
