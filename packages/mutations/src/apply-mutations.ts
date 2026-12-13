/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The mutation-replay engine behind `MutablePropertyView.applyMutations` —
 * pulled out into its own module since the switch over `Mutation['type']`
 * is a large, self-contained dispatcher that only calls the view's already
 * PUBLIC methods (`setProperty`, `deleteProperty`, ...). The two spots that
 * touch the view's private state (`newEntities`, `deletedQsets`) are passed
 * in as narrow callbacks so this file never needs those fields exposed.
 */

import type { QuantityType } from '@ifc-lite/data';
import { replayQuantityMutation } from './quantity-replay.js';
import type { QuantitySet, PropertyValueType } from '@ifc-lite/data';
import type { IfcAttributeValue, PropertyValue, PropertyPath, Mutation } from './types.js';

/**
 * The subset of `MutablePropertyView`'s public API `applyMutationsBatch`
 * dispatches into. Declared structurally (rather than importing the class)
 * so this module has no circular dependency on `mutable-property-view.ts`.
 */
export interface MutationApplyTarget {
  setProperty(
    entityId: number,
    psetName: string,
    propName: string,
    newValue: PropertyValue,
    valueType?: PropertyValueType,
    unit?: string,
    skipHistory?: boolean,
    dataType?: string,
  ): unknown;
  deleteProperty(entityId: number, psetName: string, propName: string): unknown;
  deletePropertySet(entityId: number, psetName: string): unknown;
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
    quantities: Array<{ name: string; value: number; quantityType: QuantityType; unit?: string }>,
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
    properties: Array<{ name: string; value: PropertyValue; type?: PropertyValueType; unit?: string; dataType?: string }>,
  ): unknown;
  deleteEntity(expressId: number): unknown;
  renameProperty?(entityIds: Iterable<number>, from: PropertyPath, to: PropertyPath): unknown;
}

/** A rename's history is a source removal and a destination write per owner,
 * all tagged with one `renamedPath.operation`. Replaying them separately would
 * write a fresh member and lose the source record's Unit, subtype and
 * references, so the operation repeats as one rename across its owners. */
interface RenameReplay { path: NonNullable<Mutation['renamedPath']>; writes: Mutation[]; removals: Mutation[] }

function renameOperations(mutations: readonly Mutation[]): Map<string, RenameReplay> {
  const operations = new Map<string, RenameReplay>();
  for (const mutation of mutations) {
    const path = mutation.renamedPath;
    if (!path?.operation) continue;
    let operation = operations.get(path.operation);
    if (!operation) operations.set(path.operation, operation = { path, writes: [], removals: [] });
    const removal = mutation.type === 'DELETE_PROPERTY' || mutation.type === 'DELETE_PROPERTY_SET';
    (removal ? operation.removals : operation.writes).push(mutation);
  }
  // Only complete operations replay as renames: one write and one removal per owner.
  for (const [key, { writes, removals }] of operations) {
    const owners = (list: Mutation[]) => list.map(m => m.entityId).sort((a, b) => a - b).join();
    if (!writes.length || owners(writes) !== owners(removals) || new Set(writes.map(m => m.entityId)).size !== writes.length) {
      operations.delete(key);
    }
  }
  return operations;
}

// An imported history may concatenate per-owner journals. Collapse each
// complete rename to one step, ordered after every owner's preceding step.
// Visit prerequisites iteratively so a long history cannot overflow the stack.
function replayOrder(mutations: Mutation[], renames: Map<string, RenameReplay>): (Mutation | RenameReplay)[] {
  if (!renames.size) return mutations;
  type Step = Mutation | RenameReplay;
  const previous = new Map<number, Step>();
  const dependencies = new Map<Step, Step[]>();
  for (const mutation of mutations) {
    const step = (mutation.renamedPath && renames.get(mutation.renamedPath.operation)) ?? mutation;
    const prior = previous.get(mutation.entityId);
    if (prior === step) continue; // The second half of this owner’s rename.
    if (!dependencies.has(step)) dependencies.set(step, []);
    if (prior) dependencies.get(step)!.push(prior);
    previous.set(mutation.entityId, step);
  }
  const ordered: Step[] = [];
  const visiting = new Set<Step>();
  for (const step of dependencies.keys()) {
    const stack = [step];
    while (stack.length) {
      const current = stack[stack.length - 1];
      visiting.add(current);
      const prior = dependencies.get(current)!.pop();
      if (prior) {
        if (visiting.has(prior)) throw new Error('Inconsistent rename order across owners');
        if (dependencies.has(prior)) stack.push(prior);
      } else {
        ordered.push(current);
        visiting.delete(current);
        dependencies.delete(current);
        stack.pop();
      }
    }
  }
  return ordered;
}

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
): void {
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

  const renames = target.renameProperty ? renameOperations(mutations) : new Map<string, RenameReplay>();

  // Pass 2: apply mutations against the now-complete skip set.
  for (const mutation of replayOrder(mutations, renames)) {
    if (!('type' in mutation)) {
      const owners = mutation.writes.map(m => m.entityId).filter(id => !skippedCreateIds.has(id) || hasNewEntity(id));
      if (owners.length && target.renameProperty) {
        try {
          target.renameProperty(owners, mutation.path.from, mutation.path.to);
        } catch (error) {
          // swallow-ok: report and skip the whole rejected group. Plain writes would overwrite a conflicting destination.
          console.warn('[applyMutations] Skipped rename', error);
        }
      }
      continue;
    }
    // Skip dependent edits on a skipped CREATE_ENTITY unless the caller
    // restored its payload via restoreNewEntity before replaying the batch.
    if (
      mutation.type !== 'CREATE_ENTITY' &&
      skippedCreateIds.has(mutation.entityId) &&
      !hasNewEntity(mutation.entityId)
    ) {
      continue;
    }
    switch (mutation.type) {
      case 'SESSION_EDIT':
        // Imported IFC changes cannot replay a host-owned native layout.
        break;
      case 'CREATE_PROPERTY':
      case 'UPDATE_PROPERTY':
        if (mutation.psetName && mutation.propName && mutation.newValue !== undefined) {
          if (mutation.dataType !== undefined) {
            target.setProperty(
              mutation.entityId,
              mutation.psetName,
              mutation.propName,
              mutation.newValue,
              mutation.valueType,
              undefined,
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

      case 'DELETE_PROPERTY_SET':
        if (mutation.psetName) {
          target.deletePropertySet(mutation.entityId, mutation.psetName);
        }
        break;

      case 'DELETE_QUANTITY_SET':
        if (mutation.psetName) {
          target.deleteQuantitySet(mutation.entityId, mutation.psetName);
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
          target.createQuantitySet(
            mutation.entityId,
            mutation.psetName,
            mutation.newValue as unknown as Array<{ name: string; value: number; quantityType: QuantityType; unit?: string }>,
          );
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
          target.createPropertySet(
            mutation.entityId,
            mutation.psetName,
            mutation.newValue as unknown as Array<{ name: string; value: PropertyValue; type?: PropertyValueType; unit?: string; dataType?: string }>,
          );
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
