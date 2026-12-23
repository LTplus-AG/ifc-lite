/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The split commit actions, under the split identity policy (#6233,
 * `lib/split-guid.ts`): the larger piece stays the source entity, reshaped in
 * place (same express id, GlobalId, containment, type, material, psets and
 * the openings still inside it), and exactly ONE new element is authored for
 * the other piece, with a derived GlobalId. The whole split is one undo step.
 *
 * Order matters for failure: the new piece is built first, so a builder
 * refusal returns before the source is touched.
 */

import type { StoreEditor } from '@ifc-lite/mutations';
import type { ViewerState } from '../index.js';
import { toGlobalIdFromModels } from '../globalId.js';
import { mutationDenial } from '../mutation-permission.js';
import { getModelLengthUnitScale } from '@/lib/length-unit-scale.js';
import { resolveSplitTarget, splitChainOfKind } from '@/lib/split-target.js';
import { effectiveStoreyId } from '@/lib/effective-storey.js';
import { recordModellingCommit, type ModellingStore } from './mutation-modelling-records.js';
import { resolve as translate } from '@/i18n/registry';

import { splitElementInStore, type ElementSplitCut } from '../../../../../packages/create/src/in-store/element-split.js';

type Get = () => ViewerState;
type SplitKind = 'wall' | 'linear' | 'slab';
type Piece = { expressId: number; globalId: number };

/** Whether `expressId` can be split as `kind`, with a translated reason if not. */
function splitGate(
  get: Get,
  editorFor: (modelId: string) => StoreEditor | null,
  modelId: string,
  expressId: number,
  kind: SplitKind,
) {
  const denial = mutationDenial(get(), modelId);
  if (denial) return { ok: false as const, reason: denial };
  const view = get().mutationViews.get(modelId);
  const editor = view ? editorFor(modelId) : null;
  const dataStore = get().models.get(modelId)?.ifcDataStore;
  if (!view || !editor || !dataStore) return { ok: false as const, reason: `No editable model for id "${modelId}"` };
  // The Split button's predicate (`readSplitTarget`) — the two cannot disagree.
  const lengthUnitScale = getModelLengthUnitScale(dataStore);
  const gate = splitChainOfKind(resolveSplitTarget(dataStore, view, editor, expressId, lengthUnitScale), kind);
  if ('reasonKey' in gate) return { ok: false as const, reason: translate(gate.reasonKey) };
  // The live storey (queued containment edits count), as resolveSplitTarget gates on.
  if (effectiveStoreyId(dataStore, view, expressId) === undefined) return { ok: false as const, reason: translate('splitTool.unavailable.storey') };
  return { ok: true as const };
}

export function piece(get: Get, modelId: string, expressId: number): Piece {
  return { expressId, globalId: toGlobalIdFromModels(get().models, modelId, expressId) };
}

/** Commit the shared writer, then publish the authored tree and history. */
export function splitInViewer(
  get: Get, editorFor: (id: string) => StoreEditor | null, modelId: string,
  expressId: number, cut: ElementSplitCut, store: ModellingStore,
) {
  const gate = splitGate(get, editorFor, modelId, expressId, cut.kind);
  if (!gate.ok) return gate;
  try {
    const scopes = [...get().models].map(([id, model]) => ({ dataStore: model.ifcDataStore, view: get().mutationViews.get(id) }));
    const result = recordModellingCommit(store, modelId, (editor, dataStore) =>
      splitElementInStore(dataStore, editor, expressId, cut, { globalIdScopes: scopes }));
    get().recordAuthoredElement(modelId, result.storeyId, result.addedId, result.element, { historyRecorded: true });
    return { ok: true as const, left: piece(get, modelId, result.leftId), right: piece(get, modelId, result.rightId), openings: result.openings };
  } catch (error) {
    return { ok: false as const, reason: error instanceof Error ? error.message : String(error) };
  }
}

export function splitWall(get: Get, editorFor: (id: string) => StoreEditor | null, modelId: string, expressId: number, distance: number, store: ModellingStore) {
  return splitInViewer(get, editorFor, modelId, expressId, { kind: 'wall', distance }, store);
}
export function splitLinear(get: Get, editorFor: (id: string) => StoreEditor | null, modelId: string, expressId: number, distance: number, store: ModellingStore) {
  return splitInViewer(get, editorFor, modelId, expressId, { kind: 'linear', distance }, store);
}
