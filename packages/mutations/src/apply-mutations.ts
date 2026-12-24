/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The mutation-replay engine behind `MutablePropertyView.applyMutations` —
 * pulled out into its own module since the switch over `Mutation['type']`
 * is a large dispatcher. Narrow callbacks handle private overlay state.
 */

import type { QuantityType } from '@ifc-lite/data';
import { formatRenameMutationPath, replayOrder, SkippedRenames } from './rename-replay.js';
import { replayedPropertyUnit } from './property-replay.js';
import { replayQuantityMutation } from './quantity-replay.js';
import { recordsInEffect } from './settled-journal.js';
import { recordedSetOverlay, replaySetOverlay, type SetReplayTarget } from './set-overlay-replay.js';
import { propertyRows, quantityRows, type PropertyRow, type QuantityRow } from './set-history-rows.js';
import type { PropertySet, QuantitySet, PropertyValueType } from '@ifc-lite/data';
import { quantityKey, type IfcAttributeValue, type PropertyMutation, type PropertyValue, type PropertyPath, type Mutation } from './types.js';

/**
 * The subset of `MutablePropertyView`'s public API `applyMutationsBatch`
 * dispatches into. Declared structurally (rather than importing the class)
 * so this module has no circular dependency on `mutable-property-view.ts`.
 */
export interface MutationApplyTarget extends SetReplayTarget {
  setProperty(
    entityId: number,
    psetName: string,
    propName: string,
    newValue: PropertyValue,
    valueType?: PropertyValueType,
    unit?: string | null,
    skipHistory?: boolean,
    dataType?: string,
  ): unknown;
  deleteProperty(entityId: number, psetName: string, propName: string): unknown;
  deletePropertySet(entityId: number, psetName: string, options?: { besidePredefined: true }): unknown;
  deleteQuantitySet(entityId: number, qsetName: string): unknown;
  deleteQuantity(entityId: number, qsetName: string, quantName: string): unknown;
  setQuantity(
    entityId: number,
    qsetName: string,
    quantName: string,
    value: number,
    quantityType: QuantityType,
    unit?: string | null,
    skipHistory?: boolean,
  ): unknown;
  getQuantitiesForEntity?(entityId: number): QuantitySet[];
  createQuantitySet(
    entityId: number,
    qsetName: string,
    quantities: QuantityRow[],
  ): unknown;
  setPositionalAttribute(entityId: number, index: number, value: IfcAttributeValue): unknown;
  setEntityType(
    entityId: number,
    entityType: string,
    predefinedType: string | null,
    oldValue?: string,
  ): unknown;
  setAttribute(entityId: number, attributeName: string, newValue: string, oldValue?: string): unknown;
  createPropertySet(
    entityId: number,
    psetName: string,
    properties: PropertyRow[],
    besidePredefined?: boolean,
  ): unknown;
  deleteEntity(expressId: number): unknown;
  getPropertyMutation?(entityId: number, psetName: string, propName: string): Readonly<PropertyMutation> | undefined;
  getBasePropertiesForEntity?(entityId: number): PropertySet[];
  propertyPathStatus?(id: number, path: PropertyPath): 'present' | 'missing-property-set' | 'missing-property';
  renameProperty?(entityIds: Iterable<number>, from: PropertyPath, to: PropertyPath): unknown;
}

/** The state after a whole-set edit that the target just recorded; a redo restores it. */
const recordedAfter = (written: unknown) => (written as Mutation | null | undefined)?.setOverlay?.after;

/**
 * Apply a batch of mutations (e.g., from imported change set) against
 * `target`. The callbacks give this function the narrow pieces of the view's
 * private state the dispatcher needs without
 * exposing those fields publicly.
 */
export function applyMutationsBatch(
  target: MutationApplyTarget,
  mutations: Mutation[],
  hasNewEntity: (entityId: number) => boolean,
  markQuantitySetDeleted: (entityId: number, qsetName: string) => void,
  ensureQuantityDeletion: (
    mutation: Mutation,
    qsetName: string,
    quantName: string,
    retainHistory: boolean,
  ) => void,
  detach?: (id: number, kind: 'property' | 'quantity', name: string, guid: string, record?: number) => void,
): void {
  mutations = recordsInEffect(mutations); // getMutations() also lists undone ones, an exported journal none (#14640).
  // A legacy two-argument delete method silently ignores extra arguments.
  // Validate the whole batch before dispatching any destructive operations.
  for (const row of mutations) {
    if (row.type === 'DETACH_PROPERTY_SET' || row.type === 'DETACH_QUANTITY_SET') {
      if (row.setExpressId !== undefined && (!Number.isSafeInteger(row.setExpressId) || row.setExpressId <= 0)) {
        throw new TypeError('Invalid detached set EXPRESS ID.');
      }
      if (!detach || typeof row.psetName !== 'string' || typeof row.setGlobalId !== 'string' || !row.setGlobalId.trim()) {
        throw new Error('Selective set replay requires a detach handler, set name and GlobalId.');
      }
    } else if (row.setGlobalId !== undefined || row.setExpressId !== undefined) throw new Error('Unexpected GlobalId on a non-detach mutation.');
  }
  // CREATE_ENTITY records are skipped (callers must restore the
  // payload via restoreNewEntity). Track the ids we've skipped so a
  // matching DELETE_ENTITY in the same batch doesn't tombstone an
  // entity that never made it into this view — that stale tombstone
  // would later suppress a freshly-allocated overlay entity reusing
  // the same expressId.
  // Pass 1: collect every CREATE_ENTITY id up front, over the whole
  // array, before applying anything. CREATE_ENTITY is unconditionally
  // skipped below (every id it's called for lands here) — but a caller
  // supplying an arbitrary (e.g. imported/merged) Mutation[] may not have
  // its CREATE_ENTITY appear before the mutations that depend on it. A
  // single incremental forward pass would only "see" a create once the
  // loop reaches it, so a dependent mutation earlier in the array would
  // replay before its own entity's creation was known to be skipped —
  // reproducing the orphaned-pset bug via ordering instead of via the
  // original bug shape. Doing the full collection first makes the result
  // order-independent.
  const skippedCreateIds = new Set<number>();
  for (const mutation of mutations) {
    if (mutation.type === 'CREATE_ENTITY') {
      skippedCreateIds.add(mutation.entityId);
    }
  }

  // Dependent edits on a skipped CREATE_ENTITY are skipped unless the caller
  // restored its payload via restoreNewEntity before replaying the batch.
  const orphaned = (id: number) => skippedCreateIds.has(id) && !hasNewEntity(id);

  if (!target.renameProperty) {
    const renameMutation = mutations.find(
      m =>
        m.type !== 'CREATE_ENTITY' &&
        !orphaned(m.entityId) &&
        (Boolean(m.renameRemoval) || Boolean(m.renamedPath) || m.propertyRename === true),
    );
    if (renameMutation) {
      throw new Error(
        `Incomplete rename history for ${formatRenameMutationPath(renameMutation)}: target cannot replay rename history`,
      );
    }
  }

  const skipped = new SkippedRenames();

  // Pass 2: apply mutations against the now-complete skip set.
  for (const mutation of target.renameProperty ? replayOrder(mutations) : mutations) {
    if (!('type' in mutation)) {
      const owners = mutation.owners.filter(id => !orphaned(id));
      if (owners.length && target.renameProperty) {
        const { from, to } = mutation.path;
        if (owners.some(id => skipped.overlaps(id, from) || skipped.overlaps(id, to))) {
          skipped.release(owners, from);
          if (mutation.vacated.length) {
            skipped.release(mutation.vacated.filter(id => !orphaned(id)), { psetName: from.psetName });
          }
          skipped.add(owners, to);
          continue;
        }
        if (target.propertyPathStatus && owners.some(id => target.propertyPathStatus!(id, from) !== 'present')) {
          skipped.add(owners, to);
          console.warn('[applyMutations] Skipped rename with missing source', from);
          continue;
        }
        target.renameProperty(owners, from, to);
      }
      continue;
    }
    if (mutation.type !== 'CREATE_ENTITY' && orphaned(mutation.entityId)) continue;
    if (skipped.shouldSkip(mutation)) continue;
    switch (mutation.type) {
      case 'SESSION_EDIT':
        // Imported IFC changes cannot replay a host-owned native layout.
        break;
      case 'CREATE_PROPERTY':
      case 'UPDATE_PROPERTY':
        if (mutation.psetName && mutation.propName && mutation.newValue !== undefined) {
          const unit = replayedPropertyUnit(target, mutation);
          if (mutation.dataType !== undefined || unit !== undefined) {
            target.setProperty(
              mutation.entityId,
              mutation.psetName,
              mutation.propName,
              mutation.newValue,
              mutation.valueType,
              unit,
              false,
              mutation.dataType,
            );
          } else {
            target.setProperty(
              mutation.entityId,
              mutation.psetName,
              mutation.propName,
              mutation.newValue,
              mutation.valueType
            );
          }
        }
        break;

      case 'DELETE_PROPERTY':
        if (mutation.psetName && mutation.propName) {
          target.deleteProperty(mutation.entityId, mutation.psetName, mutation.propName);
        }
        break;

      case 'DETACH_PROPERTY_SET':
      case 'DETACH_QUANTITY_SET':
        detach!(mutation.entityId, mutation.type === 'DETACH_PROPERTY_SET' ? 'property' : 'quantity',
          mutation.psetName!, mutation.setGlobalId!, mutation.setExpressId);
        break;

      case 'DELETE_PROPERTY_SET':
        if (mutation.psetName) {
          const { entityId, psetName } = mutation;
          // The session chose to delete beside a predefined set. Without that mark the name is refused (#14924).
          replaySetOverlay(target, mutation, recordedSetOverlay(mutation, 'property'), () => mutation.besidePredefined === true
            ? target.deletePropertySet(entityId, psetName, { besidePredefined: true }) : target.deletePropertySet(entityId, psetName));
        }
        break;

      case 'DELETE_QUANTITY_SET':
        if (mutation.psetName) {
          const after = recordedAfter(target.deleteQuantitySet(mutation.entityId, mutation.psetName));
          // The marker is recorded even when this view cannot SEE the base
          // set, unlike the live path. `deleteQuantitySet` only masks a set
          // the quantity extractor reports, and that extractor is opt-in
          // (null by default, and several in-tree callers wire the property
          // one beside it and not it). A replayed deletion is a decision the
          // origin session already made, so dropping it here would let a
          // later export regenerate a set the user removed. An inert marker
          // on a set that does not exist costs a row in the change list;
          // losing the deletion costs the user's edit.
          markQuantitySetDeleted(mutation.entityId, mutation.psetName);
          if (after) after.masked = true; // The marker came after the record; a redo needs it too (#14739).
        }
        break;

      case 'DELETE_QUANTITY':
        if (mutation.psetName && mutation.propName) {
          const applied = target.deleteQuantity(mutation.entityId, mutation.psetName, mutation.propName);
          // Like whole-set deletion, replay must retain intent before the
          // optional base extractor is configured. A successful delete has
          // already recorded one history row; only the no-op path needs the
          // supplied record retained explicitly.
          ensureQuantityDeletion(
            mutation,
            mutation.psetName,
            mutation.propName,
            applied === null,
          );
          const after = recordedAfter(applied); // The no-op path records the marker itself.
          if (after?.kind === 'quantity') {
            const key = quantityKey(mutation.entityId, mutation.psetName, mutation.propName);
            after.entries = [...after.entries.filter(([name]) => name !== key), [key, { operation: 'DELETE' }]];
          }
        }
        break;

      case 'CREATE_QUANTITY':
      case 'UPDATE_QUANTITY':
        if (mutation.psetName && mutation.propName && mutation.newValue !== undefined) {
          replayQuantityMutation(target, mutation);
        } else if (
          mutation.type === 'CREATE_QUANTITY' &&
          mutation.psetName &&
          Array.isArray(mutation.newValue)
        ) {
          // `createQuantitySet()` (whole-qset creation, e.g.
          // `StoreEditor.addQuantitySet`) records ONE CREATE_QUANTITY mutation
          // for the whole set — no `propName`, `newValue` is the full
          // quantities array — unlike `setQuantity()`'s per-quantity
          // CREATE_QUANTITY, which always carries both. Mirrors the
          // CREATE_PROPERTY_SET handling below. Without this branch the
          // `psetName && propName` check above is false and the record
          // matched this `case` with nothing done — never falling through to
          // the "unhandled mutation type" warning either — so a freshly
          // created quantity set silently vanished on
          // exportMutations()/importMutations() round trip.
          const { entityId, psetName, newValue } = mutation;
          replaySetOverlay(target, mutation, recordedSetOverlay(mutation, 'quantity'),
            () => target.createQuantitySet(entityId, psetName, quantityRows(newValue, psetName)));
        }
        break;

      case 'UPDATE_POSITIONAL_ATTRIBUTE': {
        // attributeName is `@<index>` for positional mutations.
        const attr = mutation.attributeName ?? '';
        if (!attr.startsWith('@')) break;
        const index = Number(attr.slice(1));
        if (!Number.isInteger(index) || index < 0) break;
        if (mutation.newValue === undefined) break;
        target.setPositionalAttribute(
          mutation.entityId,
          index,
          mutation.newValue as IfcAttributeValue,
        );
        break;
      }

      case 'UPDATE_ENTITY_TYPE': {
        const newType = mutation.entityType ?? (typeof mutation.newValue === 'string' ? mutation.newValue : undefined);
        if (!newType) break;
        target.setEntityType(
          mutation.entityId,
          newType,
          mutation.predefinedType ?? null,
          mutation.oldValue == null ? undefined : String(mutation.oldValue),
        );
        break;
      }

      case 'UPDATE_ATTRIBUTE':
        if (mutation.attributeName && mutation.newValue !== undefined && mutation.newValue !== null) {
          target.setAttribute(
            mutation.entityId,
            mutation.attributeName,
            String(mutation.newValue),
            mutation.oldValue == null ? undefined : String(mutation.oldValue),
          );
        }
        break;

      case 'CREATE_PROPERTY_SET':
        if (mutation.psetName && Array.isArray(mutation.newValue)) {
          // newValue is the original properties array (see createPropertySet,
          // where newValue = properties: Array<{ name; value; type?; unit? }>).
          // A record that left no created set only edited the ordinary set of
          // this name, which may stand beside a predefined one (#14584).
          const { entityId, psetName, newValue } = mutation;
          const recorded = target.restoreSetOverlay ? recordedSetOverlay(mutation, 'property') : null;
          replaySetOverlay(target, mutation, recorded,
            () => target.createPropertySet(entityId, psetName, propertyRows(newValue, psetName), recorded?.after.created === null));
        }
        break;

      case 'CREATE_ENTITY': {
        // Replay creates rely on the importer providing the entity body
        // via `restoreNewEntity` separately. The history record alone
        // doesn't carry the type+attributes payload — applying a bare
        // CREATE_ENTITY would lose the entity. We log and skip rather
        // than silently dropping it, so callers see they need to
        // restore the payload through the dedicated path. Unless the
        // caller already restored it, every other mutation recorded
        // against this id in this batch is dropped too (see the guard
        // above this switch) — otherwise the entity is gone but its edits
        // survive as an orphan. (skippedCreateIds was already fully
        // populated in pass 1, above.)
        console.warn(
          `applyMutations: CREATE_ENTITY for #${mutation.entityId} requires a NewEntity payload — ` +
            `restore via restoreNewEntity(). Skipping the record; dependent mutations recorded against ` +
            `#${mutation.entityId} are dropped too unless the entity was restored before this call.`,
        );
        break;
      }

      case 'DELETE_ENTITY':
        target.deleteEntity(mutation.entityId);
        break;

      default:
        // Surface unhandled mutation types instead of silently dropping
        // them, so future gaps in this switch are visible.
        console.warn(
          `applyMutations: unhandled mutation type '${mutation.type}' for #${mutation.entityId} — skipped`,
        );
        break;
    }
  }
}
