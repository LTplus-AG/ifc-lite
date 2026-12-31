/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * @ifc-lite/ifcx - IFC5 (IFCX) parser
 *
 * Parses IFCX (JSON-based IFC5) files into data structures compatible
 * with the existing ifc-lite pipeline.
 */

import type { IfcxParseResult, IfcxParseOptions } from './parse-result.js';
export type { IfcxParseResult, IfcxParseOptions } from './parse-result.js';
export type {
  EvaluationFile, EvaluationMesh, EvaluationRequest, EvaluationResult, Evaluator, ParamDiagnostic,
} from './param/evaluator.js';
export type {
  ParametricEvaluation, ParametricOccurrence, ParametricPin, ParametricScene, ParametricType,
} from './param/parametric-scene.js';
import { composeIfcx } from './composition.js';
import { finalizeIfcx, finalizeFederatedResult } from './finalize.js';
import { parseIfcxSource, readIfcxOverlay, readIfcxStack } from './read-file.js';
export { readIfcxStack, type IfcxSource } from './read-file.js';
export { IfcxIntakeError, type IntakeCode } from './intake.js';

// Federated composition imports
import { LayerStack, createLayerStack } from './layer-stack.js';
import { PathIndex } from './path-resolver.js';
import { composeLayers, snapshotLayers } from './federated-composition.js';
import type { AttributeOpinions } from './opinions.js';

// Re-exported so the IFCX version constant can be imported from the package
// that owns the format. Defined in @ifc-lite/data for dependency reasons —
// see the comment on IFCX_VERSION itself.
export { IFCX_VERSION } from '@ifc-lite/data';

export { detectFormat } from './detect-format.js';
export { guessQuantityType } from './quantity-type-guess.js';
export * from './types.js';
export { QUANTITY_TYPE_NAMES } from './quantity-records.js';
export { embeddedDocuments } from './param/embedded-definitions.js';
export { applyParamDraftOps, ParamDraftError } from './param/writer/draft-ops.js';
export type { ParamDraftContent, ParamDraftOp, ParamDraftResult, ParamInputs, ParamPoint } from './param/writer/draft-ops.js';
export { viewParamDraft, type ParamDraftObject, type ParamDraftStorey, type ParamDraftView } from './param/writer/draft-view.js';
export type { ParamFailure, ParamValues, ParamWriterHost, ValuesRequest as ParamValuesRequest } from './param/writer/bake-occurrence.js';
export type { MissingMaterial } from './param/missing-materials.js';
export { bakeProfileDigest } from './param/bake-profile.js';
export { storedBakeDiagnostics } from './param/stored-bake-diagnostics.js';
export { EXPORTED_VALUES_PREFIX, isQuantityProperty } from './integer-json-constants.js';
export { parseUserKey } from './user-key.js';
export { IDENTITY_NAMESPACE } from './param/generated-use.js';
export { readEvaluatedExportScene, readExportScene } from './param/export-scene.js';
export { ifcxParamEvaluator } from './param/definition-evaluator.js';
export type { DefinitionEvaluator, DefinitionRequest, DefinitionResult, EvaluatedInstance, IfcxParamModule } from './param/definition-evaluator.js';
export { parseBakedName } from './param/export-meshes.js';
export type * from './param/export-scene-types.js';
export type { Matrix } from './param/matrix.js';
export { encodeIfcxImage, IFCX_APPEARANCE, IFCX_IMAGE, IFCX_APPEARANCE_SCHEMAS, type IfcxPixels, type IfcxEncodedImage } from './appearance-wire.js';
export { composeIfcx, findRoots, getDescendants } from './composition.js';
export { resolveNodePaths } from './composition-paths.js';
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
export { ifcxPropertyValue, integerRounding, stringifyIfcx, type RoundedInteger } from './integer-json-write.js';
export { parseIfcxJson, parseIfcxLayerJson } from './integer-json.js';
export { extractEntities } from './entity-extractor.js';
export { extractProperties } from './property-extractor.js';
export { extractGeometry, type MeshData } from './geometry-extractor.js';
export {
  extractPointClouds,
  type PointCloudExtraction,
} from './pointcloud-extractor.js';
export { buildHierarchy } from './hierarchy-builder.js';
export { IFCX_LENGTH_UNIT_SCALE } from './units.js';
export { checkIfcxGeoreference, IFCX_GEOREFERENCE, IFCX_GEOREFERENCE_SCHEMAS, type IfcxGeoreference } from './georeference.js';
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

/**
 * Parse an IFCX file and return data compatible with existing ifc-lite pipeline.
 */
export async function parseIfcx(
  buffer: ArrayBuffer,
  options: IfcxParseOptions = {}
): Promise<IfcxParseResult> {
  const startTime = performance.now();

  // Phase 1: check and parse the JSON
  options.onProgress?.({ phase: 'parse', percent: 0 });
  const [file] = readIfcxStack([{ content: new Uint8Array(buffer), label: 'IFCX file' }], parseIfcxSource);

  options.onProgress?.({ phase: 'parse', percent: 100 });

  // Phase 2: Compose ECS nodes
  options.onProgress?.({ phase: 'compose', percent: 0 });
  const composed = composeIfcx(file);
  options.onProgress?.({ phase: 'compose', percent: 100 });

  const pending = finalizeIfcx(composed, buffer.byteLength, startTime, options);
  if (!options.retainDraftSource) return pending;
  const result = await pending;
  if (result.parametric) result.draftSource = file;
  return result;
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

  const sources = files.map(({ buffer, name }) => ({
    content: new Uint8Array(buffer), label: `IFCX file "${name}"`, buffer, name,
  }));
  options.onProgress?.({ phase: 'parse', percent: 0 });

  // Phase 1: Parse all files and build layer stack
  const layerStack = createLayerStack();
  readIfcxStack(sources, (source, i) => {
    const { buffer, name } = source;

    const file = parseIfcxSource(source);

    // Add as layer (first file is weakest, last is strongest)
    // We add at position 0 so later files become strongest
    layerStack.addLayerAt(file, buffer, name, 0, {
      type: 'file',
      filename: name,
      size: buffer.byteLength,
    });

    options.onProgress?.({
      phase: 'parse',
      percent: Math.round(((i + 1) / sources.length) * 100),
    });
    return file;
  });

  return composeAndFinalize(layerStack, startTime, options);
}

function composeAndFinalize(layerStack: LayerStack, startTime: number, options: FederatedParseOptions) {
  // Even the first progress callback can add another overlay synchronously.
  const { layers, totalSize } = snapshotLayers(layerStack);
  options.onProgress?.({ phase: 'compose', percent: 0 });
  const result = composeLayers(layers, {
    onProgress: (phase, percent) => options.onProgress?.({ phase: `compose-${phase}`, percent }),
    maxInheritDepth: options.maxInheritDepth,
    retainOpinions: options.retainOpinions,
  });
  options.onProgress?.({ phase: 'compose', percent: 100 });
  return finalizeFederatedResult(layerStack, layers, result, totalSize, startTime, options);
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
  const layerStack = baseResult.layerStack;
  const file = readIfcxOverlay(layerStack, {
    content: new Uint8Array(overlayBuffer), label: `IFCX overlay "${overlayName}"`,
  });

  // Add to layer stack (at top = strongest)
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
    return await composeAndFinalize(layerStack, performance.now(), options);
  } catch (error) {
    layerStack.removeLayer(addedLayerId);
    throw error;
  }
}
