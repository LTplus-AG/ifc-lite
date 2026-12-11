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

import type { IfcDataStore, IfcSourceBytes } from '@ifc-lite/parser';
import { asSourceBytes } from '@ifc-lite/parser';
import { decodeIfcString, stepStringLiteralEnd } from '@ifc-lite/encoding';
import { buildMergedHeader, finishMergedConversion, mergedEnums } from './merged-header.js';
import { collectReferencedEntityIds, getVisibleEntityIds, filterHiddenRefsFromRelationshipLine } from './reference-collector.js';
import { collectStyleEntities, STYLE_RESCUE_TYPES } from './style-closure.js';
import { collectGeoreferencingEntities } from './georef-closure.js';
import { MergedUpgradePruning } from './schema-converter-unrooted-upgrade.js';
import { convertStepLine, needsConversion, type IfcSchemaVersion } from './schema-converter.js';
import { StyleFlatten } from './schema-style-flatten.js';
import { firstWrittenOwnerHistoryRef, Ifc2x3SlotFill } from './schema-converter-ifc2x3-slots.js';
import { Ifc4SlotCheck } from './schema-converter-ifc4-slots.js';
import type { EnumReconciliation } from './schema-converter-enums.js';
import { assembleStepBytes, assembleStepBlob } from './step-file-assembly.js';
import { decodeTypedPropertyRecord } from './schema-converter-typed-properties.js';
import { placeObjectsForSchema } from './schema-ifc2x3-placements.js';
import { getCompleteEntityIndex, type CompleteEntityIndex, type ExportEntityRef } from './entity-iteration.js';
import { bakeMutatedModels, mergeWarningLabel, needsBake } from './merged-bake.js';
import { rescaleEntityLengths, toStepRealScaled } from './unit-normalize.js';
import { georefNormalizeCaveat, normalizeGeorefRecord, type GeorefNormalizePlan } from './merged-georef-normalize.js';
import { listKeptContexts } from './merged-project-contexts.js';
import { remapEntityText } from './merged-remap.js';
import { armMergedModel } from './schema-converter-material-referent.js';
import { SharedProductShapes } from './merged-shared-shape.js';
import { MergedGuids } from './merged-content-guids.js';
import {
  canUnifyEmittedRecord, isRootedType, isRelationshipType,
  mintUniqueGuid, readLeadingGuid, replaceGlobalId, reservedGuids,
} from './merged-guid.js';
import { applyRelMemberStrip, applyRetypes } from './merged-inverse-claims.js';
import { yieldForPaint } from '@ifc-lite/data';
import {
  applyContainerDrops, buildMergeSetup, claimModelParents, planMergedContainerDrops,
  planMergedModel, resolveModelMode, withUsableSource, type MergeSpatialHooks,
} from './merged-model-plan.js';
import type {
  MergeBlobExportResult, MergeExportOptions, MergeExportResult, MergeModelInput,
  MergeSetup, MergeStoreAccess, ModelMergePlan, ModelMode, ModelVisibility, SpatialLookup,
} from './merged-exporter-types.js';

export type {
  ExportProgress, MergeBlobExportResult, MergeExportOptions, MergeExportResult, MergeModelInput,
} from './merged-exporter-types.js';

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

/** Source schemas the IFC4 length registry does not fully cover (see #1475 review). */
const NORMALIZE_UNCOVERED_SCHEMAS = new Set(['IFC4X3', 'IFC5']);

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
    const access = this.storeAccess();
    const spatial = this.spatialHooks();
    const setup = buildMergeSetup(options, models, access, spatial);
    const containerDrops = planMergedContainerDrops(options, models, setup, access, spatial);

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

      const mode = resolveModelMode(model, isFirstModel, setup, visibility?.included);
      if (!isFirstModel && !mode.compatible) federatedModelCount++;
      if (mode.normalized) { normalizedModelCount++; this.collectNormalizeCaveats(model, normalizeWarnings, mode.georef); }
      const plan = planMergedModel(model, completeIndex, isFirstModel, mode, setup, guidToFinalId, sharedShapes, schema, access, spatial, visibility, modelIndex);
      applyContainerDrops(plan, containerDrops?.byModel.get(model.id));
      claimModelParents(model, plan, visibility, completeIndex, !isFirstModel && mode.compatible, setup, access);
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
    const pruned = upgradePruning.finish(allEntityLines, setup.parentClaims, guidToFinalId), retyped = applyRetypes(allEntityLines, setup.parentClaims.retyped); // #12741: after upgrade pruning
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
    const access = this.storeAccess();
    const spatial = this.spatialHooks();
    const setup = buildMergeSetup(options, models, access, spatial);
    const containerDrops = planMergedContainerDrops(options, models, setup, access, spatial);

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

      const mode = resolveModelMode(model, isFirstModel, setup, visibility?.included);
      if (!isFirstModel && !mode.compatible) federatedModelCount++;
      if (mode.normalized) { normalizedModelCount++; this.collectNormalizeCaveats(model, normalizeWarnings, mode.georef); }
      const plan = planMergedModel(model, completeIndex, isFirstModel, mode, setup, guidToFinalId, sharedShapes, schema, access, spatial, visibility, modelIndex);
      applyContainerDrops(plan, containerDrops?.byModel.get(model.id));
      claimModelParents(model, plan, visibility, completeIndex, !isFirstModel && mode.compatible, setup, access);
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
    const pruned = upgradePruning.finish(allEntityLines, setup.parentClaims, guidToFinalId), retyped = applyRetypes(allEntityLines, setup.parentClaims.retyped); // #12741: after upgrade pruning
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
        `single-unit project when dimensional unit scales can be resolved, or 'assume-shared' when units are already normalised.`,
      );
    }
    warnings.push(...normalizeWarnings);
    return { modelCount: this.models.length, totalEntityCount, fileSize, federatedModelCount, normalizedModelCount, droppedContainerCount, warnings };
  }

  private storeAccess(): MergeStoreAccess {
    return {
      findEntitiesByType: (ds, t) => this.findEntitiesByType(ds, t),
      findInfrastructureEntities: ds => this.findInfrastructureEntities(ds),
      extractStepAttribute: (id, ds, idx) => this.extractStepAttribute(id, ds, idx),
      computeIncludedEntityIds: (m, o, ci, s) => this.computeIncludedEntityIds(m, o, ci, s),
    };
  }

  private spatialHooks(): MergeSpatialHooks {
    return {
      buildSpatialLookup: ds => this.buildSpatialLookup(ds),
      unifySpatialEntities: (ds, lookup, firstOffset, factor, remap, skip, modes) =>
        this.unifySpatialEntities(ds, lookup, firstOffset, factor, remap, skip, modes),
    };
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
  ): ModelVisibility | null {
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
    else if (mode.normalized) {
      const type = entityRef.type.toUpperCase();
      const legacySchema = sourceSchema === 'IFC2X3' ? 'IFC2X3' : undefined;
      // Preserve the writer's historical zero spelling for an unrepresentable product.
      // Content comparison still uses the strict scaler so that zero cannot verify a match.
      finalText = mode.inheritedUnits.rescale(type, localId, entityText, finalText, (text, cells) =>
        rescaleEntityLengths(text, type, mode.lengthFactor, mode.areaFactor, mode.volumeFactor, mode.profileFactors, legacySchema, cells,
          (value, factor) => toStepRealScaled(value * factor)));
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
