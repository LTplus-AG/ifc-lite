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

import { changesInFile } from './rounded-records.js';
import { asSourceBytes, parseSourceHeader, type IfcDataStore, type IfcSourceBytes } from '@ifc-lite/parser';
import { buildMergedHeader, mergedEnums } from './merged-header.js';
import { collectReferencedEntityIds, getVisibleEntityIds } from './reference-collector.js';
import { collectStyleEntities } from './style-closure.js';
import { collectGeoreferencingEntities } from './georef-closure.js';
import { MergedUpgradePruning } from './schema-converter-unrooted-upgrade.js';
import type { IfcSchemaVersion } from './schema-converter.js';
import { StyleFlatten } from './schema-style-flatten.js';
import { firstWrittenOwnerHistoryRef, Ifc2x3SlotFill } from './schema-converter-ifc2x3-slots.js';
import { Ifc4SlotCheck } from './schema-converter-ifc4-slots.js';
import { assembleStepBytes, assembleStepBlob } from './step-file-assembly.js';
import { placeObjectsForSchema } from './schema-ifc2x3-placements.js';
import { getCompleteEntityIndex, type CompleteEntityIndex } from './entity-iteration.js';
import type { ExportWarningDetail } from './export-warning-details.js';
import { bakeMutatedModels, mergeWarningLabel, needsBake } from './merged-bake.js';
import { modelsToMerge } from './merged-repeated-ids.js';
import { armMergedModel } from './schema-converter-material-referent.js';
import { SharedProductShapes } from './merged-shared-shape.js';
import { UnitWarnings } from './merged-unit-verdict.js';
import { MergedGuids } from './merged-content-guids.js';
import { fileSchemaIdentifier, validateStepTargetSchema, yieldForPaint } from '@ifc-lite/data';
import { parseStepAttributeToken } from './merged-spatial-unify.js';
import { buildMergeStats, collectNormalizeCaveats, finishMergedEntityLines, noteExcludedFeatures, renderMergedEntity, settleMergedVisibilityWithheld, type MergedWithheldRecord } from './merged-entity-render.js';
import { MergedRelationSplits } from './merged-relation-splits.js';
import { applyContainerDrops, buildMergeSetup, claimModelParents, planMergedContainerDrops, planMergedModel, resolveModelMode } from './merged-model-plan.js';
import type { MergeBlobExportResult, MergeExportOptions, MergeExportResult, MergeModelInput, MergeStoreAccess, ModelVisibility } from './merged-exporter-types.js';
import { assertStepRecordsAvailable } from './step-tabular-refusal.js';

export type {
  ExportProgress, MergeBlobExportResult, MergeExportOptions, MergeExportResult, MergeModelInput,
} from './merged-exporter-types.js';

function decodeRange(src: Uint8Array | IfcSourceBytes, start: number, end: number): string {
  return asSourceBytes(src).decodeUtf8(start, end);
}

/**
 * Merges multiple IFC models into a single STEP file.
 *
 * Uses the same approach as IfcOpenShell's MergeProjects recipe, extended
 * with spatial hierarchy unification and unit-aware federation.
 */
export class MergedExporter {
  private models: MergeModelInput[];

  constructor(models: MergeModelInput[]) {
    if (models.length === 0) {
      throw new Error('MergedExporter requires at least one model');
    }
    this.models = models;
  }

  private resolveTargetSchema(options: MergeExportOptions): { schema: IfcSchemaVersion; token: string; options: MergeExportOptions } {
    const explicit = validateStepTargetSchema(options.schema);
    for (const model of this.models) assertStepRecordsAvailable(model.dataStore, model.name);
    if (explicit) {
      return {
        schema: explicit.family,
        token: explicit.token,
        options: options.schema === explicit.family ? options : { ...options, schema: explicit.family },
      };
    }
    const first = this.models[0]?.dataStore;
    const schema = (first?.schemaVersion as IfcSchemaVersion) || 'IFC4';
    const firstHeader = first?.sourceHeader ?? (first?.source && first.source.byteLength > 0 ? parseSourceHeader(first.source) : undefined);
    const token = firstHeader?.schemaIdentifiers?.[0] || fileSchemaIdentifier(schema);
    return { schema, token, options: { ...options, schema } };
  }

  export(options: MergeExportOptions): MergeExportResult {
    const { schema, token, options: resolvedOptions } = this.resolveTargetSchema(options);
    const onProgress = resolvedOptions.onProgress;
    const header = buildMergedHeader(resolvedOptions, schema, this.models.length, token);

    if (this.models.some(needsBake)) {
      throw new Error(
        'MergedExporter.export() cannot apply pending edits — baking needs the async parser. ' +
        'Use exportAsync() for merged export with mutations.',
      );
    }
    const { models, warnings: repeatedIds } = modelsToMerge(this.models);
    const access = this.storeAccess();
    const setup = buildMergeSetup(resolvedOptions, models, access);
    const containerDrops = planMergedContainerDrops(resolvedOptions, models, setup, access);

    const allEntityLines: string[] = [];
    const upgradePruning = new MergedUpgradePruning(schema);
    const guidToFinalId = new MergedGuids();
    const sharedShapes = new SharedProductShapes(models);
    let isFirstModel = true;
    const unitWarnings = new UnitWarnings();
    let normalizedModelCount = 0;
    const normalizeWarnings = new Set(repeatedIds.map(({ message }) => message)), warningDetails: ExportWarningDetail[] = [...repeatedIds];
    const [slotFill, ifc4Slots, enums] = [new Ifc2x3SlotFill(), new Ifc4SlotCheck(), mergedEnums(schema)];
    const splits = new MergedRelationSplits(schema, setup.parentClaims);

    for (const [modelIndex, model] of models.entries()) {
      const offset = setup.modelOffsets.get(model.id)!;
      const modelStart = allEntityLines.length;
      const source = model.dataStore.source;
      if (!source || source.length === 0) continue;

      const completeIndex = getCompleteEntityIndex(model.dataStore);
      const visibility = this.computeIncludedEntityIds(model, options, completeIndex, source);
      noteExcludedFeatures(visibility?.excludedHostedFeatureIds, model, mergeWarningLabel(model, models), normalizeWarnings, warningDetails);
      const mode = resolveModelMode(model, isFirstModel, setup, visibility?.included);
      if (!isFirstModel) unitWarnings.note(mode);
      if (mode.normalized) {
        normalizedModelCount++;
        collectNormalizeCaveats(model, this.models, normalizeWarnings, warningDetails, mode.georef);
      }

      const plan = planMergedModel(
        model, completeIndex, isFirstModel, mode, setup, guidToFinalId,
        sharedShapes, schema, access, visibility, modelIndex,
      );
      applyContainerDrops(plan, containerDrops?.byModel.get(model.id));
      claimModelParents(model, plan, visibility, completeIndex, !isFirstModel && mode.compatible, setup, access);
      sharedShapes.reconcile({ model, plan, mode, included: visibility?.included ?? null, guidToFinalId, lines: allEntityLines, offset });

      const written = armMergedModel(
        enums.materials, model.dataStore,
        id => (visibility === null || visibility.included.has(id)) && !plan.skipEntityIds.has(id),
        offset, plan.sharedRemap,
      );
      enums.forms.durations.beginModel(model.dataStore, this.findEntitiesByType(model.dataStore, 'IFCPROJECT'), plan.sharedRemap, offset, written);
      if (schema === 'IFC2X3') {
        // @raw-entity-enumeration-ok sync merge rejects overlays, so this is an unedited source index
        slotFill.prefer(firstWrittenOwnerHistoryRef(model.dataStore.entityIndex.byType.get('IFCOWNERHISTORY'), written, offset));
      }
      const sourceSchema = (model.dataStore.schemaVersion as IfcSchemaVersion) || 'IFC4';
      const styleFlatten = StyleFlatten.fromStore(model.dataStore, sourceSchema, schema);
      styleFlatten?.retainGrids(written);
      const warningLabel = mergeWarningLabel(model, this.models);

      const withheldIds = visibility ? new Map<number, MergedWithheldRecord>() : undefined;
      for (const [expressId, entityRef] of plan.order) {
        if (!written(expressId)) continue;
        const line = renderMergedEntity(
          expressId, entityRef, source, offset, plan, sourceSchema, schema, guidToFinalId, mode,
          visibility?.hiddenProductIds ?? null, completeIndex, visibility?.included ?? null,
          slotFill, ifc4Slots, enums, splits, styleFlatten, withheldIds,
        );
        if (line !== null) {
          allEntityLines.push(line);
          upgradePruning.note(line, sourceSchema, warningLabel);
        } else if (enums.boundaries.leftOut(expressId + offset)) {
          upgradePruning.noteOmitted(expressId + offset);
        }
      }
      if (withheldIds?.size) settleMergedVisibilityWithheld(allEntityLines, modelStart, offset, withheldIds, schema, setup.parentClaims, guidToFinalId, normalizeWarnings, warningDetails, warningLabel);
      if (model !== models.at(-1)) {
        upgradePruning.forgetOmittedGuids(allEntityLines, modelStart, guidToFinalId, setup.parentClaims);
      }
      isFirstModel = false;
    }

    const quantityWarnings = finishMergedEntityLines(allEntityLines, setup, slotFill, ifc4Slots, enums, splits, upgradePruning, sharedShapes, guidToFinalId, normalizeWarnings, warningDetails);
    if (onProgress) onProgress({ phase: 'assembling', percent: 0.9, entitiesProcessed: allEntityLines.length, entitiesTotal: allEntityLines.length });
    warningDetails.push(...enums.mergedScheduleDetails(), ...enums.structural.warningDetails());
    for (const detail of upgradePruning.upgradeDetails) warningDetails.push(detail);
    const content = assembleStepBytes(header, placeObjectsForSchema(schema, allEntityLines));

    return {
      content,
      stats: buildMergeStats(
        this.models.length, allEntityLines.length, content.byteLength,
        unitWarnings, normalizedModelCount, normalizeWarnings, containerDrops?.count ?? 0, quantityWarnings, warningDetails,
      ),
    };
  }

  /** Async export yielding to the event loop between entity chunks with progress reporting. */
  async exportAsync(options: MergeExportOptions): Promise<MergeExportResult> {
    const doc = await this.collectMergedDocument(options);
    const content = assembleStepBytes(doc.header, doc.allEntityLines);
    options.onProgress?.({ phase: 'assembling', percent: 1, entitiesProcessed: doc.totalEntities, entitiesTotal: doc.totalEntities });
    return {
      content,
      stats: buildMergeStats(
        this.models.length, doc.allEntityLines.length, content.byteLength,
        doc.unitWarnings, doc.normalizedModelCount, doc.normalizeWarnings, doc.droppedContainerCount, doc.changedValueWarnings, doc.warningDetails,
      ),
    };
  }

  /** Like {@link exportAsync}, assembling an off-heap multi-part {@link Blob}. */
  async exportBlobAsync(options: MergeExportOptions): Promise<MergeBlobExportResult> {
    const doc = await this.collectMergedDocument(options);
    const content = assembleStepBlob(doc.header, doc.allEntityLines);
    options.onProgress?.({ phase: 'assembling', percent: 1, entitiesProcessed: doc.totalEntities, entitiesTotal: doc.totalEntities });
    return {
      content,
      stats: buildMergeStats(
        this.models.length, doc.allEntityLines.length, content.size,
        doc.unitWarnings, doc.normalizedModelCount, doc.normalizeWarnings, doc.droppedContainerCount, doc.changedValueWarnings, doc.warningDetails,
      ),
    };
  }

  private async collectMergedDocument(options: MergeExportOptions): Promise<{
    header: string;
    allEntityLines: string[];
    unitWarnings: UnitWarnings;
    normalizedModelCount: number;
    normalizeWarnings: Set<string>; changedValueWarnings: string[]; warningDetails: ExportWarningDetail[];
    droppedContainerCount: number;
    totalEntities: number;
  }> {
    const { schema, token, options: resolvedOptions } = this.resolveTargetSchema(options);
    const onProgress = resolvedOptions.onProgress;
    const header = buildMergedHeader(resolvedOptions, schema, this.models.length, token);
    const baked = await bakeMutatedModels(this.models, schema);
    const { models, warnings: repeatedIds } = modelsToMerge(baked.models);
    const access = this.storeAccess();
    const setup = buildMergeSetup(resolvedOptions, models, access);
    const containerDrops = planMergedContainerDrops(resolvedOptions, models, setup, access);

    const allEntityLines: string[] = [];
    const upgradePruning = new MergedUpgradePruning(schema);
    const guidToFinalId = new MergedGuids();
    const sharedShapes = new SharedProductShapes(models);

    let totalEntities = 0;
    for (const model of models) totalEntities += getCompleteEntityIndex(model.dataStore).size;

    let isFirstModel = true;
    let entitiesProcessed = 0;
    const unitWarnings = new UnitWarnings();
    let normalizedModelCount = 0;
    const normalizeWarnings = new Set([...baked.warnings, ...repeatedIds.map(({ message }) => message)]);
    baked.warningDetails.push(...repeatedIds);
    const YIELD_INTERVAL = 2000;
    const [slotFill, ifc4Slots, enums] = [new Ifc2x3SlotFill(), new Ifc4SlotCheck(), mergedEnums(schema)];
    const splits = new MergedRelationSplits(schema, setup.parentClaims);

    onProgress?.({ phase: 'preparing', percent: 0, entitiesProcessed: 0, entitiesTotal: totalEntities });

    for (const [modelIndex, model] of models.entries()) {
      const offset = setup.modelOffsets.get(model.id)!;
      const modelStart = allEntityLines.length;
      const source = model.dataStore.source;
      if (!source || source.length === 0) continue;

      onProgress?.({
        phase: 'entities',
        percent: totalEntities > 0 ? (entitiesProcessed / totalEntities) * 0.85 : 0,
        entitiesProcessed,
        entitiesTotal: totalEntities,
        currentModel: model.name,
      });

      const completeIndex = getCompleteEntityIndex(model.dataStore);
      const visibility = this.computeIncludedEntityIds(model, options, completeIndex, source);
      noteExcludedFeatures(visibility?.excludedHostedFeatureIds, model, mergeWarningLabel(model, models), normalizeWarnings, baked.warningDetails);
      const mode = resolveModelMode(model, isFirstModel, setup, visibility?.included);
      if (!isFirstModel) unitWarnings.note(mode);
      if (mode.normalized) {
        normalizedModelCount++;
        collectNormalizeCaveats(model, this.models, normalizeWarnings, baked.warningDetails, mode.georef);
      }

      const plan = planMergedModel(
        model, completeIndex, isFirstModel, mode, setup, guidToFinalId,
        sharedShapes, schema, access, visibility, modelIndex,
      );
      applyContainerDrops(plan, containerDrops?.byModel.get(model.id));
      claimModelParents(model, plan, visibility, completeIndex, !isFirstModel && mode.compatible, setup, access);
      sharedShapes.reconcile({ model, plan, mode, included: visibility?.included ?? null, guidToFinalId, lines: allEntityLines, offset });

      const written = armMergedModel(
        enums.materials, model.dataStore,
        id => (visibility === null || visibility.included.has(id)) && !plan.skipEntityIds.has(id),
        offset, plan.sharedRemap,
      );
      enums.forms.durations.beginModel(model.dataStore, this.findEntitiesByType(model.dataStore, 'IFCPROJECT'), plan.sharedRemap, offset, written);
      if (schema === 'IFC2X3') {
        // @raw-entity-enumeration-ok async merge first bakes and reparses edited models into source snapshots
        slotFill.prefer(firstWrittenOwnerHistoryRef(model.dataStore.entityIndex.byType.get('IFCOWNERHISTORY'), written, offset));
      }
      const sourceSchema = (model.dataStore.schemaVersion as IfcSchemaVersion) || 'IFC4';
      const styleFlatten = StyleFlatten.fromStore(model.dataStore, sourceSchema, schema);
      styleFlatten?.retainGrids(written);
      const warningLabel = mergeWarningLabel(model, this.models);

      let entityCount = 0;
      const withheldIds = visibility ? new Map<number, MergedWithheldRecord>() : undefined;
      for (const [expressId, entityRef] of plan.order) {
        if (!written(expressId)) continue;
        const line = renderMergedEntity(
          expressId, entityRef, source, offset, plan, sourceSchema, schema, guidToFinalId, mode,
          visibility?.hiddenProductIds ?? null, completeIndex, visibility?.included ?? null,
          slotFill, ifc4Slots, enums, splits, styleFlatten, withheldIds,
        );
        if (line !== null) {
          allEntityLines.push(line);
          upgradePruning.note(line, sourceSchema, warningLabel);
        } else if (enums.boundaries.leftOut(expressId + offset)) {
          upgradePruning.noteOmitted(expressId + offset);
        }
        entityCount++;
        entitiesProcessed++;
        if (entityCount % YIELD_INTERVAL === 0) {
          onProgress?.({
            phase: 'entities',
            percent: totalEntities > 0 ? (entitiesProcessed / totalEntities) * 0.85 : 0,
            entitiesProcessed,
            entitiesTotal: totalEntities,
            currentModel: model.name,
          });
          await yieldForPaint();
        }
      }
      if (withheldIds?.size) settleMergedVisibilityWithheld(allEntityLines, modelStart, offset, withheldIds, schema, setup.parentClaims, guidToFinalId, normalizeWarnings, baked.warningDetails, warningLabel);
      if (model !== models.at(-1)) {
        upgradePruning.forgetOmittedGuids(allEntityLines, modelStart, guidToFinalId, setup.parentClaims);
      }
      isFirstModel = false;
    }

    const quantityWarnings = finishMergedEntityLines(allEntityLines, setup, slotFill, ifc4Slots, enums, splits, upgradePruning, sharedShapes, guidToFinalId, normalizeWarnings, baked.warningDetails);
    const changedValues = models.flatMap(({ id }) => (baked.changedValues.get(id) ?? []).map((change) => ({ ...change, finalId: change.recordId + setup.modelOffsets.get(id)! })));
    baked.warningDetails.push(...enums.mergedScheduleDetails(), ...enums.structural.warningDetails());
    for (const detail of upgradePruning.upgradeDetails) baked.warningDetails.push(detail);
    onProgress?.({ phase: 'assembling', percent: 0.9, entitiesProcessed: totalEntities, entitiesTotal: totalEntities });
    await yieldForPaint();

    const placed = placeObjectsForSchema(schema, allEntityLines);
    const changes = changesInFile(changedValues, allEntityLines, schema, ({ finalId }) => finalId);
    for (const { detail } of changes) if (detail) baked.warningDetails.push(detail);
    return {
      header,
      allEntityLines: placed,
      unitWarnings,
      normalizedModelCount,
      normalizeWarnings,
      warningDetails: baked.warningDetails,
      changedValueWarnings: [...quantityWarnings, ...changes.map(({ message }) => message)],
      droppedContainerCount: containerDrops?.count ?? 0,
      totalEntities,
    };
  }

  private storeAccess(): MergeStoreAccess {
    return {
      findEntitiesByType: (ds, t) => this.findEntitiesByType(ds, t),
      extractStepAttribute: (id, ds, idx) => this.extractStepAttribute(id, ds, idx),
      computeIncludedEntityIds: (m, o, ci, s) => this.computeIncludedEntityIds(m, o, ci, s),
    };
  }

  private computeIncludedEntityIds(
    model: MergeModelInput,
    options: MergeExportOptions,
    completeIndex: CompleteEntityIndex,
    source: IfcSourceBytes,
  ): ModelVisibility | null {
    if (!options.visibleOnly) return null;
    const hiddenIds = options.hiddenEntityIdsByModel?.get(model.id) ?? new Set<number>(), isolatedIds = options.isolatedEntityIdsByModel?.get(model.id) ?? null;
    const { roots, hiddenProductIds, excludedHostedFeatureIds } = getVisibleEntityIds(model.dataStore, hiddenIds, isolatedIds);
    const included = collectReferencedEntityIds(roots, source, completeIndex, hiddenProductIds);
    // @raw-entity-enumeration-ok style rescue for included geometry reads the materialized merge input after overlay baking
    collectStyleEntities(included, source, { byId: completeIndex, byType: model.dataStore.entityIndex.byType }, hiddenProductIds, model.dataStore.schemaVersion);
    // @raw-entity-enumeration-ok IFCMAPCONVERSION/IFCPROJECTEDCRS rescue reads the materialized merge input after overlay baking
    collectGeoreferencingEntities(included, source, { byId: completeIndex, byType: model.dataStore.entityIndex.byType }, hiddenProductIds);
    return { included, hiddenProductIds, selectedIds: isolatedIds, excludedHostedFeatureIds };
  }

  private findEntitiesByType(dataStore: IfcDataStore, typeUpper: string): number[] {
    // @raw-entity-enumeration-ok every caller supplies a merge input after overlay baking
    return dataStore.entityIndex.byType.get(typeUpper) ?? [];
  }

  private extractStepAttribute(expressId: number, dataStore: IfcDataStore, attrIndex: number): string | null {
    const source = dataStore.source;
    if (!source) return null;
    // @raw-entity-enumeration-ok source-byte attribute read on the baked/reparsed merge input
    const ref = dataStore.entityIndex.byId.get(expressId);
    if (!ref) return null;
    return parseStepAttributeToken(decodeRange(source, ref.byteOffset, ref.byteOffset + ref.byteLength), attrIndex);
  }
}
