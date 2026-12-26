/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { OverlaySnapshot } from './cooperative-overlay-access.js';
import { resolveAttributeNames } from './schema-attribute-names.js';
import type { MutablePropertyView } from './mutable-property-view.js';
import type { OverlaySnapshotHistory } from './overlay-snapshot-types.js';
import { record, validateAttributeValue } from './overlay-snapshot-validate.js';
import { sameOverlayValue } from './overlay-value-equality.js';
import { attributeKey, type AttributeMutation, type IfcAttributeValue, type Mutation } from './types.js';

type Layout = (id: number) => readonly string[] | undefined;
type Written = { order: number; value: unknown };

function latestAttributeWrites(journal: readonly Mutation[]): Map<string, Written> {
  const writes = new Map<string, Written>();
  journal.forEach((row, order) => {
    if (!row.undone && row.attributeName && (row.type === 'UPDATE_ATTRIBUTE' || row.type === 'UPDATE_POSITIONAL_ATTRIBUTE')) {
      writes.set(attributeKey(row.entityId, row.attributeName), { order, value: row.newValue });
    }
  });
  return writes;
}

/** For a legacy collision, replay order is evidence only when both effective rows still match their recorded writes. */
function losingNamedRows(
  id: number, named: Iterable<[string, AttributeMutation]>, positional: Map<number, IfcAttributeValue>,
  layout: readonly string[], writes: () => ReadonlyMap<string, Written>,
): Set<string> {
  const remove = new Set<string>();
  for (const [key, row] of named) {
    const slot = layout.indexOf(row.attribute);
    if (!positional.has(slot)) continue;
    const namedWrite = writes().get(key), slotWrite = writes().get(attributeKey(id, `@${slot}`));
    if (!namedWrite || !slotWrite || !sameOverlayValue(namedWrite.value, row.value)
      || !sameOverlayValue(slotWrite.value, positional.get(slot))) {
      throw new TypeError(`Ambiguous named and positional attribute in snapshot: #${id}.${row.attribute}.`);
    }
    if (namedWrite.order > slotWrite.order) positional.delete(slot);
    else remove.add(key);
  }
  return remove;
}

function displacedAttributeIsValid(row: Mutation, layout: ReturnType<Layout>): boolean {
  try {
    const displaced = record(row.displacedAttribute);
    if (Object.keys(displaced).length !== 2 || !Object.hasOwn(displaced, 'value')) return false;
    if (!layout || !row.attributeName) return false;
    if (row.type === 'UPDATE_ATTRIBUTE' && typeof displaced.index === 'number'
      && Number.isSafeInteger(displaced.index) && displaced.index >= 0 && layout[displaced.index] === row.attributeName) {
      validateAttributeValue(displaced.value);
      return true;
    }
    if (row.type !== 'UPDATE_POSITIONAL_ATTRIBUTE' || typeof displaced.name !== 'string' || typeof displaced.value !== 'string') return false;
    const slot = layout.indexOf(displaced.name);
    return slot >= 0 && row.attributeName === `@${slot}`;
  } catch {
    return false;
  }
}

/** Each stack starts at the saved state and replays from its last entry.
 * A retype changes the layout for the inverse writes below it on that stack. */
function historyAttributeLayouts(
  journals: readonly (readonly Mutation[])[],
  history: OverlaySnapshotHistory | undefined,
  finalLayout: Layout,
  layoutForType: (id: number, type: string | null) => ReturnType<Layout>,
): Map<string, ReturnType<Layout>> {
  const result = new Map<string, ReturnType<Layout>>();
  if (!history || !journals.some(journal => journal.some(row => row.displacedAttribute !== undefined))) return result;
  const rows = new Map<string, Mutation>();
  for (const journal of journals) {
    for (const row of journal) rows.set(row.id, row);
  }
  const walk = (stack: readonly string[], undo: boolean) => {
    const layoutByEntity = new Map<number, ReturnType<Layout>>();
    for (let position = stack.length - 1; position >= 0; position--) {
      const row = rows.get(stack[position])!;
      const { entityId } = row;
      if (row.displacedAttribute !== undefined) {
        result.set(row.id, layoutByEntity.has(entityId) ? layoutByEntity.get(entityId) : finalLayout(entityId));
      }
      if (row.type === 'UPDATE_ENTITY_TYPE') {
        const type = undo ? row.oldValue : (row.entityType ?? row.newValue);
        if (typeof type === 'string' && type.length > 0) layoutByEntity.set(entityId, layoutForType(entityId, type));
        else if (undo) layoutByEntity.set(entityId, type == null || type === '' ? layoutForType(entityId, null) : undefined);
      }
    }
  };
  walk(history.undo, true);
  walk(history.redo, false);
  return result;
}

/** Reconcile saved rows in the final layout, and validate inverses in their replay layout. */
export function settleSnapshotAttributes(
  snapshot: OverlaySnapshot,
  draft: () => MutablePropertyView,
  boundLayout: (id: number, type: string | null) => ReturnType<Layout>,
  schema: string | undefined,
  history: OverlaySnapshotHistory | undefined,
): string | undefined {
  const parked = new Map(history?.parked.map((row) => [row.expressId, row.type]));
  const declared = schema === 'IFC4' || schema === 'IFC2X3' || schema === 'IFC4X3' || schema === 'IFC5' ? schema : undefined;
  let view: MutablePropertyView | undefined;
  const layouts = new Map<number, readonly string[] | undefined>();
  const layoutFor: Layout = (id) => {
    if (!layouts.has(id)) {
      const forgottenType = snapshot.forgottenEntityOverlay.get(id)?.typeMutation?.newType ?? parked.get(id);
      const names = forgottenType === undefined
        ? (view ??= draft()).getAttributeSlotNames(id) : resolveAttributeNames(forgottenType, declared);
      layouts.set(id, names);
    }
    return layouts.get(id);
  };

  let activeWrites: Map<string, Written> | undefined;
  const liveWrites = () => activeWrites ??= latestAttributeWrites(snapshot.mutationHistory);
  let repaired = false;
  for (const [id, positional] of snapshot.positionalAttrMutations) {
    const keys = snapshot.attributeKeysByEntity.get(id);
    if (!keys?.size) continue;
    const layout = layoutFor(id);
    if (!layout) throw new TypeError(`Cannot resolve mixed attribute spellings in snapshot for #${id} without its IFC layout.`);
    const before = positional.size;
    const named = [...keys].map((key): [string, AttributeMutation] => [key, snapshot.attributeMutations.get(key)!]);
    const remove = losingNamedRows(id, named, positional, layout, liveWrites);
    for (const key of remove) { keys.delete(key); snapshot.attributeMutations.delete(key); }
    if (positional.size === 0) snapshot.positionalAttrMutations.delete(id);
    if (keys.size === 0) snapshot.attributeKeysByEntity.delete(id);
    repaired ||= remove.size > 0 || before !== positional.size;
  }

  const journals = [snapshot.mutationHistory];
  for (const [id, rows] of snapshot.forgottenEntityOverlay) {
    journals.push(rows.historyEntries);
    if (!rows.positionalAttrs?.size || !rows.attributeEntries.length) continue;
    const layout = layoutFor(id);
    if (!layout) throw new TypeError(`Cannot resolve mixed attribute spellings in snapshot for #${id} without its IFC layout.`);
    let recorded: Map<string, Written> | undefined;
    const before = rows.positionalAttrs.size;
    const remove = losingNamedRows(id, rows.attributeEntries, rows.positionalAttrs, layout, () => recorded ??= latestAttributeWrites(rows.historyEntries));
    rows.attributeEntries = rows.attributeEntries.filter(([key]) => !remove.has(key));
    repaired ||= remove.size > 0 || before !== rows.positionalAttrs.size;
  }

  const historyLayouts = historyAttributeLayouts(journals, history, layoutFor, (id, type) => {
    const classAtStep = type ?? snapshot.newEntities.peek(id)?.type ?? parked.get(id) ?? null;
    return boundLayout(id, classAtStep) ?? (classAtStep ? resolveAttributeNames(classAtStep, declared) : undefined);
  });
  let invalidInverse = false;
  for (const journal of journals) for (const row of journal) {
    if (row.displacedAttribute === undefined) continue;
    const layout = historyLayouts.has(row.id) ? historyLayouts.get(row.id) : layoutFor(row.entityId);
    if (displacedAttributeIsValid(row, layout)) continue;
    delete row.displacedAttribute;
    invalidInverse = true;
  }
  if (invalidInverse) return 'An overlay snapshot has an invalid displaced attribute in its undo history.';
  if (repaired && history) return 'This legacy snapshot recorded overlapping attribute edits without a reliable undo history.';
}
