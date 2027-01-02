/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * MCP `export_usdz` tool.
 */

import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  UsdzExportError,
  exportUsdzFromIfc,
  normalizeUsdzArchiveResources,
  type UsdzUnits,
  type UsdzUpAxis,
} from '@ifc-lite/export';
import { unwrapIfcZipWithResources } from '@ifc-lite/parser';
import { ToolErrorCode, ToolExecutionError } from '../errors.js';
import { readRegularFile } from '../open-file.js';
import { getLoadedSource } from '../loaded-source.js';
import { recheckReadFiles, resolveSafePath } from '../safe-path.js';
import { withIfcBytes } from './export-source.js';
import { writeTransformOutput } from './transform-schema.js';
import type { Tool } from './types.js';
import { fmtInt, resolveModel } from './util.js';

const FILE_WRITE = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
};

export const exportUsdzTool: Tool = {
  name: 'export_usdz',
  title: 'Export USDZ',
  annotations: FILE_WRITE,
  scope: 'export',
  description:
    'Save to .usdz (uncompressed, 64-byte-aligned OpenUSD package) with Y-up orientation, phone AR units (centimetres or metres), and embedded textures.',
  inputSchema: {
    type: 'object',
    properties: {
      model_id: { type: 'string' },
      file_path: { type: 'string', description: 'Output .usdz file path.' },
      units: { type: 'string', enum: ['centimeters', 'meters'], default: 'centimeters' },
      up_axis: { type: 'string', enum: ['Y', 'Z'], default: 'Y' },
      center_at_origin: { type: 'boolean', default: true },
      include_textures: { type: 'boolean', default: true },
    },
    required: ['file_path'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: {
      filePath: { type: 'string' },
      bytes: { type: 'integer' },
      units: { type: 'string' },
      metersPerUnit: { type: 'number' },
      upAxis: { type: 'string' },
      meshCount: { type: 'integer' },
      textureCount: { type: 'integer' },
      warnings: { type: 'array', items: { type: 'string' } },
    },
    required: ['filePath', 'bytes', 'units', 'metersPerUnit', 'upAxis', 'meshCount', 'textureCount', 'warnings'],
    additionalProperties: false,
  },
  async handler(input, ctx) {
    const model = resolveModel(ctx, input.model_id as string | undefined);
    const filePath = await resolveSafePath(input.file_path, ctx, 'write');
    let resources: ReadonlyMap<string, Uint8Array> | undefined;
    const archiveWarnings: string[] = [];
    if (model.filePath && /\.ifczip$/i.test(model.filePath)) {
      let raw: Buffer;
      try {
        const source = getLoadedSource(model);
        const path = source?.path ?? model.filePath;
        const canonical = await resolveSafePath(path, ctx, 'read');
        const { bytes, opened } = await readRegularFile(source?.path ?? canonical, model.filePath, source);
        let unchanged: () => boolean;
        do unchanged = await recheckReadFiles([{ path: canonical, source: model.filePath, opened }], ctx); while (!unchanged());
        raw = bytes;
      } catch {
        throw new ToolExecutionError({
          code: ToolErrorCode.PERMISSION_DENIED,
          message: 'Cannot re-read the original model archive.',
        });
      }
      const copied = new Uint8Array(raw.byteLength);
      copied.set(raw);
      const unwrapped = await unwrapIfcZipWithResources(copied.buffer);
      if (unwrapped.resourcesIncomplete) {
        archiveWarnings.push('Some sibling image resources in the .ifczip archive were omitted because they exceeded archive extraction limits.');
      }
      const normalized = normalizeUsdzArchiveResources(unwrapped);
      if (normalized.size > 0) resources = normalized;
    }
    const exported = await withIfcBytes(model, async (bytes, sourceWarnings) => {
      try {
        const result = await exportUsdzFromIfc(bytes, {
          units: typeof input.units === 'string' ? (input.units as UsdzUnits) : undefined,
          upAxis: typeof input.up_axis === 'string' ? (input.up_axis as UsdzUpAxis) : undefined,
          centerAtOrigin: typeof input.center_at_origin === 'boolean' ? input.center_at_origin : undefined,
          includeTextures: typeof input.include_textures === 'boolean' ? input.include_textures : undefined,
          ...(resources ? { resources } : {}),
        });
        return { ...result, warnings: [...sourceWarnings, ...archiveWarnings, ...result.warnings] };
      } catch (err) {
        if (err instanceof UsdzExportError) {
          throw new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message: err.message });
        }
        throw err;
      }
    });

    await writeTransformOutput(ctx, [model], await resolveSafePath(filePath, ctx, 'write'), exported.bytes);
    return {
      content: [
        {
          type: 'text' as const,
          text: [
            `Wrote ${fmtInt(exported.bytes.byteLength)} bytes to ${filePath} (upAxis=${exported.upAxis}, metersPerUnit=${exported.metersPerUnit}, ${exported.textureCount} textures).`,
            ...exported.warnings,
          ].join('\n'),
        },
        {
          type: 'resource_link' as const,
          uri: pathToFileURL(filePath).href,
          name: basename(filePath),
          mimeType: 'model/vnd.usdz+zip',
          size: exported.bytes.byteLength,
        },
      ],
      structuredContent: {
        filePath,
        bytes: exported.bytes.byteLength,
        units: exported.units,
        metersPerUnit: exported.metersPerUnit,
        upAxis: exported.upAxis,
        meshCount: exported.meshCount,
        textureCount: exported.textureCount,
        warnings: exported.warnings,
      },
    };
  },
};
