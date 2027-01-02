/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Single-entity STEP rendering stage for `MergedExporter`:
 * applies style flattening, visibility/container/inverse narrowing, ID remapping,
 * unit/georef rescaling, schema conversion, and GlobalId collision re-stamping.
 */

import { IFC_ENTITY_NAMES } from '@ifc-lite/data';
import type { IfcSourceBytes } from '@ifc-lite/parser';
import { modelWarningDetails, warningDetail, type ExportWarningDetail } from './export-warning-details.js';
import { filterHiddenRefsFromRelationshipLine, hostedFeatureExcludedWarnings } from './reference-collector.js';
import { filterRelationshipLineDetailed } from './reference-line-filter.js';
import { alignWarningDetails, isRoutineMergedStyleWithheld } from './step-export-warnings.js';
import { STYLE_RESCUE_TYPES } from './style-closure.js';
import { finishMergedConversion } from './merged-header.js';
import { settleEditedRecords, type MergedUpgradePruning } from './schema-converter-unrooted-upgrade.js';
import { finishStepWork } from './step-work.js';
import { relationshipWithheldWarning, styleEntityWithheldWarning } from './step-export-types.js';
import { convertStepLine, needsConversion, type IfcSchemaVersion } from './schema-converter.js';
import type { StyleFlatten } from './schema-style-flatten.js';
import type { Ifc2x3SlotFill } from './schema-converter-ifc2x3-slots.js';
import type { Ifc4SlotCheck } from './schema-converter-ifc4-slots.js';
import type { EnumReconciliation } from './schema-converter-enums.js';
import { decodeTypedPropertyRecord } from './schema-converter-typed-properties.js';
import type { CompleteEntityIndex, ExportEntityRef } from './entity-iteration.js';
import { mergeWarningLabel } from './merged-bake.js';
import { rescaleEntityLengths, toStepRealScaled } from './unit-normalize.js';
import { georefNormalizeCaveat, normalizeGeorefRecord, type GeorefNormalizePlan } from './merged-georef-normalize.js';
import { listKeptContexts } from './merged-project-contexts.js';
import { remapEntityText } from './merged-remap.js';
import type { MergedRelationSplits } from './merged-relation-splits.js';
import type { SharedProductShapes } from './merged-shared-shape.js';
import type { MergedGuids } from './merged-content-guids.js';
import {
  canUnifyEmittedRecord, isRootedType, isRelationshipType,
  mintUniqueGuid, readLeadingGuid, replaceGlobalId, reservedGuids,
} from './merged-guid.js';
import { applyRelMemberStrip, applyRetypes, type InverseClaims } from './merged-inverse-claims.js';
import { movedStoreysWarning } from './merged-storey-match.js';
import type { MergeExportResult, MergeModelInput, MergeSetup, ModelMergePlan, ModelMode } from './merged-exporter-types.js';
import type { UnitWarnings } from './merged-unit-verdict.js';

/** Source schemas the IFC4 length registry does not fully cover (see #1475 review). */
const NORMALIZE_UNCOVERED_SCHEMAS = new Set(['IFC4X3', 'IFC5']);

/** A direct visibility-filtered record withheld during merged rendering. */
export interface MergedWithheldRecord { readonly type: string; readonly routine: boolean }

/**
 * Render one source entity into its final STEP line.
 * Returns `null` when visibility/container/inverse narrowing or schema rules omit the line.
 */
export function renderMergedEntity(
  localId: number,
  entityRef: ExportEntityRef,
  source: IfcSourceBytes,
  offset: number,
  plan: ModelMergePlan,
  sourceSchema: IfcSchemaVersion,
  targetSchema: IfcSchemaVersion,
  guidToFinalId: MergedGuids,
  mode: ModelMode,
  hiddenProductIds: ReadonlySet<number> | null,
  completeIndex: CompleteEntityIndex,
  includedIds: ReadonlySet<number> | null,
  slotFill: Ifc2x3SlotFill,
  ifc4Slots: Ifc4SlotCheck,
  enums: EnumReconciliation,
  splits: MergedRelationSplits,
  styles?: StyleFlatten,
  withheldIds?: Map<number, MergedWithheldRecord>,
): string | null {
  let entityText = decodeTypedPropertyRecord(source, entityRef, sourceSchema, targetSchema);
  // D57 style-assignment flatten, in LOCAL id space (before the remap).
  if (styles && (entityText = styles.apply(entityText) ?? '') === '') return null;

  // Narrow or withhold relationship / rescued style lines in LOCAL id space before remapping (#2398, #5262).
  if (hiddenProductIds !== null) {
    const entityTypeUpper = entityRef.type.toUpperCase();
    const isExcluded: ((id: number) => boolean) | null = isRelationshipType(entityTypeUpper)
      ? (id) => hiddenProductIds.has(id) || !completeIndex.has(id)
      : STYLE_RESCUE_TYPES.has(entityTypeUpper) && includedIds !== null
        ? (id) => !includedIds.has(id) || !completeIndex.has(id)
        : null;
    if (isExcluded) {
      const filtered = filterRelationshipLineDetailed(entityText, isExcluded, sourceSchema);
      if (filtered.kind === 'withheld') {
        const routine = STYLE_RESCUE_TYPES.has(entityTypeUpper) && isRoutineMergedStyleWithheld(
          entityTypeUpper, entityText, filtered, isExcluded, source, completeIndex, hiddenProductIds, includedIds, withheldIds ?? hiddenProductIds,
        );
        withheldIds?.set(localId + offset, { type: entityTypeUpper, routine });
        return null;
      }
      entityText = filtered.line;
    }
  }

  // Narrow or withhold lines naming a dropped empty spatial container (#3643).
  if (plan.droppedContainerIds !== undefined) {
    const kept = filterHiddenRefsFromRelationshipLine(entityText, id => plan.droppedContainerIds!.has(id));
    if (kept === null) return null;
    entityText = kept;
  }

  // Strip claimed members of partially redundant relationships (#5471, #5726).
  const stripped = applyRelMemberStrip(entityText, localId, plan.relMemberStrip);
  if (stripped === null) return null;
  entityText = stripped;

  const converting = needsConversion(sourceSchema, targetSchema);
  const remapIds = offset !== 0 || plan.sharedRemap.size !== 0;
  let finalText = remapIds ? remapEntityText(entityText, offset, plan.sharedRemap, converting) : entityText;

  // Normalize in the source schema while its attribute indices still match the record (#10886).
  const georef = normalizeGeorefRecord(finalText, localId, mode.georef);
  if (georef !== undefined) {
    finalText = georef;
  } else if (mode.normalized) {
    const type = entityRef.type.toUpperCase();
    const legacySchema = sourceSchema === 'IFC2X3' ? 'IFC2X3' : undefined;
    finalText = mode.inheritedUnits.rescale(type, localId, entityText, finalText, (text, cells) =>
      rescaleEntityLengths(
        text, type, mode.lengthFactor, mode.areaFactor, mode.volumeFactor,
        mode.profileFactors, legacySchema, cells,
        (value, factor) => toStepRealScaled(value * factor),
      ));
  }

  // IFC2X3 names one property set per relation: a relation over several is cut to the first (#14665).
  const cut = converting ? splits.cut(finalText) : null;
  if (cut !== null) finalText = cut.line;
  if (converting) {
    const converted = convertStepLine(
      finalText, sourceSchema, targetSchema, undefined, slotFill, undefined, ifc4Slots, enums,
      remapIds ? Number.MAX_SAFE_INTEGER : undefined,
    );
    if (converted === null) {
      if (enums.materials.leftOut(localId + offset) || enums.boundaries.leftOut(localId + offset)) return null;
      throw new Error(`Internal error: schema conversion of #${localId + offset}=${entityRef.type} returned null with no withheldRefIds supplied.`);
    }
    finalText = converted;
  }

  // Only an actual collision in the final output needs a re-stamp.
  if (plan.localGuids.has(localId) || (converting && isRootedType(entityRef.type))) {
    let emittedGuid = readLeadingGuid(finalText);
    if (emittedGuid !== null) {
      if (guidToFinalId.has(emittedGuid)) {
        plan.reserved ??= reservedGuids(
          plan.localGuids,
          id => (includedIds?.has(id) ?? true) && !plan.skipEntityIds.has(id),
          id => completeIndex.get(id)!.type,
          guidToFinalId,
        );
        const minted = mintUniqueGuid(emittedGuid, plan.modelId, guidToFinalId, plan.reserved);
        if (plan.keptApart.has(localId)) guidToFinalId.noteKeptApart(emittedGuid, minted, localId + offset);
        finalText = replaceGlobalId(finalText, emittedGuid = minted);
      }
      guidToFinalId.set(emittedGuid, {
        finalId: localId + offset,
        unified: mode.compatible,
        modelId: plan.modelId,
        localId,
        metres: mode.lengthFactor * mode.effectiveScale,
        canUnify: canUnifyEmittedRecord((entityRef.type ?? '').toUpperCase(), converting ? finalText : undefined),
        origin: plan.origin,
        span: entityRef,
      });
    }
  }

  if (cut !== null) splits.note(localId + offset, finalText, cut.sets);
  return finalText;
}

/** Cascade records withheld by visibility filtering before GUID/upgrade finalization (#15065). */
export function settleMergedVisibilityWithheld(
  allEntityLines: string[],
  modelStart: number,
  offset: number,
  filtered: ReadonlyMap<number, MergedWithheldRecord>,
  schema: IfcSchemaVersion,
  claims: InverseClaims,
  guids: MergedGuids,
  warnings: Set<string>,
  warningDetails: ExportWarningDetail[],
  warningLabel: string,
): void {
  const report = (mergedId: number, type: string, routine = false) => {
    // The model label identifies the source file, so name the record in that file.
    const localId = mergedId - offset;
    const warning = type.startsWith('IFCREL') ? relationshipWithheldWarning : styleEntityWithheldWarning;
    const [detail] = modelWarningDetails(warningLabel, [warning(localId, IFC_ENTITY_NAMES[type] ?? type, routine)]);
    warnings.add(detail.message);
    warningDetails.push(detail);
  };
  // A hidden product can intentionally remove its relationships. Report styles
  // whose targets are missing, and every further loss caused by the filter.
  for (const [id, { type, routine }] of filtered) if (STYLE_RESCUE_TYPES.has(type)) report(id, type, routine);
  const withheldIds = new Set(filtered.keys());
  const slice = modelStart === 0 ? allEntityLines : allEntityLines.slice(modelStart);
  finishStepWork(settleEditedRecords(slice, withheldIds, schema, (id, type) => report(id, type)));
  if (modelStart > 0) {
    allEntityLines.length = modelStart;
    for (const line of slice) allEntityLines.push(line);
  }
  claims.releaseOmitted(withheldIds);
  guids.releaseOmitted(withheldIds);
  for (const [guid, prior] of guids) if (prior.canUnify && withheldIds.has(prior.finalId)) guids.delete(guid);
}

/** Record advisories for a model being normalized into the primary unit. */
export function collectNormalizeCaveats(
  model: MergeModelInput,
  allModels: MergeModelInput[],
  warnings: Set<string>,
  warningDetails: ExportWarningDetail[],
  georef: GeorefNormalizePlan | undefined,
): void {
  const schema = (model.dataStore.schemaVersion ?? '').toUpperCase();
  const label = mergeWarningLabel(model, allModels);
  const georefCaveat = georefNormalizeCaveat(label, model.dataStore, georef);
  for (const detail of [
    ...(NORMALIZE_UNCOVERED_SCHEMAS.has(schema) ? [warningDetail('mergeUncoveredSchema', { model: label, schema })] : []),
    ...(georefCaveat ? [georefCaveat] : []),
  ]) {
    warnings.add(detail.message);
    warningDetails.push(detail);
  }
}

/** Adds the lines of one model that a selection left without their host to the warnings of the merge. */
export function noteExcludedFeatures(
  excludedIds: ReadonlySet<number> | undefined, model: MergeModelInput, label: string, warnings: Set<string>, warningDetails: ExportWarningDetail[],
): void {
  for (const detail of modelWarningDetails(label, hostedFeatureExcludedWarnings(excludedIds, model.dataStore))) {
    warnings.add(detail.message);
    warningDetails.push(detail);
  }
}

/** Shared post-loop finalization for both sync `export()` and async `collectMergedDocument()`. */
export function finishMergedEntityLines(
  allEntityLines: string[],
  setup: MergeSetup,
  slotFill: Ifc2x3SlotFill,
  ifc4Slots: Ifc4SlotCheck,
  enums: EnumReconciliation,
  splits: MergedRelationSplits,
  upgradePruning: MergedUpgradePruning,
  sharedShapes: SharedProductShapes,
  guidToFinalId: MergedGuids,
  normalizeWarnings: Set<string>,
  warningDetails: ExportWarningDetail[],
): string[] {
  listKeptContexts(
    allEntityLines,
    setup.firstProjectIds.length ? setup.firstProjectIds[0] + setup.firstModelOffset : undefined,
    setup.keptContexts,
  );
  setup.minted.appendTo(allEntityLines);
  enums.typedProperties.finish(allEntityLines, ifc4Slots, setup.nextAvailableId, enums.structural, Number.MAX_SAFE_INTEGER);
  for (const warning of finishMergedConversion(allEntityLines, slotFill, ifc4Slots, enums, setup.parentClaims, warningDetails)) {
    normalizeWarnings.add(warning);
  }
  // Split multi-set IFC2X3 relations before omission pruning so each set has its own relation (#14665).
  splits.finish(allEntityLines, setup.nextAvailableId, normalizeWarnings, warningDetails);
  const { warnings: pruned, quantityWarnings } = upgradePruning.finish(allEntityLines, setup.parentClaims, guidToFinalId, warningDetails);
  const retyped = applyRetypes(allEntityLines, setup.parentClaims.retyped);
  for (const warning of [
    ...movedStoreysWarning(setup.movedStoreys, warningDetails),
    ...pruned,
    ...sharedShapes.finish(allEntityLines, warningDetails),
    ...guidToFinalId.warnings(allEntityLines, setup.modelOffsets, retyped, warningDetails),
  ]) {
    normalizeWarnings.add(warning);
  }
  return quantityWarnings;
}

/** Assemble the result stats, including any federation conformance warnings. */
export function buildMergeStats(
  modelCount: number,
  totalEntityCount: number,
  fileSize: number,
  unitWarnings: UnitWarnings,
  normalizedModelCount: number,
  normalizeWarnings: Set<string>,
  droppedContainerCount: number,
  /** One line per changed value: two equal ones are two values (#14819). */
  changedValueWarnings: readonly string[] = [],
  warningDetails: ExportWarningDetail[] = [],
): MergeExportResult['stats'] {
  const unitDetails = unitWarnings.details();
  const warnings = [...unitDetails.map(({ message }) => message), ...normalizeWarnings, ...changedValueWarnings];
  return {
    modelCount, totalEntityCount, fileSize,
    federatedModelCount: unitWarnings.federatedCount, normalizedModelCount, droppedContainerCount, warnings,
    warningDetails: alignWarningDetails(warnings, [...unitDetails, ...warningDetails]),
  };
}
