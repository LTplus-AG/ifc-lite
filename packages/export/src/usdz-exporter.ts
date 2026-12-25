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
import { slotRef } from './schema-converter-structural-source.js';
import { parseStep } from './step-subset.js';
import { refsOutsideStrings, splitTopLevelArgs } from './step-subset-relations.js';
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
const TEXTURE_DEF_TYPES = new Set(['IFCIMAGETEXTURE', 'IFCBLOBTEXTURE', 'IFCPIXELTEXTURE']);
const TEXTURE_MAP_TYPES = new Set([
  'IFCTEXTUREMAP',
  'IFCINDEXEDTRIANGLETEXTUREMAP',
  'IFCINDEXEDPOLYGONALTEXTUREMAP',
  'IFCTEXTURECOORDINATEGENERATOR',
]);

interface StepTextureAudit {
  readonly textureDefCount: number;
  readonly shapesMissingUv: number;
  readonly uvMappedShapeCount: number;
}

/**
 * Walk parsed STEP records (indentation-, multi-record-line-, and quote-safe) to
 * count textured shapes with vs. without a UV texture map (`MappedTo`).
 */
function inspectStepTextures(stepText: string): StepTextureAudit {
  let parsed;
  try {
    parsed = parseStep(stepText);
  } catch {
    // swallow-ok: malformed STEP is handled downstream by parseModel / GeometryProcessor
    return { textureDefCount: 0, shapesMissingUv: 0, uvMappedShapeCount: 0 };
  }
  const textureIds = new Set<number>();
  const styleWithTexIds = new Set<number>();
  const surfaceStyleIds = new Set<number>();
  const styleAssignIds = new Set<number>();
  const uvMappedShapeIds = new Set<number>();

  for (const rec of parsed.instances.values()) {
    if (TEXTURE_DEF_TYPES.has(rec.type)) textureIds.add(rec.id);
  }
  if (textureIds.size === 0) {
    return { textureDefCount: 0, shapesMissingUv: 0, uvMappedShapeCount: 0 };
  }
  for (const rec of parsed.instances.values()) {
    if (rec.type === 'IFCSURFACESTYLEWITHTEXTURES') {
      if (refsOutsideStrings(rec.body).some((id) => textureIds.has(id))) styleWithTexIds.add(rec.id);
    } else if (TEXTURE_MAP_TYPES.has(rec.type)) {
      const args = splitTopLevelArgs(rec.body);
      const mappedTo = args && args.length >= 2 ? slotRef(args[1]) : null;
      if (mappedTo !== null) uvMappedShapeIds.add(mappedTo);
    }
  }
  for (const rec of parsed.instances.values()) {
    if (rec.type === 'IFCSURFACESTYLE' && refsOutsideStrings(rec.body).some((id) => styleWithTexIds.has(id))) {
      surfaceStyleIds.add(rec.id);
    }
  }
  for (const rec of parsed.instances.values()) {
    if (
      rec.type === 'IFCPRESENTATIONSTYLEASSIGNMENT' &&
      refsOutsideStrings(rec.body).some((id) => surfaceStyleIds.has(id) || styleWithTexIds.has(id))
    ) {
      styleAssignIds.add(rec.id);
    }
  }
  const texturedShapeIds = new Set<number>();
  for (const rec of parsed.instances.values()) {
    if (rec.type !== 'IFCSTYLEDITEM') continue;
    const args = splitTopLevelArgs(rec.body);
    if (!args || args.length < 2) continue;
    const itemId = slotRef(args[0]);
    if (itemId === null) continue;
    const styleRefs = refsOutsideStrings(args[1]);
    if (styleRefs.some((id) => styleWithTexIds.has(id) || surfaceStyleIds.has(id) || styleAssignIds.has(id))) {
      texturedShapeIds.add(itemId);
    }
  }
  let shapesMissingUv = 0;
  for (const shapeId of texturedShapeIds) {
    if (!uvMappedShapeIds.has(shapeId)) shapesMissingUv++;
  }
  return {
    textureDefCount: textureIds.size,
    shapesMissingUv,
    uvMappedShapeCount: uvMappedShapeIds.size,
  };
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
  const textureAudit = config.includeTextures && TEXTURE_ENTITY_RE.test(modelTextSample)
    ? inspectStepTextures(modelTextSample)
    : null;
  const hasTextures = textureAudit !== null && textureAudit.textureDefCount > 0;

  const gp = new GeometryProcessor();
  try {
    await gp.init();
    if (hasTextures && textureAudit) {
      const parsed = await parseModel(modelBytes);
      const geom = await gp.process(modelBytes);
      const stage = buildTexturedUsdaFromMeshes(
        geom.meshes,
        config,
        mergedResources,
        parsed.store,
        geom.coordinateInfo,
      );
      const warnings = [...stage.warnings];
      if (textureAudit.shapesMissingUv > 0) {
        warnings.push(
          `${textureAudit.shapesMissingUv} textured shape(s) had no UV texture map and were exported with plain colour.`,
        );
      }
      if (textureAudit.uvMappedShapeCount > stage.texturedMeshCount) {
        const dropped = textureAudit.uvMappedShapeCount - stage.texturedMeshCount;
        warnings.push(
          `${dropped} UV-mapped textured shape(s) could not embed their texture (unsupported format such as GIF, unreadable image data, or missing external image) and were exported with plain colour.`,
        );
      } else if (
        textureAudit.shapesMissingUv === 0 &&
        textureAudit.uvMappedShapeCount === 0 &&
        stage.texturedMeshCount === 0
      ) {
        warnings.push(
          `${textureAudit.textureDefCount} IFC texture definition(s) were not mapped to any exported shape.`,
        );
      }
      const entries: UsdzArchiveEntry[] = [
        { name: config.stageName, data: new TextEncoder().encode(stage.usda) },
        ...stage.textures,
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
        meshCount: stage.meshCount,
        textureCount: stage.textures.length,
        entryCount: entries.length,
        warnings,
      };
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
