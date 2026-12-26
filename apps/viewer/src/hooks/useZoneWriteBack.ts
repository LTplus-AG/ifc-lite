/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Writes one zone set's assignment into the models as IFC property/quantity
 * sets (issue #2508, item 3), so the classification survives an export and
 * stops being viewer-only state.
 *
 * The gathering half of `lib/zones/writeback.ts`: which elements, which model,
 * which volume, in which units. Everything about NAMING and LABELLING lives
 * there and is pure; everything about the store lives here.
 *
 * ## Where each number comes from
 *
 * - A STRADDLER's fractions come from the apportionment cache - the same entry
 *   #2515 fills and the Lists columns read, so the file cannot disagree with the
 *   panel. Missing or stale, it is computed first rather than silently skipped.
 * - A NON-STRADDLER needs no clip at all: all of it is in its home zone. On a
 *   declared basis that means it needs no geometry either, which is why an
 *   element the kernel could not prove still gets a `net` breakdown.
 * - Every value is converted to the model's OWN declared volume unit. Federated
 *   models are converted with their own scale, not the active model's.
 *
 * ## Why this bypasses the per-mutation store actions
 *
 * `createPropertySet` copies the model's whole undo stack on every call, so
 * driving it once per element is quadratic - 10k elements would copy ~10k-entry
 * arrays 20k times. This writes straight to each model's `MutablePropertyView`
 * (the same object those actions write to) and then commits ONE store update.
 * The trade is that the run does not enter the undo stack, which is the same
 * trade `BulkPropertyEditor` already makes for the same reason; the inverse is
 * an explicit "remove" action rather than 20k presses of Ctrl+Z.
 *
 * The collab role gate those actions carry is NOT skipped - it is checked once,
 * up front, for the whole run.
 */

import { useCallback } from 'react';
import { QuantityType, PropertyValueType } from '@ifc-lite/data';
import { OccurrenceQuantityReadError } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { canMutate, mutationPermission, type MutationDenialReason } from '@/store/mutation-permission';
import { resolveEntityRef } from '@/store/resolveEntityRef';
import {
  buildElementWriteBack,
  summarize,
  zoneQuantitySetPrefix,
  ZONE_PROPERTY_NAMES,
  ZONE_QUANTITY_SET_NAME_PREFIX,
  ZONE_SET_NAME_PREFIX,
  type ElementWriteBack,
  type VolumeBasis,
  type WriteBackSummary,
  type ZoneSet,
} from '@/lib/zones';
import {
  assertPreWaitZoneContextCurrent,
  assertZoneInputsCurrent,
  awaitZoneSceneReady,
  capturePreWaitZoneContext,
  captureZoneInputsSnapshot,
} from '@/lib/zones/zone-stored-meshes';
import { gatherProvedVolumes } from './useZoneApportionment.js';
import { ensureZoneAssignmentsCurrent } from './useZoneAssignmentSync.js';
// The numbers themselves come from ONE place, shared with the table export:
// two producers of a per-zone volume is exactly the disagreement #2508's
// verification bar exists to prevent.
import { contextFor, ensureZoneApportionment, ensureZoneApportionmentAsync, quantitySetsFor, quantitySetsWithStatusFor, zoneFactsFor, type ModelContext } from './zoneFacts.js';

/** This command skips unavailable IFC models and reports only files it wrote. */
function writableContextFor(modelId: string, cache: Map<string, ModelContext | null>): ModelContext | null {
  if (!canMutate(useViewerStore.getState(), modelId)) return null;
  return contextFor(modelId, cache);
}

export interface ZoneWriteBackResult {
  summary: WriteBackSummary;
  /** Model ids that gained properties. */
  modelIds: string[];
  elapsedMs: number;
  /** Set when nothing was written, and why. */
  blocked: MutationDenialReason | 'duplicate-set-name' | null;
}

/**
 * Is another loaded zone set using this one's display name?
 *
 * Both set names carry the DISPLAY name, and `ZoneSet.name` is unique only by
 * convention (`types.ts`: ids are what disambiguate). Two sets sharing a name
 * would write to the same property-set name and, worse, one's sweep would
 * delete the other's quantity sets, because a quantity set is matched by the
 * bracket text of the property set that names it. Refusing is better than
 * either silently merging two takt plans or burying an id in the name a user
 * reads in another tool.
 */
export function collidesByName(zoneSet: ZoneSet): boolean {
  return useViewerStore.getState().zoneSets
    .some((other) => other.id !== zoneSet.id && other.name.trim() === zoneSet.name.trim());
}

const EMPTY: ZoneWriteBackResult = {
  summary: { written: 0, withVolumes: 0, refused: 0, skippedNoZone: 0 },
  modelIds: [],
  elapsedMs: 0,
  blocked: null,
};

/**
 * Every zone property/quantity set on this element that belongs to `zoneSetId`,
 * whatever the set was CALLED when it was written.
 *
 * The names carry the zone set's display name, which a user can rename at any
 * time, so matching on the current name alone would orphan everything written
 * under the old one. The property set carries its set's ID, so the id is what
 * is matched, and the quantity sets are then found by the bracket text of the
 * property set that names them.
 */
/** The owned property sets that the write path can sweep for one element. */
export function zonePropertySetNamesOnElement(view: ModelContext['view'], expressId: number, zoneSetId: string): string[] {
  const psets: string[] = [];
  for (const pset of view.getForEntity(expressId)) {
    if (!pset.name.startsWith(`${ZONE_SET_NAME_PREFIX} [`)) continue;
    const owner = pset.properties.find((p) => p.name === ZONE_PROPERTY_NAMES.zoneSetId)?.value;
    if (owner !== zoneSetId) continue;
    psets.push(pset.name);
  }
  return psets;
}

function zoneSetsOnElement(
  context: ModelContext,
  expressId: number,
  zoneSetId: string,
  knownQsets?: ReturnType<typeof quantitySetsFor>,
): { psets: string[]; qsets: string[] } {
  const psets = zonePropertySetNamesOnElement(context.view, expressId, zoneSetId);
  const brackets = psets.map((name) => name.slice(`${ZONE_SET_NAME_PREFIX} [`.length, -1));
  // Reuses the caller's read when it has one. Each of these is an on-demand
  // extraction, and the write path already reads the element's quantity sets to
  // resolve its declared basis, so asking again would double the run's cost for
  // an answer that cannot have changed in between.
  const qsets = (knownQsets ?? quantitySetsFor(context, expressId))
    .map((q) => q.name)
    .filter((name) => brackets.some((b) => name.startsWith(zoneQuantitySetPrefix(b))));
  return { psets, qsets };
}

/**
 * Remove every trace of one zone set from one element, and report how many sets
 * went.
 *
 * Run before each write as well as by the panel's Remove: `createPropertySet`
 * MERGES over a set of the same name that exists in the FILE (a re-imported
 * export of a previous run), so a row that should have disappeared -- a zone the
 * element no longer reaches, a `VolumeBasis` on an element now refused --
 * survives the re-run. Deleting first makes each run's output exactly what that
 * run computed.
 */
function sweepZoneSets(
  context: ModelContext,
  expressId: number,
  zoneSetId: string,
  knownQsets?: ReturnType<typeof quantitySetsFor>,
): number {
  const { psets, qsets } = zoneSetsOnElement(context, expressId, zoneSetId, knownQsets);
  for (const name of psets) context.view.deletePropertySet(expressId, name);
  for (const name of qsets) context.view.deleteQuantitySet(expressId, name);
  return psets.length + qsets.length;
}

/**
 * Write `zoneSet`'s assignment into every model it reaches.
 *
 * Recomputes the apportionment first when the cache is stale, so the file can
 * never carry volumes from zones that have since moved.
 */
export function applyZoneWriteBack(zoneSet: ZoneSet, basis: VolumeBasis): ZoneWriteBackResult {
  const state = useViewerStore.getState();
  // Check once before any direct overlay write; every target element shares
  // the same viewer edit mode and collaboration role.
  const permission = mutationPermission(state);
  if (!permission.allowed) return { ...EMPTY, blocked: permission.reason };
  if (collidesByName(zoneSet)) return { ...EMPTY, blocked: 'duplicate-set-name' };

  const t0 = performance.now();
  const zoneNameById = new Map(zoneSet.zones.map((z) => [z.id, z.name]));
  const apportioned = ensureZoneApportionment(zoneSet);
  const proved = gatherProvedVolumes();

  const contexts = new Map<string, ModelContext | null>();
  const results: Array<ElementWriteBack | null> = [];
  const touchedModels = new Set<string>();
  const quantityReads = new Map<number, ReturnType<typeof quantitySetsWithStatusFor>>();
  // Validate all inventories before the first edit. A later bounded refusal
  // must not leave earlier elements changed without a completed run receipt.
  for (const [globalId, record] of state.zoneAssignments) {
    const ref = resolveEntityRef(globalId);
    const context = writableContextFor(ref.modelId, contexts);
    if (!context || (!record[zoneSet.id]?.touchedZoneIds.length && !context.view.hasChanges(ref.expressId))) continue;
    const read = quantitySetsWithStatusFor(context, ref.expressId);
    if (read.ownUnavailable) throw new OccurrenceQuantityReadError('Native occurrence quantities are unavailable for write-back');
    quantityReads.set(globalId, read);
  }

  for (const [globalId, record] of state.zoneAssignments) {
    const assignment = record[zoneSet.id];
    const ref = resolveEntityRef(globalId);
    const context = writableContextFor(ref.modelId, contexts);
    if (!assignment || assignment.touchedZoneIds.length === 0) {
      // An element that has LEFT the set (a zone moved or was deleted) would
      // otherwise keep the previous run's zone and volumes forever, since the
      // old loop never visited it again. `hasChanges` is an in-memory map check
      // with no extraction behind it, so the common case -- an element this
      // session never touched -- costs nothing. An element written in an
      // EARLIER session and re-imported is not reachable this cheaply; the
      // panel's Remove sweeps unconditionally for exactly that.
      if (context && context.view.hasChanges(ref.expressId)) {
        if (sweepZoneSets(context, ref.expressId, zoneSet.id, quantityReads.get(globalId)?.quantitySets) > 0) touchedModels.add(ref.modelId);
      }
      results.push(null);
      continue;
    }
    if (!context) {
      results.push(null);
      continue;
    }

    // ONE read of the entity's quantity sets per element, serving both the
    // declared basis and the stale-zone-qset sweep below. Each read is an
    // on-demand extraction, so asking twice would double the run's cost.
    const quantityRead = quantityReads.get(globalId) ?? quantitySetsWithStatusFor(context, ref.expressId);
    if (quantityRead.ownUnavailable) throw new OccurrenceQuantityReadError('Native occurrence quantities are unavailable for write-back');
    const qsets = quantityRead.quantitySets;
    const facts = zoneFactsFor(globalId, assignment, zoneNameById, basis, context.declaredUnitsAvailable === false ? null : context.volumeSiScale, qsets, proved, apportioned, quantityRead.inheritedUnavailable);
    // Read-only explicit quantities can remain physical without project units,
    // but a new unitless IfcQuantityVolume needs a known target project scale.
    // Preserve any earlier geometry/quantity refusal and the safe label/sweep path.
    const writeFacts: typeof facts = context.declaredUnitsAvailable === false && facts.refusal === null
      ? { ...facts, shares: [], outsideM3: 0, refusal: 'writeback-unit-unavailable' }
      : facts;
    const built = buildElementWriteBack(writeFacts, {
      zoneSetName: zoneSet.name,
      zoneSetId: zoneSet.id,
      basis,
      volumeSiScale: context.volumeSiScale,
    });
    results.push(built);
    if (!built) continue;

    // Everything this set left here before goes first, whatever it was named
    // and on whatever basis. `createPropertySet` / `createQuantitySet` MERGE
    // over a same-named set that exists in the FILE, so without this a re-run
    // keeps rows it did not compute: a zone the element no longer reaches, or a
    // `VolumeBasis` label standing beside a fresh `VolumeUnavailable`.
    if (sweepZoneSets(context, ref.expressId, zoneSet.id, qsets) > 0) touchedModels.add(ref.modelId);

    context.view.createPropertySet(
      ref.expressId,
      built.psetName,
      built.properties.map((p) => ({
        name: p.name,
        value: p.value,
        type: p.kind === 'BOOLEAN' ? PropertyValueType.Boolean : PropertyValueType.Label,
      })),
    );
    if (built.qsetName) {
      context.view.createQuantitySet(
        ref.expressId,
        built.qsetName,
        built.quantities.map((q) => ({ name: q.name, value: q.value, quantityType: QuantityType.Volume })),
      );
    }
    touchedModels.add(ref.modelId);
  }

  const modelIds = [...touchedModels];
  if (modelIds.length > 0) useViewerStore.getState().markModelsDirty(modelIds);
  return {
    summary: summarize(results),
    modelIds,
    elapsedMs: performance.now() - t0,
    blocked: null,
  };
}

/** What a removal did, or why it did nothing. */
export interface ZoneWriteBackRemoval {
  /** Elements something was actually deleted from. */
  removed: number;
  modelIds: string[];
  blocked: MutationDenialReason | 'duplicate-set-name' | null;
}

interface ZoneRemovalTarget {
  modelId: string;
  expressId: number;
  psets: string[];
  qsets: string[];
}

interface PlannedZoneRemoval {
  targets: ZoneRemovalTarget[];
  contexts: Map<string, ModelContext | null>;
  blocked: ZoneWriteBackRemoval['blocked'];
}

/** Inventory owned output, including prior writes on elements that left the zone. */
export function planZoneRemoval(zoneSet: ZoneSet): PlannedZoneRemoval {
  const state = useViewerStore.getState();
  const contexts = new Map<string, ModelContext | null>();
  const permission = mutationPermission(state);
  if (!permission.allowed) return { targets: [], contexts, blocked: permission.reason };
  if (collidesByName(zoneSet)) return { targets: [], contexts, blocked: 'duplicate-set-name' };

  const candidates = new Map<string, { modelId: string; expressId: number }>();
  const addTarget = (modelId: string, expressId: number) => {
    if (canMutate(state, modelId)) candidates.set(`${modelId}:${expressId}`, { modelId, expressId });
  };
  for (const [globalId] of state.zoneAssignments) {
    const ref = resolveEntityRef(globalId);
    addTarget(ref.modelId, ref.expressId);
  }
  // Geometry can be released before the related edits are exported.
  for (const [modelId, view] of state.mutationViews) {
    for (const mutation of view.getMutations()) {
      if (mutation.psetName?.startsWith(ZONE_SET_NAME_PREFIX)
        || mutation.psetName?.startsWith(ZONE_QUANTITY_SET_NAME_PREFIX)) addTarget(modelId, mutation.entityId);
    }
  }

  const targets: ZoneRemovalTarget[] = [];
  // Two model ids can resolve to one view (legacy single-model ids); plan each element once.
  const planned = new Map<ModelContext['view'], Set<number>>();
  // Complete every bounded inventory before applying any deletion.
  for (const candidate of candidates.values()) {
    const context = contextFor(candidate.modelId, contexts, false);
    if (!context) continue;
    let seen = planned.get(context.view);
    if (!seen) planned.set(context.view, seen = new Set());
    if (seen.has(candidate.expressId)) continue;
    seen.add(candidate.expressId);
    const sets = zoneSetsOnElement(context, candidate.expressId, zoneSet.id);
    if (sets.psets.length || sets.qsets.length) targets.push({ ...candidate, ...sets });
  }
  // A stable order, so the reviewed digest does not depend on assignment or history order.
  targets.sort((a, b) => (a.modelId < b.modelId ? -1 : a.modelId > b.modelId ? 1 : a.expressId - b.expressId));
  return { targets, contexts, blocked: null };
}

/** Remove output owned by this zone set, including output written before a rename. A caller that already checked a plan passes it. */
export function removeZoneWriteBack(zoneSet: ZoneSet, plan = planZoneRemoval(zoneSet)): ZoneWriteBackRemoval {
  const { targets, contexts, blocked } = plan;
  if (blocked) return { removed: 0, modelIds: [], blocked };

  const touchedModels = new Set<string>();
  const state = useViewerStore.getState();
  for (const { modelId, expressId, psets, qsets } of targets) {
    const view = contexts.get(modelId)!.view;
    for (const name of psets) view.deletePropertySet(expressId, name);
    for (const name of qsets) view.deleteQuantitySet(expressId, name);
    if (!touchedModels.has(modelId) && !state.getMutationView(modelId)) state.registerMutationView(modelId, view);
    touchedModels.add(modelId);
  }

  const modelIds = [...touchedModels];
  if (modelIds.length > 0) state.markModelsDirty(modelIds);
  return { removed: targets.length, modelIds, blocked: null };
}

/** Wait for any in-flight stored-scene read, ensure apportionment is fresh, verify inputs did not change, and write back. */
export async function applyZoneWriteBackAsync(zoneSet: ZoneSet, basis: VolumeBasis): Promise<ZoneWriteBackResult> {
  const preWait = capturePreWaitZoneContext(zoneSet);
  await awaitZoneSceneReady(ensureZoneAssignmentsCurrent);
  const checkedSet = assertPreWaitZoneContextCurrent(zoneSet, preWait, true);
  const before = captureZoneInputsSnapshot(checkedSet);
  await ensureZoneApportionmentAsync(checkedSet);
  const liveSet = assertZoneInputsCurrent(checkedSet, before, true);
  return applyZoneWriteBack(liveSet, basis);
}

export function useZoneWriteBack() {
  const write = useCallback((zoneSet: ZoneSet, basis: VolumeBasis) => applyZoneWriteBack(zoneSet, basis), []);
  const writeAsync = useCallback((zoneSet: ZoneSet, basis: VolumeBasis) => applyZoneWriteBackAsync(zoneSet, basis), []);
  const remove = useCallback((zoneSet: ZoneSet) => removeZoneWriteBack(zoneSet), []);
  return { write, writeAsync, remove };
}
