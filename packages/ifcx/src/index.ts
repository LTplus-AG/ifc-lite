/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * @ifc-lite/ifcx - IFC5 (IFCX) parser
 *
 * Parses IFCX (JSON-based IFC5) files into data structures compatible
 * with the existing ifc-lite pipeline.
 */

import type { IfcxFile, ComposedNode } from './types.js';
import type { IfcxParseResult, IfcxParseOptions } from './parse-result.js';
export type { IfcxParseResult, IfcxParseOptions } from './parse-result.js';
import { extractGeoreference } from './georeference.js';
import { ATTR, SPATIAL_TYPES, isTypedPropertyValue, parseV5aKey } from './types.js';
import { composeIfcx } from './composition.js';
import { extractEntities } from './entity-extractor.js';
import { extractProperties, mirroredFlatPropertyKeys, routesToQuantityTable } from './property-extractor.js';
import { extractImportedScene } from './imported-scene.js';
import { buildHierarchy } from './hierarchy-builder.js';
import { IFCX_LENGTH_UNIT_SCALE } from './units.js';
import { materialAssociations, typeAssociations } from './definitions.js';
import {
  StringTable,
  RelationshipGraphBuilder,
  RelationshipType,
  QuantityTableBuilder,
  safeUtf8Decode,
} from '@ifc-lite/data';
import type { QuantityTable, RelationshipGraph } from '@ifc-lite/data';

// Federated composition imports
import { LayerStack, createLayerStack } from './layer-stack.js';
import { PathIndex } from './path-resolver.js';
import {
  composeFederated,
  type FederatedCompositionResult,
} from './federated-composition.js';
import type { AttributeOpinions } from './opinions.js';

// Re-exported so the IFCX version constant can be imported from the package
// that owns the format. Defined in @ifc-lite/data for dependency reasons —
// see the comment on IFCX_VERSION itself.
export { IFCX_VERSION } from '@ifc-lite/data';

export { detectFormat } from './detect-format.js';
export * from './types.js';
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
  type MergeRecord,
  type MergeResolution,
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
  const composed = composeIfcx(file);
  const georeferencing = extractGeoreference(composed);
  options.onProgress?.({ phase: 'compose', percent: 100 });

  // Phase 3: Extract entities
  options.onProgress?.({ phase: 'entities', percent: 0 });
  const strings = new StringTable();
  const { entities, derived, pathToId, idToPath } = extractEntities(composed, strings);
  options.onProgress?.({ phase: 'entities', percent: 100 });

  // Phase 4: Extract properties
  options.onProgress?.({ phase: 'properties', percent: 0 });
  const properties = extractProperties(composed, pathToId, strings);
  options.onProgress?.({ phase: 'properties', percent: 100 });

  // Phase 5: Extract geometry
  options.onProgress?.({ phase: 'geometry', percent: 0 });
  const { meshes, pointClouds } = extractImportedScene(composed, pathToId);
  options.onProgress?.({ phase: 'geometry', percent: 100 });

  // Phase 6: Build hierarchy
  options.onProgress?.({ phase: 'hierarchy', percent: 0 });
  const spatialHierarchy = buildHierarchy(composed, pathToId);
  options.onProgress?.({ phase: 'hierarchy', percent: 100 });

  // Phase 7: Build relationships
  options.onProgress?.({ phase: 'relationships', percent: 0 });
  const relationships = buildRelationships(composed, pathToId);
  options.onProgress?.({ phase: 'relationships', percent: 100 });

  // Phase 8: Build quantities (from properties that look like quantities)
  const quantities = buildQuantities(composed, pathToId, strings);

  const parseTime = performance.now() - startTime;
  // @raw-entity-enumeration-ok parser construction reports the count of freshly composed IFCX source rows before any live mutation view exists
  return {
    entities,
    derivedEntities: derived,
    properties,
    quantities,
    relationships,
    spatialHierarchy,
    strings,
    meshes,
    pointClouds,
    pathToId,
    idToPath,
    schemaVersion: 'IFC5',
    lengthUnitScale: IFCX_LENGTH_UNIT_SCALE,
    fileSize: buffer.byteLength,
    entityCount: entities.count,
    parseTime,
    georeferencing,
  };
}

/**
 * Build relationship graph from composed nodes.
 * In IFCX, relationships are implicit in the children structure, except for
 * system membership which rides the `bsi::ifc::system::partofsystem`
 * attribute (see {@link collectRefs}).
 */
function buildRelationships(
  composed: Map<string, ComposedNode>,
  pathToId: Map<string, number>
): RelationshipGraph {
  const builder = new RelationshipGraphBuilder();
  let relId = 1;

  for (const node of composed.values()) {
    const parentId = pathToId.get(node.path);
    if (parentId === undefined) continue;

    for (const child of node.children.values()) {
      const childId = pathToId.get(child.path);
      if (childId !== undefined) {
        // Determine relationship type based on node types
        const relType = determineRelationshipType(node, child);
        builder.addEdge(parentId, childId, relType, relId++);
      }
    }

    // IFC5 system membership: `bsi::ifc::system::partofsystem` sits on the
    // MEMBER node and refs the IfcSystem-family node. Emit the edge in STEP
    // direction (source = group, so 'forward' from the group yields its
    // members) so extractGroupMembersOnDemand / the viewer's Groups tab read
    // IFCX stores exactly like STEP ones (#1622).
    const partOfSystem = node.attributes.get(ATTR.PART_OF_SYSTEM);
    if (partOfSystem !== undefined) {
      for (const ref of collectRefs(partOfSystem)) {
        const groupId = pathToId.get(ref);
        if (groupId !== undefined) {
          builder.addEdge(groupId, parentId, RelationshipType.AssignsToGroup, relId++);
        }
      }
    }
  }

  // `inherits` as IFC states it: the material a node is made of (IfcRelAssociatesMaterial, material to
  // element) and the type an occurrence takes (IfcRelDefinesByType, type to occurrence).
  for (const { materialPath, ownerPath } of materialAssociations(composed)) {
    const materialId = pathToId.get(materialPath);
    const ownerId = pathToId.get(ownerPath);
    if (materialId !== undefined && ownerId !== undefined) builder.addEdge(materialId, ownerId, RelationshipType.AssociatesMaterial, relId++);
  }
  for (const { typePath, objectPath } of typeAssociations(composed)) {
    const typeId = pathToId.get(typePath);
    const objectId = pathToId.get(objectPath);
    if (typeId !== undefined && objectId !== undefined) builder.addEdge(typeId, objectId, RelationshipType.DefinesByType, relId++);
  }

  return builder.build();
}

/**
 * Collect the `ref` targets of a relationship-valued IFCX attribute. The
 * buildingSMART samples author these as an array of `{ ref: "<path>" }`
 * objects; tolerate a single bare object too. Anything else yields [].
 */
function collectRefs(value: unknown): string[] {
  const items = Array.isArray(value) ? value : [value];
  const refs: string[] = [];
  for (const item of items) {
    const ref = (item as { ref?: unknown } | null)?.ref;
    if (typeof ref === 'string' && ref.length > 0) refs.push(ref);
  }
  return refs;
}

/**
 * Determine relationship type based on parent and child node types.
 */
function determineRelationshipType(
  parent: ComposedNode,
  child: ComposedNode
): RelationshipType {
  const parentClass = (parent.attributes.get('bsi::ifc::class') as { code?: string })?.code;
  const childClass = (child.attributes.get('bsi::ifc::class') as { code?: string })?.code;

  // Spatial containment
  if (isSpatialElement(parentClass) && !isSpatialElement(childClass)) {
    return RelationshipType.ContainsElements;
  }

  // Aggregation (spatial structure hierarchy)
  if (isSpatialElement(parentClass) && isSpatialElement(childClass)) {
    return RelationshipType.Aggregates;
  }

  // Default to containment
  return RelationshipType.ContainsElements;
}

/** The tree builder's gate, not a second copy of it: a hand-written duplicate
 *  here decided Aggregates vs ContainsElements and had drifted from that one. */
function isSpatialElement(typeCode: string | undefined): boolean {
  return typeCode ? SPATIAL_TYPES.has(typeCode) : false;
}

/**
 * Build quantity table from properties that appear to be quantities.
 * Uses the isQuantityProperty helper to identify quantity-like properties.
 */
function buildQuantities(
  composed: Map<string, ComposedNode>,
  pathToId: Map<string, number>,
  strings: StringTable
): QuantityTable {
  const builder = new QuantityTableBuilder(strings);

  // Map property names to quantity types
  const LENGTH_NAME_RE = /(Length|Width|Height|Depth|Thickness|Perimeter|Radius|Diameter)$/;
  const getQuantityType = (propName: string, qtoSet: boolean): number => {
    // Volume types
    if (propName === 'Volume' || propName.endsWith('Volume')) return 2; // QuantityType.Volume
    // Area types
    if (propName === 'Area' || propName.endsWith('Area')) return 1; // QuantityType.Area
    // Count types
    if (propName === 'Count' || propName.endsWith('Count')) return 3; // QuantityType.Count
    // Weight types
    if (propName === 'Weight' || propName === 'Mass' ||
        propName.endsWith('Weight') || propName.endsWith('Mass')) return 4; // QuantityType.Weight
    if (LENGTH_NAME_RE.test(propName)) return 0; // QuantityType.Length
    // Standard Qto_* members are dimension-like by convention; a custom
    // set's unrecognized numeric (FireResistance: 60) must not pick up a
    // fabricated length unit in the viewer — Count renders unitless.
    return qtoSet ? 0 : 3;
  };

  for (const node of composed.values()) {
    const expressId = pathToId.get(node.path);
    if (expressId === undefined) continue;

    // Get the IFC class to use as context for qset naming
    const ifcClass = (node.attributes.get('bsi::ifc::class') as { code?: string })?.code;
    const qsetName = ifcClass ? `Qto_${ifcClass.replace('Ifc', '')}BaseQuantities` : 'BaseQuantities';
    const mirrored = mirroredFlatPropertyKeys(node.attributes); // #5376: a flat mirror of a qualified value
    for (const [key, value] of node.attributes) {
      // Same routing rule the property extractor uses to skip — the v5a
      // namespace mirrors the collab inflation dialect, typed records
      // (#1031) unwrap to their scalar — so neither table drops or
      // double-claims an attribute.
      if (mirrored.has(key) || !routesToQuantityTable(key, value)) continue;

      const v5a = parseV5aKey(key);
      const propName = v5a?.name ?? key.split('::').pop() ?? '';
      const effective = isTypedPropertyValue(value) ? value.value : value;

      builder.add({
        entityId: expressId,
        // Keep the authored set name (Qto_* or custom) when the key carries one; else the synthesized set.
        qsetName: v5a ? v5a.setName : qsetName,
        qsetGlobalId: '', // IFCX's flat model has no qset GlobalId; parity with property-extractor.ts's psetGlobalId.
        quantityName: propName,
        quantityType: getQuantityType(propName, v5a ? v5a.setName.startsWith('Qto_') : true),
        value: effective as number,
      });
    }
  }

  return builder.build();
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
 * Run the post-composition extraction phases and assemble the final result.
 *
 * Shared by parseFederatedIfcx (initial parse) and addIfcxOverlay (incremental
 * overlay add) so that adding an overlay only pays for composing the existing
 * layer stack plus extraction, instead of re-parsing every layer buffer.
 */
function finalizeFederatedResult(
  layerStack: LayerStack,
  compositionResult: FederatedCompositionResult,
  totalSize: number,
  startTime: number,
  options: FederatedParseOptions
): FederatedIfcxParseResult {
  // Convert composed nodes to standard ComposedNode format for extractors
  const composed = new Map<string, ComposedNode>();
  for (const [path, node] of compositionResult.composed) {
    composed.set(path, node as ComposedNode);
  }
  const georeferencing = extractGeoreference(composed);

  // Phase 3: Extract entities
  options.onProgress?.({ phase: 'entities', percent: 0 });
  const strings = new StringTable();
  const { entities, derived, pathToId, idToPath } = extractEntities(composed, strings);
  options.onProgress?.({ phase: 'entities', percent: 100 });

  // Phase 4: Extract properties
  options.onProgress?.({ phase: 'properties', percent: 0 });
  const properties = extractProperties(composed, pathToId, strings);
  options.onProgress?.({ phase: 'properties', percent: 100 });

  // Phase 5: Extract geometry
  options.onProgress?.({ phase: 'geometry', percent: 0 });
  const { meshes, pointClouds } = extractImportedScene(composed, pathToId);
  options.onProgress?.({ phase: 'geometry', percent: 100 });

  // Phase 6: Build hierarchy
  options.onProgress?.({ phase: 'hierarchy', percent: 0 });
  const spatialHierarchy = buildHierarchy(composed, pathToId);
  options.onProgress?.({ phase: 'hierarchy', percent: 100 });

  // Phase 7: Build relationships
  options.onProgress?.({ phase: 'relationships', percent: 0 });
  const relationships = buildRelationships(composed, pathToId);
  options.onProgress?.({ phase: 'relationships', percent: 100 });

  // Phase 8: Build quantities
  const quantities = buildQuantities(composed, pathToId, strings);

  // Build path-to-layers map
  const pathToLayers = new Map<string, string[]>();
  let attributeOpinions: Map<string, AttributeOpinions> | undefined;
  for (const [path, node] of compositionResult.composed) {
    pathToLayers.set(path, Array.from(node.contributingLayers));
    if (node.opinions) {
      attributeOpinions ??= new Map();
      attributeOpinions.set(path, node.opinions);
    }
  }
  if (options.retainOpinions) attributeOpinions ??= new Map();

  const parseTime = performance.now() - startTime;
  // @raw-entity-enumeration-ok federated parser construction reports the count of freshly composed IFCX source rows before any live mutation view exists
  return {
    entities,
    derivedEntities: derived,
    properties,
    quantities,
    relationships,
    spatialHierarchy,
    strings,
    meshes,
    pointClouds,
    pathToId,
    idToPath,
    schemaVersion: 'IFC5',
    lengthUnitScale: IFCX_LENGTH_UNIT_SCALE,
    fileSize: totalSize,
    entityCount: entities.count,
    parseTime,
    // Federated-specific fields
    georeferencing,
    layerStack,
    pathIndex: compositionResult.pathIndex,
    compositionStats: {
      layersUsed: compositionResult.stats.layersUsed,
      inheritanceResolutions: compositionResult.stats.inheritanceResolutions,
      crossLayerReferences: compositionResult.stats.crossLayerReferences,
    },
    pathToLayers,
    ...(attributeOpinions ? { attributeOpinions } : {}),
  };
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

    return finalizeFederatedResult(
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
