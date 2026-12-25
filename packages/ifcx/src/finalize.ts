/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The one post-composition step: extraction phases and result assembly,
 * shared by `parseIfcx`, `parseFederatedIfcx` and `addIfcxOverlay`.
 *
 * It is async so that work between composition and extraction can await.
 * Every caller must await it; the overlay path uses `return await` so a
 * rejection reaches its rollback `catch`.
 */

import type { ComposedNode } from './types.js';
import type { IfcxParseOptions, IfcxParseResult } from './parse-result.js';
import type { FederatedIfcxParseResult, FederatedParseOptions } from './index.js';
import { extractGeoreference } from './georeference.js';
import { ATTR, SPATIAL_TYPES, isTypedPropertyValue, parseV5aKey } from './types.js';
import { quantityTypeOf } from './quantity-records.js';
import { extractEntities } from './entity-extractor.js';
import { extractProperties, mirroredFlatPropertyKeys, routesToQuantityTable } from './property-extractor.js';
import { extractImportedScene } from './imported-scene.js';
import { buildHierarchy } from './hierarchy-builder.js';
import { IFCX_LENGTH_UNIT_SCALE } from './units.js';
import { withoutStatedValues } from './param/parameter-values.js';
import { materialAssociations, typeAssociations, typeDefinitions } from './definitions.js';
import {
  StringTable,
  RelationshipGraphBuilder,
  RelationshipType,
  QuantityTableBuilder,
} from '@ifc-lite/data';
import type { QuantityTable, RelationshipGraph } from '@ifc-lite/data';
import type { FederatedCompositionResult } from './federated-composition.js';
import type { LayerStack } from './layer-stack.js';
import type { AttributeOpinions } from './opinions.js';
import { embeddedDefinitionReader } from './param/embedded-definitions.js';
import type { ParamDiagnostic } from './param/evaluator.js';
import { evaluateOccurrences } from './param/evaluate-occurrences.js';

/**
 * Extract entities, properties, geometry, hierarchy, relationships and
 * quantities from composed nodes and assemble the parse result.
 */
export async function finalizeIfcx(
  composed: Map<string, ComposedNode>,
  fileSize: number,
  startTime: number,
  options: IfcxParseOptions
): Promise<IfcxParseResult> {
  const { georeference: georeferencing, paths: georeferencePaths } = extractGeoreference(composed);
  const types = typeDefinitions(composed);
  const getDefinition = embeddedDefinitionReader(composed);

  // Phase 3: Extract entities
  options.onProgress?.({ phase: 'entities', percent: 0 });
  const strings = new StringTable();
  const { entities, derived, pathToId, idToPath } = extractEntities(composed, strings, types, options.knownIds);
  options.onProgress?.({ phase: 'entities', percent: 100 });

  // Phase 4: Extract properties
  options.onProgress?.({ phase: 'properties', percent: 0 });
  const properties = extractProperties(composed, pathToId, strings, getDefinition);
  options.onProgress?.({ phase: 'properties', percent: 100 });

  // Phase 5: Extract geometry
  options.onProgress?.({ phase: 'geometry', percent: 0 });
  const paramDiagnostics: ParamDiagnostic[] = [];
  const invalidBakePaths = new Set<string>();
  const pending = evaluateOccurrences(composed, pathToId, {
    ...options,
    onParamDiagnostic: diagnostic => {
      paramDiagnostics.push(diagnostic);
      if (diagnostic.status === 'invalid' && diagnostic.code === 'outputDigest') invalidBakePaths.add(diagnostic.path);
      options.onParamDiagnostic?.(diagnostic);
    },
  }, getDefinition);
  const evaluated = pending ? await pending : undefined;
  const { meshes, displayOnlyMeshes, pointClouds } = extractImportedScene(composed, pathToId, evaluated, invalidBakePaths);
  options.onProgress?.({ phase: 'geometry', percent: 100 });

  // Phase 6: Build hierarchy
  options.onProgress?.({ phase: 'hierarchy', percent: 0 });
  const spatialHierarchy = buildHierarchy(composed, pathToId, types);
  options.onProgress?.({ phase: 'hierarchy', percent: 100 });

  // Phase 7: Build relationships
  options.onProgress?.({ phase: 'relationships', percent: 0 });
  const relationships = buildRelationships(composed, pathToId, types);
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
    ...(displayOnlyMeshes.length ? { displayOnlyMeshes } : {}),
    ...(paramDiagnostics.length > 0 ? { paramDiagnostics } : {}),
    pointClouds,
    pathToId,
    idToPath,
    schemaVersion: 'IFC5',
    lengthUnitScale: IFCX_LENGTH_UNIT_SCALE,
    fileSize,
    entityCount: entities.count,
    parseTime,
    georeferencing,
    ...(georeferencing ? { georeferencePaths } : {}),
  };
}

/**
 * Finalize a federated composition: the shared core plus the layer fields.
 * Shared by parseFederatedIfcx (initial parse) and addIfcxOverlay
 * (incremental overlay add), so an overlay only pays for composing the
 * existing layer stack plus extraction, not re-parsing every layer buffer.
 */
export async function finalizeFederatedResult(
  layerStack: LayerStack,
  compositionResult: FederatedCompositionResult,
  totalSize: number,
  startTime: number,
  options: FederatedParseOptions
): Promise<FederatedIfcxParseResult> {
  // Convert composed nodes to standard ComposedNode format for extractors
  const composed = new Map<string, ComposedNode>();
  for (const [path, node] of compositionResult.composed) {
    composed.set(path, node as ComposedNode);
  }
  const core = await finalizeIfcx(composed, totalSize, startTime, options);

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

  return {
    ...core,
    // Measured after pathToLayers and attributeOpinions, so it covers the federated fields.
    parseTime: performance.now() - startTime,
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
 * Build relationship graph from composed nodes.
 * In IFCX, relationships are implicit in the children structure, except for
 * system membership which rides the `bsi::ifc::system::partofsystem`
 * attribute (see {@link collectRefs}).
 */
function buildRelationships(
  composed: Map<string, ComposedNode>,
  pathToId: Map<string, number>,
  types: ReadonlyMap<string, string>,
): RelationshipGraph {
  const builder = new RelationshipGraphBuilder();
  let relId = 1;

  for (const node of composed.values()) {
    const parentId = pathToId.get(node.path);
    if (parentId === undefined) continue;

    for (const child of nearestEntities(node, pathToId)) {
      const childId = pathToId.get(child.path);
      // No container holds a type, wherever the file lists its node.
      if (childId !== undefined && !types.has(child.path)) {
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
  for (const { materialPath, ownerPath } of materialAssociations(composed, types)) {
    const materialId = pathToId.get(materialPath);
    const ownerId = pathToId.get(ownerPath);
    if (materialId !== undefined && ownerId !== undefined) builder.addEdge(materialId, ownerId, RelationshipType.AssociatesMaterial, relId++);
  }
  for (const { typePath, objectPath } of typeAssociations(composed, types)) {
    const typeId = pathToId.get(typePath);
    const objectId = pathToId.get(objectPath);
    if (typeId !== undefined && objectId !== undefined) builder.addEdge(typeId, objectId, RelationshipType.DefinesByType, relId++);
  }

  return builder.build();
}

/** The entities directly below `node`: a node without a class, such as a plain transform, stands for the ones below it. */
function nearestEntities(node: ComposedNode, pathToId: Map<string, number>): Iterable<ComposedNode> {
  const found = new Set<ComposedNode>();
  const visited = new Set<string>([node.path]);
  const pending = [node.children.values()];
  while (pending.length > 0) {
    const next = pending[pending.length - 1].next();
    if (next.done) { pending.pop(); continue; }
    const child = next.value;
    if (visited.has(child.path)) continue;
    visited.add(child.path);
    if (pathToId.has(child.path)) found.add(child);
    else pending.push(child.children.values());
  }
  return found;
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
  const parentClass = (parent.attributes.get(ATTR.CLASS) as { code?: string })?.code;
  const childClass = (child.attributes.get(ATTR.CLASS) as { code?: string })?.code;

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
    const ifcClass = (node.attributes.get(ATTR.CLASS) as { code?: string })?.code;
    const qsetName = ifcClass ? `Qto_${ifcClass.replace('Ifc', '')}BaseQuantities` : 'BaseQuantities';
    const attributes = withoutStatedValues(node.attributes);
    const mirrored = mirroredFlatPropertyKeys(attributes); // #5376: a flat mirror of a qualified value
    for (const [key, value] of attributes) {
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
        quantityType: (v5a ? quantityTypeOf(value) : undefined) ?? getQuantityType(propName, v5a ? v5a.setName.startsWith('Qto_') : true),
        value: effective as number,
        ...(isTypedPropertyValue(value) && value.unit ? { unitSymbol: value.unit } : {}),
      });
    }
  }

  return builder.build();
}
