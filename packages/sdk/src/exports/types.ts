/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Type-only re-exports for the `@ifc-lite/sdk` root entry point.
 *
 * Kept pure (no runtime imports or side effects) so `index.ts` can re-export
 * via `export type *` with zero emitted JS overhead.
 */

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
  ProjectUnitData,
  ProjectUnitsData,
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
  RemoveWithPartsOptions,
  RemoveWithPartsResult,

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
} from '../types.js';

export type { SectionPlane } from '../section-plane.js';

export type {
  CostSchemaVersion,
  CostQuantityDimension,
  CostDiagnosticCode,
  CostDiagnosticData,
  CostScheduleData,
  CostAppliedValueData,
  CostValueData,
  CostItemData,
  CostQuantityData,
  CostUnitData,
  CostMeasureWithUnitData,
  CostRelationshipType,
  CostRelationshipData,
  CostGraphData,
  CostEvaluationOptions,
  CostEvaluationData,
  CostReadOptions,
} from '../cost-types.js';
