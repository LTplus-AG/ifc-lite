/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Merged IFC STEP exporter
 *
 * Combines multiple IFC models into a single STEP file, similar to
 * IfcOpenShell's MergeProjects recipe. Handles ID remapping, spatial
 * structure unification, and infrastructure deduplication.
 */

import type { IfcDataStore, IfcSourceBytes, ProjectUnits } from '@ifc-lite/parser';
import { asSourceBytes, SI_PREFIX_MULTIPLIERS } from '@ifc-lite/parser';
import { decodeIfcString, stepStringLiteralEnd } from '@ifc-lite/encoding';
import { buildMergedHeader, finishMergedConversion, mergedEnums } from './merged-header.js';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { collectReferencedEntityIds, getVisibleEntityIds, filterHiddenRefsFromRelationshipLine } from './reference-collector.js';
import { collectStyleEntities, STYLE_RESCUE_TYPES } from './style-closure.js';
import { collectGeoreferencingEntities } from './georef-closure.js';
import { MergedUpgradePruning } from './schema-converter-unrooted-upgrade.js';
import { convertStepLine, needsConversion, type IfcSchemaVersion } from './schema-converter.js';
import { classifyEntityTypeConversion } from './schema-conversion-loss-report.js';
import { StyleFlatten } from './schema-style-flatten.js';
import { firstWrittenOwnerHistoryRef, Ifc2x3SlotFill } from './schema-converter-ifc2x3-slots.js';
import { Ifc4SlotCheck } from './schema-converter-ifc4-slots.js';
import type { EnumReconciliation } from './schema-converter-enums.js';
import { assembleStepBytes, assembleStepBlob } from './step-file-assembly.js';
import { decodeTypedPropertyRecord, isTypedPropertyUpgrade } from './schema-converter-typed-properties.js';
import { placeObjectsForSchema } from './schema-ifc2x3-placements.js';
import { getCompleteEntityIndex, getMaxExpressId, inSourceOrder, type CompleteEntityIndex, type ExportEntityRef } from './entity-iteration.js';
import { bakeMutatedModels, mergeWarningLabel, needsBake } from './merged-bake.js';
import type { StepGeoreferencingOptions } from './step-coordinate-options.js';
import { rescaleEntityLengths, computeNormalizeFactor } from './unit-normalize.js';
import { inheritedUnitLookup } from './merged-inherited-units.js';
import { profileMeasureFactors, readProfileProjectUnits } from './merged-profile-units.js';
import { planInfrastructureUnify, resolvePrimaryContextState, unitScalesEqual, type PrimaryContextState } from './merged-context.js';
import { MintedRecords, georefNormalizeCaveat, normalizeGeorefRecord, planGeorefNormalize, type GeorefNormalizePlan } from './merged-georef-normalize.js';
import { listKeptContexts } from './merged-project-contexts.js';
import { remapEntityText } from './merged-remap.js';
import { planApplicationUnify, type WrittenApplications } from './merged-application.js';
import { armMergedModel } from './schema-converter-material-referent.js';
import { PlannerGuids } from './merged-planner-guids.js';
import { SharedProductShapes } from './merged-shared-shape.js';
import { withheldTypeSets, type TypeSetVisibility } from './merged-type-sets.js';
import { isContentComparable, MergedGuids, recordOrigin, type ModelOrigin } from './merged-content-guids.js';
import {
  canUnifyByGlobalId, canUnifyEmittedRecord, isRootedType, isRelationshipType,
  mintUniqueGuid, readLeadingGuid, replaceGlobalId, readLocalGuids, reservedGuids,
} from './merged-guid.js';
import {
  planEmptyContainerDrops,
  EMPTY_MODEL_VIEW,
  isSpatialContainerType,
  isStructureRelation,
  type EmptyContainerModelView,
} from './merged-empty-containers.js';
import { InverseClaims, claimInverses, applyRelMemberStrip, applyRetypes, type InverseClaimInput } from './merged-inverse-claims.js';
import { yieldForPaint } from '@ifc-lite/data';

/**
 * UTF-8 decode of `[start, end)` of a model's source, accepting either the raw
 * bytes or the {@link IfcSourceBytes} accessor (#2183). Replaces the direct
 * `safeUtf8Decode(source, …)` calls this file used to make: `decodeUtf8` is
 * SAB-safe in exactly the same way, and routing through the accessor is what
 * lets `IfcDataStore.source` change shape without touching these reads.
 */
function decodeRange(src: Uint8Array | IfcSourceBytes, start: number, end: number): string {
  return asSourceBytes(src).decodeUtf8(start, end);
}

/** Entity types forming shared infrastructure (deduplicated across models). */
const SHARED_INFRASTRUCTURE_TYPES = new Set([
  'IFCUNITASSIGNMENT',
  'IFCGEOMETRICREPRESENTATIONCONTEXT',
  'IFCGEOMETRICREPRESENTATIONSUBCONTEXT',
]);

function canUnifyConvertedType(type: string, from: IfcSchemaVersion, to: IfcSchemaVersion): boolean {
  const { targetType, kind } = classifyEntityTypeConversion(type, from, to);
  return kind !== 'blocked' && kind !== 'proxied' && canUnifyByGlobalId(type, targetType);
}

/** Source schemas the IFC4 length registry does not fully cover (see #1475 review). */
const NORMALIZE_UNCOVERED_SCHEMAS = new Set(['IFC4X3', 'IFC5']);

/** Lookup tables for matching spatial entities from the first model. */
interface SpatialLookup {
  sitesByName: Map<string, number>;
  buildingsByName: Map<string, number>;
  storeysByName: Map<string, number>;
  storeysByElevation: Array<{ expressId: number; elevation: number }>;
  siteIds: number[];
  buildingIds: number[];
}

/** Shared, model-independent state computed once per merge. */
interface MergeSetup {
  /** ID offset applied to each model's express ids, keyed by model id. */
  nextAvailableId: number;
  modelOffsets: Map<string, number>;
  /** Offset of the first (primary) model — always 0, but kept explicit. */
  firstModelOffset: number;
  /** Infrastructure entities (units, contexts) of the primary model. */
  firstModelInfraMap: Map<string, number[]>;
  /** Primary model's subcontexts-by-key and context WCS frame — see `merged-context.ts`. */
  firstModelContext: PrimaryContextState;
  /** Output ids of the IfcApplications written so far, so a repeat of one is written once (UR1/UR2). */
  applications: WrittenApplications;
  /** Kept top-level contexts that a folded model's own IfcProject listed, as output ids (#10798). */
  keptContexts: number[];
  /** Records a normalized model's georeference names, written once past every model's ids (#10886, #10915). */
  minted: MintedRecords;
  /** IfcProject express ids of the primary model. */
  firstProjectIds: number[];
  /** Spatial lookup built from the primary model. */
  spatialLookup: SpatialLookup;
  /** Each model's source as the GlobalId content check reads it (#12648), by model id. */
  origins: Map<string, ModelOrigin>;
  /** Final ids that already fill a single-valued inverse of the output schema: primary's, grown per later model (#5471, #5726, #5774). */
  parentClaims: InverseClaims;
  /** Length unit scale of the primary model — the unit other models merge into. */
  primaryScale: number;
  /** Area unit scale (m² per unit) of the primary model — target for area values. */
  primaryAreaScale: number;
  /** Volume unit scale (m³ per unit) of the primary model — target for volume values. */
  primaryVolumeScale: number;
  primaryProfileUnits?: ProjectUnits;
  /** When true, every model is treated as sharing the primary unit. */
  assumeShared: boolean;
  /**
   * When true, a differing-unit model is rescaled into the primary unit and then
   * unified into the primary project (rather than federated).
   */
  normalize: boolean;
  /** Spatial matching strategy for IfcSite — see {@link MergeExportOptions.mergeSites}. */
  mergeSites?: 'single' | 'by-name';
  /** Spatial matching strategy for IfcBuilding — see {@link MergeExportOptions.mergeBuildings}. */
  mergeBuildings?: 'single' | 'by-name';
  /** Spatial matching strategy for IfcBuildingStorey — see {@link MergeExportOptions.mergeStoreys}. */
  mergeStoreys?: 'by-name' | 'by-elevation' | 'by-name-then-elevation';
}

/**
 * How one model folds into the merge, decided from its units and the
 * reconciliation mode. See {@link MergedExporter.resolveModelMode}.
 *
 * Length, area and volume carry *independent* factors: IFC declares
 * `AREAUNIT`/`VOLUMEUNIT` separately from `LENGTHUNIT` (e.g. millimetre lengths
 * with square-/cubic-metre areas), so an area is not simply the length factor
 * squared.
 */
interface ModelMode {
  /** True when the project and shared infrastructure are unified with the primary model. */
  compatible: boolean;
  /** Multipliers for project-unit values before emission. */
  lengthFactor: number;
  areaFactor: number;
  volumeFactor: number;
  inheritedUnits?: ReturnType<typeof inheritedUnitLookup>;
  profileFactors?: ReadonlyMap<string, number>;
  /**
   * Unit space the model's emitted entities end up in — the primary scale when
   * normalized/compatible, else the model's own scale. Recorded with each emitted
   * GlobalId so later models reconcile against the right unit space.
   */
  effectiveScale: number;
  /** True when this (non-primary) model was rescaled into the primary unit. */
  normalized: boolean;
  /** How a normalized model's georeference keeps its meaning (#10886). */
  georef?: GeorefNormalizePlan;
}

/** Per-model plan: how this model's entities are remapped, skipped, or restamped. */
interface ModelMergePlan {
  /** Local express id → final express id, for references that must be rewritten. */
  sharedRemap: Map<number, number>;
  /** Local express ids omitted from the output (unified or deduplicated). */
  skipEntityIds: Set<number>;
  modelId: string;
  /** Local express id → original GlobalId (rooted entities only). */
  localGuids: Map<number, string>;
  /** Empty spatial containers this model must not write (#3643); every line
   *  naming one is narrowed, or withheld with it. */
  droppedContainerIds?: ReadonlySet<number>;
  /**
   * Local express id of a kept (not fully redundant) rel → the local ids of its
   * claimed members to drop from the written list because they already fill
   * that single-valued inverse in the output (#5471, #5726, see `claimInverses`).
   */
  relMemberStrip: Map<number, Set<number>>;
  /** The model's source, recorded with each GlobalId it emits; its records kept apart from an earlier one by content (#12648); `reservedGuids`, read at its first re-stamp as Rust reads `reserved_guids`; its entities in source order, as emitted (#12719). */
  origin: ModelOrigin; keptApart: Set<number>; reserved?: Set<string>; order: Iterable<[number, ExportEntityRef]>;
}

/**
 * A model to be included in the merge, with its data store and metadata.
 */
export interface MergeModelInput {
  /** Unique model identifier */
  id: string;
  /** Display name */
  name: string;
  /** Parsed IFC data store (must have source buffer) */
  dataStore: IfcDataStore;
  /**
   * Length unit scale of this model — the factor that converts the model's raw
   * IFC length values into base SI metres (`1.0` metres, `0.001` millimetres,
   * `0.3048` feet, …). Optional: when omitted the exporter reads
   * `dataStore.lengthUnitScale`, falling back to `1.0`.
   *
   * The merge compares each model's scale to the first model's to decide
   * whether it can be folded into the unified project (same unit) or must be
   * federated as its own project (different unit). See {@link MergedExporter}.
   */
  lengthUnitScale?: number;

  /**
   * Pending edits for this model — property / attribute / quantity / retype /
   * positional mutations and overlay-created entities. When present and
   * non-empty, {@link MergedExporter.exportAsync} bakes them into the model
   * (via {@link StepExporter}) before merging, so federated export round-trips
   * edits exactly like single-model export. Empty or absent views cost nothing.
   *
   * Only honoured by the async `exportAsync` path: baking re-parses the edited
   * bytes, which needs the async parser. The synchronous {@link MergedExporter.export}
   * throws if any model carries pending edits.
   */
  mutationView?: MutablePropertyView;

  /**
   * Pending georeference edits for this model, as {@link StepExporter} takes them.
   * Baked like {@link mutationView}, so the same async-only rule applies.
   */
  georefMutations?: StepGeoreferencingOptions['georefMutations'];
}

/**
 * Drop models with no usable source (nothing to emit): a cache-restored or
 * metadata-only store can reach the merge with an empty `.source`. The emit loop
 * already skips them, but the primary model (`models[0]`) and the unit/offset
 * setup must be computed over the SAME set — otherwise an empty model at index 0
 * would poison the primary unit/scale that later models normalize against. When
 * every model is empty the original list is kept so a valid (empty) file is still
 * produced rather than throwing.
 */
function withUsableSource(models: MergeModelInput[]): MergeModelInput[] {
  const usable = models.filter(m => m.dataStore.source && m.dataStore.source.length > 0);
  return usable.length > 0 ? usable : models;
}

/**
 * Options for merged STEP export
 */
export interface MergeExportOptions {
  /** IFC schema version for the output file (any version, will convert if needed) */
  schema: 'IFC2X3' | 'IFC4' | 'IFC4X3' | 'IFC5';
  /** File description */
  description?: string;
  /** Author name */
  author?: string;
  /** Organization name */
  organization?: string;
  /** Application name (defaults to 'ifc-lite') */
  application?: string;
  /** Output filename */
  filename?: string;

  /**
   * Strategy for merging the project hierarchy.
   * - 'keep-first': Keep the first model's IfcProject as the root
   */
  projectStrategy?: 'keep-first';

  /**
   * How to reconcile models whose length unit differs from the first model's.
   *
   * - `'auto'` (default): unit-aware merge. Models that share the first
   *   model's length unit are unified into a single `IfcProject` (spatial
   *   structure and infrastructure deduplicated). A model with a *different*
   *   length unit is federated — it keeps its own `IfcProject`,
   *   `IfcUnitAssignment` and representation contexts so its coordinates stay
   *   correctly scaled, instead of being silently reinterpreted under the
   *   first model's unit. The output then contains more than one `IfcProject`
   *   (a deliberate relaxation of the IfcSingleProjectInstance rule, flagged in
   *   `stats.warnings`) — the only way to preserve mixed units in one file
   *   without rewriting every length-valued attribute.
   * - `'normalize'`: single-unit merge. A model with a *different* length unit
   *   is *rescaled* — every length-valued datum (all `IfcCartesianPoint`
   *   coordinates, extrusion depths, profile dimensions, radii, thicknesses,
   *   storey elevations, placement offsets, `IfcLengthMeasure` property values,
   *   `IfcQuantityLength`/`Area`/`Volume`, …) is converted from its own unit
   *   into the first model's unit — and then unified into the single first
   *   `IfcProject` (its `IfcUnitAssignment` and contexts deduplicated). The
   *   output is one ordinary single-unit IFC that opens correctly everywhere
   *   (BIM Vision included). Angles, ratios, counts and georeferencing offsets
   *   are left as-is. Area/volume values assume the SI-derived unit
   *   (square/cube of the length unit). See {@link ./unit-normalize.ts} for the
   *   exact set of rescaled attributes.
   * - `'assume-shared'`: treat every model as sharing the first model's unit
   *   (the pre-1332 behaviour). Use only when the caller has already
   *   normalised units; mixing real units under this mode mis-scales geometry.
   */
  unitReconciliation?: 'auto' | 'normalize' | 'assume-shared';

  /**
   * How IfcSite instances are matched across models for spatial unification
   * (mirrors IfcOpenShell/BlenderBIM's "Merge Projects" recipe). Omitted
   * (default) keeps today's combined heuristic: match by Name
   * (case-insensitive), else unify when both models contribute exactly one
   * site.
   *
   * - `'single'`: unify only when each model contributes exactly one
   *   IfcSite — Name is ignored entirely.
   * - `'by-name'`: unify only sites with a matching Name; a lone,
   *   differently-named site in each model is kept as two separate roots.
   */
  mergeSites?: 'single' | 'by-name';

  /** Same matching strategy as {@link mergeSites}, applied to IfcBuilding. */
  mergeBuildings?: 'single' | 'by-name';

  /**
   * How IfcBuildingStorey instances are matched across models. Omitted
   * (default) is `'by-name-then-elevation'` — today's behavior.
   *
   * - `'by-name'`: match only by Name (case-insensitive); no elevation
   *   fallback.
   * - `'by-elevation'`: match only by Elevation (±0.5 model-unit tolerance,
   *   same as today), ignoring Name entirely.
   * - `'by-name-then-elevation'`: try Name first, fall back to Elevation.
   */
  mergeStoreys?: 'by-name' | 'by-elevation' | 'by-name-then-elevation';

  /**
   * Drop spatial containers (`IfcSite` / `IfcBuilding` / `IfcBuildingStorey` /
   * `IfcSpace`) the merge leaves holding nothing — the "Merge Projects" recipe
   * step the matching options above do not cover (#3643). Emptiness is judged on
   * the MERGED model, after visibility filtering and spatial unification, so a
   * container only a later model fills is kept; see
   * `merged-empty-containers.ts` for the exact rule. Off by default: output is
   * byte-identical to a merge that never asked for it.
   */
  dropEmptyContainers?: boolean;

  /** Apply visibility filtering to each model before merging */
  visibleOnly?: boolean;
  /** Hidden entity IDs per model (local expressIds) */
  hiddenEntityIdsByModel?: Map<string, Set<number>>;
  /** Isolated entity IDs per model (null = no isolation) */
  isolatedEntityIdsByModel?: Map<string, Set<number> | null>;

  /** Progress callback for async export */
  onProgress?: (progress: ExportProgress) => void;
}

/**
 * Progress information during export
 */
export interface ExportProgress {
  /** Current phase of export */
  phase: 'preparing' | 'entities' | 'assembling';
  /** Progress 0-1 */
  percent: number;
  /** Number of entities processed so far */
  entitiesProcessed: number;
  /** Total entities to process */
  entitiesTotal: number;
  /** Current model being processed (for merged export) */
  currentModel?: string;
}

/**
 * Result of merged STEP export
 */
export interface MergeExportResult {
  /** STEP file content as bytes (avoids V8 string length limit for large files) */
  content: Uint8Array;
  /** Statistics */
  stats: {
    /** Number of models merged */
    modelCount: number;
    /** Total entities in the output */
    totalEntityCount: number;
    /** File size in bytes */
    fileSize: number;
    /**
     * Number of models federated as their own IfcProject because their length
     * unit differed from the first model's. 0 means a single unified project.
     */
    federatedModelCount: number;
    /**
     * Number of models whose length-valued data was rescaled into the first
     * model's unit under `unitReconciliation: 'normalize'`. 0 for the other
     * modes (or when every model already shared the first model's unit).
     */
    normalizedModelCount: number;
    /**
     * Spatial containers dropped for holding nothing, counted in the merged
     * model (a container unified across three inputs counts once). Always 0
     * unless {@link MergeExportOptions.dropEmptyContainers} is set.
     */
    droppedContainerCount: number;
    /**
     * Human-readable advisories about the merge (empty on a clean single-unit
     * merge). Notably flags when federation produced more than one IfcProject,
     * which intentionally relaxes the IfcSingleProjectInstance schema rule.
     */
    warnings: string[];
  };
}

/**
 * Result of a merged STEP export assembled as an off-heap {@link Blob}
 * ({@link MergedExporter.exportBlobAsync}) instead of one contiguous
 * `Uint8Array`. Same stats as {@link MergeExportResult}; only the content
 * container differs. Suited for the browser download path, where the merged
 * file (the largest STEP output — every federated model concatenated) is
 * handed straight to `downloadBlob` with no contiguous buffer materialised.
 */
export interface MergeBlobExportResult {
  /** STEP file content as a multi-part Blob (never assembled into one buffer). */
  content: Blob;
  /** Statistics about the export (identical shape to {@link MergeExportResult}). */
  stats: MergeExportResult['stats'];
}

/**
 * Merges multiple IFC models into a single STEP file.
 *
 * Uses the same approach as IfcOpenShell's MergeProjects recipe, extended
 * with spatial hierarchy unification and unit-aware federation:
 * 1. First model's entities use their original IDs
 * 2. Subsequent models' IDs are offset to avoid collisions
 * 3. A model that shares the first model's length unit is *unified*: its
 *    IfcProject is remapped to the first model's, spatial structure (Site,
 *    Building, Storey) is unified by name/elevation, and shared infrastructure
 *    (units, contexts) is deduplicated.
 * 4. A model with a *different* length unit is *federated*: it keeps its own
 *    IfcProject, IfcUnitAssignment and representation contexts, so its raw
 *    coordinates remain correctly scaled rather than being reinterpreted under
 *    the first model's unit (the mis-scale bug, issue #1332).
 * 5. GlobalIds are reconciled, not blindly duplicated: a non-relationship
 *    rooted entity that repeats a GlobalId already emitted *in the same unit
 *    space* is unified (references remapped to the one instance). Otherwise —
 *    a federated/different-unit instance, or an objectified relationship whose
 *    payload (RelatedObjects) may differ — it is kept and re-stamped with a
 *    fresh deterministic GlobalId so the file has no duplicate-GlobalId errors
 *    and no relationship membership is lost.
 *
 * Conformance trade-off: when federation triggers (under the default `'auto'`),
 * the file contains more than one IfcProject, which intentionally relaxes the
 * IfcSingleProjectInstance EXPRESS rule (SIZEOF(IfcProject) <= 1). This preserves
 * both units without rewriting coordinates, and is strictly better than a silent
 * mis-scale. `MergeExportResult.stats.warnings` flags it. To instead get one
 * ordinary single-unit IfcProject, pass `unitReconciliation: 'normalize'` — it
 * rescales every length-valued datum of the differing-unit models into the first
 * model's unit (see {@link ./unit-normalize.ts}). Use `'assume-shared'` only when
 * the caller has already normalised units.
 *
 * Limitation: federation only unifies a model against the *first* model's unit
 * group. Two non-first models that share a unit different from the first are
 * each kept as independent projects (correct, just less deduplicated).
 */
export class MergedExporter {
  private models: MergeModelInput[];

  constructor(models: MergeModelInput[]) {
    if (models.length === 0) {
      throw new Error('MergedExporter requires at least one model');
    }
    this.models = models;
  }

  export(options: MergeExportOptions): MergeExportResult {
    const onProgress = options.onProgress;
    const schema = (options.schema || 'IFC4') as IfcSchemaVersion;
    const header = buildMergedHeader(options, schema, this.models.length);

    // Baking edits into source bytes needs the async parser, so the sync path
    // cannot honour them. Fail loudly rather than silently dropping the edits.
    if (this.models.some(needsBake)) {
      throw new Error(
        'MergedExporter.export() cannot apply pending edits — baking needs the async parser. ' +
        'Use exportAsync() for merged export with mutations.',
      );
    }
    const models = withUsableSource(this.models);
    const setup = this.buildMergeSetup(options, models);
    const containerDrops = this.planContainerDrops(options, models, setup);

    const allEntityLines: string[] = [], upgradePruning = new MergedUpgradePruning(schema);
    // Tracks every GlobalId already emitted → its final express id + unit scale,
    // so later models can unify against (shared unit) or stay unique from
    // (federated / different unit) it.
    const guidToFinalId = new MergedGuids(), sharedShapes = new SharedProductShapes(models);
    let isFirstModel = true;
    let federatedModelCount = 0;
    let normalizedModelCount = 0;
    const normalizeWarnings = new Set<string>();
    const [slotFill, ifc4Slots, enums] = [new Ifc2x3SlotFill(), new Ifc4SlotCheck(), mergedEnums(schema)]; // #4714, #5202, #5365

    for (const [modelIndex, model] of models.entries()) {
      const offset = setup.modelOffsets.get(model.id)!;
      const modelStart = allEntityLines.length;
      const source = model.dataStore.source;
      if (!source || source.length === 0) continue;

      const completeIndex = getCompleteEntityIndex(model.dataStore);
      const visibility = this.computeIncludedEntityIds(model, options, completeIndex, source);

      const mode = this.resolveModelMode(model, isFirstModel, setup, visibility?.included);
      if (!isFirstModel && !mode.compatible) federatedModelCount++;
      if (mode.normalized) { normalizedModelCount++; this.collectNormalizeCaveats(model, normalizeWarnings, mode.georef); }
      const plan = this.planModel(model, completeIndex, isFirstModel, mode.compatible, mode.lengthFactor, setup, guidToFinalId, schema, visibility, modelIndex);
      this.applyContainerDrops(plan, containerDrops?.byModel.get(model.id));
      this.claimParents(model, plan, visibility, completeIndex, !isFirstModel && mode.compatible, setup);
      sharedShapes.reconcile({ model, plan, mode, included: visibility?.included ?? null, guidToFinalId, lines: allEntityLines, offset });
      const written = armMergedModel(enums.materials, model.dataStore, (id) => (visibility === null || visibility.included.has(id)) && !plan.skipEntityIds.has(id), offset, plan.sharedRemap);
      enums.forms.durations.beginModel(model.dataStore, this.findEntitiesByType(model.dataStore, 'IFCPROJECT'), plan.sharedRemap, offset, written);
      if (schema === 'IFC2X3') {
        // @raw-entity-enumeration-ok sync merge rejects overlays, so this is an unedited source index
        slotFill.prefer(firstWrittenOwnerHistoryRef(model.dataStore.entityIndex.byType.get('IFCOWNERHISTORY'), written, offset));
      }
      const sourceSchema = (model.dataStore.schemaVersion as IfcSchemaVersion) || 'IFC4';
      const styleFlatten = StyleFlatten.fromStore(model.dataStore, sourceSchema, schema); styleFlatten?.retainGrids(written);
      for (const [expressId, entityRef] of plan.order) { // source order, as Rust (#12719)
        if (!written(expressId)) continue;
        const line = this.renderEntity(
          expressId, entityRef, source, offset, plan, sourceSchema, schema, guidToFinalId, mode,
          visibility?.hiddenProductIds ?? null, completeIndex, visibility?.included ?? null, slotFill, ifc4Slots, enums, styleFlatten,
        );
        if (line !== null) { allEntityLines.push(line); upgradePruning.note(line, sourceSchema); }
        else if (enums.boundaries.leftOut(expressId + offset)) upgradePruning.noteOmitted(expressId + offset);
      }
      if (model !== models.at(-1)) upgradePruning.forgetOmittedGuids(allEntityLines, modelStart, guidToFinalId, setup.parentClaims);

      isFirstModel = false;
    }
    listKeptContexts(allEntityLines, setup.firstProjectIds.length ? setup.firstProjectIds[0] + setup.firstModelOffset : undefined, setup.keptContexts);
    setup.minted.appendTo(allEntityLines);
    enums.typedProperties.finish(allEntityLines, ifc4Slots, setup.nextAvailableId, enums.structural, Number.MAX_SAFE_INTEGER);
    for (const warning of finishMergedConversion(allEntityLines, slotFill, ifc4Slots, enums, setup.parentClaims)) normalizeWarnings.add(warning);
    const pruned = upgradePruning.finish(allEntityLines, setup.parentClaims, guidToFinalId), retyped = applyRetypes(allEntityLines, setup.parentClaims.retyped); // #12741: after pruning, as Rust
    for (const warning of [...pruned, ...sharedShapes.finish(allEntityLines), ...guidToFinalId.warnings(allEntityLines, setup.modelOffsets, retyped)]) normalizeWarnings.add(warning);
    if (onProgress) onProgress({ phase: 'assembling', percent: 0.9, entitiesProcessed: allEntityLines.length, entitiesTotal: allEntityLines.length });
    const content = assembleStepBytes(header, placeObjectsForSchema(schema, allEntityLines)); // #9209

    return {
      content,
      stats: this.buildStats(allEntityLines.length, content.byteLength, federatedModelCount, normalizedModelCount, normalizeWarnings, containerDrops?.count ?? 0),
    };
  }

  /**
   * Async export that yields to the event loop between entity chunks,
   * reporting progress via the onProgress callback. This keeps the UI
   * responsive during large merged exports.
   */
  async exportAsync(options: MergeExportOptions): Promise<MergeExportResult> {
    const doc = await this.collectMergedDocument(options);
    const content = assembleStepBytes(doc.header, doc.allEntityLines);
    if (options.onProgress) {
      options.onProgress({ phase: 'assembling', percent: 1, entitiesProcessed: doc.totalEntities, entitiesTotal: doc.totalEntities });
    }
    return {
      content,
      stats: this.buildStats(doc.allEntityLines.length, content.byteLength, doc.federatedModelCount, doc.normalizedModelCount, doc.normalizeWarnings, doc.droppedContainerCount),
    };
  }

  /**
   * Like {@link exportAsync}, but assembles the merged STEP file as an
   * off-heap multi-part {@link Blob} (via {@link assembleStepBlob}) rather
   * than one contiguous `Uint8Array`. The merged file is the largest STEP
   * output ifc-lite produces (every federated model concatenated), so
   * skipping the final contiguous buffer is where the memory saving matters
   * most; the browser download path hands the Blob straight to `downloadBlob`
   * with no `Uint8Array`-to-`BlobPart` copy. Byte content is identical to
   * {@link exportAsync}.
   */
  async exportBlobAsync(options: MergeExportOptions): Promise<MergeBlobExportResult> {
    const doc = await this.collectMergedDocument(options);
    const content = assembleStepBlob(doc.header, doc.allEntityLines);
    if (options.onProgress) {
      options.onProgress({ phase: 'assembling', percent: 1, entitiesProcessed: doc.totalEntities, entitiesTotal: doc.totalEntities });
    }
    return {
      content,
      stats: this.buildStats(doc.allEntityLines.length, content.size, doc.federatedModelCount, doc.normalizedModelCount, doc.normalizeWarnings, doc.droppedContainerCount),
    };
  }

  /**
   * Shared work of {@link exportAsync} / {@link exportBlobAsync}: bake pending
   * edits, plan the merge, and render every entity line (yielding to the event
   * loop between chunks so the UI stays responsive). Returns the header, the
   * rendered entity lines, and the counters the stats builder needs — the two
   * public methods differ only in how they turn these into a final container
   * (`Uint8Array` vs off-heap `Blob`), so the entity-rendering logic lives here
   * once and can't drift between them.
   */
  private async collectMergedDocument(options: MergeExportOptions): Promise<{
    header: string;
    allEntityLines: string[];
    federatedModelCount: number;
    normalizedModelCount: number;
    normalizeWarnings: Set<string>;
    droppedContainerCount: number;
    totalEntities: number;
  }> {
    const onProgress = options.onProgress;
    const schema = (options.schema || 'IFC4') as IfcSchemaVersion;
    // See export(): merged files emit an ifc-lite provenance header by policy
    // (no single source header to preserve across federated models).
    const header = buildMergedHeader(options, schema, this.models.length);

    // Bake each model's pending edits into its source bytes before merging, so
    // federated export round-trips mutations like single-model export. Models
    // without edits pass through unchanged (no export/parse cost).
    const baked = await bakeMutatedModels(this.models, schema);
    const models = withUsableSource(baked.models);
    const setup = this.buildMergeSetup(options, models);
    const containerDrops = this.planContainerDrops(options, models, setup);

    const allEntityLines: string[] = [], upgradePruning = new MergedUpgradePruning(schema);
    const guidToFinalId = new MergedGuids(), sharedShapes = new SharedProductShapes(models);

    let totalEntities = 0;
    for (const model of models) {
      totalEntities += getCompleteEntityIndex(model.dataStore).size;
    }

    let isFirstModel = true;
    let entitiesProcessed = 0;
    let federatedModelCount = 0;
    let normalizedModelCount = 0;
    const normalizeWarnings = new Set<string>(baked.warnings);
    const YIELD_INTERVAL = 2000;
    const [slotFill, ifc4Slots, enums] = [new Ifc2x3SlotFill(), new Ifc4SlotCheck(), mergedEnums(schema)]; // #4714, #5202, #5365

    if (onProgress) onProgress({ phase: 'preparing', percent: 0, entitiesProcessed: 0, entitiesTotal: totalEntities });

    for (const [modelIndex, model] of models.entries()) {
      const offset = setup.modelOffsets.get(model.id)!;
      const modelStart = allEntityLines.length;
      const source = model.dataStore.source;
      if (!source || source.length === 0) continue;

      if (onProgress) {
        onProgress({
          phase: 'entities',
          percent: totalEntities > 0 ? (entitiesProcessed / totalEntities) * 0.85 : 0,
          entitiesProcessed,
          entitiesTotal: totalEntities,
          currentModel: model.name,
        });
      }

      const completeIndex = getCompleteEntityIndex(model.dataStore);
      const visibility = this.computeIncludedEntityIds(model, options, completeIndex, source);

      const mode = this.resolveModelMode(model, isFirstModel, setup, visibility?.included);
      if (!isFirstModel && !mode.compatible) federatedModelCount++;
      if (mode.normalized) { normalizedModelCount++; this.collectNormalizeCaveats(model, normalizeWarnings, mode.georef); }
      const plan = this.planModel(model, completeIndex, isFirstModel, mode.compatible, mode.lengthFactor, setup, guidToFinalId, schema, visibility, modelIndex);
      this.applyContainerDrops(plan, containerDrops?.byModel.get(model.id));
      this.claimParents(model, plan, visibility, completeIndex, !isFirstModel && mode.compatible, setup);
      sharedShapes.reconcile({ model, plan, mode, included: visibility?.included ?? null, guidToFinalId, lines: allEntityLines, offset });
      const written = armMergedModel(enums.materials, model.dataStore, (id) => (visibility === null || visibility.included.has(id)) && !plan.skipEntityIds.has(id), offset, plan.sharedRemap);
      enums.forms.durations.beginModel(model.dataStore, this.findEntitiesByType(model.dataStore, 'IFCPROJECT'), plan.sharedRemap, offset, written);
      if (schema === 'IFC2X3') {
        // @raw-entity-enumeration-ok async merge first bakes and reparses edited models into source snapshots
        slotFill.prefer(firstWrittenOwnerHistoryRef(model.dataStore.entityIndex.byType.get('IFCOWNERHISTORY'), written, offset));
      }
      const sourceSchema = (model.dataStore.schemaVersion as IfcSchemaVersion) || 'IFC4';
      const styleFlatten = StyleFlatten.fromStore(model.dataStore, sourceSchema, schema); styleFlatten?.retainGrids(written);

      let entityCount = 0;
      for (const [expressId, entityRef] of plan.order) { // source order, as Rust (#12719)
        if (!written(expressId)) continue;

        const line = this.renderEntity(
          expressId, entityRef, source, offset, plan, sourceSchema, schema, guidToFinalId, mode,
          visibility?.hiddenProductIds ?? null, completeIndex, visibility?.included ?? null, slotFill, ifc4Slots, enums, styleFlatten,
        );
        if (line !== null) { allEntityLines.push(line); upgradePruning.note(line, sourceSchema); }
        else if (enums.boundaries.leftOut(expressId + offset)) upgradePruning.noteOmitted(expressId + offset);

        entityCount++;
        entitiesProcessed++;

        // Yield to event loop every YIELD_INTERVAL entities
        if (entityCount % YIELD_INTERVAL === 0) {
          if (onProgress) {
            onProgress({
              phase: 'entities',
              percent: totalEntities > 0 ? (entitiesProcessed / totalEntities) * 0.85 : 0,
              entitiesProcessed,
              entitiesTotal: totalEntities,
              currentModel: model.name,
            });
          }
          await yieldForPaint();
        }
      }

      if (model !== models.at(-1)) upgradePruning.forgetOmittedGuids(allEntityLines, modelStart, guidToFinalId, setup.parentClaims);
      isFirstModel = false;
    }
    listKeptContexts(allEntityLines, setup.firstProjectIds.length ? setup.firstProjectIds[0] + setup.firstModelOffset : undefined, setup.keptContexts);
    setup.minted.appendTo(allEntityLines);
    enums.typedProperties.finish(allEntityLines, ifc4Slots, setup.nextAvailableId, enums.structural, Number.MAX_SAFE_INTEGER);
    for (const warning of finishMergedConversion(allEntityLines, slotFill, ifc4Slots, enums, setup.parentClaims)) normalizeWarnings.add(warning);
    const pruned = upgradePruning.finish(allEntityLines, setup.parentClaims, guidToFinalId), retyped = applyRetypes(allEntityLines, setup.parentClaims.retyped); // #12741: after pruning, as Rust
    for (const warning of [...pruned, ...sharedShapes.finish(allEntityLines), ...guidToFinalId.warnings(allEntityLines, setup.modelOffsets, retyped)]) normalizeWarnings.add(warning);

    onProgress?.({ phase: 'assembling', percent: 0.9, entitiesProcessed: totalEntities, entitiesTotal: totalEntities });
    await yieldForPaint();

    return { header, allEntityLines: placeObjectsForSchema(schema, allEntityLines), federatedModelCount, normalizedModelCount, normalizeWarnings, droppedContainerCount: containerDrops?.count ?? 0, totalEntities };
  }

  /**
   * Assemble the result stats, including any federation conformance warnings.
   */
  private buildStats(
    totalEntityCount: number,
    fileSize: number,
    federatedModelCount: number,
    normalizedModelCount: number,
    normalizeWarnings: Set<string>,
    droppedContainerCount: number,
  ): MergeExportResult['stats'] {
    const warnings: string[] = [];
    if (federatedModelCount > 0) {
      warnings.push(
        `${federatedModelCount} model(s) had a length unit differing from the first model and were ` +
        `federated as separate IfcProject roots to keep their geometry correctly scaled. The output ` +
        `therefore contains ${federatedModelCount + 1} IfcProject instances, which intentionally relaxes ` +
        `the IfcSingleProjectInstance rule (SIZEOF(IfcProject) <= 1). Some single-project viewers may ` +
        `only show the first project. Pass unitReconciliation:'normalize' to rescale them into one ` +
        `single-unit project, or 'assume-shared' when units are already normalised.`,
      );
    }
    warnings.push(...normalizeWarnings);
    return { modelCount: this.models.length, totalEntityCount, fileSize, federatedModelCount, normalizedModelCount, droppedContainerCount, warnings };
  }

  /**
   * Plan the empty spatial containers of the whole merge (#3643), or `null` when
   * the caller did not ask for the drop. Reproduces the same spatial unification
   * {@link planModel} will, so emptiness is judged on the containers the merge
   * actually keeps rather than on each file in isolation. It runs its own
   * {@link claimParents} pass first (#5725, see `EmptyContainerModelView.claimParents`).
   */
  private planContainerDrops(
    options: MergeExportOptions,
    models: MergeModelInput[],
    setup: MergeSetup,
  ): { byModel: Map<string, Set<number>>; count: number } | null {
    if (!options.dropEmptyContainers) return null;
    const claims = new InverseClaims(options.schema || 'IFC4', isStructureRelation);
    const guids = new PlannerGuids(scale => unitScalesEqual(scale, setup.primaryScale), isSpatialContainerType);
    const views: EmptyContainerModelView[] = models.map((model, index) => {
      const source = model.dataStore.source;
      if (!source || source.length === 0) return EMPTY_MODEL_VIEW;
      const entities = getCompleteEntityIndex(model.dataStore);
      const mode = this.resolveModelMode(model, index === 0, setup);
      const sharedRemap = new Map<number, number>();
      if (index > 0 && mode.compatible) {
        this.unifySpatialEntities(model.dataStore, setup.spatialLookup, setup.firstModelOffset, mode.lengthFactor, sharedRemap, new Set(), setup);
      }
      const visibility = this.computeIncludedEntityIds(model, options, entities, source);
      const claimParents = () => {
        const typeOf = (id: number) => entities.get(id)!.type.toUpperCase(); // GlobalId unification the emit pass is sure to repeat (#5937)
        const from = (model.dataStore.schemaVersion as IfcSchemaVersion) || 'IFC4', to = options.schema || 'IFC4';
        const unified = guids.plan({ guids: readLocalGuids(inSourceOrder(entities), source), typeOf, origin: setup.origins.get(model.id)!, modelId: model.id, isFirst: index === 0, compatible: mode.compatible, offset: setup.modelOffsets.get(model.id)!,
          effectiveScale: mode.effectiveScale, isIncluded: id => visibility === null || visibility.included.has(id), keepsGuids: !needsConversion(from, to), canUnify: type => canUnifyConvertedType(type, from, to),
          unifiedEarlier: id => sharedRemap.has(id) || (index > 0 && mode.compatible && setup.firstProjectIds.length > 0 && typeOf(id) === 'IFCPROJECT') });
        const withheld = { sharedRemap: new Map([...sharedRemap, ...unified]), skipEntityIds: new Set<number>(), relMemberStrip: new Map<number, Set<number>>() };
        this.claimParents(model, withheld, visibility, entities, index > 0 && mode.compatible, setup, claims);
        return withheld;
      };
      return { entities, source: asSourceBytes(source), included: visibility?.included ?? null, sharedRemap, offset: setup.modelOffsets.get(model.id)!, compatible: mode.compatible, claimParents };
    });
    const plan = planEmptyContainerDrops(views);
    return {
      byModel: new Map(models.map((model, index) => [model.id, plan.droppedByModel[index]])),
      count: plan.droppedCount,
    };
  }

  /** One written rel per single-valued inverse (#5471, #5726, #5774): record this model's claims, stripping or folding ones already made. */
  private claimParents(model: MergeModelInput, plan: Pick<InverseClaimInput, 'sharedRemap' | 'skipEntityIds' | 'relMemberStrip'> & Pick<ModelMergePlan, 'droppedContainerIds'>, visibility: { included: ReadonlySet<number>; hiddenProductIds: ReadonlySet<number> } | null, completeIndex: CompleteEntityIndex, dedupe: boolean, setup: MergeSetup, claims = setup.parentClaims): void {
    const hidden = visibility?.hiddenProductIds;
    claimInverses({
      ...plan, dataStore: model.dataStore, idOffset: setup.modelOffsets.get(model.id)!, dedupe,
      isIncluded: id => visibility === null || visibility.included.has(id),
      isEmitted: id => !plan.droppedContainerIds?.has(id) && (hidden === undefined || (!hidden.has(id) && completeIndex.has(id))),
    }, claims, this.findEntitiesByType.bind(this), this.extractStepAttribute.bind(this));
  }

  /** Fold a model's dropped containers into its plan: the container lines are
   *  skipped outright, and {@link renderEntity} narrows every line naming one. */
  private applyContainerDrops(plan: ModelMergePlan, dropped: ReadonlySet<number> | undefined): void {
    if (dropped === undefined || dropped.size === 0) return;
    plan.droppedContainerIds = dropped;
    for (const id of dropped) plan.skipEntityIds.add(id);
  }

  /**
   * Record advisories for a model being normalized. The rescaler derives its
   * length-attribute map from the IFC4 schema registry, so it may not cover
   * length attributes introduced by newer schemas (IFC4X3 alignment / linear
   * referencing), and it keeps georeferencing offsets in the CRS unit (#10886).
   */
  private collectNormalizeCaveats(model: MergeModelInput, warnings: Set<string>, georef: GeorefNormalizePlan | undefined): void {
    const schema = (model.dataStore.schemaVersion ?? '').toUpperCase(), label = mergeWarningLabel(model, this.models);
    if (NORMALIZE_UNCOVERED_SCHEMAS.has(schema)) {
      warnings.add(
        `Model "${label}" (${schema}) was normalized using the IFC4 length-attribute schema; ` +
        `length values on ${schema}-specific entities (e.g. alignment / linear-referencing segment ` +
        `lengths and radii) may not have been rescaled. Verify infrastructure geometry.`,
      );
    }
    const georefCaveat = georefNormalizeCaveat(label, model.dataStore, georef);
    if (georefCaveat) warnings.add(georefCaveat);
  }

  /**
   * Compute the model-independent state shared by export()/exportAsync():
   * per-model id offsets and the primary model's project/infra/spatial/unit info.
   */
  private buildMergeSetup(options: MergeExportOptions, models: MergeModelInput[]): MergeSetup {
    // Determine ID offsets. Span the COMPLETE entity set (incl. deferred
    // property atoms) so the next model's offset clears every id this model
    // will emit — otherwise a deferred atom at a high id collides. Computed over
    // the (possibly baked) model list so mutation-created entities are covered.
    let nextAvailableId = 1;
    const modelOffsets = new Map<string, number>();
    for (const model of models) {
      modelOffsets.set(model.id, nextAvailableId - 1); // start at nextAvailableId
      nextAvailableId += getMaxExpressId(getCompleteEntityIndex(model.dataStore));
    }

    const firstModel = models[0];
    const primaryScale = this.resolveUnitScale(firstModel);
    const firstModelOffset = modelOffsets.get(firstModel.id)!;
    const firstModelInfraMap = this.findInfrastructureEntities(firstModel.dataStore);
    return {
      modelOffsets, nextAvailableId,
      firstModelOffset,
      firstModelInfraMap,
      firstModelContext: resolvePrimaryContextState(firstModel.dataStore, firstModelInfraMap.get('IFCGEOMETRICREPRESENTATIONSUBCONTEXT') ?? [], primaryScale, firstModelOffset),
      keptContexts: [],
      applications: new Map(),
      minted: new MintedRecords(nextAvailableId),
      firstProjectIds: this.findEntitiesByType(firstModel.dataStore, 'IFCPROJECT'),
      spatialLookup: this.buildSpatialLookup(firstModel.dataStore),
      parentClaims: new InverseClaims(options.schema || 'IFC4'),
      primaryScale,
      primaryAreaScale: this.resolveDerivedUnitScale(firstModel.dataStore, 'AREAUNIT', primaryScale, 2),
      primaryVolumeScale: this.resolveDerivedUnitScale(firstModel.dataStore, 'VOLUMEUNIT', primaryScale, 3),
      primaryProfileUnits: options.unitReconciliation === 'normalize' ? readProfileProjectUnits(firstModel.dataStore) : undefined,
      assumeShared: options.unitReconciliation === 'assume-shared',
      normalize: options.unitReconciliation === 'normalize',
      mergeSites: options.mergeSites,
      mergeBuildings: options.mergeBuildings,
      mergeStoreys: options.mergeStoreys,
      origins: new Map<string, ModelOrigin>(models.filter(m => m.dataStore.source).map(m => [m.id, { schema: m.dataStore.schemaVersion || 'IFC4', scale: this.resolveUnitScale(m), bytes: asSourceBytes(m.dataStore.source!), index: getCompleteEntityIndex(m.dataStore) }])),
    };
  }

  /**
   * Decide how one model folds into the merge from its length unit and the
   * reconciliation mode.
   *
   * - The primary model, `assume-shared`, and any model that already shares the
   *   primary unit are unified with no rescale.
   * - Under `normalize`, a differing-unit model is unified *and* rescaled: every
   *   length-valued datum is multiplied by `primaryScale`-relative factor so its
   *   geometry stays correct under the single shared unit.
   * - Otherwise (`auto`) a differing-unit model is federated (kept as its own
   *   project + units), leaving its raw coordinates untouched.
   *
   * Dimensional rescaling runs when the project length units differ.
   */
  private resolveModelMode(model: MergeModelInput, isFirstModel: boolean, setup: MergeSetup, included?: ReadonlySet<number>): ModelMode {
    const modelScale = this.resolveUnitScale(model);
    if (isFirstModel || setup.assumeShared || unitScalesEqual(modelScale, setup.primaryScale)) {
      return { compatible: true, lengthFactor: 1, areaFactor: 1, volumeFactor: 1, effectiveScale: modelScale, normalized: false };
    }
    if (setup.normalize) {
      // Each dimension is converted by the ratio of its own declared unit, not by
      // powers of the length factor — IFC declares area/volume units independently
      // (Revit: millimetre lengths but square-/cubic-metre areas/volumes).
      const modelArea = this.resolveDerivedUnitScale(model.dataStore, 'AREAUNIT', modelScale, 2);
      const modelVolume = this.resolveDerivedUnitScale(model.dataStore, 'VOLUMEUNIT', modelScale, 3);
      return {
        compatible: true,
        lengthFactor: computeNormalizeFactor(modelScale, setup.primaryScale),
        areaFactor: computeNormalizeFactor(modelArea, setup.primaryAreaScale),
        volumeFactor: computeNormalizeFactor(modelVolume, setup.primaryVolumeScale),
        inheritedUnits: inheritedUnitLookup(model.dataStore, included),
        profileFactors: profileMeasureFactors(readProfileProjectUnits(model.dataStore), setup.primaryProfileUnits, modelScale, setup.primaryScale),
        effectiveScale: setup.primaryScale,
        normalized: true,
        georef: planGeorefNormalize(model.dataStore, setup.minted, modelScale, setup.primaryScale),
      };
    }
    // auto: federate the differing-unit model, coordinates untouched.
    return { compatible: false, lengthFactor: 1, areaFactor: 1, volumeFactor: 1, effectiveScale: modelScale, normalized: false };
  }

  /**
   * Resolve a model's declared AREAUNIT / VOLUMEUNIT scale (SI m² / m³ per unit)
   * by walking IfcProject → IfcUnitAssignment. Falls back to the length-derived
   * unit (`lengthScale ** power`) when the model declares no explicit area/volume
   * unit — the IFC default. A prefixed SI area/volume unit (rare) raises the
   * prefix to `power` (area = prefix², volume = prefix³), matching `rust/core`.
   */
  private resolveDerivedUnitScale(
    dataStore: IfcDataStore,
    wantType: 'AREAUNIT' | 'VOLUMEUNIT',
    lengthScale: number,
    power: number,
  ): number {
    const fallback = Math.pow(lengthScale, power);
    const projectIds = this.findEntitiesByType(dataStore, 'IFCPROJECT');
    if (projectIds.length === 0) return fallback;

    // IfcProject.UnitsInContext = attr 8 → IfcUnitAssignment.
    const unitsAttr = this.extractStepAttribute(projectIds[0], dataStore, 8);
    const assignMatch = unitsAttr?.match(/^#(\d+)$/);
    if (!assignMatch) return fallback;

    // IfcUnitAssignment.Units = attr 0 (a list of unit refs).
    const listAttr = this.extractStepAttribute(parseInt(assignMatch[1], 10), dataStore, 0);
    if (!listAttr) return fallback;

    for (const m of listAttr.matchAll(/#(\d+)/g)) {
      const uid = parseInt(m[1], 10);
      // @raw-entity-enumeration-ok unit resolution reads the merged input after overlay baking
      const uref = dataStore.entityIndex.byId.get(uid);
      const utype = (uref?.type ?? '').toUpperCase();

      if (utype === 'IFCSIUNIT') {
        // IfcSIUnit: [1] UnitType, [2] Prefix, [3] Name.
        if (this.normalizeEnum(this.extractStepAttribute(uid, dataStore, 1)) !== wantType) continue;
        const prefixRaw = this.extractStepAttribute(uid, dataStore, 2);
        if (!prefixRaw || prefixRaw === '$' || prefixRaw === '*') return 1.0; // square/cubic metre
        const mult = SI_PREFIX_MULTIPLIERS[this.normalizeEnum(prefixRaw)]; // see doc: raised to `power`
        return mult !== undefined ? Math.pow(mult, power) : 1.0;
      }

      if (utype === 'IFCCONVERSIONBASEDUNIT') {
        // IfcConversionBasedUnit: [1] UnitType, [2] Name, [3] ConversionFactor.
        if (this.normalizeEnum(this.extractStepAttribute(uid, dataStore, 1)) !== wantType) continue;
        const convMatch = this.extractStepAttribute(uid, dataStore, 3)?.match(/^#(\d+)$/);
        if (convMatch) {
          // IfcMeasureWithUnit.ValueComponent = attr 0 (e.g. IFCAREAMEASURE(0.0929)).
          const num = this.parseMeasureNumber(this.extractStepAttribute(parseInt(convMatch[1], 10), dataStore, 0));
          if (num !== undefined && num > 0) return num;
        }
        return fallback;
      }
    }
    return fallback;
  }

  /** Uppercase an enum token, stripping the STEP `.ENUM.` dots. `''` for nullish. */
  private normalizeEnum(raw: string | null): string {
    return (raw ?? '').replace(/\./g, '').trim().toUpperCase();
  }

  /** Extract the number from a bare real or a typed measure token (`IFCAREAMEASURE(0.09)`). */
  private parseMeasureNumber(raw: string | null): number | undefined {
    if (!raw) return undefined;
    const typed = raw.match(/\(([^)]*)\)\s*$/);
    const n = Number((typed ? typed[1] : raw).trim());
    return Number.isFinite(n) ? n : undefined;
  }

  /**
   * Resolve a model's length unit scale (raw IFC length → metres). Prefers an
   * explicit `lengthUnitScale` on the input, else the value the parser stamped
   * on the data store, else metres.
   */
  private resolveUnitScale(model: MergeModelInput): number {
    const explicit = model.lengthUnitScale;
    if (typeof explicit === 'number' && explicit > 0) return explicit;
    const fromStore = model.dataStore.lengthUnitScale;
    if (typeof fromStore === 'number' && fromStore > 0) return fromStore;
    return 1.0;
  }

  /**
   * Resolve the set of express ids to include for a model under visibility
   * filtering, or `null` when no filtering is requested (include everything).
   *
   * Also returns `hiddenProductIds` (`null` alongside a `null` `included`):
   * `renderEntity` needs it to withhold-or-narrow a relationship's own OUTPUT
   * line the same way `StepExporter` does (`isOmittedFromOutput`, consumed at
   * its two `filterHiddenRefsFromRelationshipLine` call sites in
   * `step-exporter.ts`) — `collectReferencedEntityIds` already
   * refuses to WALK INTO a relationship whose sole subject is hidden (#2548),
   * but that only keeps the closure from growing past it; a root's own bytes
   * are still copied to the output verbatim unless something narrows them
   * too, which is the #2398 dangling-`#N` shape.
   */
  private computeIncludedEntityIds(
    model: MergeModelInput,
    options: MergeExportOptions,
    completeIndex: CompleteEntityIndex,
    source: IfcSourceBytes,
  ): { included: Set<number>; hiddenProductIds: ReadonlySet<number>; selectedIds: ReadonlySet<number> | null } | null {
    if (!options.visibleOnly) return null;
    const hiddenIds = options.hiddenEntityIdsByModel?.get(model.id) ?? new Set<number>();
    const isolatedIds = options.isolatedEntityIdsByModel?.get(model.id) ?? null;
    const { roots, hiddenProductIds } = getVisibleEntityIds(model.dataStore, hiddenIds, isolatedIds);
    const included = collectReferencedEntityIds(roots, source, completeIndex, hiddenProductIds);
    // @raw-entity-enumeration-ok style rescue for included geometry reads the materialized merge input after overlay baking
    collectStyleEntities(included, source, {
      byId: completeIndex,
      byType: model.dataStore.entityIndex.byType,
    }, hiddenProductIds);
    // @raw-entity-enumeration-ok IFCMAPCONVERSION/IFCPROJECTEDCRS rescue reads the materialized merge input after overlay baking
    collectGeoreferencingEntities(
      included, source,
      { byId: completeIndex, byType: model.dataStore.entityIndex.byType },
      hiddenProductIds,
    );
    return { included, hiddenProductIds, selectedIds: isolatedIds };
  }

  /**
   * Plan how a model's entities are remapped, skipped, or re-stamped, given
   * whether it shares the primary model's length unit (`compatible`).
   *
   * Compatible models (same unit, `assume-shared`, or `normalize`d into the
   * primary unit) are unified into the primary project: their IfcProject, shared
   * infrastructure, and matching spatial structure are deduplicated, and a rooted
   * entity repeating an already-emitted GlobalId is unified to that one instance.
   *
   * Incompatible (federated) models keep their own project, units, contexts and
   * spatial structure so their coordinates stay correctly scaled; a rooted
   * entity whose GlobalId collides with one already emitted is given a fresh
   * deterministic GlobalId, since the two cannot be the same instance across
   * different unit spaces.
   */
  private planModel(
    model: MergeModelInput,
    completeIndex: CompleteEntityIndex,
    isFirstModel: boolean,
    compatible: boolean,
    lengthFactor: number,
    setup: MergeSetup,
    guidToFinalId: MergedGuids, targetSchema: IfcSchemaVersion, visibility?: TypeSetVisibility | null, modelIndex = 0,
  ): ModelMergePlan {
    const source = model.dataStore.source!;
    const sharedRemap = new Map<number, number>();
    const skipEntityIds = new Set<number>();
    const sourceSchema = (model.dataStore.schemaVersion as IfcSchemaVersion) || 'IFC4';
    const relMemberStrip = new Map<number, Set<number>>(), keptApart = new Set<number>(), verifiedTypes = new Set<number>();
    const origin = setup.origins.get(model.id)!;

    // One cheap pass to read each rooted entity's GlobalId (first attribute).
    const order = inSourceOrder(completeIndex), localGuids = readLocalGuids(order, source);

    if (!isFirstModel && compatible) {
      // Remap this model's IfcProject references → first model's IfcProject.
      const projectIds = this.findEntitiesByType(model.dataStore, 'IFCPROJECT');
      const folded = setup.firstProjectIds.length > 0; // a federated (incompatible) model never gets here and keeps its project
      if (folded) {
        for (const pid of projectIds) {
          sharedRemap.set(pid, setup.firstProjectIds[0] + setup.firstModelOffset);
          skipEntityIds.add(pid);
        }
      }

      // Remap and skip duplicate infrastructure (units, contexts) — WCS-gated; scale choice documented on planInfrastructureUnify (merged-context.ts).
      const offset = setup.modelOffsets.get(model.id)!;
      const kept = planInfrastructureUnify(model.dataStore, this.findInfrastructureEntities(model.dataStore), setup.firstModelInfraMap, setup.firstModelContext, setup.firstModelOffset, setup.assumeShared ? setup.primaryScale : this.resolveUnitScale(model), sharedRemap, skipEntityIds, offset);
      if (folded) setup.keptContexts.push(...kept.map(id => id + offset)); // its project folded above

      // Unify spatial hierarchy (Site, Building, Storey); under normalize, elevations scale into the primary unit.
      this.unifySpatialEntities(model.dataStore, setup.spatialLookup, setup.firstModelOffset, lengthFactor, sharedRemap, skipEntityIds, setup);
    }

    if (!isFirstModel) {
      // GlobalId reconciliation against earlier models; only the first local copy of a GlobalId unifies (matches Rust).
      const seenLocal = new Set<string>();
      for (const [id, guid] of localGuids) {
        if (skipEntityIds.has(id) || (visibility && !visibility.included.has(id))) continue; // already unified/deduped or hidden
        const firstLocal = !seenLocal.has(guid);
        seenLocal.add(guid);
        if (!guidToFinalId.has(guid)) continue; // first occurrence — kept as-is
        const type = (completeIndex.get(id)?.type ?? '').toUpperCase();
        if (!compatible || !canUnifyConvertedType(type, sourceSchema, targetSchema)) continue;
        // Onto the first matching copy; non-matching or later local duplicates are re-stamped by renderEntity (#12648).
        const prior = guidToFinalId.match(guid, type, recordOrigin(origin, id), copy => copy.canUnify && unitScalesEqual(copy.scale, setup.primaryScale));
        if (prior === 'apart') keptApart.add(id);
        if (prior === undefined || prior === 'apart' || !firstLocal) continue;
        sharedRemap.set(id, prior.finalId); skipEntityIds.add(id);
        if (isContentComparable(prior, origin)) verifiedTypes.add(id);
      }
      for (const id of withheldTypeSets(completeIndex, origin.bytes, skipEntityIds, localGuids, visibility, verifiedTypes)) skipEntityIds.add(id); // sets only a content-verified unified type named (#12648)
      if (compatible) guidToFinalId.noteUnifiedContainerDiffs(localGuids, completeIndex, sharedRemap, origin, model.id || String(modelIndex), visibility?.included); // #12661
    }

    // Last: an application a GUID or infrastructure rule already withheld is not written, so it is no first occurrence.
    planApplicationUnify(model.dataStore, setup.applications, setup.modelOffsets.get(model.id)!, sharedRemap, skipEntityIds);
    return { sharedRemap, skipEntityIds, modelId: model.id, localGuids, relMemberStrip, origin, keptApart, order };
  }

  /**
   * Render one source entity into its final STEP line: apply id offset + shared
   * remaps, re-stamp a federated GlobalId if needed, apply schema conversion,
   * and register the emitted GlobalId so later models can reconcile against it.
   * Returns `null` when `hiddenProductIds` withholds a relationship whose
   * every named subject was hidden (below). Schema conversion never drops an
   * entity: an untranslatable one becomes an IFCPROXY or throws.
   */
  private renderEntity(
    localId: number,
    entityRef: ExportEntityRef,
    source: IfcSourceBytes,
    offset: number,
    plan: ModelMergePlan,
    sourceSchema: IfcSchemaVersion, targetSchema: IfcSchemaVersion,
    guidToFinalId: MergedGuids,
    mode: ModelMode,
    hiddenProductIds: ReadonlySet<number> | null,
    completeIndex: CompleteEntityIndex,
    includedIds: ReadonlySet<number> | null,
    slotFill: Ifc2x3SlotFill, ifc4Slots: Ifc4SlotCheck, enums: EnumReconciliation,
    styles?: StyleFlatten,
  ): string | null {
    let entityText = decodeTypedPropertyRecord(source, entityRef, sourceSchema, targetSchema);
    // D57 style-assignment flatten, in LOCAL id space (before the remap).
    if (styles && (entityText = styles.apply(entityText) ?? '') === '') return null;

    // A `visibleOnly` export must narrow — or entirely withhold — a
    // relationship's (and, below, a rescued style/layer entity's) own OUTPUT
    // line the same way `StepExporter` does (`isOmittedFromOutput`, its two
    // `filterHiddenRefsFromRelationshipLine` call sites). NOTE the predicates
    // are not identical: `StepExporter`'s also answers for an unreadable
    // source ref and a geometry exclusion, which these do not.
    // `collectReferencedEntityIds` already refuses to WALK INTO a relationship
    // whose sole subject is hidden (#2548), but a root's own bytes are still
    // copied to the output verbatim unless narrowed here too — without this,
    // a hidden id survives as a dangling `#N` with no `#N=` line (#2398).
    // Runs in LOCAL id space, before the remap below.
    if (hiddenProductIds !== null) {
      const entityTypeUpper = entityRef.type.toUpperCase();
      // Same narrowing for a rescued style/layer entity (`STYLE_RESCUE_TYPES`,
      // `style-closure.ts`): its line can name a kept AND an excluded id (a
      // shared CAD layer) — `hiddenProductIds` misses that id (exclusively-
      // owned geometry, not a hidden PRODUCT), so this arm uses `includedIds`.
      const isExcluded: ((id: number) => boolean) | null = isRelationshipType(entityTypeUpper)
        ? (id) => hiddenProductIds.has(id) || !completeIndex.has(id)
        : STYLE_RESCUE_TYPES.has(entityTypeUpper) && includedIds !== null
          ? (id) => !includedIds.has(id) || !completeIndex.has(id)
          : null;
      if (isExcluded) {
        // `sourceSchema` holds a narrowed STYLE_RESCUE_TYPES list to its OWN
        // declared lower bound (#5262 — e.g. `IfcTextureMap.Vertices`,
        // `LIST [3:?]`). Passing it for the `IFCREL*` arm too is a no-op:
        // no `IfcRel*` entity in any of the three schemas this repo ships
        // declares a list/set attribute with a lower bound above 1.
        const filtered = filterHiddenRefsFromRelationshipLine(entityText, isExcluded, sourceSchema);
        if (filtered === null) return null;
        entityText = filtered;
      }
    }

    // A dropped empty spatial container (#3643) is never written, so any line
    // naming one is narrowed the same way — or withheld with it. Runs in LOCAL
    // id space, before the remap below, like the visibility narrowing above.
    if (plan.droppedContainerIds !== undefined) {
      const kept = filterHiddenRefsFromRelationshipLine(entityText, id => plan.droppedContainerIds!.has(id));
      if (kept === null) return null;
      entityText = kept;
    }

    // Drop the claimed members of a partially redundant rel that already fill
    // that single-valued inverse in the output (#5471, #5726) — see
    // claimInverses / applyRelMemberStrip. Runs in LOCAL id
    // space, before the remap below. `null` propagates like the passes above.
    const stripped = applyRelMemberStrip(entityText, localId, plan.relMemberStrip);
    if (stripped === null) return null;
    entityText = stripped;
    const converting = needsConversion(sourceSchema, targetSchema);
    const remapIds = offset !== 0 || plan.sharedRemap.size !== 0;
    let finalText = remapIds ? remapEntityText(entityText, offset, plan.sharedRemap, converting) : entityText;
    // Normalize in the source schema while its attribute indices still match the record.
    // Only numeric literals and the georeference (#10886) change here.
    const georef = normalizeGeorefRecord(finalText, localId, mode.georef);
    if (georef !== undefined) finalText = georef;
    else if (mode.normalized && !mode.inheritedUnits?.selectionHasExplicitUnit(entityRef.type, entityText)) {
      const type = entityRef.type.toUpperCase();
      const legacySchema = isTypedPropertyUpgrade(type, sourceSchema, targetSchema) ? 'IFC2X3' : undefined;
      const sampleUnit = mode.inheritedUnits?.sampleUnit(type, localId);
      const scaled = sampleUnit === 'explicit' ? finalText : rescaleEntityLengths(finalText, type, mode.lengthFactor, mode.areaFactor, mode.volumeFactor, mode.profileFactors, legacySchema, mode.inheritedUnits?.tableCellNormalizer(type, localId));
      if (sampleUnit === 'mixed' && scaled !== finalText) throw new Error(`Cannot normalize shared time series sample #${localId} with both project and explicit units`);
      finalText = scaled;
    }
    if (converting) {
      // No `withheldRefIds` (6th arg), so `resolveUnrepresentedEntity` never omits here (#4206): the federated
      // pipeline has no such set in its offset id space, and keeps "proxy or throw" rather than omit in the
      // wrong space. The only `null` is a material record the referent check left out (#10763); any other
      // still throws, as the LoadConfiguration/AppliedLoad case `StepExporter` would omit does.
      const converted = convertStepLine(finalText, sourceSchema, targetSchema, undefined, slotFill, undefined, ifc4Slots, enums,
        remapIds ? Number.MAX_SAFE_INTEGER : undefined);
      if (converted === null) {
        if (enums.materials.leftOut(localId + offset) || enums.boundaries.leftOut(localId + offset)) return null; // a material record (#10763) or space boundary not written
        throw new Error(`Internal error: schema conversion of #${localId + offset}=${entityRef.type} returned null with no withheldRefIds supplied.`);
      }
      finalText = converted;
    }

    // Only an actual collision in the final output needs a re-stamp.
    if (plan.localGuids.has(localId) || (converting && isRootedType(entityRef.type))) {
      let emittedGuid = readLeadingGuid(finalText);
      if (emittedGuid !== null) {
        if (guidToFinalId.has(emittedGuid)) {
          plan.reserved ??= reservedGuids(plan.localGuids, id => (includedIds?.has(id) ?? true) && !plan.skipEntityIds.has(id), id => completeIndex.get(id)!.type, guidToFinalId);
          const minted = mintUniqueGuid(emittedGuid, plan.modelId, guidToFinalId, plan.reserved);
          if (plan.keptApart.has(localId)) guidToFinalId.noteKeptApart(emittedGuid, minted, localId + offset);
          finalText = replaceGlobalId(finalText, emittedGuid = minted);
        }
        guidToFinalId.set(emittedGuid, {
          finalId: localId + offset, scale: mode.effectiveScale, modelId: plan.modelId, localId, metres: mode.lengthFactor * mode.effectiveScale,
          canUnify: canUnifyEmittedRecord((entityRef.type ?? '').toUpperCase(), converting ? finalText : undefined), origin: plan.origin, span: entityRef,
        });
      }
    }

    return finalText;
  }

  /** Shared infrastructure ids by uppercase type. */
  private findInfrastructureEntities(
    dataStore: IfcDataStore,
  ): Map<string, number[]> {
    const result = new Map<string, number[]>();

    for (const type of SHARED_INFRASTRUCTURE_TYPES) {
      // @raw-entity-enumeration-ok infrastructure lookup receives a baked/reparsed merge input
      const ids = dataStore.entityIndex.byType.get(type) ?? [];
      if (ids.length > 0) {
        result.set(type, [...ids]);
      }
    }

    return result;
  }

  /** IDs of one source type in the materialized merge input. */
  private findEntitiesByType(dataStore: IfcDataStore, typeUpper: string): number[] {
    // @raw-entity-enumeration-ok every caller supplies a merge input after overlay baking
    return dataStore.entityIndex.byType.get(typeUpper) ?? [];
  }

  /**
   * Build lookup tables from the first model's spatial entities for
   * matching against subsequent models during merge.
   */
  private buildSpatialLookup(dataStore: IfcDataStore): SpatialLookup {
    const lookup: SpatialLookup = {
      sitesByName: new Map(),
      buildingsByName: new Map(),
      storeysByName: new Map(),
      storeysByElevation: [],
      siteIds: [],
      buildingIds: [],
    };

    for (const id of this.findEntitiesByType(dataStore, 'IFCSITE')) {
      lookup.siteIds.push(id);
      const name = this.extractEntityName(id, dataStore);
      if (name) lookup.sitesByName.set(name.toLowerCase(), id);
    }

    for (const id of this.findEntitiesByType(dataStore, 'IFCBUILDING')) {
      lookup.buildingIds.push(id);
      const name = this.extractEntityName(id, dataStore);
      if (name) lookup.buildingsByName.set(name.toLowerCase(), id);
    }

    for (const id of this.findEntitiesByType(dataStore, 'IFCBUILDINGSTOREY')) {
      const name = this.extractEntityName(id, dataStore);
      if (name) lookup.storeysByName.set(name.toLowerCase(), id);
      const elevation = this.extractStoreyElevation(id, dataStore);
      if (elevation !== undefined) {
        lookup.storeysByElevation.push({ expressId: id, elevation });
      }
    }

    return lookup;
  }

  /**
   * Match a subsequent model's spatial entities (Site, Building, Storey)
   * to the first model's equivalents. Matched entities are remapped and
   * their duplicate entity is skipped from output.
   *
   * Matching strategy per container type is driven by
   * {@link MergeExportOptions.mergeSites} / `mergeBuildings` / `mergeStoreys`
   * (all optional; omitted keeps the pre-existing combined heuristic):
   * - Sites/Buildings: `'single'` (ignore name, unify iff exactly one in each
   *   model), `'by-name'` (name only, no fallback), or omitted — name first,
   *   else single-instance fallback.
   * - Storeys: `'by-name'`, `'by-elevation'` (tolerance ±0.5 model units), or
   *   `'by-name-then-elevation'` (default, also the omitted behavior).
   */
  private unifySpatialEntities(
    dataStore: IfcDataStore,
    lookup: SpatialLookup,
    firstModelOffset: number,
    elevationFactor: number,
    sharedRemap: Map<number, number>,
    skipEntityIds: Set<number>,
    mergeModes: Pick<MergeSetup, 'mergeSites' | 'mergeBuildings' | 'mergeStoreys'>,
  ): void {
    // Unify IfcSite. matchedFirstSites guards against two of this model's
    // sites (e.g. duplicate/identically-named) both matching the same
    // first-model target — only the first claims it, the second is kept as
    // its own root instead of silently losing its spatial sub-tree.
    const sites = this.findEntitiesByType(dataStore, 'IFCSITE');
    const matchedFirstSites = new Set<number>();
    for (const id of sites) {
      const match = this.matchRootContainer(
        id, dataStore, mergeModes.mergeSites, sites.length,
        lookup.sitesByName, lookup.siteIds, matchedFirstSites,
      );
      if (match !== undefined) {
        matchedFirstSites.add(match);
        sharedRemap.set(id, match + firstModelOffset);
        skipEntityIds.add(id);
      }
    }

    // Unify IfcBuilding — same already-matched guard as sites.
    const buildings = this.findEntitiesByType(dataStore, 'IFCBUILDING');
    const matchedFirstBuildings = new Set<number>();
    for (const id of buildings) {
      const match = this.matchRootContainer(
        id, dataStore, mergeModes.mergeBuildings, buildings.length,
        lookup.buildingsByName, lookup.buildingIds, matchedFirstBuildings,
      );
      if (match !== undefined) {
        matchedFirstBuildings.add(match);
        sharedRemap.set(id, match + firstModelOffset);
        skipEntityIds.add(id);
      }
    }

    // Unify IfcBuildingStorey — mode-driven name/elevation matching
    const storeyMode = mergeModes.mergeStoreys ?? 'by-name-then-elevation';
    const matchedFirstStoreys = new Set<number>();
    for (const id of this.findEntitiesByType(dataStore, 'IFCBUILDINGSTOREY')) {
      const name = this.extractEntityName(id, dataStore);
      let match: number | undefined;

      // Name match (skipped entirely under 'by-elevation')
      if (storeyMode !== 'by-elevation' && name) {
        const candidate = lookup.storeysByName.get(name.toLowerCase());
        if (candidate !== undefined && !matchedFirstStoreys.has(candidate)) {
          match = candidate;
        }
      }

      // Elevation match (skipped entirely under 'by-name'). The candidate's raw
      // elevation is in this model's unit; scale it into the primary unit so the
      // comparison (and the ±0.5 m tolerance) is unit-consistent under normalize
      // (factor 1 otherwise).
      if (match === undefined && storeyMode !== 'by-name') {
        const rawElevation = this.extractStoreyElevation(id, dataStore);
        if (rawElevation !== undefined) {
          const elevation = rawElevation * elevationFactor;
          for (const entry of lookup.storeysByElevation) {
            if (matchedFirstStoreys.has(entry.expressId)) continue;
            const tolerance = Math.max(0.5, Math.abs(entry.elevation) * 0.01);
            if (Math.abs(elevation - entry.elevation) <= tolerance) {
              match = entry.expressId;
              break;
            }
          }
        }
      }

      if (match !== undefined) {
        matchedFirstStoreys.add(match);
        sharedRemap.set(id, match + firstModelOffset);
        skipEntityIds.add(id);
      }
    }
  }

  /**
   * Match one IfcSite/IfcBuilding instance against the first model's
   * equivalents, per {@link mergeMode}:
   * - `'single'`: ignore name — unify iff both models contribute exactly one.
   * - `'by-name'`: name match only, no single-instance fallback.
   * - omitted: name match, else single-instance fallback (pre-existing heuristic).
   *
   * `matchedFirst` excludes first-model targets already claimed by an earlier
   * entity in this same model's loop — without it, two of this model's sites
   * (or buildings) sharing a name/being the sole instance would both resolve
   * to the same target, and the second would be dropped (skipped + remapped)
   * rather than kept as its own root.
   */
  private matchRootContainer(
    id: number,
    dataStore: IfcDataStore,
    mergeMode: 'single' | 'by-name' | undefined,
    countInThisModel: number,
    firstModelByName: Map<string, number>,
    firstModelIds: number[],
    matchedFirst: Set<number>,
  ): number | undefined {
    const bySingle = () => {
      if (countInThisModel !== 1 || firstModelIds.length !== 1) return undefined;
      const candidate = firstModelIds[0];
      return matchedFirst.has(candidate) ? undefined : candidate;
    };
    const byName = () => {
      const name = this.extractEntityName(id, dataStore);
      if (!name) return undefined;
      const candidate = firstModelByName.get(name.toLowerCase());
      return candidate !== undefined && !matchedFirst.has(candidate) ? candidate : undefined;
    };

    if (mergeMode === 'single') return bySingle();
    if (mergeMode === 'by-name') return byName();
    return byName() ?? bySingle();
  }

  /**
   * Extract the Name attribute (index 2) from a STEP entity.
   */
  private extractEntityName(
    expressId: number,
    dataStore: IfcDataStore,
  ): string | null {
    const attr = this.extractStepAttribute(expressId, dataStore, 2);
    if (!attr || attr === '$') return null;
    if (attr.startsWith("'") && attr.endsWith("'")) {
      const raw = attr.slice(1, -1).replace(/''/g, "'");
      return decodeIfcString(raw);
    }
    return null;
  }

  /**
   * Extract the Elevation attribute (index 9) from an IfcBuildingStorey.
   */
  private extractStoreyElevation(
    expressId: number,
    dataStore: IfcDataStore,
  ): number | undefined {
    const attr = this.extractStepAttribute(expressId, dataStore, 9);
    if (!attr || attr === '$') return undefined;
    // Handle typed value like IFCLENGTHMEASURE(3000.)
    const typedMatch = attr.match(/^[A-Z_]+\(([^)]+)\)$/i);
    const numStr = typedMatch ? typedMatch[1] : attr;
    const num = parseFloat(numStr);
    return isNaN(num) ? undefined : num;
  }

  /** Raw STEP attribute token at a 0-based index (e.g. "'Name'", "$", "#123"). */
  private extractStepAttribute(
    expressId: number,
    dataStore: IfcDataStore,
    attrIndex: number,
  ): string | null {
    const source = dataStore.source;
    if (!source) return null;
    // @raw-entity-enumeration-ok source-byte attribute read on the baked/reparsed merge input
    const ref = dataStore.entityIndex.byId.get(expressId);
    if (!ref) return null;

    const entityText = decodeRange(
      source, ref.byteOffset, ref.byteOffset + ref.byteLength,
    );

    // Find opening paren after type name
    const openParen = entityText.indexOf('(');
    if (openParen === -1) return null;

    let depth = 0;
    let attrCount = 0;
    let attrStart = openParen + 1;

    for (let i = openParen + 1; i < entityText.length; i++) {
      const ch = entityText[i];

      if (ch === "'") {
        // The shared rule for where a literal ends: `''` and a `\S\'` operand
        // stay inside it (#7589). Unterminated: no attribute to read.
        const end = stepStringLiteralEnd(entityText, i);
        if (end === -1) return null;
        i = end - 1;
      } else if (ch === '(') {
        depth++;
      } else if (ch === ')') {
        if (depth === 0) {
          return attrCount === attrIndex
            ? entityText.substring(attrStart, i).trim()
            : null;
        }
        depth--;
      } else if (ch === ',' && depth === 0) {
        if (attrCount === attrIndex) {
          return entityText.substring(attrStart, i).trim();
        }
        attrCount++;
        attrStart = i + 1;
      }
    }

    return null;
  }

}
