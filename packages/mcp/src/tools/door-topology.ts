/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { analyzeDoorTopology, findDoorTopologyRoute, analyzeSpatialTopology, findSpatialTopologyRoute, type DoorTopologyGraph } from '@ifc-lite/sdk';
import { ToolErrorCode, ToolExecutionError } from '../errors.js';
import { withIfcBytes } from './export-source.js';
import type { Tool } from './types.js';
import { fmtCount, okResult, resolveModel } from './util.js';

const expressId = { type: 'integer', minimum: 1, maximum: 0xffff_ffff };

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
      const graph = await withIfcBytes(model, analyzeDoorTopology);
      const door = graph.doors.find((row) => row.door === doorId);
      if (!door) {
        throw new ToolExecutionError({ code: ToolErrorCode.ENTITY_NOT_FOUND, message: `#${doorId} has no door evidence in ${model.name}.` });
      }
      return okResult(`Door #${doorId} with ${fmtCount(door.authored_boundaries.length, 'authored boundary', 'authored boundaries')}.`, {
        door: { ...door, authored_boundary_count: door.authored_boundaries.length },
      });
    }
    const offset = (input.offset as number | undefined) ?? 0;
    const limit = (input.limit as number | undefined) ?? 25;
    const end = offset + limit;
    if (input.spatial === true) {
      if (from !== undefined && to !== undefined) {
        const route = await withIfcBytes(model, (bytes) => findSpatialTopologyRoute(bytes, from, to));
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
      const graph = await withIfcBytes(model, analyzeSpatialTopology);
      const total = Math.max(graph.doors.spaces.length, graph.doors.doors.length,
        graph.doors.unavailable_spaces.length, graph.occupancy.length,
        graph.shared_walls.length, graph.circulation.length);
      return okResult(`Spatial evidence for ${model.name}.`, {
        ...doorPage(graph.doors, offset, end),
        occupancy: graph.occupancy.slice(offset, end),
        shared_walls: graph.shared_walls.slice(offset, end),
        circulation: graph.circulation.slice(offset, end),
        work_limit_reached: graph.work_limit_reached,
        next_offset: end < total ? end : null,
      });
    }
    if (from !== undefined && to !== undefined) {
      const route = await withIfcBytes(model, (bytes) => findDoorTopologyRoute(bytes, from, to));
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
    const graph = await withIfcBytes(model, analyzeDoorTopology);
    const total = Math.max(graph.spaces.length, graph.doors.length, graph.unavailable_spaces.length);
    return okResult(`Door evidence for ${model.name}.`, {
      ...doorPage(graph, offset, end),
      next_offset: end < total ? end : null,
    });
  },
};

function doorPage(graph: DoorTopologyGraph, offset: number, end: number) {
  return {
    spaces: graph.spaces.slice(offset, end),
    doors: graph.doors.slice(offset, end).map(({ authored_boundaries, ...door }) => ({
      ...door,
      authored_boundaries: authored_boundaries.slice(0, end - offset),
      authored_boundary_count: authored_boundaries.length,
    })),
    unavailable_spaces: graph.unavailable_spaces.slice(offset, end),
    total_doors: graph.doors.length,
    total_spaces: graph.spaces.length,
  };
}
