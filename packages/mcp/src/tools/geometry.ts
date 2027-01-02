/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Geometry tools (spec §7.3).
 *
 * v0.1 strategy: serve the cheap, accurate values that come straight off
 * IfcElementQuantity (volume, area), and surface a UNSUPPORTED_OPERATION
 * with a useful hint for tools that need WASM-driven mesh tessellation
 * (geometry_get, raycast). Clash detection has moved to clash.ts, which
 * meshes headlessly via @ifc-lite/geometry. When `@ifc-lite/wasm` lands in
 * the MCP container we wire geometry_get/raycast in here too.
 */

import { QuantityType } from '@ifc-lite/data';
import { EntityNode } from '@ifc-lite/query';
import { extractProjectUnits, resolveOwningIfcProjectId, type IfcDataStore, type ProjectUnits } from '@ifc-lite/parser';
import type { Tool } from './types.js';
import { okResult, resolveModel, resolveGlobalIds } from './util.js';
import { ToolErrorCode, ToolExecutionError } from '../errors.js';
import { READ_ONLY } from './annotations.js';

/**
 * Resolve the file-declared display symbol for a unit-type (e.g. VOLUMEUNIT),
 * falling back to the SI default when the store has no source buffer or the
 * file declares no such unit. `null` when it declares one that cannot be read:
 * the number is in that unit, not in SI (#14926). Memoised per project so repeated tool calls don't
 * re-walk the IfcUnitAssignment. Canonical resolver lives in @ifc-lite/parser
 * (mirror of rust/core/src/project_units), issue #1573.
 */
const projectUnitsCache = new WeakMap<object, Map<number | undefined, ProjectUnits>>();
interface ResolvedProjectUnit {
  symbol: string;
  siScale: number;
}
/** The units of one project of the file, the first when `projectId` is left out. */
function unitsOfProject(store: IfcDataStore, projectId?: number): ProjectUnits {
  let byProject = projectUnitsCache.get(store);
  if (!byProject) projectUnitsCache.set(store, byProject = new Map());
  let units = byProject.get(projectId);
  if (!units) byProject.set(projectId, units = extractProjectUnits(store.source, store.entityIndex, projectId));
  return units;
}
function projectUnit(store: IfcDataStore, unitType: string, fallback: string): ResolvedProjectUnit | null {
  if (!store.source?.length || !store.entityIndex) return { symbol: fallback, siScale: 1 };
  const resolved = unitsOfProject(store).unitForType(unitType, fallback);
  return resolved ? { symbol: resolved.symbol, siScale: resolved.siScale } : null;
}

/**
 * SI factor of a number of `expressId` without a unit of its own, where it belongs to another project of the file than
 * the first (#14634): `NaN` when that project's unit cannot be read. Undefined when it is in the reported unit already,
 * which also goes for a kind left out by a project without a length unit, as in `ProjectUnits.withFileUnits`.
 */
function firstProjectId(store: IfcDataStore): number | undefined {
  // @raw-entity-enumeration-ok the first project of the parsed file is the one whose unit is reported
  const ids = store.entityIndex.byType.get('IFCPROJECT') ?? [];
  if (ids.length <= 1) return ids[0];
  // @raw-entity-enumeration-ok immutable source byteOffset of a parsed IfcProject; file position is not a live-session mutation
  let best = ids[0], bestOff = store.entityIndex.byId.get(best)?.byteOffset ?? Infinity;
  for (let i = 1; i < ids.length; i++) {
    // @raw-entity-enumeration-ok immutable source byteOffset while choosing the earliest IfcProject in the file
    const off = store.entityIndex.byId.get(ids[i])?.byteOffset ?? Infinity;
    if (off < bestOff) { bestOff = off; best = ids[i]; }
  }
  return best;
}

function otherProjectScale(store: IfcDataStore, unitType: string, fallback: string, expressId: number): number | undefined {
  if (!store.source?.length || !store.entityIndex) return undefined;
  const owner = resolveOwningIfcProjectId(store.entityIndex, store.relationships, expressId);
  if (owner === undefined || owner === firstProjectId(store)) return undefined;
  const units = unitsOfProject(store, owner);
  if (units.isOmitted('LENGTHUNIT') && units.isOmitted(unitType)) return undefined;
  return units.unitForType(unitType, fallback)?.siScale ?? Number.NaN;
}

type QuantityConversion = { kind: 'ok'; value: number } | { kind: 'unconvertible' };

function quantityInTargetUnit(
  q: { value: number; explicitUnitSiScale?: number; explicitUnitUnresolved?: boolean },
  target: ResolvedProjectUnit | null,
  otherProject: number | undefined,
): QuantityConversion {
  if (q.explicitUnitUnresolved || !Number.isFinite(q.value)) return { kind: 'unconvertible' };
  const siScale = q.explicitUnitSiScale ?? otherProject;
  if (siScale !== undefined) {
    if (
      !target || !(target.siScale > 0) || !Number.isFinite(target.siScale)
      || !(siScale > 0) || !Number.isFinite(siScale)
    ) {
      return { kind: 'unconvertible' };
    }
    const converted = q.value * (siScale / target.siScale);
    if (!Number.isFinite(converted)) return { kind: 'unconvertible' };
    return { kind: 'ok', value: converted };
  }
  return { kind: 'ok', value: q.value };
}

function addFiniteTotal(total: number | null, value: number): number | null {
  if (total === null) return null;
  const next = total + value;
  return Number.isFinite(next) ? next : null;
}

function formatTotal(total: number | null, unit: string | null): string {
  if (total === null) return `overflow (${unit ?? UNIT_NOT_KNOWN})`;
  return `${total.toFixed(3)} ${unit ?? UNIT_NOT_KNOWN}`;
}

function unconvertibleNote(count: number, noun: string): string {
  if (count <= 0) return '';
  return ` (${count} more ${count === 1 ? 'has' : 'have'} ${noun} in a unit that cannot be converted)`;
}

const UNIT_NOT_KNOWN = '(in a unit that the file declares but that cannot be read)';

function resolveExpressIds(m: ReturnType<typeof resolveModel>, input: Record<string, unknown>): number[] {
  const ids: number[] = [];
  if (Array.isArray(input.express_ids)) ids.push(...(input.express_ids as number[]));
  if (typeof input.express_id === 'number') ids.push(input.express_id);
  // GlobalId resolution goes through the overlay-aware helper so an
  // entity this session created (`entity_create`) or removed
  // (`entity_delete`) resolves identically here to `get_entity` /
  // `query_entities` / `bsdd_match` — the one-resolution-rule invariant
  // documented at resolveGlobalIds (#2014/#2015). A raw store scan
  // (the previous behaviour) neither saw queued creates nor excluded
  // queued deletes, so a session-created wall's GlobalId came back
  // "no entity matched" here while every other tool already saw it.
  const globalIds: string[] = [];
  if (typeof input.global_id === 'string') globalIds.push(input.global_id);
  if (Array.isArray(input.global_ids)) globalIds.push(...(input.global_ids as string[]));
  if (globalIds.length > 0) {
    const carriers = resolveGlobalIds(m, globalIds);
    for (const gid of globalIds) {
      const found = carriers.get(gid);
      if (found) ids.push(...found);
    }
  }
  return ids;
}

const geometryGet: Tool = {
  name: 'geometry_get', title: 'Get mesh geometry', annotations: READ_ONLY,
  description: 'Mesh data (positions, indices, normals) for an entity selection. Requires the WASM geometry pipeline; returns UNSUPPORTED_OPERATION when the server runs without it.',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      model_id: { type: 'string' },
      global_id: { type: 'string' },
      express_id: { type: 'integer' },
      global_ids: { type: 'array', items: { type: 'string' } },
      express_ids: { type: 'array', items: { type: 'integer' } },
      format: { type: 'string', enum: ['json', 'gltf'], default: 'json' },
    },
    additionalProperties: false,
  },
  handler() {
    // The geometry tessellation pipeline lives in @ifc-lite/wasm and is
    // browser-shaped today. v0.1 surfaces a clear refusal so agents can
    // pick a different path (geometry_bbox / geometry_volume).
    throw new ToolExecutionError({
      code: ToolErrorCode.UNSUPPORTED_OPERATION,
      message: 'geometry_get requires the WASM geometry pipeline, which is not loaded in this MCP build.',
      hint: 'Use geometry_bbox / geometry_volume / geometry_area for quantity-based answers, or run the server with the geometry profile (planned for v0.2).',
    });
  },
};

const geometryBbox: Tool = {
  name: 'geometry_bbox', title: 'Bounding box', annotations: READ_ONLY,
  description: 'Axis-aligned bounding box for one or many entities, computed from IfcElementQuantity values when available. All sizes are in the file length unit that the response `unit` field names.',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      model_id: { type: 'string' },
      global_id: { type: 'string' },
      express_id: { type: 'integer' },
      global_ids: { type: 'array', items: { type: 'string' } },
      express_ids: { type: 'array', items: { type: 'integer' } },
    },
    additionalProperties: false,
  },
  handler(input, ctx) {
    const m = resolveModel(ctx, input.model_id as string | undefined);
    const ids = resolveExpressIds(m, input);
    if (ids.length === 0) {
      throw new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message: 'Provide an entity selector.' });
    }
    const target = projectUnit(m.store, 'LENGTHUNIT', 'm');
    const unconvertibleExpressIds: number[] = [];
    const boxes: Array<{ expressId: number; bbox: { width?: number; height?: number; length?: number } | null; unconvertible?: true }> = [];
    for (const id of ids) {
      const node = new EntityNode(m.store, id);
      const qsets = node.quantities();
      let length: number | undefined;
      let width: number | undefined;
      let height: number | undefined;
      let unconvertible = false;
      const otherProject = otherProjectScale(m.store, 'LENGTHUNIT', 'm', id);
      for (const qset of qsets) {
        for (const q of qset.quantities) {
          const side = /^(?:Gross)?(Length|Width|Height)$/.exec(q.name)?.[1];
          if (!side) continue;
          const converted = quantityInTargetUnit(q, target, otherProject);
          if (converted.kind === 'unconvertible') { unconvertible = true; continue; }
          if (side === 'Length') length = converted.value;
          else if (side === 'Width') width = converted.value;
          else height = converted.value;
        }
      }
      const bbox = (length || width || height)
        ? { length: length ?? null, width: width ?? null, height: height ?? null }
        : null;
      if (unconvertible) unconvertibleExpressIds.push(id);
      boxes.push({
        expressId: id, bbox: bbox as { width?: number; height?: number; length?: number } | null,
        ...(unconvertible ? { unconvertible: true as const } : {}),
      });
    }
    const withData = boxes.filter((b) => b.bbox).length;
    return okResult(
      `Read ${withData}/${boxes.length} bounding boxes from quantity sets, in ${target?.symbol ?? UNIT_NOT_KNOWN}`
        + `${unconvertibleNote(unconvertibleExpressIds.length, 'a size')}.`,
      {
        boxes, missing: boxes.length - withData, unit: target?.symbol ?? null,
        ...(unconvertibleExpressIds.length ? { unconvertible: unconvertibleExpressIds.length, unconvertibleExpressIds } : {}),
      },
    );
  },
};

const geometryVolume: Tool = {
  name: 'geometry_volume', title: 'Element volume', annotations: READ_ONLY,
  description: 'Element volume (in the file volume unit, typically m³) read from IfcElementQuantity. Returns null per entity when no quantity is present; the response `unit` field reports the resolved symbol.',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      model_id: { type: 'string' },
      global_id: { type: 'string' },
      express_id: { type: 'integer' },
      global_ids: { type: 'array', items: { type: 'string' } },
      express_ids: { type: 'array', items: { type: 'integer' } },
    },
    additionalProperties: false,
  },
  handler(input, ctx) {
    const m = resolveModel(ctx, input.model_id as string | undefined);
    const ids = resolveExpressIds(m, input);
    const target = projectUnit(m.store, 'VOLUMEUNIT', 'm³');
    const unit = target?.symbol ?? null;
    const results: Array<{ expressId: number; volume: number | null; unconvertible?: true }> = [];
    let total: number | null = 0;
    let counted = 0;
    const unconvertibleExpressIds: number[] = [];
    for (const id of ids) {
      const node = new EntityNode(m.store, id);
      const qsets = node.quantities();
      let volume: number | null = null;
      let rowUnconvertible = false;
      outer: for (const qset of qsets) {
        for (const q of qset.quantities) {
          if (q.type === QuantityType.Volume && /Volume$/i.test(q.name)) {
            const converted = quantityInTargetUnit(q, target, otherProjectScale(m.store, 'VOLUMEUNIT', 'm³', id));
            if (converted.kind === 'ok') volume = converted.value;
            else {
              rowUnconvertible = true;
              unconvertibleExpressIds.push(id);
            }
            break outer;
          }
        }
      }
      if (volume != null) { total = addFiniteTotal(total, volume); counted++; }
      results.push(rowUnconvertible ? { expressId: id, volume: null, unconvertible: true } : { expressId: id, volume });
    }
    return okResult(
      `${counted}/${results.length} entities reported a volume; total = ${formatTotal(total, unit)}${unconvertibleNote(unconvertibleExpressIds.length, 'a volume')}.`,
      {
        total,
        counted,
        ...(unconvertibleExpressIds.length > 0 ? { unconvertible: unconvertibleExpressIds.length, unconvertibleExpressIds } : {}),
        results,
        unit,
      },
    );
  },
};

const geometryArea: Tool = {
  name: 'geometry_area', title: 'Element area', annotations: READ_ONLY,
  description: 'Element surface area (in the file area unit, typically m²) read from IfcElementQuantity. The response `unit` field reports the resolved symbol.',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      model_id: { type: 'string' },
      global_id: { type: 'string' },
      express_id: { type: 'integer' },
      global_ids: { type: 'array', items: { type: 'string' } },
      express_ids: { type: 'array', items: { type: 'integer' } },
    },
    additionalProperties: false,
  },
  handler(input, ctx) {
    const m = resolveModel(ctx, input.model_id as string | undefined);
    const ids = resolveExpressIds(m, input);
    const target = projectUnit(m.store, 'AREAUNIT', 'm²');
    const unit = target?.symbol ?? null;
    const results: Array<{ expressId: number; area: number | null; unconvertible?: true }> = [];
    let total: number | null = 0;
    let counted = 0;
    const unconvertibleExpressIds: number[] = [];
    for (const id of ids) {
      const node = new EntityNode(m.store, id);
      const qsets = node.quantities();
      let area: number | null = null;
      let rowUnconvertible = false;
      outer: for (const qset of qsets) {
        for (const q of qset.quantities) {
          if (q.type === QuantityType.Area && /(GrossSideArea|GrossArea|NetArea|Area)$/i.test(q.name)) {
            const converted = quantityInTargetUnit(q, target, otherProjectScale(m.store, 'AREAUNIT', 'm²', id));
            if (converted.kind === 'ok') area = converted.value;
            else {
              rowUnconvertible = true;
              unconvertibleExpressIds.push(id);
            }
            break outer;
          }
        }
      }
      if (area != null) { total = addFiniteTotal(total, area); counted++; }
      results.push(rowUnconvertible ? { expressId: id, area: null, unconvertible: true } : { expressId: id, area });
    }
    return okResult(
      `${counted}/${results.length} entities reported an area; total = ${formatTotal(total, unit)}${unconvertibleNote(unconvertibleExpressIds.length, 'an area')}.`,
      {
        total,
        counted,
        ...(unconvertibleExpressIds.length > 0 ? { unconvertible: unconvertibleExpressIds.length, unconvertibleExpressIds } : {}),
        results,
        unit,
      },
    );
  },
};

const raycast: Tool = {
  name: 'raycast', title: 'Raycast', annotations: READ_ONLY,
  description: 'Cast a world-space ray against the model. Requires the WASM geometry pipeline.',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      model_id: { type: 'string' },
      origin: { type: 'array', items: { type: 'number' } },
      direction: { type: 'array', items: { type: 'number' } },
    },
    required: ['origin', 'direction'],
    additionalProperties: false,
  },
  handler() {
    throw new ToolExecutionError({
      code: ToolErrorCode.UNSUPPORTED_OPERATION,
      message: 'raycast requires the WASM geometry pipeline (planned for v0.2).',
    });
  },
};

export const geometryTools: Tool[] = [
  geometryGet,
  geometryBbox,
  geometryVolume,
  geometryArea,
  raycast,
];
