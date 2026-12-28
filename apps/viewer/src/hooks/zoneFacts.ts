/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createModelMutationView } from '@/utils/model-mutation-view';
/**
 * How much of each element is in each zone, resolved once for every consumer
 * (issue #2508).
 *
 * Extracted from `useZoneWriteBack` when the CSV/Parquet table export arrived,
 * because the two must not be two producers of the same number. A user who
 * exports the table and then writes the psets, or who compares the spreadsheet
 * against another tool's property panel, is comparing the SAME run of the same
 * arithmetic - not two implementations that agree today.
 *
 * Everything here reads the store and the apportionment cache; nothing here
 * writes. See `lib/zones/writeback.ts` for the pure naming/labelling half.
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import { OccurrenceQuantityReadError, readCurrentProjectUnits, readCurrentTypeQuantities, type CurrentProjectUnitResult, type IfcDataStore, type TypeQuantityInfo } from '@ifc-lite/parser';
import { useViewerStore, type ViewerState } from '@/store';
import { resolveEntityRef } from '@/store/resolveEntityRef';
import { isAnalysisStale } from '@/hooks/useAnalysisStaleness';
import { entityUnitContexts, type EntityUnits } from '@/lib/units/entity-project-units';
import { zoneResultSource } from '@/lib/zones/result-source';
import {
  assertNoDisplacedStoredModels,
  captureZoneWaitPin,
  finalizeZoneExecution,
  waitZoneReads,
} from '@/lib/zones/zone-stored-meshes';
import { isApportionmentDrainStale } from '@/lib/zones/zone-wait-gate';
import { ensureZoneAssignmentsCurrent } from './useZoneAssignmentSync';
import {
  declaredVolumeBases,
  volumeBasisFromQuantityName,
  VOLUME_QUANTITY_TYPE,
  validEntry,
  ZONE_QUANTITY_SET_NAME_PREFIX,
  type ElementZoneFacts,
  type VolumeBasis,
  type WriteBackRefusal,
  type ZoneApportionmentEntry,
  type ZoneSet,
} from '@/lib/zones';
import { computeZoneApportionmentAsync, computeZoneApportionmentNow, gatherProvedVolumes, straddlerIdsFor, type ProvedVolumes } from './useZoneApportionment.js';

/** Per-model things the loop would otherwise re-derive per element. */
export interface ModelContext {
  view: MutablePropertyView;
  units: EntityUnits<CurrentProjectUnitResult>;
  store: IfcDataStore | null;
}

/**
 * Cubic metres per volume unit of the project the element belongs to, for what is read from it and written to it.
 * `available: false` must not supply a scale for implicit declared quantities.
 */
export function volumeScaleOf(context: ModelContext, expressId: number): { scale: number; available: boolean } {
  if (!context.store) return { scale: 1, available: false };
  const current = context.units.of(expressId);
  const unit = current.status === 'available' ? current.value?.unitForMeasure('IfcVolumeMeasure') : null;
  const scale = unit?.siScale;
  return Number.isFinite(scale) && (scale ?? 0) > 0
    ? { scale: scale!, available: true } : { scale: 1, available: false };
}

/** Get-or-create a model's overlay. Write-back is often the FIRST thing in a
 *  session to touch a model's properties, so unlike the panels it cannot assume
 *  a view already exists. */
export function contextFor(modelId: string, cache: Map<string, ModelContext | null>, registerView = true): ModelContext | null {
  const cached = cache.get(modelId);
  if (cached !== undefined) return cached;

  const state = useViewerStore.getState();
  const store = (state.models.get(modelId)?.ifcDataStore ?? (modelId === 'legacy' ? state.ifcDataStore : null)) as IfcDataStore | null;
  let view = state.getMutationView(modelId);
  if (!view) {
    if (!store) {
      cache.set(modelId, null);
      return null;
    }
    view = createModelMutationView(store, modelId);
    if (registerView) state.registerMutationView(modelId, view);
  }
  const context: ModelContext = { view, units: entityUnitContexts(store, view, readCurrentProjectUnits), store };
  cache.set(modelId, context);
  return context;
}

/**
 * The element's quantity sets as the session sees them: the file's own, plus
 * any this session edited or created.
 *
 * Read through the mutation VIEW rather than the data store for two reasons.
 * The store's `quantities` table is empty on a lazily-parsed model (quantities
 * live behind `onDemandQuantityMap`, which the view's configured extractor
 * uses), and a NetVolume the user corrected this session is the number they
 * expect to see apportioned.
 */
type NativeQuantitySets = Array<ReturnType<MutablePropertyView['getQuantitiesForEntity']>[number]
  | TypeQuantityInfo['quantities'][number]>;

export function quantitySetsWithStatusFor(context: ModelContext, expressId: number): {
  quantitySets: NativeQuantitySets; inheritedUnavailable: boolean; ownUnavailable: boolean;
} {
  let own: NativeQuantitySets;
  try {
    own = context.view.getQuantitiesForEntity(expressId);
  } catch (error) {
    if (!(error instanceof OccurrenceQuantityReadError)) throw error;
    // Unknown occurrence overrides cannot promote inherited defaults. This
    // status is consumed per element by the table and write-back contracts.
    return { quantitySets: [], inheritedUnavailable: false, ownUnavailable: true };
  }
  const inherited = context.store
    ? readCurrentTypeQuantities(context.store, expressId, context.view) : null;
  // Refused inherited data never replaces a native occurrence quantity.
  const quantities = inherited?.status === 'available' && inherited.value?.quantities.length
    ? [...own, ...inherited.value.quantities] : own;
  // Preserve raw occurrence-first order even when project units are unknown.
  // The nullable declared-unit context controls physical interpretation later.
  return { quantitySets: quantities, inheritedUnavailable: inherited?.status === 'unavailable', ownUnavailable: false };
}

export function quantitySetsFor(context: ModelContext, expressId: number): NativeQuantitySets {
  const read = quantitySetsWithStatusFor(context, expressId);
  if (read.ownUnavailable) throw new OccurrenceQuantityReadError('Native occurrence quantities are unavailable');
  return read.quantitySets;
}

/** Resolve the whole-element total on `basis`, plus the quantity name it came
 *  from. `null` means no physical total is available on that basis. */
export function declaredTotal(
  qsets: ReturnType<typeof quantitySetsFor>,
  volumeSiScale: number | null,
  basis: Exclude<VolumeBasis, 'mesh'>,
): { totalM3: number; quantityName: string } | null {
  // A previous run's OWN output is excluded before anything is read off it.
  // Its rows are volumes with no qualifying name, so `unqualified` would
  // otherwise apportion a zone's share as if it were the element's total and
  // feed the result back in on every run.
  const declaredSets = qsets.filter((q) => !q.name.startsWith(ZONE_QUANTITY_SET_NAME_PREFIX));
  const declared = declaredVolumeBases(declaredSets, volumeSiScale);
  const match = declared.find((d) => d.basis === basis);
  return match ? { totalM3: match.valueM3, quantityName: match.quantityName } : null;
}

export interface VolumeResolution {
  shares: Array<{ zoneId: string; zoneName: string; valueM3: number }>;
  outsideM3: number;
  refusal: WriteBackRefusal | null;
  quantityName: string | null;
}

/**
 * How much of this element is in each zone, on the chosen basis.
 *
 * A straddler's split is measured (the apportionment cache); a non-straddler's
 * is trivially "all of it, in its home zone" and skips the clip entirely. Both
 * take their MAGNITUDE from the same basis, which is what keeps the two
 * populations addable in one column.
 */
export function resolveVolumes(
  globalId: number,
  straddles: boolean,
  homeZoneName: string | null,
  homeZoneId: string | null,
  basis: VolumeBasis,
  qsets: ReturnType<typeof quantitySetsFor>,
  volumeSiScale: number | null,
  proved: ProvedVolumes,
  apportioned: ReturnType<typeof validEntry>,
  inheritedUnavailable = false,
): VolumeResolution {
  const declared = basis === 'mesh' ? null : declaredTotal(qsets, volumeSiScale, basis);
  if (basis !== 'mesh' && !declared) {
    const first = qsets.filter(set => !set.name.startsWith(ZONE_QUANTITY_SET_NAME_PREFIX))
      .flatMap(set => set.quantities).find(quantity => quantity.type === VOLUME_QUANTITY_TYPE
        && Number.isFinite(quantity.value) && volumeBasisFromQuantityName(quantity.name) === basis);
    const unitUnavailable = first && (('explicitUnitUnresolved' in first && first.explicitUnitUnresolved === true)
      || (!('explicitUnitSiScale' in first) || first.explicitUnitSiScale === undefined) && volumeSiScale === null);
    const refusal = unitUnavailable ? 'declared-unit-unavailable'
      : inheritedUnavailable ? 'declared-quantity-unavailable' : 'no-declared-quantity';
    return { shares: [], outsideM3: 0, refusal, quantityName: first?.name ?? null };
  }
  const quantityName = declared?.quantityName ?? null;

  if (straddles) {
    const entry = apportioned?.byElement.get(globalId) ?? null;
    if (!entry) {
      const refusal = (apportioned?.refused.get(globalId) ?? 'no-geometry') as WriteBackRefusal;
      return { shares: [], outsideM3: 0, refusal, quantityName };
    }
    // Overlapping zones double-count, so the shares are individually right but
    // do not add up. A panel can say that beside the numbers; a quantity set
    // cannot, and a reader will add the rows up.
    if (entry.overlapping) {
      return { shares: [], outsideM3: 0, refusal: 'overlapping-zones', quantityName };
    }
    const total = declared ? declared.totalM3 : entry.wholeVolumeM3;
    return {
      shares: entry.shares.map((s) => ({ zoneId: s.zoneId, zoneName: s.zoneName, valueM3: s.fraction * total })),
      outsideM3: entry.outsideFraction * total,
      refusal: null,
      quantityName,
    };
  }

  // Wholly inside one zone. Nothing to split, so nothing to prove about the
  // geometry - on a declared basis this element never touches the renderer.
  if (!homeZoneName || !homeZoneId) return { shares: [], outsideM3: 0, refusal: 'no-geometry', quantityName };
  if (declared) {
    return {
      shares: [{ zoneId: homeZoneId, zoneName: homeZoneName, valueM3: declared.totalM3 }],
      outsideM3: 0,
      refusal: null,
      quantityName,
    };
  }
  if (proved.rescaled.has(globalId)) {
    return { shares: [], outsideM3: 0, refusal: 'rescaled-by-alignment', quantityName };
  }
  const mesh = proved.byGlobalId.get(globalId);
  if (mesh === undefined || !Number.isFinite(mesh)) {
    return { shares: [], outsideM3: 0, refusal: 'unproved-solid', quantityName };
  }
  return {
    shares: [{ zoneId: homeZoneId, zoneName: homeZoneName, valueM3: Math.abs(mesh) }],
    outsideM3: 0,
    refusal: null,
    quantityName,
  };
}

/** One element's row: the facts, plus what a writer needs to reach it. */
export interface ZoneFactsRow {
  globalId: number;
  modelId: string;
  expressId: number;
  facts: ElementZoneFacts;
  /** The model's own declared volume unit, metres cubed per native unit. */
  volumeSiScale: number;
}

/**
 * A cached apportionment entry that is current for `zoneSet` AND for the live
 * models, geometry, placement, and straddler population (#14770). Translating a
 * model or adding a straddler leaves `zoneSetRevision` unchanged, so checking
 * zone geometry alone would serve stale splits to CSV exports and write-back.
 */
export function freshZoneApportionmentEntry(
  state: ViewerState,
  zoneSet: ZoneSet,
): ZoneApportionmentEntry | null {
  const entry = validEntry(state.zoneApportionment, zoneSet);
  if (!entry || isApportionmentDrainStale(entry, state)) return null;
  for (const id of straddlerIdsFor(zoneSet.id)) {
    if (!entry.byElement.has(id) && !entry.refused.has(id)) return null;
  }
  const source = zoneResultSource(entry);
  if (source) {
    const live = {
      mutationVersion: state.mutationVersion,
      geometryContentVersion: state.geometryContentVersion,
      models: state.models,
      modelPlacement: state.modelPlacement,
    };
    if (isAnalysisStale(source.stamp, live)) return null;
    for (const row of source.rows.values()) {
      if (row && isAnalysisStale(row.stamp, live)) return null;
    }
  }
  return entry;
}

export function ensureZoneApportionment(zoneSet: ZoneSet) {
  const state = useViewerStore.getState();
  assertNoDisplacedStoredModels(state);
  return freshZoneApportionmentEntry(state, zoneSet) ?? computeZoneApportionmentNow(zoneSet);
}

/** Async sibling of {@link ensureZoneApportionment} that waits for storedSceneRead and reads OPFS-stored meshes first (#14770). */
export async function ensureZoneApportionmentAsync(zoneSet: ZoneSet, signal?: AbortSignal) {
  const pin = captureZoneWaitPin(zoneSet, signal);
  const waited = await waitZoneReads(pin, signal);
  const settled = finalizeZoneExecution(pin, ensureZoneAssignmentsCurrent, waited, { checkDisplaced: true });
  const liveSet = settled.zoneSet!;
  return freshZoneApportionmentEntry(useViewerStore.getState(), liveSet) ?? computeZoneApportionmentAsync(liveSet, signal);
}

/**
 * Every element of `zoneSet`, with its per-zone volumes on `basis`.
 *
 * Recomputes the apportionment when the cache is stale, so a table can never
 * carry volumes from zones that have since moved - the same guarantee, from the
 * same call, that the write-back makes.
 */
export function gatherZoneFacts(zoneSet: ZoneSet, basis: VolumeBasis): ZoneFactsRow[] {
  const state = useViewerStore.getState();
  const zoneNameById = new Map(zoneSet.zones.map((z) => [z.id, z.name]));
  const apportioned = ensureZoneApportionment(zoneSet);
  const proved = gatherProvedVolumes();
  const contexts = new Map<string, ModelContext | null>();
  const rows: ZoneFactsRow[] = [];

  for (const [globalId, record] of state.zoneAssignments) {
    const assignment = record[zoneSet.id];
    if (!assignment || assignment.touchedZoneIds.length === 0) continue;
    const ref = resolveEntityRef(globalId);
    const context = contextFor(ref.modelId, contexts);
    if (!context) continue;
    const quantityRead = quantitySetsWithStatusFor(context, ref.expressId);
    const qsets = quantityRead.quantitySets;
    const volume = volumeScaleOf(context, ref.expressId);
    const facts = zoneFactsFor(globalId, assignment, zoneNameById, basis, volume.available ? volume.scale : null, qsets, proved, apportioned, quantityRead.inheritedUnavailable || quantityRead.ownUnavailable);
    rows.push({
      globalId,
      modelId: ref.modelId,
      expressId: ref.expressId,
      facts,
      volumeSiScale: volume.scale,
    });
  }
  return rows;
}

/** One element's facts. The shape the assignment record carries is inlined
 *  rather than imported to keep this module free of the store's types. */
export function zoneFactsFor(
  globalId: number,
  assignment: { zoneId: string | null; zoneName: string | null; straddles: boolean; touchedZoneIds: string[] },
  zoneNameById: ReadonlyMap<string, string>,
  basis: VolumeBasis,
  volumeSiScale: number | null,
  qsets: ReturnType<typeof quantitySetsFor>,
  proved: ProvedVolumes,
  apportioned: ReturnType<typeof validEntry>,
  inheritedUnavailable = false,
): ElementZoneFacts {
  const volumes = resolveVolumes(
    globalId,
    assignment.straddles,
    assignment.zoneName,
    assignment.zoneId,
    basis,
    qsets,
    volumeSiScale,
    proved,
    apportioned,
    inheritedUnavailable,
  );
  return {
    globalId,
    homeZoneName: assignment.zoneName,
    // Mapped through the set rather than trusting stored names: the assignment
    // holds zone IDS precisely so a rename cannot leave stale names behind
    // (types.ts).
    touchedZoneNames: assignment.touchedZoneIds.map((id) => zoneNameById.get(id) ?? ''),
    touchedZoneIds: [...assignment.touchedZoneIds],
    straddles: assignment.straddles,
    ...volumes,
  };
}
