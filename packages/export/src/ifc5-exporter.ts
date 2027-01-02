/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IFC5 (IFCX) Exporter
 *
 * Converts an IfcDataStore (from IFC2X3/IFC4/IFC4X3 STEP files) to the
 * IFC5 IFCX JSON format with USD geometry.
 *
 * This performs full schema conversion:
 * - Entity type mapping to IFC5 (aligned with IFC4X3 naming)
 * - Properties converted to IFCX attribute namespaces
 * - Tessellated geometry converted to USD mesh format
 * - Spatial hierarchy mapped to IFCX path-based structure
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import { PARAMETER_VALUES_SET, type MutablePropertyView } from '@ifc-lite/mutations';
import type { MeshData, GeometryResult } from '@ifc-lite/geometry';
import { IFCX_VERSION } from '@ifc-lite/data';
import { convertEntityType, type IfcSchemaVersion } from './schema-converter.js';
import { getEffectiveEntityIndex } from './effective-index.js';
import { Ifc5AppearanceWriter } from './ifc5-appearance.js';
import { IFCX_APPEARANCE_SCHEMAS, stringifyIfcx, type ComposedNode } from '@ifc-lite/ifcx';
import { buildMaterialAttribute } from './ifc5-material.js';
import { collectRequiredImports, generateUuid, stepTypeToClassName } from './ifc5-export-helpers.js';
import { readPsetsForIfc5, writePsetProperties, type PsetPropertySinks } from './ifc5-pset-properties.js';
import { Ifc5PropertyUnits } from './ifc5-property-units.js';
import { Ifc5QuantityWriter } from './ifc5-quantities.js';
import { removedValues } from './ifc5-removed-values.js';
import { addClassificationAttribute } from './ifc5-classification.js';
import { buildIfc5TreeScope } from './ifc5-tree-scope.js';
import {
  createIfc5RootAttributeReader, effectiveIfc5Name, ifc5EntityRows, ifc5RootAttributeSchemas, resolveIfc5Predefined, writeIfc5RootAttributes, type Ifc5EntityRow,
} from './ifc5-effective-rows.js';
import { ifc5ElementIds, ifc5ElementKinds, parametricDataLeftOut, type Ifc5LeftOutElement } from './ifc5-left-out.js';
import { changedPlaces, globalIdsLeftOut, ifcxSourceTree, rowsOfSource, sourcePaths } from './ifc5-changes-only.js';
import { writeSpaceBoundaries } from './ifc5-space-boundaries.js';
import { writeIfc5Georeference } from './ifc5-georeference-nodes.js';
import { writeSystemMembers } from './ifc5-systems.js';
import { attachStepRoundtrip, utf8ByteLength } from './ifc5-step-roundtrip.js';
import { tryRestoreIfcxFromStep } from './ifc5-ifcx-restore.js';
import type {
  Ifc5ExportOptions,
  Ifc5ExportResult,
  IfcxFileOutput,
  IfcxNodeOutput,
} from './ifc5-types.js';
import {
  buildIfc5EntityMaps,
  buildIfc5VisibleSet,
  getIfc5ChildrenForEntity,
} from './ifc5-entity-maps.js';
import { writeIfc5Geometry } from './ifc5-mesh-pieces.js';
import { Ifc5ParametricData } from './ifc5-parametric.js';
export { exportIfcxToStep } from './ifcx-to-step.js';
export type { Ifc5ExportOptions, Ifc5ExportResult } from './ifc5-types.js';

// ============================================================================
// Exporter
// ============================================================================

/**
 * Exports IFC data (from any schema) to IFC5 IFCX JSON format.
 */
export class Ifc5Exporter {
  private dataStore: IfcDataStore;
  private mutationView: MutablePropertyView | null;
  private geometryResult: GeometryResult | null;
  private idOffset: number;
  /** UUID path for each entity expressId (inspected by tests after `export()`). */
  private entityUuids = new Map<number, string>();

  constructor(
    dataStore: IfcDataStore,
    geometryResult?: GeometryResult | null,
    mutationView?: MutablePropertyView,
    idOffset?: number,
  ) {
    this.dataStore = dataStore;
    this.geometryResult = geometryResult ?? null;
    this.mutationView = mutationView ?? null;
    this.idOffset = idOffset ?? 0;
  }

  /**
   * Export to IFCX JSON format
   */
  export(options: Ifc5ExportOptions = {}): Ifc5ExportResult {
    if (options.changesOnly && options.preserveStep) throw new Error('preserveStep cannot be combined with changesOnly: it writes the whole source.');
    // Laid over its source, a second geometry would be drawn beside the one there, and moved again by the transforms above it (#14901).
    if (options.changesOnly && options.includeGeometry !== false && this.geometryResult?.meshes.length) {
      throw new Error('changesOnly cannot be combined with geometry: the source keeps its own. Set includeGeometry to false.');
    }
    const restored = tryRestoreIfcxFromStep(this.dataStore, this.mutationView, options); if (restored) return restored;
    const sourceSchema = (this.dataStore.schemaVersion as IfcSchemaVersion) || 'IFC4';

    // The one authority for exists / class / deleted, overlay first and source
    // buffer second (mirrors step-exporter.ts). Every entity-table loop below
    // asks this instead of `this.dataStore` directly, so a deleted entity
    // cannot reappear either as its own node or as another node's child
    // reference (#2046).
    const effective = getEffectiveEntityIndex(this.dataStore, this.mutationView, options.applyMutations !== false);
    const warnings: string[] = [];
    const rows = ifc5EntityRows(this.dataStore, this.mutationView, options.applyMutations !== false, warnings);
    const { visibleIds, excludedWithHost } = buildIfc5VisibleSet(options, rows, this.dataStore, effective);

    // One effective graph drives membership and parent selection, including overlay endpoint edits.
    const treeScope = buildIfc5TreeScope(this.dataStore, effective, options.applyMutations !== false ? this.mutationView : null);
    const treeIds = options.onlyTreeEntities !== false ? treeScope.treeIds : null;

    // The single emission gate. Three independent, deliberately separate
    // mechanisms can keep an entity out of the export — an overlay tombstone
    // (#2046), the UI-level visibility filter, and the spatial-tree filter —
    // but the *tree* the export emits must be consistent with whichever of
    // them fired. `buildIfc5EntityMaps` is fed this same predicate, so UUID
    // assignment, the parent→children grouping and the re-parenting walk
    // cannot disagree with the node loop below about what exists: a hidden
    // child used to keep its UUID and dangle off its still-visible parent,
    // and a visible child under a hidden container went unreachable (#2047).
    // Which entities are filtered is unchanged; only the tree they leave
    // behind is.
    const isFiltered = (id: number): boolean => effective.isDeleted(id) || (visibleIds !== null && !visibleIds.has(id));
    // An element is written wherever it hangs, also without any parent; what is not written is reported (#14869).
    const kindOf = ifc5ElementKinds(this.dataStore, effective, options.applyMutations !== false ? this.mutationView : null);
    const elementIds = ifc5ElementIds(rows, kindOf, treeScope.treeIds);
    const leftOutElements: Ifc5LeftOutElement[] = [];
    const typeReason = this.typeReasons(options);
    for (const row of rows) {
      const id = row.expressId;
      if (excludedWithHost.has(id)) {
        leftOutElements.push({ entityId: id, type: row.type, name: row.name, reason: 'host-excluded' });
        continue;
      }
      if (isFiltered(id) || treeIds === null || elementIds.has(id)) continue;
      const kind = kindOf(row);
      const reason = kind === 'type' ? typeReason(id) : kind === 'opening' ? kind : null;
      if (reason) leftOutElements.push({ entityId: id, type: row.type, name: row.name, reason });
    }
    const isOmitted = (id: number): boolean => isFiltered(id) || (treeIds !== null && !elementIds.has(id));
    // A changes-only file is laid over the whole tree, so its maps describe that and not the elements it holds.
    const isOutside = (id: number): boolean => effective.isDeleted(id) || (treeIds !== null && !elementIds.has(id));

    // Only what the session created can take a path or a name of the source, so its text is read for that alone.
    const sourceTree = options.changesOnly && options.applyMutations !== false && this.mutationView?.getNewEntities?.().length ? ifcxSourceTree(this.dataStore) : undefined;
    // Build UUID paths and child-name maps from spatial hierarchy
    const maps = buildIfc5EntityMaps(options.changesOnly ? rowsOfSource(rows, this.dataStore) : rows, options.changesOnly ? isOutside : isOmitted, treeScope, options.stripPathPrefix,
      (row) => elementIds.has(row.expressId), sourcePaths(this.dataStore, sourceTree ?? null));
    this.entityUuids = maps.entityUuids;

    // Build mesh lookup by expressId
    const meshByEntity = this.buildMeshLookup(options);
    const parametric = new Ifc5ParametricData({
      dataStore: this.dataStore, view: options.applyMutations !== false ? this.mutationView : null, maps, meshes: meshByEntity,
      coordinateInfo: this.geometryResult?.coordinateInfo, options,
    });
    const appearance = new Ifc5AppearanceWriter(new Set(this.entityUuids.values()), options.textureSources);

    // Collect nodes
    const nodes: IfcxNodeOutput[] = [];
    /** expressIds that actually became nodes — the root node may only point at these. */
    const emittedNodes = new Map<number, IfcxNodeOutput>();
    const emittedRows: Ifc5EntityRow[] = [];
    let propertyCount = 0;
    let meshCount = 0;
    const quantities = new Ifc5QuantityWriter(this.dataStore, options.applyMutations !== false ? this.mutationView : null, options.onlyKnownProperties !== false, treeScope.parentOf);
    const rootAttributes = createIfc5RootAttributeReader(this.dataStore, this.mutationView, options.applyMutations !== false);
    const addRemovals = removedValues(
      this.dataStore, options.changesOnly && options.applyMutations !== false ? this.mutationView : null,
      options.onlyKnownProperties !== false, options.includeProperties !== false, treeScope.parentOf, rootAttributes,
    );
    const sinks: PsetPropertySinks = { unrepresentedPropertySets: [], propertyCollisions: [], roundedIntegers: [], propertiesLeftOut: [] };
    const units = new Ifc5PropertyUnits(this.dataStore, options.applyMutations !== false ? this.mutationView : null, treeScope.parentOf);

    // Find the project entity so we can create a root node pointing to it
    let projectExpressId: number | null = null;

    for (const row of rows) {
      const expressId = row.expressId;

      // Overlay tombstone (an entity `MutablePropertyView.deleteEntity()`
      // removed), visibility filter, or spatial tree filter — see `isOmitted`.
      if (isOmitted(expressId)) continue;

      const typeName = row.type === 'IFCUNCLASSIFIED' ? 'IfcElement' : row.type;

      // Convert entity type to IFC5 (aligned with IFC4X3)
      const ifc5Type = convertEntityType(typeName.toUpperCase(), sourceSchema, 'IFC5');
      // Convert back to PascalCase for IFCX
      // A class in no schema keeps the spelling of the source; the rows have it in capitals.
      const stated = this.dataStore.entities.getTypeName(expressId);
      const ifc5Class = stepTypeToClassName(stated.toUpperCase() === ifc5Type ? stated : ifc5Type);

      if (ifc5Class === 'IfcProject') {
        projectExpressId ??= expressId; // a later project of the file is listed beside it, from `rootIds` (#16085)
      }

      // Get UUID path for this entity
      const path = this.entityUuids.get(expressId) || generateUuid(expressId);

      // Build attributes
      const attributes: Record<string, unknown> = {};

      // IFC class (requires both code and uri per official schema)
      attributes['bsi::ifc::class'] = {
        code: ifc5Class,
        uri: `https://identifier.buildingsmart.org/uri/buildingsmart/ifc/5/class/${ifc5Class}`,
      };

      // Name → bsi::ifc::prop::Name. A cleared Name stays empty rather than the spatial-tree fallback (#15040).
      const ifcxNode = rootAttributes.ifcxNode(expressId);
      const root = rootAttributes.effective(expressId, row.type);
      const editedName = effectiveIfc5Name(row.name, expressId, row.type, options.applyMutations !== false ? this.mutationView : null, ifcxNode, this.dataStore.schemaVersion);
      const legacyName = ifcxNode?.attributes.get('bsi::ifc::name');
      const sourceStatesEmptyName = typeof legacyName === 'string' ? legacyName === '' : ifcxNode?.attributes.get('bsi::ifc::prop::Name') === '';
      const nameCleared = (options.applyMutations !== false && Boolean(this.mutationView) && Boolean(this.dataStore.entities.getName(expressId)) && !editedName) || (sourceStatesEmptyName && !editedName);
      const name = editedName || (nameCleared ? '' : maps.spatialNodeNames.get(expressId));
      if (name || nameCleared) {
        attributes['bsi::ifc::prop::Name'] = name ?? '';
      }

      // Root text and the effective class choice (#15115, #15380)
      const effectivePredefined = resolveIfc5Predefined(row, root, options.applyMutations !== false ? this.mutationView : null, sourceSchema, ifcxNode, warnings);
      writeIfc5RootAttributes(attributes, root, effectivePredefined, options.changesOnly === true, Boolean(ifcxNode), row.classLabel);

      // Properties
      if (options.includeProperties !== false) {
        propertyCount += this.writePropertiesForEntity(attributes, expressId, options, units, sinks, rootAttributes.ifcxNode, parametric.has(expressId));
        quantities.write(attributes, expressId);
      }

      // Material (bsi::ifc::material) — see ifc5-material.ts.
      if (options.includeProperties !== false) {
        const material = buildMaterialAttribute(this.dataStore, expressId);
        if (material) {
          attributes['bsi::ifc::material'] = material;
        }
      }

      addClassificationAttribute(this.dataStore, expressId, attributes);
      addRemovals(attributes, expressId, { name: editedName, ...root, predefinedType: effectivePredefined });

      // Build node
      const node: IfcxNodeOutput = { path };

      // Children from spatial hierarchy
      const children = options.changesOnly ? {} : getIfc5ChildrenForEntity(maps, expressId);
      if (Object.keys(children).length > 0) node.children = children;

      if (parametric.has(expressId)) parametric.write(expressId, node, attributes);
      else meshCount += writeIfc5Geometry(nodes, node, attributes, meshByEntity.get(expressId), appearance, this.geometryResult?.coordinateInfo);

      if (Object.keys(attributes).length > 0) node.attributes = attributes;

      nodes.push(node);
      emittedNodes.set(expressId, node);
      emittedRows.push(row);
    }

    if (!options.changesOnly) nodes.push(...writeSpaceBoundaries(this.dataStore, maps, emittedNodes));
    const { groupMembersLeftOut, membersWithoutNode } = writeSystemMembers(this.dataStore, options.applyMutations !== false ? this.mutationView : null, rows, maps, emittedNodes, options.changesOnly === true, nodes);
    for (const row of membersWithoutNode) {
      const kind = kindOf(row);
      const reason = kind === 'type' ? 'changed-type' : kind === 'opening' ? kind : null;
      if (reason && !leftOutElements.some(({ entityId }) => entityId === row.expressId)) leftOutElements.push({ entityId: row.expressId, type: row.type, name: row.name, reason });
    }

    // Add a document root node that contains the project (IFCX convention).
    const rootChildren: Record<string, string> = Object.create(null);
    if (projectExpressId !== null && !options.changesOnly) {
      const projectUuid = maps.entityUuids.get(projectExpressId);
      if (projectUuid) {
        const projectName = maps.childNames.get(projectExpressId) || 'Project';
        rootChildren[projectName] = projectUuid;
      }
    }
    // ...plus every emitted entity without a parent in the file: a filter
    // severed it from the tree, or the model states none (#14869). It is no
    // child of the project then, and gets no container either. Without this they would be emitted as nodes that nothing lists as a child —
    // present in `data`, unreachable from the root — which is the same
    // orphaning the re-parenting walk exists to prevent, just in the branch
    // where no ancestor was emitted (#2047). Note the project itself may be
    // filtered out (isolating a single element does exactly that), in which
    // case this bucket is the only thing that gives the document a root.
    // Names come from the same `childNames` pass that named the project, and
    // that pass groups the whole root bucket together, so these keys cannot
    // collide with each other or with it.
    for (const id of options.changesOnly ? [] : maps.rootIds) {
      if (id === projectExpressId) continue;
      if (!emittedNodes.has(id)) continue;
      const uuid = maps.entityUuids.get(id);
      if (!uuid) continue;
      rootChildren[maps.childNames.get(id) || `e${id}`] = uuid;
    }
    if (Object.keys(rootChildren).length > 0) {
      nodes.unshift({ path: maps.rootPath, children: rootChildren, attributes: {} });
    }

    if (options.changesOnly && options.applyMutations !== false && this.mutationView) {
      for (const place of changedPlaces(this.dataStore, this.mutationView, maps, treeScope, (id) => elementIds.has(id) && emittedNodes.has(id), options, treeIds === null, sourceTree)) nodes.push(place);
    }
    nodes.push(...appearance.images);
    const georeference = writeIfc5Georeference(this.dataStore, this.mutationView, options, rows, maps, nodes);
    const carried = parametric.finish(nodes, emittedNodes);
    meshCount += carried.meshCount;
    const stepSchemas = options.preserveStep
      ? attachStepRoundtrip(this.dataStore, this.mutationView, sourceSchema, options.applyMutations !== false, options.visibleOnly, nodes, emittedNodes, options.georefMutations) : {};

    // Determine required imports by scanning which attribute namespaces are used
    const imports = collectRequiredImports(nodes);

    // Assemble IFCX file
    const file: IfcxFileOutput = {
      header: {
        id: `ifcx_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
        ifcxVersion: IFCX_VERSION,
        dataVersion: options.dataVersion || '1.0.0',
        author: options.author || 'ifc-lite',
        timestamp: new Date().toISOString(),
      },
      imports,
      schemas: { ...carried.schemas, ...ifc5RootAttributeSchemas(nodes), ...(appearance.images.length ? IFCX_APPEARANCE_SCHEMAS : {}), ...georeference.schemas, ...stepSchemas },
      data: nodes,
    };

    const content = stringifyIfcx(file, options.prettyPrint !== false);

    return {
      content,
      stats: {
        nodeCount: nodes.length,
        propertyCount,
        meshCount,
        fileSize: utf8ByteLength(content),
        skippedCount: sinks.unrepresentedPropertySets.length,
        unrepresentedPropertySets: sinks.unrepresentedPropertySets,
        propertyCollisions: sinks.propertyCollisions,
        roundedIntegers: sinks.roundedIntegers,
        leftOutElements,
        parametricDataLeftOut: parametricDataLeftOut(this.dataStore, emittedRows.filter(({ expressId }) => !parametric.has(expressId))),
        groupMembersLeftOut,
        georeferencingLeftOut: georeference.leftOut,
        globalIdsLeftOut: options.changesOnly ? globalIdsLeftOut(this.dataStore, emittedRows) : [],
        quantitiesLeftOut: quantities.leftOut,
        propertiesLeftOut: sinks.propertiesLeftOut,
        ...(warnings.length ? { warnings } : {}),
        ...(quantities.serverLengthUnitNote ? { serverLengthUnitNote: quantities.serverLengthUnitNote } : {}),
      },
    };
  }

  /** Why a type object is named in the result: the session changed it, or it was asked for. */
  private typeReasons(options: Ifc5ExportOptions): (id: number) => 'changed-type' | 'type' | null {
    const view = options.applyMutations !== false ? this.mutationView : null;
    let named: Set<number> | undefined; // collected once: asking for one entity goes through all deleted sets
    return (id) => {
      named ??= view?.getEditedEntityIds?.() ?? new Set();
      if (view?.hasNewEntity?.(id) || (named.has(id) && view?.getEffectiveChanges?.(id).length)) return 'changed-type';
      return options.isolatedEntityIds?.has(id) ? 'type' : null;
    };
  }

  // --------------------------------------------------------------------------
  // Properties & geometry lookup
  // --------------------------------------------------------------------------

  private writePropertiesForEntity(
    attributes: Record<string, unknown>, entityId: number, options: Ifc5ExportOptions, units: Ifc5PropertyUnits, sinks: PsetPropertySinks,
    ifcxNodeOf: (id: number) => ComposedNode | undefined, isParametric: boolean,
  ): number {
    const psets = readPsetsForIfc5(this.dataStore, this.mutationView, entityId, options.applyMutations !== false, ifcxNodeOf);
    // With its parametric data in the file, a reader gets the set of stored inputs from there.
    return writePsetProperties(attributes, entityId, isParametric ? psets.filter(({ name }) => name !== PARAMETER_VALUES_SET) : psets, options.onlyKnownProperties !== false, units, sinks);
  }

  /**
   * Build mesh lookup from GeometryResult, keyed by original expressId.
   */
  private buildMeshLookup(options: Ifc5ExportOptions): Map<number, MeshData[]> {
    const lookup = new Map<number, MeshData[]>();
    if (!this.geometryResult || options.includeGeometry === false) return lookup;

    for (const mesh of this.geometryResult.meshes) {
      // Convert global expressId back to original local expressId
      const localId = mesh.expressId - this.idOffset;
      const id = localId > 0 ? localId : mesh.expressId;
      const meshes = lookup.get(id);
      if (meshes) meshes.push(mesh);
      else lookup.set(id, [mesh]);
    }
    return lookup;
  }
}
