/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Merge setup, unit-reconciliation mode resolution, per-model unification planning,
 * empty-container drop planning, finalization, and statistics assembly for `MergedExporter`.
 */

import { asSourceBytes, type IfcDataStore } from '@ifc-lite/parser';
import { needsConversion, type IfcSchemaVersion } from './schema-converter.js';
import { classifyEntityTypeConversion } from './schema-conversion-loss-report.js';
import { getCompleteEntityIndex, getMaxExpressId, inSourceOrder, type CompleteEntityIndex } from './entity-iteration.js';
import { inheritedUnitLookup } from './merged-inherited-units.js';
import { readProfileProjectUnits } from './merged-profile-units.js';
import { planInfrastructureUnify, resolvePrimaryContextState, unitScalesEqual } from './merged-context.js';
import { MintedRecords, planGeorefNormalize } from './merged-georef-normalize.js';
import { planApplicationUnify } from './merged-application.js';
import { PlannerGuids } from './merged-planner-guids.js';
import { SharedProductShapes } from './merged-shared-shape.js';
import { withheldTypeSets, type TypeSetVisibility } from './merged-type-sets.js';
import { contentUnitFactors, usableContentUnitFactors } from './merged-content-normalize.js';
import { adoptRecordShape, buildModelOrigins, type MergedGuids, recordOrigin } from './merged-content-guids.js';
import { canUnifyByGlobalId, isSharedContainerType, readLocalGuids } from './merged-guid.js';
import {
  planEmptyContainerDrops, EMPTY_MODEL_VIEW, isSpatialContainerType, isStructureRelation,
  type EmptyContainerModelView,
} from './merged-empty-containers.js';
import { InverseClaims, claimInverses, type InverseClaimInput } from './merged-inverse-claims.js';
import type {
  MergeExportOptions, MergeModelInput, MergeSetup,
  MergeStoreAccess, ModelMergePlan, ModelMode, ModelVisibility,
} from './merged-exporter-types.js';
import { buildSpatialLookup, unifySpatialEntities } from './merged-spatial-unify.js';
import { readDeclaredUnits } from './merged-declared-units.js';
import { inOtherUnits } from './merged-first-model-units.js';
import { differingUnits, droppedUnits } from './merged-unit-verdict.js';
import { holdsValueIn, type ValueUnit } from './merged-unit-values.js';

import { validateStepTargetSchema } from '@ifc-lite/data';

/** Entity types forming shared infrastructure (deduplicated across models). */
const SHARED_INFRASTRUCTURE_TYPES = new Set([
  'IFCUNITASSIGNMENT',
  'IFCGEOMETRICREPRESENTATIONCONTEXT',
  'IFCGEOMETRICREPRESENTATIONSUBCONTEXT',
]);

function findInfrastructureEntities(dataStore: IfcDataStore): Map<string, number[]> {
  const result = new Map<string, number[]>();
  for (const type of SHARED_INFRASTRUCTURE_TYPES) {
    // @raw-entity-enumeration-ok infrastructure lookup receives a baked/reparsed merge input
    const ids = dataStore.entityIndex.byType.get(type) ?? [];
    if (ids.length > 0) result.set(type, [...ids]);
  }
  return result;
}

function canUnifyConvertedType(type: string, from: IfcSchemaVersion, to: IfcSchemaVersion): boolean {
  const { targetType, kind } = classifyEntityTypeConversion(type, from, to);
  return kind !== 'blocked' && kind !== 'proxied' && canUnifyByGlobalId(type, targetType);
}

/** Drop models with no usable source unless every model is empty. */
export function withUsableSource(models: MergeModelInput[]): MergeModelInput[] {
  const usable = models.filter(m => m.dataStore.source && m.dataStore.source.length > 0);
  return usable.length > 0 ? usable : models;
}

/** Resolve a model's length unit scale (raw IFC length → metres). */
function resolveUnitScale(model: MergeModelInput): number {
  const explicit = model.lengthUnitScale;
  if (typeof explicit === 'number' && explicit > 0) return explicit;
  const fromStore = model.dataStore.lengthUnitScale;
  if (typeof fromStore === 'number' && fromStore > 0) return fromStore;
  return 1.0;
}

/** Compute the model-independent state shared by `export()` and `collectMergedDocument()`. */
export function buildMergeSetup(
  options: MergeExportOptions,
  models: MergeModelInput[],
  access: MergeStoreAccess,
): MergeSetup {
  const targetFamily = validateStepTargetSchema(options.schema)?.family ?? 'IFC4';
  let nextAvailableId = 1;
  const modelOffsets = new Map<string, number>();
  for (const model of models) {
    modelOffsets.set(model.id, nextAvailableId - 1);
    nextAvailableId += getMaxExpressId(getCompleteEntityIndex(model.dataStore));
  }

  const firstModel = models[0];
  const primaryScale = resolveUnitScale(firstModel);
  const firstModelOffset = modelOffsets.get(firstModel.id)!;
  const firstModelInfraMap = findInfrastructureEntities(firstModel.dataStore);
  const primaryUnits = options.unitReconciliation === 'normalize'
    ? readProfileProjectUnits(firstModel.dataStore)
    : undefined;

  return {
    modelOffsets,
    nextAvailableId,
    firstModelOffset,
    firstModelInfraMap,
    firstModelContext: resolvePrimaryContextState(
      firstModel.dataStore,
      firstModelInfraMap.get('IFCGEOMETRICREPRESENTATIONSUBCONTEXT') ?? [],
      primaryScale,
      firstModelOffset,
    ),
    keptContexts: [],
    movedStoreys: [],
    applications: new Map(),
    minted: new MintedRecords(nextAvailableId),
    firstProjectIds: access.findEntitiesByType(firstModel.dataStore, 'IFCPROJECT'),
    spatialLookup: buildSpatialLookup(firstModel.dataStore, access, primaryScale,
      options.unitReconciliation === 'assume-shared' ? undefined : inOtherUnits(firstModel.dataStore, primaryScale)),
    parentClaims: new InverseClaims(targetFamily),
    primaryScale,
    primaryUnits,
    primaryDeclared: options.unitReconciliation === 'assume-shared' ? undefined : readDeclaredUnits(firstModel.dataStore)[0],
    assumeShared: options.unitReconciliation === 'assume-shared',
    normalize: options.unitReconciliation === 'normalize',
    mergeSites: options.mergeSites,
    mergeBuildings: options.mergeBuildings,
    mergeStoreys: options.mergeStoreys,
    origins: buildModelOrigins(
      models,
      targetFamily,
      m => resolveUnitScale(m),
      primaryScale,
      primaryUnits,
      options.unitReconciliation === 'normalize',
    ),
  };
}

/**
 * Decide how one model folds into the merge from its project units and reconciliation mode. `normalize` converts no
 * angles, and unifies models of one length unit without rescaling their areas and volumes (#12720).
 */
export function resolveModelMode(
  model: MergeModelInput,
  isFirstModel: boolean,
  setup: MergeSetup,
  included?: ReadonlySet<number>,
): ModelMode {
  const modelScale = resolveUnitScale(model);
  const first = isFirstModel ? undefined : setup.primaryDeclared;
  const holds = (unitType: ValueUnit) => holdsValueIn(model.dataStore, unitType);
  // Every project of an already merged model must fit, as they all fold into the first model's.
  // One without units says nothing about its lengths; its other values are read in SI.
  const projects = (first ? readDeclaredUnits(model.dataStore) : []).map((units, i) =>
    ({ units, length: i === 0 || units.size === 0 ? modelScale : units.get('LENGTHUNIT')?.scale ?? 1 }));
  const differing = first ? differingUnits(projects, { units: first, length: setup.primaryScale }, holds) : [];
  const dropped = (normalized: boolean) =>
    (first ? [...new Set(projects.flatMap(({ units }) => droppedUnits(units, first, normalized)))].sort() : []);
  const anglesAgree = !differing.includes('plane angle');
  if (differing.length === 0 || (setup.normalize && anglesAgree && !differing.includes('length'))) {
    return {
      compatible: true,
      lengthFactor: 1,
      areaFactor: 1,
      volumeFactor: 1,
      effectiveScale: setup.assumeShared ? setup.primaryScale : modelScale,
      normalized: false,
      dropped: [...differing.map(unit => `${unit.toUpperCase()}UNIT`), ...dropped(false)],
    };
  }
  // The factors come from the model's first project, so the others must agree with it.
  if (setup.normalize && anglesAgree && differingUnits(projects.slice(1), projects[0], holds).length === 0) {
    const factors = contentUnitFactors(
      readProfileProjectUnits(model.dataStore),
      setup.primaryUnits,
      modelScale,
      setup.primaryScale,
    );
    if (usableContentUnitFactors(factors)) {
      return {
        compatible: true,
        lengthFactor: factors.length,
        areaFactor: factors.area,
        volumeFactor: factors.volume,
        inheritedUnits: inheritedUnitLookup(model.dataStore, included),
        profileFactors: factors.profileFactors,
        effectiveScale: setup.primaryScale,
        normalized: true,
        dropped: dropped(true),
        georef: planGeorefNormalize(model.dataStore, setup.minted, modelScale, setup.primaryScale),
      };
    }
  }
  return { compatible: false, lengthFactor: 1, areaFactor: 1, volumeFactor: 1, effectiveScale: modelScale, normalized: false, differing, projects: projects.length };
}

/** One written rel per single-valued inverse (#5471, #5726, #5774). */
export function claimModelParents(
  model: MergeModelInput,
  plan: Pick<InverseClaimInput, 'sharedRemap' | 'skipEntityIds' | 'relMemberStrip'> & Pick<ModelMergePlan, 'droppedContainerIds'>,
  visibility: Pick<ModelVisibility, 'included' | 'hiddenProductIds'> | null,
  completeIndex: CompleteEntityIndex,
  dedupe: boolean,
  setup: MergeSetup,
  access: MergeStoreAccess,
  claims = setup.parentClaims,
): void {
  const hidden = visibility?.hiddenProductIds;
  claimInverses(
    {
      ...plan,
      dataStore: model.dataStore,
      idOffset: setup.modelOffsets.get(model.id)!,
      dedupe,
      isIncluded: id => visibility === null || visibility.included.has(id),
      isEmitted: id => !plan.droppedContainerIds?.has(id) && (hidden === undefined || (!hidden.has(id) && completeIndex.has(id))),
    },
    claims,
    access.findEntitiesByType,
    access.extractStepAttribute,
  );
}

/** Fold a model's dropped empty spatial containers into its plan. */
export function applyContainerDrops(plan: ModelMergePlan, dropped: ReadonlySet<number> | undefined): void {
  if (dropped === undefined || dropped.size === 0) return;
  plan.droppedContainerIds = dropped;
  for (const id of dropped) plan.skipEntityIds.add(id);
}

/** Plan the empty spatial containers of the whole merge (#3643), or `null` when disabled. */
export function planMergedContainerDrops(
  options: MergeExportOptions,
  models: MergeModelInput[],
  setup: MergeSetup,
  access: MergeStoreAccess,
): { byModel: Map<string, Set<number>>; count: number } | null {
  if (!options.dropEmptyContainers) return null;
  const targetFamily = validateStepTargetSchema(options.schema)?.family ?? 'IFC4';
  const claims = new InverseClaims(targetFamily, isStructureRelation);
  const guids = new PlannerGuids(scale => unitScalesEqual(scale, setup.primaryScale), isSpatialContainerType);
  const sharedShapes = new SharedProductShapes(models);
  const primaryContext = { ...setup.firstModelContext };
  const views: EmptyContainerModelView[] = models.map((model, index) => {
    const source = model.dataStore.source;
    if (!source || source.length === 0) return EMPTY_MODEL_VIEW;
    const entities = getCompleteEntityIndex(model.dataStore);
    const mode = resolveModelMode(model, index === 0, setup);
    const metres = mode.lengthFactor * mode.effectiveScale;
    const sharedRemap = new Map<number, number>();
    const infraRemap = new Map<number, number>();
    let unclearGuids: ReadonlySet<number> = new Set();
    if (index > 0 && mode.compatible) {
      const offset = setup.modelOffsets.get(model.id)!;
      planInfrastructureUnify(
        model.dataStore, findInfrastructureEntities(model.dataStore), setup.firstModelInfraMap,
        primaryContext, setup.firstModelOffset, setup.assumeShared ? setup.primaryScale : resolveUnitScale(model),
        infraRemap, new Set(), offset,
      );
      unclearGuids = unifySpatialEntities(
        model.dataStore, setup.spatialLookup, setup.firstModelOffset, metres,
        sharedRemap, new Set(), setup, access,
      ).apart;
    }
    const visibility = access.computeIncludedEntityIds(model, options, entities, source);
    const claimParents = () => {
      const typeOf = (id: number) => entities.get(id)!.type.toUpperCase();
      const from = (model.dataStore.schemaVersion as IfcSchemaVersion) || 'IFC4';
      const to = targetFamily;
      const unified = guids.plan({
        guids: readLocalGuids(inSourceOrder(entities), source),
        typeOf,
        origin: setup.origins.get(model.id)!,
        modelId: model.id,
        isFirst: index === 0,
        compatible: mode.compatible,
        offset: setup.modelOffsets.get(model.id)!,
        effectiveScale: mode.effectiveScale,
        metres,
        isIncluded: id => visibility === null || visibility.included.has(id),
        keepsGuids: !needsConversion(from, to),
        canUnify: type => canUnifyConvertedType(type, from, to),
        unifiedEarlier: id => sharedRemap.has(id) || (index > 0 && mode.compatible && setup.firstProjectIds.length > 0 && typeOf(id) === 'IFCPROJECT'),
        hasUnclearGuid: id => unclearGuids.has(id),
        adopt: (localId, prior) => sharedShapes.noteAdoption(model, localId, infraRemap, metres, prior),
      });
      const withheld = { sharedRemap: new Map([...sharedRemap, ...unified]), skipEntityIds: new Set<number>(), relMemberStrip: new Map<number, Set<number>>() };
      claimModelParents(model, withheld, visibility, entities, index > 0 && mode.compatible, setup, access, claims);
      return withheld;
    };
    return { entities, source: asSourceBytes(source), included: visibility?.included ?? null, sharedRemap, apart: unclearGuids, offset: setup.modelOffsets.get(model.id)!, compatible: mode.compatible, claimParents };
  });
  const plan = planEmptyContainerDrops(views);
  return {
    byModel: new Map(models.map((model, index) => [model.id, plan.droppedByModel[index]])),
    count: plan.droppedCount,
  };
}

/** Plan how a model's entities are remapped, skipped, or re-stamped. */
export function planMergedModel(
  model: MergeModelInput,
  completeIndex: CompleteEntityIndex,
  isFirstModel: boolean,
  mode: ModelMode,
  setup: MergeSetup,
  guidToFinalId: MergedGuids,
  sharedShapes: SharedProductShapes,
  targetSchema: IfcSchemaVersion,
  access: MergeStoreAccess,
  visibility?: TypeSetVisibility | null,
  modelIndex = 0,
): ModelMergePlan {
  const { compatible } = mode;
  const metres = mode.lengthFactor * mode.effectiveScale;
  const source = model.dataStore.source!;
  const sharedRemap = new Map<number, number>();
  const skipEntityIds = new Set<number>();
  const sourceSchema = (model.dataStore.schemaVersion as IfcSchemaVersion) || 'IFC4';
  const relMemberStrip = new Map<number, Set<number>>();
  const keptApart = new Set<number>();
  let unclearGuids: ReadonlySet<number> = new Set();
  const verifiedTypes = new Set<number>();
  const origin = setup.origins.get(model.id)!;
  const order = inSourceOrder(completeIndex);
  const localGuids = readLocalGuids(order, source);

  if (!isFirstModel && compatible) {
    const projectIds = access.findEntitiesByType(model.dataStore, 'IFCPROJECT');
    const folded = setup.firstProjectIds.length > 0;
    if (folded) {
      for (const pid of projectIds) {
        sharedRemap.set(pid, setup.firstProjectIds[0] + setup.firstModelOffset);
        skipEntityIds.add(pid);
      }
    }
    const offset = setup.modelOffsets.get(model.id)!;
    const kept = planInfrastructureUnify(
      model.dataStore, findInfrastructureEntities(model.dataStore), setup.firstModelInfraMap,
      setup.firstModelContext, setup.firstModelOffset, setup.assumeShared ? setup.primaryScale : resolveUnitScale(model),
      sharedRemap, skipEntityIds, offset,
    );
    if (folded) setup.keptContexts.push(...kept.map(id => id + offset));
    const { moved, apart } = unifySpatialEntities(
      model.dataStore, setup.spatialLookup, setup.firstModelOffset, metres,
      sharedRemap, skipEntityIds, setup, access,
    );
    unclearGuids = apart;
    for (const [id, text] of moved) if (!visibility || visibility.included.has(id)) setup.movedStoreys.push(text);
  }

  if (!isFirstModel) {
    const seenLocal = new Set<string>();
    for (const [id, guid] of localGuids) {
      if (skipEntityIds.has(id) || (visibility && !visibility.included.has(id))) continue;
      const firstLocal = !seenLocal.has(guid);
      seenLocal.add(guid);
      if (!guidToFinalId.has(guid)) continue;
      const type = (completeIndex.get(id)?.type ?? '').toUpperCase();
      if (!compatible || !canUnifyConvertedType(type, sourceSchema, targetSchema)) continue;
      const later = recordOrigin(origin, id);
      const prior = unclearGuids.has(id) ? 'apart' : guidToFinalId.match(guid, type, later, copy => copy.canUnify && copy.unified);
      if (prior === 'apart') keptApart.add(id);
      if (prior === undefined || prior === 'apart' || !firstLocal) continue;
      if (!isSharedContainerType(type)) {
        const adoption = sharedShapes.wouldAdopt(model, id, sharedRemap, metres, prior);
        if (adoption !== null) adoptRecordShape(prior, later, adoption.placement);
      }
      sharedRemap.set(id, prior.finalId);
      skipEntityIds.add(id);
      verifiedTypes.add(id);
    }
    for (const id of withheldTypeSets(completeIndex, origin.bytes, skipEntityIds, localGuids, visibility, verifiedTypes)) {
      skipEntityIds.add(id);
    }
    if (compatible) {
      guidToFinalId.noteUnifiedContainerDiffs(localGuids, completeIndex, sharedRemap, origin, model.id || String(modelIndex), visibility?.included);
    }
  }

  planApplicationUnify(model.dataStore, setup.applications, setup.modelOffsets.get(model.id)!, sharedRemap, skipEntityIds);
  return { sharedRemap, skipEntityIds, modelId: model.id, localGuids, relMemberStrip, origin, keptApart, order };
}
