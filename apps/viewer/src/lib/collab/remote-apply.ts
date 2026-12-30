/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The inbound half of `mutation-bridge.ts`: observe the room's document and hand what others changed to the handlers. */

import { isInstantiable } from '@ifc-lite/parser';
import type { CollabSession } from '@ifc-lite/collab';
import { entityForPath } from './entity-paths';
import { handlesRoomInput } from './param-inputs.js';
import { CARRY_KEY } from './placement-carry';
import { attachQuantityTypesObserver, dispatchNewEntitySets, dispatchQuantitySets, dispatchSetEvent, hasEntitySets } from './remote-apply-sets';
import { applyCreatedEntityData, reportRejectedUnits } from './remote-create-data';
import { remoteEntityDefinition } from './remote-entity-definition';
import { replayEarlier, wholeSetEvents, type RoomChangeEvent } from './remote-set-events';
import { attemptNewElement, guardTombstonedWrites } from './remote-write-guard';
import { RoomHosts } from './room-hosted';
import type { CollabDocApi, RemoteApplyHandlers, RoomEntityResolver, RoomEntityTarget } from './mutation-bridge';

export { attachRoomInputs, createRoomInputDraft, type RoomDraftOptions, type RoomInputSnapshot } from './param-inputs.js';

/** Attributes that decide whether a hosted element can still be shown in its wall. */
const HOST_ATTRIBUTES = ['bsi::ifc::prop::Representation', 'bsi::ifc::prop::ObjectPlacement', 'bsi::ifc::class'];

/**
 * Observe remote (non-local) Y.Doc edits and dispatch property/attribute
 * changes to `handlers`. Returns a teardown. Yjs deep-observe `path` is keyed
 * from the `entities` map root: `[entityPath, 'attributes']` for attributes and
 * `[entityPath, 'psets', psetName]` for property sets. `earlier`: what came before, applied first (#15607).
 */
export function attachRemoteApply(
  api: CollabDocApi,
  session: Pick<CollabSession, 'doc'>,
  resolve: RoomEntityResolver,
  unguardedHandlers: RemoteApplyHandlers,
  earlier: readonly RoomChangeEvent[] = [],
): () => void {
  const entities = session.doc.getMap('entities');
  let dispatchedQuantitiesInTxn: Set<string> | null = null;
  let lastTxn: unknown = null;
  const noteDispatched = (txn: unknown, entityPath: string, qset: string, qty: string) => {
    if (txn !== lastTxn) { lastTxn = txn; dispatchedQuantitiesInTxn = new Set(); }
    dispatchedQuantitiesInTxn!.add(JSON.stringify([entityPath, qset, qty]));
  };

  const hosts = new RoomHosts(entities, path => resolve(path)?.store.lengthUnitScale);
  hosts.refresh();
  const apply = (events: readonly RoomChangeEvent[], txn: { readonly local: boolean }): void => {
    // A receive may create elements and edit others. The viewer has one
    // notice slot, so report their warnings together after both passes.
    const refused: string[] = [], rejectedUnits: string[] = [];
    const note = (entityPath: string, qset: string, qty: string) => noteDispatched(txn, entityPath, qset, qty);
    // #5187: refuse writes to local tombstones
    const handlers = guardTombstonedWrites({
      ...unguardedHandlers, onRejectedWrite: reason => refused.push(reason),
    });
    let hosted: { previous: string[]; warnings: string[] } | undefined;
    const root = events.find(event => !event.path.length);
    if (root || events.some(event => event.path[1] === 'attributes' &&
      (hosts.observes(event.path[0]) || HOST_ATTRIBUTES.some(key => event.changes.keys.has(key))))) {
      const { changes, previous, warnings } = hosts.changes(root?.changes.keys ?? new Map(), txn.local, resolve);
      // Two passes, so that references among new siblings resolve.
      const fill: Array<[string, () => void]> = [];
      const created: Array<[string, RoomEntityTarget]> = [];
      const skipped = new Set<string>();
      for (const [entityPath, change] of changes) {
        const hit = resolve(entityPath);
        if (!hit) continue;
        // An offline merge and undo can replace a space in one update. Yjs
        // reports only the root key. Keep the live identity and read its sets
        // after all sibling paths have been registered, just as for an add.
        if (change.action === 'update') {
          fill.push([entityPath, () => applyRestoredSpace(entityPath, hit)]);
          continue;
        }
        if (change.action === 'add' && handlers.onEntityCreate) {
          attemptNewElement(handlers, entityPath, () => {
            const definition = remoteEntityDefinition(entities.get(entityPath));
            if (!definition) { skipped.add(entityPath); return; }
            if (!isInstantiable(definition.ifcClass)) { skipped.add(definition.ifcClass); return; }
            // A recreated wall carries its room transform, which has no STEP slot.
            delete definition.attributes[api.XFORMOP_KEY];
            const write = handlers.onEntityCreate?.(hit, entityPath, definition.ifcClass,
              definition.attributes, definition.sourceExpressId);
            if (write) fill.push([entityPath, () => { write(); created.push([entityPath, hit]); }]);
          });
          continue;
        }
        if (change.action !== 'delete' || !handlers.onEntityDelete) continue;
        const id = entityForPath(hit.store, entityPath);
        if (id !== null) handlers.onEntityDelete(hit.modelId, id);
      }
      for (const [entityPath, write] of fill) attemptNewElement(handlers, entityPath, write);
      applyCreatedEntityData(entities, created, handlers, skipped);
      for (const [entityPath, hit] of created) {
        attemptNewElement(handlers, entityPath, () => {
          const id = entityForPath(hit.store, entityPath);
          if (id !== null) dispatchQuantitySets(api, session.doc, handlers, entities.get(entityPath), hit.modelId, id, entityPath, note);
        });
      }
      hosted = { previous, warnings };
    }

    function applyRestoredSpace(entityPath: string, hit: RoomEntityTarget): void {
      const entity = entities.get(entityPath);
      if (!hasEntitySets(entity) || remoteEntityDefinition(entity)?.ifcClass.toUpperCase() !== 'IFCSPACE') return;
      const id = entityForPath(hit.store, entityPath);
      const view = id === null ? null : unguardedHandlers.viewForModel?.(hit.modelId);
      if (id === null || !view) return; // No live overlay to compare against yet.
      dispatchNewEntitySets(api, session.doc, handlers, entity, hit, id, entityPath, rejectedUnits, note, view);
    }

    // Refresh held hosts even on our own transactions, without echoing our edits.
    for (const ev of txn.local ? [] : events) {
      const path = ev.path;
      const entityPath = typeof path[0] === 'string' ? path[0] : undefined;
      if (!entityPath) continue;
      // A held record still has a room path even when it has no local id.
      if (path[1] !== 'meta' && path[1] !== 'geometryRef') unguardedHandlers.onPeerEdit?.(entityPath);
      const hit = resolve(entityPath);
      if (!hit) continue;
      const { modelId, store } = hit;
      const entityId = entityForPath(store, entityPath);
      if (entityId === null) continue;
      const target = ev.target as { get(key: string): unknown };

      // The owner's accepted carry can arrive after the transform itself.
      if (path[1] === 'meta' && ev.changes.keys.has(CARRY_KEY)) {
        const placement = api.getEntityPlacement?.(session.doc, entityPath);
        if (placement) handlers.onPlacement?.(modelId, entityId, placement);
      } else if (path[1] === 'attributes' && path.length === 2) {
        for (const [attrName, change] of ev.changes.keys) {
          if (change.action === 'delete') continue;
          if (handlesRoomInput(ev.target, hit, entityId, attrName)) continue;
          // The placement handler moves the mesh using the structured matrix.
          if (attrName === api.XFORMOP_KEY) {
            const placement = api.placementFromXformOp(target.get(attrName));
            if (placement && handlers.onPlacement) handlers.onPlacement(modelId, entityId, placement);
            continue;
          }
          // Preserve structured IFC values; the mutation view validates them against the schema.
          if (change.action === 'update') {
            handlers.onAttribute(modelId, entityId, attrName, target.get(attrName), { value: change.oldValue });
          } else {
            handlers.onAttribute(modelId, entityId, attrName, target.get(attrName));
          }
        }
      } else if (path[1] === 'psets' || path[1] === 'quantities') {
        dispatchSetEvent(api, session.doc, hit, handlers, path, target, ev.changes, entityId, entityPath, rejectedUnits, note);
      }
    }
    reportRejectedUnits(handlers, rejectedUnits);
    if (hosted) {
      if (refused.length || !unguardedHandlers.onHostedWarnings) refused.push(...hosted.warnings);
      else unguardedHandlers.onHostedWarnings(hosted.previous, hosted.warnings);
    }
    if (refused.length) unguardedHandlers.onRejectedWrite(refused.join('\n'));
  };

  // Our own transactions only refresh the held hosts, so they need no whole-set events.
  const observer = (changes: readonly RoomChangeEvent[], txn: { readonly local: boolean }): void => {
    apply(txn.local ? changes : wholeSetEvents(changes), txn);
  };
  replayEarlier(earlier, apply, (reason) => unguardedHandlers.onRejectedWrite(reason)); // These say already which sets went as a whole.
  entities.observeDeep(observer);
  const detachQuantityTypes = attachQuantityTypesObserver(api, session.doc, resolve, guardTombstonedWrites(unguardedHandlers),
    (txn, key) => txn === lastTxn && Boolean(dispatchedQuantitiesInTxn?.has(key)));
  return () => {
    entities.unobserveDeep(observer);
    detachQuantityTypes();
  };
}
