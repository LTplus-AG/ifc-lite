/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * @ifc-lite/export - Export formats
 */

// GLTFExporter removed — glTF/GLB is now assembled in Rust (ifc-lite-export).
// Use GeometryProcessor.exportGlb (from bytes) / exportGlbFromMeshes (from meshes).
export { ParquetExporter, type ParquetExportOptions } from './parquet-exporter.js';
// CSVExporter removed — CSV is now produced in Rust (ifc-lite-export).
// Use GeometryProcessor.exportCsv(bytes, mode, …) — mode ∈ entities|properties|quantities|spatial.
// JSONLDExporter removed — JSON-LD is now produced in Rust (ifc-lite-export).
// Use GeometryProcessor.exportJsonld(bytes, …).
export { StepExporter, exportToStep, type StepExportOptions, type StepExportResult, type StepExportProgress } from './step-exporter.js';
export type { ChangedValue } from './changed-integer-values.js';
export type { RecordWarning } from './record-warnings.js';
export { leftOutDetail, type ExportWarningCode, type ExportWarningDetail } from './export-warning-details.js';
export { isGeorefRefusal } from './step-coordinate-options.js';
export { mergeWarningLabel } from './merged-bake.js';
export { isExpressibleMapUnit } from './step-map-unit.js';
export { declaresMapConversionScaled } from './step-georeferencing.js';
// Anonymized isolated export (#2934): pick a seed selection, expand it by
// relationship context, then export exactly that subset with every
// project-identifying signal removed. See `docs/guide/exporting.md`.
export { collectRelatedEntities } from './related-entities.js';
export { exportAnonymizedSubset } from './anonymize-export.js';
export type {
  RelatedEntityOptions,
  RelatedEntityGroup,
  RelatedEntities,
  AnonymizeOptions,
  AnonymizeResult,
} from './anonymize-types.js';
// Raw STEP subset extraction: a selection plus its closure and context roots,
// records copied byte-for-byte (CLI `extract-entities`, MCP `model_extract`).
export {
  parseStep,
  buildSubset,
  serializeSubset,
  selectSubsetSeeds,
  SubsetSelectionError,
  type ParsedStep,
  type StepRecord,
  type Subset,
  type SubsetSelectors,
} from './step-subset.js';
export { MergedExporter, type MergeModelInput, type MergeExportOptions, type MergeExportResult, type MergeBlobExportResult, type ExportProgress } from './merged-exporter.js';
export { collectReferencedEntityIds, getVisibleEntityIds } from './reference-collector.js';
export { renumberStepIds, type RenumberStepIdsOptions, type RenumberStepIdsResult } from './renumber-step-ids.js';
export { collectStyleEntities } from './style-closure.js';
export { convertEntityType, convertStepLine, needsConversion, type IfcSchemaVersion } from './schema-converter.js';
export { describeConversion } from './schema-conversion-description.js';
export {
  analyzeConversionLoss,
  classifyEntityTypeConversion,
  type ConversionLossReport,
  type ConversionLossEntry,
  type EntityConversionInfo,
  type EntityConversionKind,
} from './schema-conversion-loss-report.js';
export { Ifc5Exporter, type Ifc5ExportOptions, type Ifc5ExportResult } from './ifc5-exporter.js';
export type { Ifc5ElementRef, Ifc5LeftOutElement } from './ifc5-left-out.js';
export type { Ifc5LeftOutProperty } from './ifc5-property-units.js';
export type { Ifc5LeftOutQuantity } from './ifc5-quantities.js';
export { resolveIfc5Georeference, type Ifc5Georeference, type Ifc5GeoreferenceInput, type Ifc5GeoreferenceLeftOut } from './ifc5-georeference.js';
export {
  exportIfcxToStep,
  type IfcxToStepOptions,
  type IfcxToStepResult,
  type StepTargetSchema,
} from './ifcx-to-step.js';
export { IFC5_KNOWN_PROP_NAMES, stripNodePathPrefix } from './ifc5-export-helpers.js';

// LOD geometry generators (contributed by madsik)
export type { Vec3, LodInput, Lod0Element, Lod0Json, Lod1MetaJson, GenerateLod1Result } from './lod-geometry-types.js';
export {
  DemeshSession,
  type DemeshSessionOptions,
  type DemeshSimplifyResult,
  type DemeshExportResult,
} from './demesh-session.js';
export {
  applySimplifiedGeometry,
  type ApplySimplifiedGeometryOptions,
  type DemeshApplyReport,
  type DemeshEditorLike,
  type SimplifiedElementGeometry,
} from './demesh-writer.js';
export { generateLod0 } from './lod0-generator.js';
export { generateLod1, type GenerateLod1Options } from './lod1-generator.js';
export { parseGLB, extractGlbMapping, parseGLBToMeshData, countGlbMeshes } from './glb.js';
export { countObjVertices } from './obj.js';
// The JSON-LD / STEP twins of the two counters above: "did this export carry
// any content?", for the formats whose writers emit a valid but entity-free
// document when an isolation filter excludes everything (#4659).
export { countJsonldNodes, countStepEntities, countUsdMeshes } from './zero-content.js';

export { columnsToParquet, isParquet } from './columns-to-parquet.js';
// THE CSV cell escaper for this repo's TypeScript — RFC 4180 quoting plus the
// CWE-1236 formula-injection guard. Every TS CSV writer (SDK, CLI, MCP, viewer)
// calls this; `scripts/check-csv-escaper-copies.mjs` fails the build on a
// re-inlined copy. Rust's half is `rust/export/src/csv_cell.rs`, pinned to the
// same shared vectors.
// `INVISIBLE_PREFIX_RE` / `PADDING_RE` are deliberately NOT re-exported: they
// are the guard's internals, and the parity suite imports them from the module
// directly. Callers need the two functions and the options type.
export { escapeCsvCell, guardSpreadsheetFormula, type CsvCellOptions } from './csv-cell.js';
export { sanitizeSheetName, clampXlsxCellText } from './xlsx-limits.js';
export { escapeXlsxCellText } from './xlsx-text-escape.js';
export {
  readXlsxWorkbook,
  XlsxReadError,
  MAX_XLSX_ROWS,
  MAX_XLSX_COLS,
  MAX_XLSX_CELLS,
  MAX_XLSX_EMPTY_CELLS,
  MAX_XLSX_TEXT_CHARS,
  type XlsxLimitKind,
  type XlsxSheetDescriptor,
  type XlsxWorkbookSheet,
} from './xlsx-reader.js';
export { deduplicateXlsxHeaders, selectXlsxHeaderRow } from './xlsx-header.js';
// THE CSV table writer: header + rows of row objects through the escaper above.
export { tableToCsv, csvCellOf, type TableToCsvOptions, type TableColumn } from './csv-table.js';

export { planAuthoredResourceCleanup } from './authored-resource-cleanup.js';

export { captureAppearanceDependencies } from './appearance-dependencies.js';
// A source record as the exporter writes it, pending edits applied by the
// exporter's own pipeline: read models that must agree with the exported
// bytes (the cost read model, #4857) read this instead of re-serializing.
export { effectiveSourceRecord, type EffectiveSourceRecord, effectiveCreatedRecord } from './effective-source-record.js';
// Mini STEP and inverse grid placement context for the shared viewer re-mesh
// service (#6232). Grid-relative context also scans effective grid ownership.
export {
  serializeEntitySubgraph,
  gridPlacementDependents,
  remeshContextRoots,
  type EntitySubgraph,
  type EntitySubgraphRequest,
} from './entity-subgraph.js';
// Schema-aware STEP arguments for a freshly created entity — the serializer
// the exporter uses for overlay-created records. The LandXML imagery export
// appends the appearance planner's entities with it (#5942).
export { serializeEntityArgs } from './attribute-real-slots.js';
// Authored property declarations share the exporter's IfcValue registry/domain rules (SDK mutation consumer).
export { validatePropertyDataType } from './declared-property-type.js';

export { expandAffectedSet, type RemeshCause } from './affected-set.js';
export { serializeStepValue } from './step-serialization.js';
export { editOwnershipRefusal, effectiveReferencers, sourceReferencers } from './edit-ownership.js';
export { hasOtherSourceReferencer, prefetchSourceReferencers } from './edit-ownership-source.js';

export { exportSectionedStep, type SectionExportPlane, type SectionExportOptions } from './section-export-entry.js';

export { readGeometryDiagnostics, filterWorstHosts } from './geometry-diagnostics.js';
export { exportEnergyArtifact } from './energy-artifact.js';
export { exportRustArtifact } from './rust-artifact.js';
export { skipStepTrivia } from './step-slot-grammar.js';
export { frameArgs, literalClosedCleanly, stepArgumentListOpenInBytes, stepRecordFrame } from './step-record-frame.js';

export {
  USDZ_DEFAULTS,
  UsdzExportError,
  type UsdzExportErrorCode,
  type UsdzUnits,
  type UsdzUpAxis,
  type UsdzArchiveEntry,
  type UsdzArchiveEntryInfo,
  type UsdzArchiveReport,
  type UsdzExportOptions,
  type UsdzExportResult,
} from './usdz-types.js';
export { writeUsdzArchive, readUsdzArchive } from './usdz-archive.js';
export { encodeRgbaToPng, detectImageExtension } from './usdz-png.js';
export {
  packageUsdaToUsdz,
  exportMeshesToUsdz,
  exportUsdzFromIfc,
  normalizeUsdzArchiveResources,
  type UsdzArchiveResourceSource,
} from './usdz-exporter.js';

// Radiance daylight simulation export
export {
  RADIANCE_DEFAULTS,
  RadianceExportError,
  type RadianceExportErrorCode,
  type RadianceSkyType,
  type RadianceSunAngles,
  type RadianceExportOptions,
  type RadianceMaterialPrimitive,
  type RadianceMaterialInfo,
  type RadianceSkyInfo,
  type RadianceSensorPoint,
  type RadianceSpaceGrid,
  type RadianceExportStats,
  type RadianceExportResult,
  type ParsedRadianceMaterial,
  type ParsedRadiancePolygon,
  type ParsedRadianceBundle,
} from './radiance-types.js';
export {
  RadianceMaterialLibrary,
  srgbToLinear,
  radiancePhotopicValue,
  transmittanceToTransmissivity,
  transmissivityToTransmittance,
} from './radiance-materials.js';
export { generateRadianceSky, type GeneratedRadianceSky } from './radiance-sky.js';
export {
  generateSpaceSensorGrids,
  formatRadiancePts,
  parseRadiancePts,
  validateSensorGridConfig,
  viewerPointToRadianceZUp,
  type SensorGridConfig,
  type SpaceMetadata,
} from './radiance-sensors.js';
export { exportRadianceFromMeshes, exportRadianceFromIfc } from './radiance-exporter.js';
export { packRadianceBundle, parseRadianceRad, parseRadianceBundle } from './radiance-bundle.js';
