/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Namespace classes, namespace errors, and namespace option/result types
 * re-exported by the `@ifc-lite/sdk` root entry point.
 */

export { QueryBuilder } from '../namespaces/query.js';
export { QueryNamespace } from '../namespaces/query-namespace.js';
// Re-exported from @ifc-lite/query so a `.select()` caller can `instanceof`
// check the failure without depending on @ifc-lite/query directly (#4094).
export { SelectorUnsupportedError } from '@ifc-lite/query';
export { ModelNamespace } from '../namespaces/model.js';
export { ViewerNamespace } from '../namespaces/viewer.js';
export { MutateNamespace } from '../namespaces/mutate.js';
export { StoreNamespace } from '../namespaces/store.js';
export { LensNamespace } from '../namespaces/lens.js';
export { ExportNamespace } from '../namespaces/export.js';
export type {
  ExportCsvOptions,
  ExportStepOptions,
  ExportHbjsonOptions,
  ExportDfjsonOptions,
  ExportUsdzOptions,
  ExportRadianceOptions,
} from '../namespaces/export.js';

// Georeferencing
export { GeorefNamespace } from '../namespaces/georef.js';
export { GeoreferencingError } from '../georef/types.js';
export { epsgName } from '../georef/validate.js';
export { readGeoreferencing } from '../georef/read.js';
export type {
  GeoreferencingBackendMethods,
  GeoreferencingErrorCode,
  GeoreferencingSetInput,
  GeoreferencingState,
  GeoreferencingUpdateInput,
  GeoreferencingWriteRequest,
  GeoreferencingWriteResult,
  GeorefMapConversionAttributes,
  GeorefMapConversionState,
  GeorefMapUnitDecision,
  GeorefProjectedCRSAttributes,
  GeorefProjectedCRSState,
  GeorefRigidOperationState,
  GeorefSiteLocationState,
  GeorefSource,
  GeorefStorage,
  GeorefCheckOptions,
  GeorefCheckReport,
  GeorefFixPlan,
  GeorefFixPlanOptions,
  GeorefFixResult,
  GeorefPlannedFix,
  GeorefSiteInput,
  GeorefSiteWriteResult,
} from '../georef/types.js';

// IDS — full validation, facets, constraints, translation
export { IDSNamespace, IDSAuthoringNamespace, IDSAuthoringDocument } from '../namespaces/ids.js';
export type {
  IDSValidationSummary,
  IDSSupportedLocale,
  IDSValidateOptions,
  IDSAuthoringApplyResult,
  IDSAuthoringLintOptions,
} from '../namespaces/ids.js';

// BCF — full collaboration: topics, viewpoints, comments, GUID, colors, IDS→BCF
export {
  BCFNamespace,
  IncompleteCameraStateError,
  MissingSectionBoundsError,
} from '../namespaces/bcf.js';
export type {
  TopicOptions,
  CommentOptions,
  ViewpointOptions,
  ExtractedViewpointState,
  IDSBCFOptions,
} from '../namespaces/bcf.js';

// Drawing — section cuts, styles, symbols, sheets, SVG, graphic overrides
export { DrawingNamespace } from '../namespaces/drawing.js';
export type {
  SectionCutOptions,
  FloorPlanOptions,
  SVGExportOptions,
  GraphicOverrideOptions,
  SheetOptions,
} from '../namespaces/drawing.js';

// List — entity tables, column discovery, CSV export
export { ListNamespace } from '../namespaces/list.js';
export type { ListColumn, ListCondition, ListDefinition } from '../namespaces/list.js';

export { SpatialNamespace } from '../namespaces/spatial.js';
export { EventsNamespace } from '../namespaces/events.js';
export { CreateNamespace } from '../namespaces/create.js';
export { FilesNamespace } from '../namespaces/files.js';
export { ScheduleNamespace } from '../namespaces/schedule.js';
export { StructuralNamespace } from '../namespaces/structural.js';
export { CostNamespace } from '../namespaces/cost.js';
export { SpacesNamespace } from '../namespaces/spaces.js';
export { StyleNamespace, type ColorBatch } from '../namespaces/style.js';

// Clash — geometric interference detection over caller-provided ClashElement[]
export { ClashNamespace } from '../namespaces/clash.js';
export type { ClashGroupBy, ClashRunOptions, ClashMatrixOptions } from '../namespaces/clash.js';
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
} from '../namespaces/clash.js';

// bSDD — buildingSMART Data Dictionary property/classification lookup
export { BsddNamespace, BsddHttpError } from '../namespaces/bsdd.js';
export type {
  BsddClassInfo,
  BsddClassProperty,
  BsddSearchResult,
  BsddOptions,
} from '../namespaces/bsdd.js';

// Sandbox — secure script execution in QuickJS-WASM
export { SandboxNamespace } from '../namespaces/sandbox.js';
export type {
  SandboxConfig,
  SandboxPermissions,
  SandboxLimits,
  ScriptResult,
} from '../namespaces/sandbox.js';
