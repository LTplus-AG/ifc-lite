/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Hosted openings, doors and windows (charter #6232, A1): the one write path
 * behind the Model workspace's `opening.place` / `door.place` /
 * `window.place` commands, the inspector's Hosting edits, and the SDK's
 * `bim.store.addOpening` / `addHostedDoor` / `addHostedWindow`.
 *
 * An opening or filling is a compound graph (the opening, IfcRelVoidsElement,
 * and for a door or window the filling, IfcRelFillsElement and its
 * containment, plus their placements and shapes). `bim.store`'s modelling
 * methods write it through `recordModellingEdit`, which runs them atomically
 * and puts every record they wrote on the undo stack, so one Ctrl+Z removes
 * the whole graph, and in a shared room publishes it.
 *
 * The host is then re-meshed with the new element (#6391): it comes back with
 * the true void cut, and the door or window gets its real mesh. Inside a
 * modeling transaction (`batchId` given) the transaction does that for the
 * whole commit; on its own the action does it, for undo and redo too.
 */

import { recordSchemaOf } from '@ifc-lite/data';
import { failedEdit, refused, type FailedEdit, type Refused, refusal, type Refusal } from '@/lib/refusal';
import { hostedRefusalFrom } from '@/lib/wall-section-refusal';
import {
  editHostedElementInStore,
  readHostedFill,
  type HostedElementEdit,
  type HostedElementInStoreSpec,
} from '@ifc-lite/create';
import type { ViewerState } from '../index.js';
import { modelUnavailable, mutationRefusal } from '../mutation-permission.js';
import { authoredElementName, registerAuthoredElement } from '@/utils/spatialHierarchy.js';
import { remeshAfterCommit } from '@/lib/remesh/remesh-registry';
import { canPlaceRoomFill } from './roomElementGeometry.js';
import { modelEditTarget, recordModellingEdit, type ModellingStore } from './mutation-modelling-records.js';

export type HostedFillSpec = HostedElementInStoreSpec;

export type HostedFillKind = HostedFillSpec['kind'];

export type HostedFillOutcome =
  | { readonly expressId: number; readonly openingId: number; readonly hostId: number }
  | FailedEdit;

export interface HostedFillOptions {
  /** The modeling transaction's batch: it tags and re-meshes the commit, so the action does neither. */
  readonly batchId?: string;
}

const FILL_TYPE: Readonly<Record<'door' | 'window', string>> = { door: 'IFCDOOR', window: 'IFCWINDOW' };

/** Why a model cannot take hosted elements at all (IFC5 / IFCX models are refused), or null. */
export function hostedFillRefusal(state: ViewerState, modelId: string): Refusal | null {
  const dataStore = state.models.get(modelId)?.ifcDataStore;
  if (!dataStore) return modelUnavailable(modelId);
  if (dataStore.sharedFile) return null; // The host reader checks the shared STEP records.
  const schema = String(recordSchemaOf(dataStore) ?? 'IFC4').toUpperCase();
  if (schema === 'IFC5' || dataStore.sourceKind === 'tabular' || !dataStore.source || dataStore.source.byteLength === 0) {
    return refusal('notices.edit.hostedSchema');
  }
  return null;
}

export function addHostedFillIn(
  store: ModellingStore,
  modelId: string,
  hostExpressId: number,
  spec: HostedFillSpec,
  options: HostedFillOptions = {},
): HostedFillOutcome {
  const get = store.getState;
  const blocked = mutationRefusal(get(), modelId) ?? hostedFillRefusal(get(), modelId);
  if (blocked) return failedEdit(blocked);
  if (spec.kind !== 'opening' && !canPlaceRoomFill(get(), modelId, hostExpressId)) {
    return failedEdit(refusal('notices.edit.roomFillPlacement'));
  }
  const undoBefore = get().undoStacks.get(modelId)?.length ?? 0;
  let expressId: number;
  try {
    expressId = recordModellingEdit(store, modelId, (methods) => {
      if (spec.kind === 'door') return methods.addHostedDoor(modelId, hostExpressId, spec.params).expressId;
      if (spec.kind === 'window') return methods.addHostedWindow(modelId, hostExpressId, spec.params).expressId;
      return methods.addOpening(modelId, hostExpressId, spec.params).expressId;
    });
  } catch (error) {
    return failedEdit(hostedRefusalFrom(error));
  }

  const state = get();
  const target = modelEditTarget(state, modelId);
  const read = target ? readHostedFill(target.dataStore, expressId, target.view) : null;
  const openingId = read?.openingId ?? expressId;
  // A door or window is contained in its host's storey: list it there in the spatial tree.
  const hierarchy = target?.dataStore.spatialHierarchy;
  const storeyId = hierarchy?.elementToStorey.get(hostExpressId);
  if (spec.kind !== 'opening' && hierarchy && storeyId !== undefined) {
    registerAuthoredElement(hierarchy, storeyId, expressId, FILL_TYPE[spec.kind], authoredElementName(target?.view.getNewEntity(expressId)));
  }

  if (options.batchId === undefined) {
    // The batch `recordModellingEdit` just recorded: its last mutation's tag.
    const stack = state.undoStacks.get(modelId) ?? [];
    const last = stack.length > undoBefore ? stack[stack.length - 1] : undefined;
    const batchId = last ? state.mutationBatchTags.get(last.id) ?? null : null;
    remeshAfterCommit(get, modelId, batchId, [expressId, hostExpressId], 'created');
  }
  return { expressId, openingId, hostId: hostExpressId };
}

export interface HostedFillPosition {
  /** Metres along the host from its placement origin. */
  readonly offset?: number;
  /** Metres above the host's placement origin. */
  readonly sill?: number;
}

export type HostedFillMoveOutcome =
  | { readonly ok: true; readonly remesh: readonly number[] }
  | Refused;

/**
 * Move a hosted opening (or its door/window) through the shared edit core.
 * Fresh placements leave shared source points unchanged. The caller's
 * transaction groups the graph writes and re-meshes the returned products.
 */
export function moveHostedFillIn(store: ModellingStore, modelId: string, expressId: number, position: HostedFillPosition): HostedFillMoveOutcome {
  return editHostedFillIn(store, modelId, expressId, { Offset: position.offset, Sill: position.sill });
}

/** Thin history adapter for the shared hosted params-to-commit core. The
 * outer command transaction tags these records and re-meshes the real cut. */
export function editHostedFillIn(store: ModellingStore, modelId: string, expressId: number, patch: HostedElementEdit): HostedFillMoveOutcome {
  const refusal = mutationRefusal(store.getState(), modelId) ?? hostedFillRefusal(store.getState(), modelId);
  if (refusal) return refused(refusal);
  const target = modelEditTarget(store.getState(), modelId);
  if (!target) return refused(modelUnavailable(modelId));
  try {
    const read = recordModellingEdit(store, modelId, (_methods, draft) => editHostedElementInStore(target.dataStore, draft, expressId, patch));
    return { ok: true, remesh: [read.openingId, ...(read.fillingId === null ? [] : [read.fillingId]), read.hostId] };
  } catch (error) {
    return refused(hostedRefusalFrom(error));
  }
}
