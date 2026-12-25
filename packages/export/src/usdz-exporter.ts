/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * High-level USDZ phone-ready exporters.
 *
 * - `packageUsdaToUsdz`: reuses an existing USDA stage (e.g. from Rust's
 *   `GeometryProcessor.exportUsd`), adapts `upAxis` / `metersPerUnit`, and
 *   packs it with optional texture assets into an uncompressed 64-byte-aligned
 *   `.usdz` archive.
 * - `exportMeshesToUsdz`: builds a Y-up textured/untextured `.usdz` directly
 *   from `MeshData[]` (reusing viewer meshes and `.ifcZIP` texture resources).
 * - `exportUsdzFromIfc`: end-to-end `.ifc` / `.ifcZIP` -> `.usdz`, reusing
 *   Rust `exportUsd` for untextured models and the textured mesh pipeline when
 *   IFC textures (`IfcImageTexture`/`IfcBlobTexture`/`IfcPixelTexture`) exist.
 */

import { GeometryProcessor, isNoRenderGeometryError, type MeshData } from '@ifc-lite/geometry';
import type { RenderFrameInfo } from '@ifc-lite/geometry/world-frame';
import { parseModel, unwrapIfcZipWithResources, type IfcDataStore } from '@ifc-lite/parser';
import { writeUsdzArchive } from './usdz-archive.js';
import { buildTexturedUsdaFromMeshes } from './usdz-mesh-stage.js';
import { adaptUsdaForUsdz, resolveUsdzOptions } from './usdz-stage.js';
import {
  UsdzExportError,
  type UsdzArchiveEntry,
  type UsdzExportOptions,
  type UsdzExportResult,
} from './usdz-types.js';

const TEXTURE_ENTITY_RE = /\bIFC(?:IMAGE|BLOB|PIXEL)TEXTURE\s*\(/i;
const TEXTURE_RECORD_RE = /^#\d+\s*=\s*(IFC(?:IMAGE|BLOB|PIXEL)TEXTURE\s*\([^;]*\))\s*;/gim;

function countDistinctTextureEntities(stepText: string): number {
  const unique = new Set<string>();
  let m: RegExpExecArray | null;
  TEXTURE_RECORD_RE.lastIndex = 0;
  while ((m = TEXTURE_RECORD_RE.exec(stepText)) !== null) {
    unique.add(m[1].replace(/\s+/g, ' ').trim());
  }
  return unique.size;
}

function mergeResourceMaps(
  archiveResources: ReadonlyMap<string, Uint8Array>,
  explicitResources?: ReadonlyMap<string, Uint8Array>,
): Map<string, Uint8Array> {
  const merged = new Map<string, Uint8Array>(archiveResources);
  if (explicitResources) {
    for (const [key, val] of explicitResources) {
      merged.set(key, val);
    }
  }
  return merged;
}

/**
 * Package an existing `.usda` stage (string or UTF-8 bytes) and optional
 * texture entries into an uncompressed, 64-byte-aligned `.usdz` archive.
 */
export function packageUsdaToUsdz(
  usda: string | Uint8Array,
  options: UsdzExportOptions = {},
  extraAssets: readonly UsdzArchiveEntry[] = [],
): UsdzExportResult {
  const config = resolveUsdzOptions(options);
  const text = typeof usda === 'string' ? usda : new TextDecoder('utf-8', { fatal: true }).decode(usda);
  const { usda: adapted, meshCount, warnings } = adaptUsdaForUsdz(text, config);
  const entries: UsdzArchiveEntry[] = [
    { name: config.stageName, data: new TextEncoder().encode(adapted) },
    ...extraAssets,
  ];
  const bytes = writeUsdzArchive(entries, {
    maxArchiveBytes: options.maxArchiveBytes,
    maxEntries: options.maxEntries,
  });
  return {
    bytes,
    stageName: config.stageName,
    units: config.units,
    metersPerUnit: config.metersPerUnit,
    upAxis: config.upAxis,
    meshCount,
    textureCount: extraAssets.length,
    entryCount: entries.length,
    warnings,
  };
}

/**
 * Export already-produced `MeshData[]` (Y-up metres) as a phone-ready `.usdz`
 * archive with correct units, up-axis, embedded PNG/JPEG textures, and 64-byte
 * alignment.
 */
export function exportMeshesToUsdz(
  meshes: readonly MeshData[],
  options: UsdzExportOptions = {},
  store?: IfcDataStore,
  coordinateInfo?: RenderFrameInfo | null,
): UsdzExportResult {
  const config = resolveUsdzOptions(options);
  const { usda, textures, meshCount, warnings } = buildTexturedUsdaFromMeshes(
    meshes,
    config,
    options.resources,
    store,
    coordinateInfo,
  );
  const entries: UsdzArchiveEntry[] = [
    { name: config.stageName, data: new TextEncoder().encode(usda) },
    ...textures,
  ];
  const bytes = writeUsdzArchive(entries, {
    maxArchiveBytes: options.maxArchiveBytes,
    maxEntries: options.maxEntries,
  });
  return {
    bytes,
    stageName: config.stageName,
    units: config.units,
    metersPerUnit: config.metersPerUnit,
    upAxis: config.upAxis,
    meshCount,
    textureCount: textures.length,
    entryCount: entries.length,
    warnings,
  };
}

/**
 * End-to-end IFC / IFCZIP -> USDZ export.
 *
 * Unwraps `.ifcZIP` containers (preserving sibling PNG/JPEG textures). When
 * textures are present and enabled, meshes via `GeometryProcessor.process` to
 * preserve UVs and embed textures; otherwise reuses `GeometryProcessor.exportUsd`
 * directly so the full spatial hierarchy and instancing prototypes are retained.
 */
export async function exportUsdzFromIfc(
  inputBytes: Uint8Array,
  options: UsdzExportOptions = {},
): Promise<UsdzExportResult> {
  if (inputBytes.byteLength === 0) {
    throw new UsdzExportError('NO_RENDER_GEOMETRY', 'USDZ export received empty IFC bytes.');
  }
  const config = resolveUsdzOptions(options);
  const arrayBuffer: ArrayBuffer =
    inputBytes.buffer instanceof ArrayBuffer &&
    inputBytes.byteOffset === 0 &&
    inputBytes.byteLength === inputBytes.buffer.byteLength
      ? inputBytes.buffer
      : inputBytes.slice().buffer;

  const unwrapped = await unwrapIfcZipWithResources(arrayBuffer);
  const modelBytes = new Uint8Array(unwrapped.model);
  const mergedResources = mergeResourceMaps(unwrapped.resources, options.resources);

  const modelTextSample = new TextDecoder('latin1').decode(modelBytes);
  const hasTextures = config.includeTextures && TEXTURE_ENTITY_RE.test(modelTextSample);

  const gp = new GeometryProcessor();
  try {
    await gp.init();
    if (hasTextures) {
      const parsed = await parseModel(modelBytes);
      const geom = await gp.process(modelBytes);
      const result = exportMeshesToUsdz(
        geom.meshes,
        { ...options, resources: mergedResources },
        parsed.store,
        geom.coordinateInfo,
      );
      const distinctTextures = countDistinctTextureEntities(modelTextSample);
      if (distinctTextures > result.textureCount) {
        const skipped = distinctTextures - result.textureCount;
        const alreadyWarnedNoUv = result.warnings.some((w) => w.includes('without UV coordinates'));
        if (!alreadyWarnedNoUv || result.textureCount === 0) {
          result.warnings.push(
            `Skipped ${skipped} of ${distinctTextures} IFC texture definition(s) that could not be embedded (missing UV texture map, unsupported format such as GIF, or unreadable image data).`,
          );
        }
      }
      return result;
    }

    await gp.ensureExtras();
    let usdaBytes: Uint8Array | null;
    try {
      usdaBytes = gp.exportUsd(modelBytes);
    } catch (err) {
      if (isNoRenderGeometryError(err)) {
        throw new UsdzExportError(
          'NO_RENDER_GEOMETRY',
          'USDZ export produced 0 meshes — the model has no exportable render geometry.',
        );
      }
      throw err;
    }
    if (usdaBytes === null) {
      throw new UsdzExportError('NO_RENDER_GEOMETRY', 'Geometry engine unavailable for USDZ export.');
    }
    return packageUsdaToUsdz(usdaBytes, options);
  } finally {
    gp.dispose();
  }
}
