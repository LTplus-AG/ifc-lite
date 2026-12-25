/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  analyzeDoorTopology,
  findDoorTopologyRoute,
  analyzeSpatialTopology,
  findSpatialTopologyRoute,
  type DoorTopologyEvidence,
  type DoorTopologyGraph,
  type DoorTopologyRoute,
  type SpatialTopologyGraph,
  type SpatialTopologyRoute,
} from '@ifc-lite/sdk';
import type { LoadedModel } from '../context.js';
import { ToolErrorCode, ToolExecutionError } from '../errors.js';
import { withIfcBytes } from './export-source.js';
import type { Tool } from './types.js';
import { fmtCount, okResult, resolveModel } from './util.js';

const expressId = { type: 'integer', minimum: 1, maximum: 0xffff_ffff };
const MAX_CACHED_ROUTES = 32;

interface TopologyCacheEntry {
  readonly store: LoadedModel['store'];
  readonly source: LoadedModel['store']['source'];
  readonly pending: boolean;
  readonly rev: number;
  doorGraph?: DoorTopologyGraph;
  spatialGraph?: SpatialTopologyGraph;
  readonly doorRoutes: Map<string, DoorTopologyRoute>;
  readonly spatialRoutes: Map<string, SpatialTopologyRoute>;
}

/**
 * Per-model topology cache (same WeakMap pattern as `clash.ts`): drops with
 * the `LoadedModel` on unload/reload and invalidates whenever the store,
 * source, pending state, or mutation revision changes.
 */
const topologyCache = new WeakMap<LoadedModel, TopologyCacheEntry>();

function topologyCacheEntry(model: LoadedModel): TopologyCacheEntry | null {
  const pending = model.backend.hasPendingChanges();
  if (!pending && model.store.source.byteLength === 0) return null;
  const view = model.backend.getMutationView();
  if (pending && !view) return null;
  const rev = view?.getMutationRevision() ?? 0;
  const hit = topologyCache.get(model);
  if (hit && hit.store === model.store && hit.source === model.store.source && hit.pending === pending && hit.rev === rev) {
    return hit;
  }
  const fresh: TopologyCacheEntry = {
    store: model.store,
    source: model.store.source,
    pending,
    rev,
    doorRoutes: new Map(),
    spatialRoutes: new Map(),
  };
  topologyCache.set(model, fresh);
  return fresh;
}

function entryStillCurrent(model: LoadedModel, entry: TopologyCacheEntry | null): entry is TopologyCacheEntry {
  if (!entry) return false;
  return topologyCache.get(model) === entry
    && model.store === entry.store
    && model.store.source === entry.source
    && model.backend.hasPendingChanges() === entry.pending
    && (model.backend.getMutationView()?.getMutationRevision() ?? 0) === entry.rev;
}

function rememberRoute<T>(cache: Map<string, T>, key: string, value: T): void {
  if (cache.size >= MAX_CACHED_ROUTES && !cache.has(key)) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

async function cachedDoorGraph(model: LoadedModel): Promise<DoorTopologyGraph> {
  const entry = topologyCacheEntry(model);
  if (entry?.doorGraph) return entry.doorGraph;
  const graph = await withIfcBytes(model, analyzeDoorTopology);
  if (entryStillCurrent(model, entry)) entry.doorGraph = graph;
  return graph;
}

async function cachedSpatialGraph(model: LoadedModel): Promise<SpatialTopologyGraph> {
  const entry = topologyCacheEntry(model);
  if (entry?.spatialGraph) return entry.spatialGraph;
  const graph = await withIfcBytes(model, analyzeSpatialTopology);
  if (entryStillCurrent(model, entry)) entry.spatialGraph = graph;
  return graph;
}

async function cachedDoorRoute(model: LoadedModel, from: number, to: number): Promise<DoorTopologyRoute> {
  const key = `${from}:${to}`;
  const entry = topologyCacheEntry(model);
  const hit = entry?.doorRoutes.get(key);
  if (hit) return hit;
  const route = await withIfcBytes(model, (bytes) => findDoorTopologyRoute(bytes, from, to));
  if (entryStillCurrent(model, entry)) rememberRoute(entry.doorRoutes, key, route);
  return route;
}

async function cachedSpatialRoute(model: LoadedModel, from: number, to: number): Promise<SpatialTopologyRoute> {
  const key = `${from}:${to}`;
  const entry = topologyCacheEntry(model);
  const hit = entry?.spatialRoutes.get(key);
  if (hit) return hit;
  const route = await withIfcBytes(model, (bytes) => findSpatialTopologyRoute(bytes, from, to));
  if (entryStillCurrent(model, entry)) rememberRoute(entry.spatialRoutes, key, route);
  return route;
}

export const doorTopologyTool: Tool = {
  name: 'model_door_topology',
  title: 'Analyze door topology',
  description: 'Page door evidence for a STEP model or find a route between two spaces. Enable spatial evidence for sampled occupancy, shared walls, stairs and ramps.',
  scope: 'read',
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: {
    type: 'object',
    properties: {
      spatial: { type: 'boolean', description: 'Include spatial evidence and vertical connectors.' },
      model_id: { type: 'string', description: 'Loaded model ID. Optional when only one model is loaded.' },
      from_space: { ...expressId, description: 'Source IfcSpace EXPRESS ID.' },
      to_space: { ...expressId, description: 'Destination IfcSpace EXPRESS ID.' },
      door: { ...expressId, description: 'IfcDoor EXPRESS ID, passed alone. Returns that door with every authored boundary.' },
      offset: { type: 'integer', minimum: 0, maximum: 0xffff_ffff, description: 'Zero-based page offset.' },
      limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum items per returned list. Defaults to 25.' },
    },
    additionalProperties: false,
  },
  outputSchema: { type: 'object' },
  async handler(input, ctx) {
    const model = resolveModel(ctx, input.model_id as string | undefined);
    const from = input.from_space as number | undefined;
    const to = input.to_space as number | undefined;
    if ((from === undefined) !== (to === undefined)) {
      throw new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message: 'Provide both from_space and to_space for routing.' });
    }
    const doorId = input.door as number | undefined;
    if (doorId !== undefined) {
      if (from !== undefined || input.spatial !== undefined || input.offset !== undefined || input.limit !== undefined) {
        throw new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message: 'Pass door alone: it returns that door with every authored boundary.' });
      }
      const graph = await cachedDoorGraph(model);
      const door = graph.doors.find((row) => row.door === doorId);
      if (!door) {
        throw new ToolExecutionError({ code: ToolErrorCode.ENTITY_NOT_FOUND, message: `#${doorId} has no door evidence in ${model.name}.` });
      }
      return okResult(`Door #${doorId} with ${fmtCount(door.authored_boundaries.length, 'authored boundary', 'authored boundaries')}.`, {
        door: cloneDoorEvidence(door),
      });
    }
    const offset = (input.offset as number | undefined) ?? 0;
    const limit = (input.limit as number | undefined) ?? 25;
    const end = offset + limit;
    if (input.spatial === true) {
      if (from !== undefined && to !== undefined) {
        const route = await cachedSpatialRoute(model, from, to);
        if (route.status === 'no_known_route' && route.work_limit_reached) {
          return okResult('No known route. Spatial analysis reached its work limit.', { ...route });
        }
        if (route.status !== 'found') return okResult('No route returned.', { ...route });
        const workLimit = route.work_limit_reached
          ? ' Spatial analysis reached its work limit, so a shorter route may exist.'
          : '';
        return okResult(`Route through ${route.connectors.length} connectors.${workLimit}`, {
          status: route.status,
          spaces: route.spaces.slice(offset, end + 1),
          connectors: route.connectors.slice(offset, end),
          total_connectors: route.connectors.length,
          work_limit_reached: route.work_limit_reached,
          next_offset: end < route.connectors.length ? end : null,
        });
      }
      const graph = await cachedSpatialGraph(model);
      const total = Math.max(graph.doors.spaces.length, graph.doors.doors.length,
        graph.doors.unavailable_spaces.length, graph.occupancy.length,
        graph.shared_walls.length, graph.circulation.length);
      return okResult(`Spatial evidence for ${model.name}.`, {
        ...doorPage(graph.doors, offset, end),
        occupancy: graph.occupancy.slice(offset, end).map((row) => ({ ...row })),
        shared_walls: graph.shared_walls.slice(offset, end).map((row) => ({
          wall: row.wall,
          spaces: [...row.spaces] as [number, number],
        })),
        circulation: graph.circulation.slice(offset, end).map((row) => ({ ...row })),
        work_limit_reached: graph.work_limit_reached,
        next_offset: end < total ? end : null,
      });
    }
    if (from !== undefined && to !== undefined) {
      const route = await cachedDoorRoute(model, from, to);
      if (route.status === 'no_known_route' && route.work_limit_reached) {
        return okResult('No known route. Door analysis reached its work limit.', { ...route });
      }
      if (route.status !== 'found') return okResult('No route returned.', { ...route });
      const spaces = route.spaces.slice(offset, end + 1);
      const doors = route.doors.slice(offset, end);
      const summary = `Route through ${route.doors.length} doors.`;
      const workLimit = route.work_limit_reached
        ? ' Door analysis reached its work limit, so a shorter route may exist.'
        : '';
      return okResult(summary + workLimit, {
        status: route.status, spaces, doors, total_doors: route.doors.length,
        work_limit_reached: route.work_limit_reached,
        next_offset: end < route.doors.length ? end : null,
      });
    }
    const graph = await cachedDoorGraph(model);
    const total = Math.max(graph.spaces.length, graph.doors.length, graph.unavailable_spaces.length);
    return okResult(`Door evidence for ${model.name}.`, {
      ...doorPage(graph, offset, end),
      next_offset: end < total ? end : null,
    });
  },
};

function cloneDoorEvidence(door: DoorTopologyEvidence) {
  return {
    ...door,
    spaces: door.spaces ? ([...door.spaces] as [number, number]) : null,
    sides: door.sides ? ([...door.sides] as [number | null, number | null]) : null,
    authored_boundaries: door.authored_boundaries.map((b) => ({ ...b })),
    authored_boundary_count: door.authored_boundaries.length,
  };
}

function doorPage(graph: DoorTopologyGraph, offset: number, end: number) {
  return {
    spaces: graph.spaces.slice(offset, end),
    doors: graph.doors.slice(offset, end).map(({ authored_boundaries, ...door }) => ({
      ...door,
      spaces: door.spaces ? ([...door.spaces] as [number, number]) : null,
      sides: door.sides ? ([...door.sides] as [number | null, number | null]) : null,
      authored_boundaries: authored_boundaries.slice(0, end - offset).map((b) => ({ ...b })),
      authored_boundary_count: authored_boundaries.length,
    })),
    unavailable_spaces: graph.unavailable_spaces.slice(offset, end),
    total_doors: graph.doors.length,
    total_spaces: graph.spaces.length,
  };
}
