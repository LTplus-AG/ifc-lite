/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The one copy write of the Model workspace (#6232 C3): paste and array both
 * land here, inside their command's transaction, so a paste or a whole array
 * is one undo step. Each copy is `copyProductInStore` (`@ifc-lite/create`,
 * D7: fresh GlobalIds, hosted openings, doors and windows copied with their
 * host), written through `recordModellingEdit`, which runs the batch
 * atomically, puts every record on the undo stack and, in a shared room,
 * publishes it. Copies of a grid-bound element that land on no crossing come
 * free of the grid (#9199), and copies whose top could not follow their new
 * storey keep their height (#9352): this is where the person is told, once a write.
 */

import { modelUnavailable } from '@/store/mutation-permission';
import { RefusalError, type Refusal } from '@/lib/refusal';
import { copyBatchInStore, copySourcesInStore, copiedProductsInStore, copiesOfSelection, createCopyContext, type CopyContext, type CopyTransform, type DuplicateInStoreOptions, type SelectedCopy } from '@ifc-lite/create';
import { toast } from '@/components/ui/toast';
import { resolve as translate } from '@/i18n/registry';
import type { ViewerState } from '@/store';
import { modelEditTarget, recordModellingEdit, type ModellingStore } from '@/store/slices/mutation-modelling-records';
import { authoredElementName, registerAuthoredElement } from '@/utils/spatialHierarchy';
import { roomCopyRefusal } from './room-copy-refusal.js';

export type { CopyTransform };

export interface CopyOutcome {
  /** The copies of the given elements, in transform-major order. */
  readonly copies: readonly number[];
  /** What to re-mesh: the copies and the doors and windows copied with them. */
  readonly meshed: readonly number[];
  /** Source id for each copied product, for immediate rendering and property lookup. */
  readonly copiedFrom: ReadonlyMap<number, number>;
  /** The copy of every selected element, a door selected with its wall included, transform-major (`bim.store`'s result, #9352). */
  readonly selected: readonly SelectedCopy[];
}

/** A read-only copy context over the model as it is now. */
function readContext(state: ViewerState, modelId: string): CopyContext | null {
  const target = modelEditTarget(state, modelId);
  return target ? createCopyContext(target.dataStore, target.editor) : null;
}

/**
 * The elements a copy of `ids` writes: an opening, door or window whose host
 * is among them rides with its host and is dropped. An element that cannot be
 * copied (an opening or a window alone, a space) refuses the lot, with why.
 */
export function copySources(state: ViewerState, modelId: string, ids: readonly number[]): { ids: number[] } | { refusal: Refusal } {
  const ctx = readContext(state, modelId);
  if (!ctx) return { refusal: modelUnavailable(modelId) };
  const inRoom = roomCopyRefusal(state, ctx, ids);
  if (inRoom) return { refusal: inRoom };
  const sources = copySourcesInStore(ctx, ids);
  return 'refusal' in sources ? { refusal: { reason: sources.refusal } } : sources;
}

/** `ids`, the doors and windows in their openings and their assemblies' parts, at any depth: what a preview of their copies shows. */
export function withHostedFillings(state: ViewerState, modelId: string, ids: readonly number[]): number[] {
  const ctx = readContext(state, modelId);
  if (!ctx) return [...ids];
  return copiedProductsInStore(ctx, ids);
}

/** Write one copy of every element of `ids` per transform, as one atomic batch. */
export function copyElements(
  store: ModellingStore,
  modelId: string,
  ids: readonly number[],
  transforms: readonly CopyTransform[],
  options: { batchId?: string; duplicate?: DuplicateInStoreOptions } = {},
): CopyOutcome {
  const target = modelEditTarget(store.getState(), modelId);
  if (!target) throw new RefusalError(modelUnavailable(modelId));
  const inRoom = target.dataStore.sharedFile ? roomCopyRefusal(store.getState(), createCopyContext(target.dataStore, target.editor), ids) : null;
  if (inRoom) throw new RefusalError(inRoom);
  const results = recordModellingEdit(store, modelId, (_methods, draft) =>
    copyBatchInStore(target.dataStore, draft, ids, transforms, options), options.batchId);
  // The copies, their doors and windows and their assembly parts join their storey in the spatial tree,
  // as the source's parts are listed under theirs (`effectiveStoreyId` reaches a part through its assembly).
  const hierarchy = target.dataStore.spatialHierarchy;
  for (const result of results) {
    if (!hierarchy || result.storeyId === null) continue;
    for (const id of [result.copyId, ...result.partIds, ...result.fillingIds]) {
      const record = target.view.getNewEntity(id);
      if (!record) continue;
      registerAuthoredElement(hierarchy, result.storeyId, id, record.type.toUpperCase(), authoredElementName(record));
    }
  }
  const cameFree = results.reduce((count, r) => count + r.cameFree.length, 0);
  if (cameFree > 0) toast.info(translate('copyArray.cameFree', { count: cameFree, countDisplay: String(cameFree) }));
  const unattached = results.reduce((count, r) => count + (r.unattachedTops?.length ?? 0), 0);
  if (unattached > 0) toast.info(translate('copyArray.unattachedTops', { count: unattached, countDisplay: String(unattached) }));
  const copiedFrom = new Map(results.flatMap((r) => [...r.copiedFrom]));
  for (const [copy, source] of copiedFrom) target.view.setEntityAlias(copy, source);
  return {
    copies: results.map((r) => r.copyId), meshed: results.flatMap((r) => r.meshed), copiedFrom,
    selected: copiesOfSelection(ids, results, transforms.length).flat(),
  };
}
