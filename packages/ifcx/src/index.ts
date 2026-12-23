/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * @ifc-lite/ifcx - IFC5 (IFCX) parser
 *
 * Parses IFCX (JSON-based IFC5) files into data structures compatible
 * with the existing ifc-lite pipeline.
 */

import type { ComposedNode, IfcxFile } from './types.js';
import type { IfcxParseResult, IfcxParseOptions } from './parse-result.js';
export type { IfcxParseResult, IfcxParseOptions } from './parse-result.js';
export type {
  EvaluationMesh, EvaluationRequest, EvaluationResult, Evaluator, ParamDiagnostic,
} from './param/evaluator.js';
import { composeIfcx } from './composition.js';
import { finalizeIfcx, finalizeFederatedResult } from './finalize.js';
import { safeUtf8Decode } from '@ifc-lite/data';

// Federated composition imports
import { LayerStack, createLayerStack } from './layer-stack.js';
import { PathIndex } from './path-resolver.js';
import { composeFederated } from './federated-composition.js';
import type { AttributeOpinions } from './opinions.js';

// Re-exported so the IFCX version constant can be imported from the package
// that owns the format. Defined in @ifc-lite/data for dependency reasons —
// see the comment on IFCX_VERSION itself.
export { IFCX_VERSION } from '@ifc-lite/data';

export { detectFormat } from './detect-format.js';
export * from './types.js';
export { QUANTITY_TYPE_NAMES } from './quantity-records.js';
export { storedBakeDiagnostics } from './param/stored-bake-diagnostics.js';
export { EXPORTED_VALUES_PREFIX } from './param/parameter-values.js';
export { IDENTITY_NAMESPACE } from './param/generated-use.js';
export { readExportScene } from './param/export-scene.js';
export { parseBakedName } from './param/export-meshes.js';
export type {
  ExportElement, ExportIssue, ExportIssueCode, ExportMesh, ExportNode, ExportScene, ExportSpatialNode, ExportType, StatedAttributes,
} from './param/export-scene.js';
export type { Matrix } from './param/matrix.js';
export { encodeIfcxImage, IFCX_APPEARANCE, IFCX_IMAGE, IFCX_APPEARANCE_SCHEMAS, type IfcxPixels, type IfcxEncodedImage } from './appearance-wire.js';
export { composeIfcx, findRoots, getDescendants } from './composition.js';
export { applyTombstones, isTombstoned } from './tombstones.js';
export { bakeLayers, type BakeOptions } from './bake.js';
export {
  canonicalStringify,
  canonicalizeLayer,
  computeLayerId,
  computeStackHash,
  blake3Digest,
} from './canonical.js';
export {
  PROVENANCE_VERSION,
  createProvenanceManifest,
  getProvenance,
  setProvenance,
  validateProvenance,
  type AuthorKind,
  type ProvenanceAuthor,
  type ProvenanceBase,
  type ProvenanceCheck,
  type ProvenanceInit,
  type ProvenanceManifest,
  type ProvenanceSignature,
  type IdentityMapEntry,
  type MergeRecord, type MergeResolution,
  type WaivedCheck,
} from './provenance.js';
export { readProvenance, type StoredProvenance, type StoredProvenanceAuthor } from './provenance-read.js';
export { extractEntities } from './entity-extractor.js';
export { extractProperties, isQuantityProperty } from './property-extractor.js';
export { extractGeometry, type MeshData } from './geometry-extractor.js';
export {
  extractPointClouds,
  type PointCloudExtraction,
} from './pointcloud-extractor.js';
export { buildHierarchy } from './hierarchy-builder.js';
export { IFCX_LENGTH_UNIT_SCALE } from './units.js';
export {
  findTraversalRoots,
  findTraversalSeeds,
  walkComposedFrames,
  getFrameLineage,
  getNodeLineage,
  collectIncomingEdgeNames,
  buildReachableAttributeIndex,
  type TraversalFrame,
} from './traversal.js';

// Re-export federated composition
export {
  LayerStack,
  createLayerStack,
  type IfcxLayer,
  type LayerSource,
} from './layer-stack.js';
export {
  PathIndex,
  createPathIndex,
  parsePath,
  type ParsedPath,
  type PathEntry,
} from './path-resolver.js';
export {
  composeFederated,
  type ComposeOptions,
  type FederatedCompositionResult,
  type ComposedNodeWithSources,
} from './federated-composition.js';
export {
  findDivergentAttributes,
  type AttributeOpinion,
  type AttributeOpinions,
  type DivergentAttribute,
} from './opinions.js';

// IFCX writer for export
export {
  IfcxWriter,
  exportToIfcx,
  type IfcxExportOptions,
  type IfcxExportData,
  type IfcxExportResult,
} from './writer.js';

/** The composed nodes in the order the file first names them; ids are given out in that order. */
function inFileOrder(composed: Map<string, ComposedNode>, file: IfcxFile): Map<string, ComposedNode> {
  const ordered = new Map<string, ComposedNode>();
  for (const { path } of file.data) {
    const node = composed.get(path);
    if (node) ordered.set(path, node);
  }
  for (const [path, node] of composed) if (!ordered.has(path)) ordered.set(path, node);
  return ordered;
}

/**
 * Parse an IFCX file and return data compatible with existing ifc-lite pipeline.
 */
export async function parseIfcx(
  buffer: ArrayBuffer,
  options: IfcxParseOptions = {}
): Promise<IfcxParseResult> {
  const startTime = performance.now();

  // Phase 1: Parse JSON. SAB-safe in case the upload entry path streamed
  // the file directly into a SharedArrayBuffer.
  options.onProgress?.({ phase: 'parse', percent: 0 });
  const text = safeUtf8Decode(new Uint8Array(buffer));
  let file: IfcxFile;

  try {
    file = JSON.parse(text);
  } catch (e) {
    throw new Error(`Invalid IFCX file: JSON parse error - ${e}`);
  }

  // Validate header
  if (!file.header?.ifcxVersion?.toLowerCase().includes('ifcx')) {
    throw new Error('Invalid IFCX file: missing or invalid header.ifcxVersion');
  }

  options.onProgress?.({ phase: 'parse', percent: 100 });

  // Phase 2: Compose ECS nodes
  options.onProgress?.({ phase: 'compose', percent: 0 });
  const composed = options.idsInFileOrder ? inFileOrder(composeIfcx(file), file) : composeIfcx(file);
  options.onProgress?.({ phase: 'compose', percent: 100 });

  return finalizeIfcx(composed, buffer.byteLength, startTime, options);
}

// ============================================================================
// Federated IFCX Parsing
// ============================================================================

/**
 * Input for federated parsing - a buffer with a name.
 */
export interface FederatedFileInput {
  buffer: ArrayBuffer;
  name: string;
}

/**
 * Options for federated IFCX parsing.
 */
export interface FederatedParseOptions extends IfcxParseOptions {
  /** Maximum inheritance depth (default: 10) */
  maxInheritDepth?: number;
  /**
   * Keep every layer's own value per attribute, not only the winner, and
   * return them as `attributeOpinions`. Off by default.
   */
  retainOpinions?: boolean;
}

/**
 * Result of parsing federated IFCX files.
 * Extends the standard result with layer information.
 */
export interface FederatedIfcxParseResult extends IfcxParseResult {
  /** Layer stack with all loaded layers */
  layerStack: LayerStack;
  /** Path index for cross-file lookups */
  pathIndex: PathIndex;
  /** Composition statistics */
  compositionStats: {
    layersUsed: number;
    inheritanceResolutions: number;
    crossLayerReferences: number;
  };
  /** Map from path to layer IDs that define it */
  pathToLayers: Map<string, string[]>;
  /**
   * Path → attribute key → every layer's own value, weakest first,
   * strongest last. Present only with `retainOpinions`; paths are those of
   * the composed result (tombstoned nodes are gone). Feed it to
   * `findDivergentAttributes` to list where layers disagree.
   */
  attributeOpinions?: Map<string, AttributeOpinions>;
}

/**
 * Parse multiple IFCX files as federated layers.
 *
 * Files are loaded as layers with the first file being the base (weakest)
 * and subsequent files being overlays (stronger). Layer order can be
 * adjusted after parsing using the returned LayerStack.
 *
 * @param files - Array of file buffers with names
 * @param options - Parse options
 * @returns Federated parse result with layer information
 *
 * @example
 * ```typescript
 * const result = await parseFederatedIfcx([
 *   { buffer: baseBuffer, name: 'hello-wall.ifcx' },
 *   { buffer: overlayBuffer, name: 'add-fire-rating.ifcx' },
 * ]);
 *
 * // Wall now has FireRating property from overlay
 * const wallProps = result.properties.getForEntity(wallId);
 * ```
 */
export async function parseFederatedIfcx(
  files: FederatedFileInput[],
  options: FederatedParseOptions = {}
): Promise<FederatedIfcxParseResult> {
  const startTime = performance.now();

  if (files.length === 0) {
    throw new Error('At least one IFCX file is required');
  }

  options.onProgress?.({ phase: 'parse', percent: 0 });

  // Phase 1: Parse all files and build layer stack
  const layerStack = createLayerStack();
  let totalSize = 0;

  for (let i = 0; i < files.length; i++) {
    const { buffer, name } = files[i];
    totalSize += buffer.byteLength;

    const text = safeUtf8Decode(new Uint8Array(buffer));
    let file: IfcxFile;

    try {
      file = JSON.parse(text);
    } catch (e) {
      throw new Error(`Invalid IFCX file "${name}": JSON parse error - ${e}`);
    }

    // Validate header
    if (!file.header?.ifcxVersion?.toLowerCase().includes('ifcx')) {
      throw new Error(`Invalid IFCX file "${name}": missing or invalid header.ifcxVersion`);
    }

    // Add as layer (first file is weakest, last is strongest)
    // We add at position 0 so later files become strongest
    layerStack.addLayerAt(file, buffer, name, 0, {
      type: 'file',
      filename: name,
      size: buffer.byteLength,
    });

    options.onProgress?.({
      phase: 'parse',
      percent: Math.round(((i + 1) / files.length) * 100),
    });
  }

  options.onProgress?.({ phase: 'compose', percent: 0 });

  // Phase 2: Compose federated layers
  const compositionResult = composeFederated(layerStack, {
    onProgress: (phase, percent) => {
      options.onProgress?.({ phase: `compose-${phase}`, percent });
    },
    maxInheritDepth: options.maxInheritDepth,
    retainOpinions: options.retainOpinions,
  });

  options.onProgress?.({ phase: 'compose', percent: 100 });

  return finalizeFederatedResult(
    layerStack,
    compositionResult,
    totalSize,
    startTime,
    options
  );
}

/**
 * Add an overlay layer to an existing federated result.
 * Returns a new result with the overlay applied.
 */
export async function addIfcxOverlay(
  baseResult: FederatedIfcxParseResult,
  overlayBuffer: ArrayBuffer,
  overlayName: string,
  options: FederatedParseOptions = {}
): Promise<FederatedIfcxParseResult> {
  // Parse overlay file (SAB-safe).
  const text = safeUtf8Decode(new Uint8Array(overlayBuffer));
  let file: IfcxFile;

  try {
    file = JSON.parse(text);
  } catch (e) {
    throw new Error(`Invalid IFCX overlay "${overlayName}": JSON parse error - ${e}`);
  }

  // Validate header
  if (!file.header?.ifcxVersion?.toLowerCase().includes('ifcx')) {
    throw new Error(`Invalid IFCX overlay "${overlayName}": missing or invalid header.ifcxVersion`);
  }

  // Add to layer stack (at top = strongest)
  const layerStack = baseResult.layerStack;
  const addedLayerId = layerStack.addLayer(file, overlayBuffer, overlayName, {
    type: 'file',
    filename: overlayName,
    size: overlayBuffer.byteLength,
  });

  // Failed composition or extraction must leave the previous result usable
  // (#6824). Successful overlays keep the existing shared-stack semantics.
  try {
    // Re-compose with the new layer directly from the already-parsed stack.
    // Avoid round-tripping every layer buffer back through parseFederatedIfcx
    // (re-JSON.parsing all prior layers), which would make the k-th overlay
    // cost O(total bytes of all layers).
    const startTime = performance.now();
    options.onProgress?.({ phase: 'compose', percent: 0 });
    const compositionResult = composeFederated(layerStack, {
      onProgress: (phase, percent) => {
        options.onProgress?.({ phase: `compose-${phase}`, percent });
      },
      maxInheritDepth: options.maxInheritDepth,
      retainOpinions: options.retainOpinions,
    });
    options.onProgress?.({ phase: 'compose', percent: 100 });

    // fileSize reflects the total bytes of every layer (matching parseFederatedIfcx).
    let totalSize = 0;
    for (const layer of layerStack.getLayers()) {
      totalSize += layer.buffer.byteLength;
    }

    return await finalizeFederatedResult(
      layerStack,
      compositionResult,
      totalSize,
      startTime,
      options
    );
  } catch (error) {
    layerStack.removeLayer(addedLayerId);
    throw error;
  }
}
