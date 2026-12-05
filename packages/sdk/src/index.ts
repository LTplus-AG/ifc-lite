/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * @ifc-lite/sdk — The scripting SDK for ifc-lite
 *
 * Single entry point for all BIM automation:
 *
 * ```ts
 * import { createBimContext } from '@ifc-lite/sdk';
 *
 * // Embedded mode (viewer internal)
 * const bim = createBimContext({ backend: myLocalBackend });
 *
 * // Connected mode (cross-tab)
 * import { BroadcastTransport } from '@ifc-lite/sdk';
 * const transport = new BroadcastTransport('ifc-lite');
 * const bim = createBimContext({ transport });
 *
 * // Use the API
 * const walls = bim.query().byType('IfcWall').toArray();
 * bim.viewer.colorize(walls.map(w => w.ref), '#ff0000');
 * ```
 */

// ============================================================================
// Schema-aware normalizer wiring
// ============================================================================
// The mutations package can't import the parser registry (cycle), so it
// only enforces a regex shape on `addEntity()` types. By registering
// the parser's registry helpers at SDK load time we promote that to
// a full schema-registry check — typos like `IfcWal` get rejected,
// and callers see canonical PascalCase on `EntityRef.type`.
import { normalizeIfcTypeName, isKnownType, isInstantiable } from '@ifc-lite/parser';
import { setEntityTypeNormalizer } from '@ifc-lite/mutations';
setEntityTypeNormalizer((type) => {
  // Reject anything the schema registry doesn't know about. Vendor
  // extensions are intentionally not allowed via this path — scripts
  // should consume the raw-attribute API for those.
  if (!isKnownType(type)) return '';
  // Reject abstract EXPRESS supertypes (IfcProduct, IfcRoot,
  // IfcRelationship, ...). They are real classes, so `isKnownType` alone
  // accepts them, but they cannot be instantiated: writing
  // `#N=IFCPRODUCT(...)` produces a STEP record that isn't valid IFC
  // (#2035). This is the single choke point every authoring boundary
  // funnels through (SDK `store.addEntity`, `StoreEditor.addEntity` for
  // direct callers, and the MCP `entity_create` tool via `ensureEditor()`),
  // so the check belongs here rather than duplicated at each call site.
  if (!isInstantiable(type)) return '';
  return normalizeIfcTypeName(type);
});

// ============================================================================
// Core
// ============================================================================

export { BimContext, createBimContext } from './context.js';

// ============================================================================
// Types
// ============================================================================

export type {
  // Entity references
  EntityRef,
  EntityRefString,
  EntityData,
  EntityAttributeData,
  PropertySetData,
  PropertyData,
  QuantitySetData,
  QuantityData,
  ClassificationData,
  MaterialData,
  MaterialLayerData,
  MaterialProfileData,
  MaterialConstituentData,
  TypePropertiesData,
  DocumentData,
  EntityRelationshipsData,

  // Model
  ModelInfo,
  FileAttachmentInfo,
  SchemaVersion,

  // Query
  QueryDescriptor,
  QueryFilter,
  ComparisonOp,

  // Viewer
  CameraState,
  ProjectionMode,

  // Spatial
  AABB,
  SpatialPlane,
  SpatialFrustum,

  // Mutation
  MutationRecord,

  // Events
  BimEventType,
  BimEventData,
  BimEventHandler,

  // Transport protocol
  SdkRequest,
  SdkResponse,
  SdkEvent,
  Transport,

  // Backend
  BimBackend,
  BimContextOptions,

  // Backend namespace interfaces
  ModelBackendMethods,
  QueryBackendMethods,
  SelectionBackendMethods,
  VisibilityBackendMethods,
  ViewerBackendMethods,
  MutateBackendMethods,
  StoreBackendMethods,
  SpacesBackendMethods,
  StyleBackendMethods,
  AddColumnInStoreParams,
  AddWallInStoreParams,
  AddSlabInStoreParams,
  AddSlabRectangleParams,
  AddSlabPolygonParams,
  AddBeamInStoreParams,
  AddDoorInStoreParams,
  AddWindowInStoreParams,
  AddSpaceInStoreParams,
  AddSpaceRectangleParams,
  AddSpacePolygonParams,
  AddRoofInStoreParams,
  AddRoofRectangleParams,
  AddRoofPolygonParams,
  AddPlateInStoreParams,
  AddPlateRectangleParams,
  AddPlatePolygonParams,
  AddMemberInStoreParams,
  SpatialBackendMethods,
  ExportBackendMethods,
  LensBackendMethods,
  FilesBackendMethods,
  ScheduleBackendMethods,
  CostBackendMethods,

  // Schedule data
  ScheduleExtractionData,
  ScheduleTaskData,
  ScheduleTaskTimeData,
  ScheduleSequenceData,
  WorkScheduleData,
  WorkCalendarData,
  WorkTimeData,
  RecurrencePatternData,
  TimePeriodData,
  ScheduleSequenceType,
  ScheduleTaskDurationType,

  StructuralBackendMethods,

  // Structural analysis data
  StructuralExtractionData,
  StructuralAnalysisModelData,
  StructuralMemberData,
  StructuralConnectionData,
  StructuralActivityData,
  StructuralLoadGroupData,
  StructuralResultGroupData,
  StructuralLoadData,
  StructuralLoadConfigurationData,
  StructuralLoadConfigurationEntryData,
  StructuralLoadDropReason,
  BoundaryConditionData,
} from './types.js';
export type { SectionPlane } from './section-plane.js';

export type {
  CostSchemaVersion, CostQuantityDimension, CostDiagnosticCode, CostDiagnosticData,
  CostScheduleData, CostAppliedValueData, CostValueData, CostItemData, CostQuantityData,
  CostUnitData, CostMeasureWithUnitData, CostRelationshipType, CostRelationshipData,
  CostGraphData, CostEvaluationOptions, CostEvaluationData, CostReadOptions,
} from './cost-types.js';

export { entityRefToString, stringToEntityRef, dispatchToBackend } from './types.js';

// ============================================================================
// Namespaces (for type access)
// ============================================================================

export { QueryBuilder, QueryNamespace } from './namespaces/query.js';
// Re-exported from @ifc-lite/query so a `.select()` caller can `instanceof`
// check the failure without depending on @ifc-lite/query directly (#4094).
export { SelectorUnsupportedError } from '@ifc-lite/query';
export { ModelNamespace } from './namespaces/model.js';
export { ViewerNamespace } from './namespaces/viewer.js';
export { MutateNamespace } from './namespaces/mutate.js';
export { StoreNamespace } from './namespaces/store.js';
export { LensNamespace } from './namespaces/lens.js';
export { ExportNamespace } from './namespaces/export.js';
export type { ExportCsvOptions, ExportStepOptions, ExportHbjsonOptions, ExportDfjsonOptions } from './namespaces/export.js';
export { GeorefNamespace } from './namespaces/georef.js'; export { GeoreferencingError } from './georef/types.js';
export { epsgName } from './georef/validate.js'; export { readGeoreferencing } from './georef/read.js';
export type {
  GeoreferencingBackendMethods, GeoreferencingErrorCode, GeoreferencingSetInput, GeoreferencingState, GeoreferencingUpdateInput,
  GeoreferencingWriteRequest, GeoreferencingWriteResult, GeorefMapConversionAttributes, GeorefMapConversionState, GeorefMapUnitDecision,
  GeorefProjectedCRSAttributes, GeorefProjectedCRSState, GeorefRigidOperationState, GeorefSiteLocationState, GeorefSource, GeorefStorage,
  GeorefCheckOptions, GeorefCheckReport, GeorefFixPlan, GeorefFixPlanOptions, GeorefFixResult, GeorefPlannedFix, GeorefSiteInput, GeorefSiteWriteResult, } from './georef/types.js';

// IDS — full validation, facets, constraints, translation
export { IDSNamespace, IDSAuthoringNamespace, IDSAuthoringDocument } from './namespaces/ids.js';
export type { IDSValidationSummary, IDSSupportedLocale, IDSValidateOptions, IDSAuthoringApplyResult, IDSAuthoringLintOptions } from './namespaces/ids.js';

// BCF — full collaboration: topics, viewpoints, comments, GUID, colors, IDS→BCF
export {
  BCFNamespace,
  IncompleteCameraStateError,
  MissingSectionBoundsError,
} from './namespaces/bcf.js';
export type {
  TopicOptions,
  CommentOptions,
  ViewpointOptions,
  ExtractedViewpointState,
  IDSBCFOptions,
} from './namespaces/bcf.js';

// Drawing — section cuts, styles, symbols, sheets, SVG, graphic overrides
export { DrawingNamespace } from './namespaces/drawing.js';
export type { SectionCutOptions, FloorPlanOptions, SVGExportOptions, GraphicOverrideOptions, SheetOptions } from './namespaces/drawing.js';

// List — entity tables, column discovery, CSV export
export { ListNamespace } from './namespaces/list.js';
export type { ListColumn, ListCondition, ListDefinition } from './namespaces/list.js';

export { SpatialNamespace } from './namespaces/spatial.js';
export { EventsNamespace } from './namespaces/events.js';
export { CreateNamespace } from './namespaces/create.js';
export { FilesNamespace } from './namespaces/files.js';
export { ScheduleNamespace } from './namespaces/schedule.js';
export { StructuralNamespace } from './namespaces/structural.js';
export { CostNamespace } from './namespaces/cost.js';
export { createCostBackend } from './cost-backend.js';
export { createEffectiveRecordOverlay } from './effective-record-overlay.js';
export type { CostModelResolver, ResolvedCostModel } from './cost-backend.js';
export * from './store-authoring-exports.js';
export { resolveLiveOwnerHistoryId } from './cost-owner-history.js';

// Clash — geometric interference detection over caller-provided ClashElement[]
export { ClashNamespace } from './namespaces/clash.js';
export { SpacesNamespace } from './namespaces/spaces.js';
export { StyleNamespace, type ColorBatch } from './namespaces/style.js';
// Re-exported so a TypeScript consumer can name `bim.style.apply`'s return
// type without taking a direct dependency on @ifc-lite/create.
export type { ApplyStyleOptions, ApplyStyleResult, SurfaceStyleColor } from '@ifc-lite/create';
export { createEffectiveEntityCheck, createHeadlessMutateAdapter, propertyValueTypeOf } from './headless-mutate.js';
export type { EntityRefCheck } from './headless-mutate.js';
export type { ClashGroupBy, ClashRunOptions, ClashMatrixOptions } from './namespaces/clash.js';
// Re-export the clash core types so hosts can type elements/rules/results
// without taking a second direct dependency on @ifc-lite/clash.
export type {
  ClashElement,
  ClashElementRef,
  ClashRule,
  ClashResult,
  ClashGroup,
  Clash,
  ClashMode,
  ClashStatus,
  ClashSeverity,
} from './namespaces/clash.js';

// bSDD — buildingSMART Data Dictionary property/classification lookup
export { BsddNamespace, BsddHttpError } from './namespaces/bsdd.js';
export type { BsddClassInfo, BsddClassProperty, BsddSearchResult, BsddOptions } from './namespaces/bsdd.js';

// Sandbox — secure script execution in QuickJS-WASM
export { SandboxNamespace } from './namespaces/sandbox.js';
export type { SandboxConfig, SandboxPermissions, SandboxLimits, ScriptResult } from './namespaces/sandbox.js';

// ============================================================================
// Re-export creation types for convenience
// ============================================================================

export { IfcCreator } from '@ifc-lite/create';
export type {
  // Geometry primitives
  Point3D,
  Point2D,
  Placement3D,
  RectangleProfile,
  ArbitraryProfile,
  CircleProfile,
  CircleHollowProfile,
  IShapeProfile,
  LShapeProfile,
  TShapeProfile,
  UShapeProfile,
  CShapeProfile,
  RectangleHollowProfile,
  ProfileDef,
  RectangularOpening,

  // Generic element creation (low-level API)
  GenericElementParams,
  AxisElementParams,

  // Element parameters — structural
  ElementAttributes,
  WallParams,
  SlabParams,
  ColumnParams,
  BeamParams,
  StairParams,
  RoofParams,
  GableRoofParams,
  WallDoorParams,
  WallWindowParams,
  PlateParams,
  MemberParams,
  FootingParams,
  PileParams,

  // Element parameters — architectural
  DoorParams,
  WindowParams,
  RampParams,
  RailingParams,
  SpaceParams,
  CurtainWallParams,
  FurnishingParams,
  ProxyParams,

  // Properties & quantities
  PropertySetDef,
  QuantitySetDef,
  PropertyDef,
  QuantityDef,
  PropertyType,
  QuantityKind,

  // Materials
  MaterialDef,
  MaterialLayerDef,

  // Spatial structure
  ProjectParams,
  SiteParams,
  BuildingParams,
  StoreyParams,

  // Scheduling / 4D — canonical IFC-prefixed names + legacy aliases
  IfcWorkScheduleParams,
  IfcWorkPlanParams,
  IfcTaskParams,
  IfcRelSequenceParams,
  IfcWorkScheduleType,
  IfcTaskPredefinedType,
  IfcTaskDurationType,
  IfcRelSequenceType,
  WorkScheduleParams,
  WorkPlanParams,
  TaskParams,
  SequenceParams,
  WorkScheduleType,
  TaskPredefinedType,
  TaskDurationType,
  SequenceType,

  // Results
  CreatedEntity,
  CreateResult,
} from '@ifc-lite/create';

// ============================================================================
// Transport
// ============================================================================

export { BroadcastTransport } from './transport/broadcast.js';
export { MessagePortTransport } from './transport/message-port.js';
export { RemoteBackend } from './transport/remote-backend.js';

// Viewer host

export { BimHost } from './host.js';

export type { PhysicalSizePatch } from './store-physical-types.js';

export { RoomCommandConflictError, createRoomCommandBackend, type RoomGeometryProvider, type RoomCommand, type RoomCommandResult, type PreparedRoomCommand } from './store-room-command.js';
export { createAlignCommandBackend, type AlignGeometryProvider } from './store-align-command.js';
export { analyzeDoorTopology, findDoorTopologyRoute, analyzeSpatialTopology, findSpatialTopologyRoute } from './door-topology.js';
export type { DoorTopologyStatus, DoorTopologyEvidence, DoorTopologyGraph, DoorTopologyRoute, SpatialTopologyGraph, SpatialTopologyRoute } from './door-topology.js';
