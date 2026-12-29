// SPDX-License-Identifier: MPL-2.0
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { effectiveReferencers, sourceReferencers } from '@ifc-lite/export';
import { AnchorEntityReader } from './resolve-anchor.js';
import { sourceInventorySignature } from './source-inventory-signature.js';

const TYPE = 'IFCRELCONNECTSPATHELEMENTS';
const NO_CREATIONS: Pick<MutablePropertyView, 'getNewEntityCreationOrder'> = { getNewEntityCreationOrder: () => null };
const orders = new WeakMap<IfcDataStore, Map<string, { signature: unknown[]; ranks: Map<number, number> }>>();
function sourceOrder(store: IfcDataStore, type: string): ReadonlyMap<number, number> {
  const signature = sourceInventorySignature(store);
  let types = orders.get(store);
  if (!types) orders.set(store, types = new Map());
  let memo = types.get(type);
  if (!memo || signature.some((value, i) => value !== memo!.signature[i])) {
    memo = { signature, ranks: new Map(Array.from(new AnchorEntityReader(store, null).ids(type), (id, i): [number, number] => [id, i])) };
    types.set(type, memo);
  }
  return memo.ranks;
}

/** Index lookup order is not creation order: an edited endpoint can enter the
 * candidate set before an older unmodified join. Keep the canonical order so
 * the first duplicate's name and priorities remain the ones a join carries. */
export function orderedWallJoinCandidates(
  store: IfcDataStore, view: MutablePropertyView | null | undefined,
  walls: ReadonlySet<number> | undefined, reader: AnchorEntityReader, type = TYPE,
): Iterable<number> {
  // The STEP inverse index is absent on a reconstructed room.
  if (!walls || store.sharedFile) return reader.ids(type);
  if (view && (typeof view.getNewEntityCreationOrder !== 'function'
    || typeof view.getNewEntitiesReferencing !== 'function'
    || typeof view.getAttributeOverrideReferenceCandidates !== 'function')) return reader.ids(type);
  // Retypes can bring a parent into this class from another source bucket.
  // Keep the complete scan if we cannot rule them out.
  const sourceClass = !view || view.getTypeMutations?.().size === 0 ? type : undefined;
  const referencing = view ? effectiveReferencers(store, view, sourceClass) : sourceReferencers(store, sourceClass);
  const candidates = [...new Set([...walls].flatMap(id => referencing(id)))];
  return orderEntityCandidates(store, view ?? NO_CREATIONS, reader, type, candidates) ?? reader.ids(type);
}

/** Preserve effective class order when a caller already has a bounded ID set.
 * Undefined asks the caller to enumerate the class for source retype order. */
export function orderEntityCandidates(
  store: IfcDataStore, overlay: Pick<MutablePropertyView, 'getNewEntityCreationOrder'>, reader: AnchorEntityReader, type: string, candidates: Iterable<number>,
): number[] | undefined {
  const source = sourceOrder(store, type), ranks = new Map<number, readonly [number, number]>();
  const paths: number[] = [];
  for (const id of candidates) {
    if (reader.entity(id)?.type.toUpperCase() !== type) continue;
    const created = overlay.getNewEntityCreationOrder(id);
    if (created !== null) ranks.set(id, [1, created]);
    else {
      const rank = source.get(id);
      // A source record retyped into this class follows the original source
      // bucket in retype insertion order. Preserve the canonical legacy walk.
      if (rank === undefined) return undefined;
      ranks.set(id, [0, rank]);
    }
    paths.push(id);
  }
  return paths.sort((a, b) => {
    const x = ranks.get(a)!, y = ranks.get(b)!;
    return x[0] - y[0] || x[1] - y[1];
  });
}
