/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { analyzeDoorTopology, findDoorTopologyRoute } from '@ifc-lite/sdk';
import { ToolErrorCode, ToolExecutionError } from '../errors.js';
import { withIfcBytes } from './export-source.js';
import type { Tool } from './types.js';
import { okResult, resolveModel } from './util.js';

const spaceId = { type: 'integer', minimum: 1, maximum: 0xffff_ffff };

export const doorTopologyTool: Tool = {
  name: 'model_door_topology',
  title: 'Analyze door topology',
  description: 'Page inferred and authored door-to-space evidence for a STEP model. Provide both space IDs to find a minimum-door route in the known graph. Routes describe adjacency, not walking distance or egress.',
  scope: 'read',
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: {
    type: 'object',
    properties: {
      model_id: { type: 'string', description: 'Loaded model ID. Defaults to the active model.' },
      from_space: { ...spaceId, description: 'Source IfcSpace EXPRESS ID.' },
      to_space: { ...spaceId, description: 'Destination IfcSpace EXPRESS ID.' },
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
    const offset = (input.offset as number | undefined) ?? 0;
    const limit = (input.limit as number | undefined) ?? 25;
    const end = offset + limit;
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
      spaces: graph.spaces.slice(offset, end),
      doors: graph.doors.slice(offset, end).map(({ authored_boundaries, ...door }) => ({
        ...door,
        authored_boundaries: authored_boundaries.slice(0, limit),
        authored_boundary_count: authored_boundaries.length,
      })),
      unavailable_spaces: graph.unavailable_spaces.slice(offset, end),
      total_doors: graph.doors.length,
      total_spaces: graph.spaces.length,
      next_offset: end < total ? end : null,
    });
  },
};
