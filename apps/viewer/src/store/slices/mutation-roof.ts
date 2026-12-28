/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Edit a roof by footprint (#9296 round 3) as one undo step: the shared create
 * core rebuilds its planes inside `recordModellingEdit`'s atomic commit, so a
 * refusal writes nothing and `Ctrl+Z` restores the previous planes whole. In a
 * shared room the recorded definition is published with the body.
 */

import { refusalFrom, refused, type Refused } from '@/lib/refusal';
import { getFootprintRoofPlaneParts, refreshTopAttachmentsInStore, editFootprintRoofInStore, footprintDefinitionProperties, ROOF_FOOTPRINT_PSET, type RoofFootprintEdit, type FootprintRoofDefinition } from '@ifc-lite/create';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { PropertyValue } from '@ifc-lite/collab';
import { mirrorRoofMeasurements } from './mutation-roof-measurements.js';
import { roomPropertyApi } from '@/lib/collab/room-property-api.js';
import { pathForEntity } from '@/lib/collab/entity-paths.js';
import { noteSentTogether } from '@/lib/collab/sent-edits.js';
import { roomSlotFor } from '@/lib/collab/room-model-target.js';
import { collabNotice } from '@/lib/collab/collab-notices.js';
import { resolve } from '@/i18n/registry';
import { modelUnavailable, mutationRefusal } from '../mutation-permission.js';
import { rememberRemesh } from '@/lib/remesh/remesh-registry.js';
import { modelEditTarget, recordResolvedModellingCommit, type ModelEditTarget, type ModellingStore } from './mutation-modelling-records.js';

export type RoofEditOutcome = { readonly ok: true; readonly remesh: number[] } | Refused;
type RoofDefinition = FootprintRoofDefinition | ReturnType<MutablePropertyView['getForEntity']>[number]['properties'];

export function editRoofIn(store: ModellingStore, modelId: string, expressId: number, patch: RoofFootprintEdit): RoofEditOutcome {
  const refusal = mutationRefusal(store.getState(), modelId);
  if (refusal) return refused(refusal);
  const target = modelEditTarget(store.getState(), modelId);
  if (!target) return refused(modelUnavailable(modelId));
  const depth = store.getState().undoStacks.get(modelId)?.length ?? 0;
  try {
    const { remesh } = withRoofDefinitionRollback(store, target, expressId, publish => recordResolvedModellingCommit(store, target, draft => draft.runAtomic(draft => {
      const definition = editFootprintRoofInStore(target.dataStore, draft, expressId, patch);
      const attached = refreshTopAttachmentsInStore({ ...target, editor: draft, view: draft.getMutationView() }, [expressId]);
      return { definition, remesh: [expressId, ...getFootprintRoofPlaneParts(target.dataStore, draft.getMutationView(), expressId), ...attached] };
    }), undefined, false, (result, view) => publish(result.definition, view)));
    const state = store.getState(), stack = state.undoStacks.get(modelId) ?? [];
    const last = stack.length > depth ? stack.at(-1) : undefined;
    const batch = last ? state.mutationBatchTags.get(last.id) : undefined;
    if (batch) rememberRemesh(store.getState, batch, modelId, [expressId], 'hostsChanged', {
      afterReplay: () => mirrorRoofHistoryDefinition(store, modelId, expressId),
      onAfterReplayError: (error) => {
        const roomId = store.getState().collabSession?.roomId ?? resolve('notices.collab.activeRoom');
        const detail = error instanceof Error ? ` (${error.message})` : '';
        store.setState({ collabGeometryNotice: collabNotice.roofHistoryNotShared(expressId, roomId, detail) });
      },
    });
    return { ok: true, remesh };
  } catch (error) {
    return refused(refusalFrom(error));
  }
}

/** Replay uses the loaded property runtime, just like rollback, inside the history transaction. */
function mirrorRoofHistoryDefinition(store: ModellingStore, modelId: string, id: number): void {
  const state = store.getState(), session = state.collabSession;
  const data = state.models.get(modelId)?.ifcDataStore, view = state.mutationViews.get(modelId);
  if (!session || !data || !view || view.isDeleted(id) || !roomSlotFor(state, modelId) || !state.canCollabEdit()) return;
  const definition = view.getForEntity(id).find(pset => pset.name === ROOF_FOOTPRINT_PSET), path = pathForEntity(data, id);
  if (!definition || !path) return;
  const api = roomPropertyApi();
  const properties = definition.properties.flatMap(property => {
    const value = property.value;
    return typeof value === 'string' || typeof value === 'number' ? [{ ...property, value }] : [];
  });
  const before = new Map(properties.map(property => [property.name, structuredClone(
    api.getPropertyValue(session.doc, path, ROOF_FOOTPRINT_PSET, property.name))]));
  try {
    for (const property of properties) {
      const value = property.value;
      const previous = before.get(property.name);
      api.setPropertyValue(session.doc, path, ROOF_FOOTPRINT_PSET, property.name,
        { ...previous, type: previous?.type ?? (typeof value === 'string' ? 'IfcText' : 'IfcReal'), value });
    }
    const target = modelEditTarget(state, modelId);
    if (target) noteSentTogether(() => mirrorRoofMeasurements(store, target, id, view));
  } catch (error) {
    // History has already restored the local view. Restore every shared field
    // touched so a partial Yjs publication cannot leave stale roof metadata.
    for (const [name, value] of before) {
      try {
        if (value === undefined) api.deletePropertyValue(session.doc, path, ROOF_FOOTPRINT_PSET, name);
        else api.setPropertyValue(session.doc, path, ROOF_FOOTPRINT_PSET, name, value);
      } catch (rollbackError) {
        console.warn(`[roof-history] could not restore shared definition for room "${session.roomId}"`, rollbackError);
      }
    }
    throw error;
  }
}

/** Yjs does not roll back on throw: restore definition values before peers observe the transaction. */
function withRoofDefinitionRollback<T>(store: ModellingStore, target: ModelEditTarget, id: number,
  edit: (publish: (definition: RoofDefinition, view?: MutablePropertyView) => void) => T): T {
  const state = store.getState();
  const session = roomSlotFor(state, target.modelId) ? state.collabSession : null;
  const path = session ? pathForEntity(target.dataStore, id) : null;
  if (session && !path) throw new Error(`Roof #${id} has no collaboration room identity`);
  const room = session && path ? { session, path } : null;
  const api = room ? roomPropertyApi() : null;
  const before = new Map<string, PropertyValue | undefined>();
  const measurementRollbacks: Array<() => void> = [];
  let publicationFailure: unknown;
  const publish = (definition: RoofDefinition, view = target.view) => {
    try {
      // Edits return the definition; creation already recorded it in its draft.
      const properties = 'Footprint' in definition ? footprintDefinitionProperties(definition)
        : definition.map(property => [property.name, property.value, property.type] as const);
      for (const [name, value, type] of properties) {
        if (room && api && !before.has(name)) before.set(name, structuredClone(api.getPropertyValue(room.session.doc, room.path, ROOF_FOOTPRINT_PSET, name)));
        store.getState().mirrorPropertyEdit(target.modelId, id, ROOF_FOOTPRINT_PSET, name, value, type);
      }
      const rollback = mirrorRoofMeasurements(store, target, id, view);
      if (rollback) measurementRollbacks.push(rollback);
    } catch (error) {
      // Source publication converts a failed callback to a generic refusal.
      // Keep the original error for the caller after restoring shared values.
      publicationFailure = error;
      throw error;
    }
  };
  if (!room || !api) return edit(publish);
  return room.session.transact(() => {
    try { return edit(publish); }
    catch (error) {
      for (const rollback of measurementRollbacks.reverse()) rollback();
      for (const [name, value] of before) {
        try {
          if (value === undefined) api.deletePropertyValue(room.session.doc, room.path, ROOF_FOOTPRINT_PSET, name);
          else api.setPropertyValue(room.session.doc, room.path, ROOF_FOOTPRINT_PSET, name, value);
        } catch (rollbackError) {
          console.warn(`[roof] could not restore shared definition for room "${room.session.roomId}"`, rollbackError);
        }
      }
      // A refused draft is unchanged locally and in the room. Surface the
      // publication failure through the layout's existing notice channel.
      if (before.size > 0) store.setState({ collabGeometryNotice:
        collabNotice.roofNotShared(id, room.session.roomId) });
      throw publicationFailure ?? error;
    }
  });
}

/** New roofs use the same definition as edits, on both the SDK and Model tool paths. */
export function mirrorNewRoofDefinition(store: ModellingStore, modelId: string, id: number, view: MutablePropertyView): void {
  const definition = view.getForEntity(id).find(pset => pset.name === ROOF_FOOTPRINT_PSET);
  if (!definition) return;
  const target = modelEditTarget(store.getState(), modelId);
  if (!target) throw new Error(`No model loaded for id "${modelId}"`);
  withRoofDefinitionRollback(store, target, id, publish => publish(definition.properties, view));
}
