/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { cooperativeOverlay, type OverlaySnapshot } from './cooperative-overlay-access.js';
import type { MutablePropertyView } from './mutable-property-view.js';
import { NewEntityMap } from './new-entity-map.js';
import { compoundRecords, replaceCompoundRecords, type CompoundRecord } from './compound-recording.js';
import { mergeCompoundRecords, mergeJournals, recordedPositions } from './merge-compound-records.js';
import { assertCompatible } from './merge-conflicts.js';
import { anchorRemovedRows } from './merge-removed-rows.js';
import { cloneMaterializedOverlay } from './sparse-overlay.js';
import { collectRenamedRecordIds } from './renamed-set-merge.js';
import { attributeKey, propertyKey, quantityKey, type Mutation } from './types.js';

function mapUnion<K, V>(lower: Map<K, V>, preferred: Map<K, V>): Map<K, V> {
  return new Map([...lower, ...preferred]);
}

function setUnion<T>(lower: Set<T>, preferred: Set<T>): Set<T> {
  return new Set([...lower, ...preferred]);
}

function unionBuckets<K, V>(
  lower: Map<number, Map<K, V>>,
  preferred: Map<number, Map<K, V>>,
): Map<number, Map<K, V>> {
  const result = new Map(lower);
  for (const [id, rows] of preferred) {
    result.set(id, mapUnion(result.get(id) ?? new Map<K, V>(), rows));
  }
  return result;
}

function unionIndexes(lower: Map<number, Set<string>>, preferred: Map<number, Set<string>>) {
  const result = new Map(lower);
  for (const [id, keys] of preferred) result.set(id, setUnion(result.get(id) ?? new Set(), keys));
  return result;
}

function captureSnapshot(access: ReturnType<typeof cooperativeOverlay>): OverlaySnapshot {
  return cloneMaterializedOverlay(access.capture());
}

/** A whole number for each position, in the same order and all of them below `floor`. */
function scaleBelow(floor: number, positions: readonly number[]): Map<number, number> {
  const distinct = [...new Set(positions)].sort((a, b) => a - b);
  return new Map(distinct.map((position, index) => [position, floor - distinct.length + index]));
}

interface MergeSide { state: OverlaySnapshot; records: readonly CompoundRecord[] }

/** Positions for the combined added and edited records. The preferred overlay keeps its own, which its undo records
 * refer to, also for records that are gone. So the other ones go below every position it has used. */
function mergedPositions({ state: other, records }: MergeSide, preferred: OverlaySnapshot) {
  const at = (id: number) => other.creationPositions.get(id) ?? id;
  const ids = [...other.newEntities.keys(), ...other.forgottenCreatedEntities];
  const newEntities = scaleBelow(preferred.positionFloor, [...ids.map(at), ...recordedPositions(records, 'newEntities')]);
  const kept = preferred.overriddenEntities, added = [...other.overriddenEntities.keys()].filter(id => !kept.has(id));
  const overriddenEntities = scaleBelow(preferred.positionFloor - newEntities.size,
    [...added.map(id => other.overriddenEntities.positionOf(id)), ...recordedPositions(records, 'overriddenEntities')]);
  // Only the places count here: rebuilding fills in the reference candidates of the combined edits.
  const places = NewEntityMap.from(new Map(), new Map());
  const place = (expressId: number, position: number) => places.set(expressId, { expressId, type: '', attributes: [] }, position);
  for (const id of added) place(id, overriddenEntities.get(other.overriddenEntities.positionOf(id))!);
  for (const id of kept.keys()) place(id, kept.positionOf(id));
  return {
    scales: { newEntities, overriddenEntities },
    state: {
      creationPositions: new Map([...ids.map(id => [id, newEntities.get(at(id))!] as const), ...preferred.creationPositions]),
      positionFloor: preferred.positionFloor - newEntities.size - overriddenEntities.size,
      overriddenEntities: places,
    },
  };
}

function mergeSides(left: MergeSide, right: MergeSide): MergeSide {
  const preferred = left.state, other = right.state;
  assertCompatible(preferred, other);
  assertCompatible(other, preferred);

  const mutationHistory = mergeJournals(other.mutationHistory, right.records, preferred.mutationHistory, left.records);
  const { scales, state: positions } = mergedPositions(right, preferred);
  const { own, added } = mergeCompoundRecords(left, right, scales);
  const records = anchorRemovedRows(mutationHistory, { rows: preferred.mutationHistory, records: own }, { rows: other.mutationHistory, records: added });
  return { records, state: {
    propertyTargets: mapUnion(other.propertyTargets, preferred.propertyTargets),
    quantityTargets: mapUnion(other.quantityTargets, preferred.quantityTargets),
    propertyMutations: mapUnion(other.propertyMutations, preferred.propertyMutations),
    quantityMutations: mapUnion(other.quantityMutations, preferred.quantityMutations),
    propertyKeysByEntity: unionIndexes(other.propertyKeysByEntity, preferred.propertyKeysByEntity),
    quantityKeysByEntity: unionIndexes(other.quantityKeysByEntity, preferred.quantityKeysByEntity),
    attributeKeysByEntity: unionIndexes(other.attributeKeysByEntity, preferred.attributeKeysByEntity),
    detachedSets: unionBuckets(other.detachedSets, preferred.detachedSets),
    deletedPsets: setUnion(other.deletedPsets, preferred.deletedPsets),
    deletedQsets: setUnion(other.deletedQsets, preferred.deletedQsets),
    newPsets: unionBuckets(other.newPsets, preferred.newPsets),
    newQsets: unionBuckets(other.newQsets, preferred.newQsets),
    attributeMutations: mapUnion(other.attributeMutations, preferred.attributeMutations),
    positionalAttrMutations: unionBuckets(other.positionalAttrMutations, preferred.positionalAttrMutations),
    typeMutations: mapUnion(other.typeMutations, preferred.typeMutations),
    newEntities: NewEntityMap.from(mapUnion(other.newEntities, preferred.newEntities), positions.creationPositions),
    ...positions,
    // Rebuilt from the combined attribute and type rows.
    overriddenSourceIds: new Set(),
    tombstones: setUnion(other.tombstones, preferred.tombstones),
    forgottenCreatedEntities: setUnion(other.forgottenCreatedEntities, preferred.forgottenCreatedEntities),
    forgottenEntityOverlay: mapUnion(other.forgottenEntityOverlay, preferred.forgottenEntityOverlay),
    entityAliases: mapUnion(other.entityAliases, preferred.entityAliases),
    nextAllocatedId: Math.max(other.nextAllocatedId, preferred.nextAllocatedId),
    mutationHistory,
  } };
}

function shadows(state: OverlaySnapshot, mutation: Mutation, movedKeys?: ReadonlyMap<string, string>): boolean {
  if (mutation.type === 'UPDATE_ATTRIBUTE' && mutation.attributeName) {
    return state.attributeMutations.has(attributeKey(mutation.entityId, mutation.attributeName));
  }
  if (!mutation.psetName || !mutation.propName) return false;
  switch (mutation.type) {
    case 'CREATE_PROPERTY':
    case 'UPDATE_PROPERTY':
    case 'DELETE_PROPERTY': {
      const key = propertyKey(mutation.entityId, mutation.psetName, mutation.propName);
      const moved = movedKeys?.get(key);
      return state.propertyMutations.has(moved ? propertyKey(mutation.entityId, moved, mutation.propName) : key);
    }
    case 'CREATE_QUANTITY':
    case 'UPDATE_QUANTITY':
    case 'DELETE_QUANTITY': {
      const key = quantityKey(mutation.entityId, mutation.psetName, mutation.propName);
      const moved = movedKeys?.get(key);
      return state.quantityMutations.has(moved ? quantityKey(mutation.entityId, moved, mutation.propName) : key);
    }
    default:
      return false;
  }
}

/** Stage alias reconciliation for views of the same source. A compound edit of either view stays one
 * undo step (#14779); preparing throws if an edit of the preferred view overlaps one of another view. Owners can
 * validate their replay histories before publishing the combined overlay.
 */
export function prepareMutationViewMerge(preferred: MutablePropertyView, others: readonly MutablePropertyView[]) {
  const live = cooperativeOverlay(preferred);
  const original = captureSnapshot(live);
  const shadowedBy = new Map<string, OverlaySnapshot>();
  const movedByOwner = new Map<string, ReadonlyMap<string, string>>();
  const sources = [...new Set(others)].filter(view => view !== preferred).map(view => {
    const access = cooperativeOverlay(view);
    return { access, original: captureSnapshot(access), records: compoundRecords(view) };
  });
  // Compute combined Name/@2 overrides first so pending edits rebase onto merged set names (#15089).
  let mergedAttributes = original.attributeMutations;
  let mergedPositionals = original.positionalAttrMutations;
  for (const source of sources) {
    mergedAttributes = mapUnion(source.original.attributeMutations, mergedAttributes);
    mergedPositionals = unionBuckets(source.original.positionalAttrMutations, mergedPositionals);
  }
  const renamedIds = sources.length > 0
    ? collectRenamedRecordIds([original, ...sources.map(s => s.original)])
    : new Set<number>();

  const preferredState = renamedIds.size > 0
    ? live.rebaseSetRenames(original, mergedAttributes, mergedPositionals, renamedIds).snapshot
    : original;
  let side: MergeSide = { state: preferredState, records: compoundRecords(preferred) };
  for (const source of sources) {
    const modelId = source.access.modelId;
    if (modelId === live.modelId || shadowedBy.has(modelId)) throw new Error('Conflicting overlay history owners.');
    shadowedBy.set(modelId, side.state);
    const rebased = renamedIds.size > 0
      ? live.rebaseSetRenames(source.original, mergedAttributes, mergedPositionals, renamedIds)
      : { snapshot: source.original, movedKeys: new Map<string, string>() };
    if (rebased.movedKeys.size > 0) movedByOwner.set(modelId, rebased.movedKeys);
    side = mergeSides(side, { state: rebased.snapshot, records: source.records });
  }

  const merged = sources.length > 0 ? live.rebuild(side.state) : original;
  let committed = false;
  return {
    isShadowed(mutation: Mutation): boolean {
      const owner = shadowedBy.get(mutation.modelId);
      return owner !== undefined && shadows(owner, mutation, movedByOwner.get(mutation.modelId));
    },
    commit(): void {
      if (committed) return;
      if (!live.matches(original) || sources.some(source => !source.access.matches(source.original))) {
        throw new Error('The overlay changed during alias reconciliation.');
      }
      if (sources.length > 0) {
        replaceCompoundRecords(preferred, side.records); // before publishing, which notifies readers
        live.publish(merged);
      }
      committed = true;
    },
  };
}
