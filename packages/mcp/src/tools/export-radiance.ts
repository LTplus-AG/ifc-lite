/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * MCP tool for Radiance daylight model export (`export_radiance`).
 */

import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  exportRadianceFromIfc,
  packRadianceBundle,
  RadianceExportError,
  type RadianceSkyType,
} from '@ifc-lite/export';
import { ToolErrorCode, ToolExecutionError } from '../errors.js';
import { resolveSafePath } from '../safe-path.js';
import { FILE_WRITE } from './annotations.js';
import { withIfcBytes } from './export-source.js';
import { writeTransformOutput } from './transform-schema.js';
import type { Tool } from './types.js';
import { fmtInt, resolveModel } from './util.js';

export const exportRadianceTool: Tool = {
  name: 'export_radiance',
  title: 'Export Radiance Daylight Model',
  annotations: FILE_WRITE,
  scope: 'export',
  description:
    'Export the model for daylight simulation as a Radiance ZIP bundle containing materials.rad, geometry.rad, glazing.rad, sky.rad, scene.rif, and per-space grids/*.pts sensor grids.',
  inputSchema: {
    type: 'object',
    properties: {
      model_id: { type: 'string' },
      file_path: { type: 'string', description: 'Output .zip path for the Radiance bundle.' },
      name: { type: 'string' },
      latitude: { type: 'number', minimum: -90, maximum: 90 },
      longitude: { type: 'number', minimum: -180, maximum: 180 },
      elevation: { type: 'number' },
      date: { type: 'string', description: 'Simulation UTC timestamp in ISO-8601 format (explicit Z or ±HH:MM timezone required).' },
      sky_type: {
        type: 'string',
        enum: ['cie-clear', 'cie-overcast', 'uniform'],
        description: 'Default cie-clear. uniform requires horizontal_illuminance. The CIE intermediate sky is not supported.',
      },
      turbidity: {
        type: 'number',
        minimum: 1.5,
        maximum: 8.5,
        description:
          'Linke turbidity, cie-clear only (default 3), on the original Kasten scale. The direct sun is an extrapolation outside 2.01 to 5.56, a range derived from the aerosol limit of Molineaux et al. 1995.',
      },
      horizontal_illuminance: {
        type: 'number',
        exclusiveMinimum: 0,
        description: 'Horizontal illuminance in lux; required for the uniform sky, refused for others.',
      },
      north_angle: { type: 'number' },
      ground_reflectance: { type: 'number', minimum: 0, maximum: 1 },
      workplane_height: { type: 'number', minimum: 0, maximum: 10 },
      grid_spacing: { type: 'number', exclusiveMinimum: 0, maximum: 50 },
      wall_offset: { type: 'number', minimum: 0, maximum: 10 },
      glazing_transmittance: { type: 'number', exclusiveMinimum: 0, maximum: 1 },
    },
    required: ['file_path'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: {
      filePath: { type: 'string' },
      bytes: { type: 'integer' },
      files: { type: 'array', items: { type: 'string' } },
      materialCount: { type: 'integer' },
      spaceCount: { type: 'integer' },
      sensorPoints: { type: 'integer' },
      warnings: { type: 'array', items: { type: 'string' } },
    },
    required: ['filePath', 'bytes', 'files', 'materialCount', 'spaceCount', 'sensorPoints', 'warnings'],
    additionalProperties: false,
  },
  async handler(input, ctx) {
    const model = resolveModel(ctx, input.model_id as string | undefined);
    const filePath = await resolveSafePath(input.file_path, ctx, 'write');
    const { result, bakingWarnings } = await withIfcBytes(model, async (bytes, warnings) => {
      try {
        const exported = await exportRadianceFromIfc(bytes, {
          name: typeof input.name === 'string' ? input.name : model.name.replace(/\.(ifc|ifcx|ifczip)$/i, ''),
          latitude: typeof input.latitude === 'number' ? input.latitude : undefined,
          longitude: typeof input.longitude === 'number' ? input.longitude : undefined,
          elevation: typeof input.elevation === 'number' ? input.elevation : undefined,
          date: typeof input.date === 'string' ? input.date : undefined,
          skyType: typeof input.sky_type === 'string' ? (input.sky_type as RadianceSkyType) : undefined,
          turbidity: typeof input.turbidity === 'number' ? input.turbidity : undefined,
          horizontalIlluminance:
            typeof input.horizontal_illuminance === 'number' ? input.horizontal_illuminance : undefined,
          northAngle: typeof input.north_angle === 'number' ? input.north_angle : undefined,
          groundReflectance: typeof input.ground_reflectance === 'number' ? input.ground_reflectance : undefined,
          workplaneHeight: typeof input.workplane_height === 'number' ? input.workplane_height : undefined,
          gridSpacing: typeof input.grid_spacing === 'number' ? input.grid_spacing : undefined,
          wallOffset: typeof input.wall_offset === 'number' ? input.wall_offset : undefined,
          defaultGlazingTransmittance:
            typeof input.glazing_transmittance === 'number' ? input.glazing_transmittance : undefined,
        });
        return { result: exported, bakingWarnings: warnings };
      } catch (err) {
        if (err instanceof RadianceExportError) {
          throw new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message: err.message });
        }
        throw err;
      }
    });

    const allWarnings = [...bakingWarnings, ...result.warnings];
    const zipBytes = packRadianceBundle(result);
    await writeTransformOutput(ctx, [model], await resolveSafePath(filePath, ctx, 'write'), zipBytes);
    const fileList = Object.keys(result.files).sort();
    return {
      content: [
        {
          type: 'text' as const,
          text: [
            `Wrote ${fmtInt(zipBytes.byteLength)} bytes (${fileList.length} Radiance files, ${result.stats.spaceCount} spaces, ${result.stats.totalSensorPoints} sensor points) to ${filePath}.`,
            ...allWarnings,
          ].join('\n'),
        },
        {
          type: 'resource_link' as const,
          uri: pathToFileURL(filePath).href,
          name: basename(filePath),
          mimeType: 'application/zip',
          size: zipBytes.byteLength,
        },
      ],
      structuredContent: {
        filePath,
        bytes: zipBytes.byteLength,
        files: fileList,
        materialCount: result.stats.materialCount,
        spaceCount: result.stats.spaceCount,
        sensorPoints: result.stats.totalSensorPoints,
        warnings: allWarnings,
      },
    };
  },
};
