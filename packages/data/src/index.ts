/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * @ifc-lite/data - Columnar data structures
 */

export { IFCX_VERSION, PARAMETER_VALUES_SET } from './ifcx-version.js';
export { StringTable } from './string-table.js';
export { EntityTableBuilder, entityTableFromColumns, entityTableToColumns } from './entity-table.js';
export { exactTypeName, exactNameOfRow } from './exact-type-name.js';
export type { ExactTypeNameSource } from './exact-type-name.js';
export { resolvedTypeName } from './resolved-type-name.js';
export type { EntityTable, EntityTableColumns } from './entity-table.js';
export { PropertyTableBuilder, propertyTableFromColumns, propertyTableToColumns, comparePropertyValues } from './property-table.js';
export { readIntegerColumns } from './property-table-value.js';
export { groupPropertySetsByInstance } from './group-property-sets.js';
export type { PropertyTable, PropertyTableColumns, PropertySet, Property, PropertyValue } from './property-table.js';
export { QuantityTableBuilder, quantityTableFromColumns, quantityTableToColumns } from './quantity-table.js';
export { groupQuantitySetsByInstance } from './group-quantity-sets.js';
export type { QuantityTable, QuantityTableColumns, QuantitySet, Quantity } from './quantity-table.js';
export {
  RelationshipGraphBuilder,
  buildCSR,
  relationshipEdgesFromColumns,
  relationshipGraphFromEdges,
  relationshipGraphFromColumns,
  relationshipGraphToColumns,
} from './relationship-graph.js';
export type {
  RelationshipGraph,
  RelationshipEdges,
  RelationshipEdgesColumns,
  RelationshipGraphColumns,
  Edge,
  RelationshipInfo,
} from './relationship-graph.js';
export { edgeSurvives, flattenRelationshipEdges, binarySearchU32 } from './relationship-graph-helpers.js';
export type { FlattenedRelationshipEdge } from './relationship-graph-helpers.js';
export { RelationshipType, relationshipTypeName } from './relationship-type.js';
export { parseCsvText } from './csv-read.js';
export * from './types.js';
// Explicitly export const enums for runtime use
export { IfcTypeEnum, PropertyValueType, QuantityType, EntityFlags } from './types.js';
export type { SpatialNode, SpatialHierarchy } from './types.js';
export {
  IFC_BUILDING_STOREY_ELEVATION_INDEX,
  IFC_BUILDING_STOREY_PLACEMENT_INDEX,
  STOREY_ELEVATION_MATCH_TOLERANCE_M,
  findStoreyByElevation,
} from './storey-elevation.js';
// The absent-RefDirection fill, one definition shared with the renderer (#5922).
export { firstProjAxis } from './axis2-placement.js';
// The one PlacementRelTo chain walker (#7791): iterative, visited set, no depth cap.
export { walkPlacementChain } from './placement-chain.js';
export type { PlacementChain, PlacementChainEnd, PlacementChainOptions } from './placement-chain.js';
export type { IfcStoreBase, IfcSourceHeader, SharedFileRecords } from './data-store.js';
export { recordSchemaOf } from './data-store.js';
export { getAggregatedChildren, collectAggregatedDescendants } from './decomposition.js';
export type { DecompositionRelationships } from './decomposition.js';
export { collectSpatialAncestors } from './ancestor-lookup.js';
export type { AncestorRelationships } from './ancestor-lookup.js';
export { linearToSrgb } from './color.js';
// Schema-agnostic STEP serialization primitives — the single source of truth
// re-exported by the per-schema serializer bundles (parser runtime + codegen).
export {
  isEntityRef,
  isEnumValue,
  ref,
  enumVal,
  serializeValue,
  stepString,
  formatStepReal,
  toStepLineWithRegistry,
  generateHeader,
  generateStepFileWithRegistry,
  parseStepValue,
  escapeStepString,
} from './step-serializers.js';
export { isCompleteStepNumericLiteral } from './step-numeric-literal.js';
export { holdsInteger, largeIntegerDigits, roundedPropertyValue } from './large-integer.js';
export {
  fileSchemaIdentifier,
  validateStepTargetSchema,
  type ResolvedStepTargetSchema,
  type StepTargetSchemaFamily,
  type StepTargetIdentifier,
} from './file-schema-identifier.js';
export type {
  StepValue,
  EntityRef,
  EnumValue,
  StepEntity,
  StepSchemaRegistry,
} from './step-serializers.js';
export * from './spatial-types.js';
export * from './epsg-types.js';
export {
  loadEpsgIndex,
  loadEpsgIndexByCode,
  loadEpsgIndexDatasetVersion,
  lookupEpsgByCode,
  lookupProj4,
  searchEpsgIndex,
} from './epsg-index.js';
export {
  createEpsgCrsCatalog,
  getEpsgAreaOfUse,
  getEpsgAreasOfUse,
  getEpsgCompoundComponents,
  getEpsgUnits,
  isLonLatInAreaOfUse,
  isLonLatInEpsgAreaOfUse,
  loadEpsgExtentsDatasetVersion,
  loadEpsgExtentsFetchedDate,
} from './epsg-extents.js';
export type {
  EpsgAreaOfUse,
  EpsgCatalogAreaOfUse,
  EpsgCatalogEntry,
  EpsgCompoundComponents,
  EpsgCrsCatalog,
  EpsgCrsKind,
  EpsgUnit,
  EpsgUnits,
} from './epsg-extents.js';

// Entity name mapping (UPPERCASE → PascalCase)
export { IFC_ENTITY_NAMES } from './ifc-entity-names.js';

// Per-version IFC schema lookup (used by `@ifc-lite/ids` audit)
export {
  getEntities,
  getPropertySets,
  getPartOfRelations,
  getDataTypes,
  getAttributes,
  findEntity,
  findPropertySet,
  findDataType,
  findAttribute,
  getInheritanceChain,
  isEntitySubtypeOf,
  RESERVED_PSET_PREFIXES,
} from './ifc-schema/index.js';
export { getAttributeXsdTypes } from './ifc-schema/attribute-xsd-types.js';
export { expandTypeNamesToDescendants } from './ifc-schema/descendants.js';
export {
  getNonEntityTypeNamesUpper,
  schemaEntityAttributeNames,
  resolveSchemaEntityAttributeNames,
} from './ifc-schema/entity-attribute-names.js';
export {
  resolvePredefinedTypeChoice,
  type PredefinedTypeResolution,
  type PredefinedTypeSourceKind,
} from './ifc-schema/predefined-type-domain.js';

// Raw bundled entity tables — exposed so synchronous consumers (parser
// categorizer, geometry routers) can walk the inheritance chain across
// every IFC version in one map without the async wrappers above. Treat
// as read-only.
//
// Each also has a getter that decodes the table on first call and returns the
// same array afterwards. The constants decode when this module loads; code
// that may not need a table on every load (the parser) uses the getters.
export { ENTITIES_IFC2X3, getEntitiesIfc2x3 } from './ifc-schema/generated/entities-ifc2x3.js';
export { ENTITIES_IFC4 } from './ifc-schema/generated/entities-ifc4.js';
// ENTITIES_IFC4 checked against the IFC4 EXPRESS schema (#5204): what every
// schema-specific IFC4 reader should use. The raw table above is lint-gated.
export { ENTITIES_IFC4_EXPRESS, getEntitiesIfc4Express } from './ifc-schema/entities-ifc4-express.js';
export { ENTITIES_IFC4X3, getEntitiesIfc4x3 } from './ifc-schema/generated/entities-ifc4x3.js';
// The upstream SchemaInfo tables the `ENTITIES_*` lists come from also carry
// EXPRESS *defined types* (`IfcLengthMeasure`, `IfcBoolean`, `IfcTextAlignment`,
// …) as rows, because IDS needs their names. They are not instantiable
// entities, so a synchronous consumer deciding "is this a class I may create?"
// has to subtract them, and this is the authoritative list to subtract.
// Raw and read-only for the same reason as the entity tables above; the async
// `findDataType` cannot answer inside a synchronous guard.
export { IFC_DATA_TYPES, getIfcDataTypes } from './ifc-schema/generated/data-types.js';
// The exported-constant form of a lazily decoded table, and the record of
// which ones a realm evaluated (the viewer's build-tail gate keeps them off
// its startup chunks).
export { eagerSchemaTable, eagerSchemaTablesEvaluated } from './ifc-schema/table-codec.js';
export type {
  IfcAttributeInfo,
  IfcDataTypeInfo,
  IfcEntityInfo,
  IfcPropertyInfo,
  IfcPropertySetInfo,
  IfcSchemaVersion,
  PartOfRelationInfo,
} from './ifc-schema/index.js';

// Logging utilities
export { createLogger, logger, type LogLevel, type LogContext } from './logger.js';

// The one event-loop yield (#12214); scripts/check-yield-copies.mjs blocks copies.
export { yieldForPaint, yieldToEventLoop, yieldToTask, yieldToTimer } from './yield-to-event-loop.js';

// SAB-safe TextDecoder helper. Both Firefox and Chromium reject
// `TextDecoder.decode()` on SharedArrayBuffer-backed views as a
// Spectre-class timing-attack mitigation; this helper transparently
// routes those calls through a thread-local scratch buffer.
export { safeUtf8Decode, textDecoderAcceptsSab } from './utf8-decode.js';

export { spatialLookups, spatialRoots } from './spatial-lookups.js';

// Effective entity enumeration for a live session: source index minus
// tombstones plus overlay-created entities, retypes applied (#5249). The one
// algorithm; `@ifc-lite/mutations`' `iterateEffectiveEntityIds` delegates here.
export {
  iterateEffectiveEntities,
  countEffectiveEntityTypes,
  sourceEntityClasses,
  type DerivedEntities,
  type EffectiveEntity,
  type EffectiveEntityOverlay,
  type EffectiveEntitySource,
} from './effective-entities.js';

// Shared reader for `__IFC_LITE_*` runtime perf flags (#6962). The viewer's
// registry (apps/viewer/src/lib/perf/flags.ts) declares the flags; geometry
// reads its own three through the same function.
export {
  readPerfFlagRaw,
  readPerfFlagUrlParam,
  parsePerfFlagUrlValue,
  type PerfFlagBinding,
  type PerfFlagGlobalName,
} from './perf-flag-reader.js';
