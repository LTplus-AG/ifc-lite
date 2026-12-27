/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { listOrderBefore } from './list-edit-order.js';
import type { OverlaySnapshot } from './cooperative-overlay-access.js';
import { resolveAttributeNames } from './schema-attribute-names.js';
import type { MutablePropertyView } from './mutable-property-view.js';
import type { OverlaySnapshotHistory } from './overlay-snapshot-types.js';
import { record, validateAttributeValue } from './overlay-snapshot-validate.js';
import { sameOverlayValue } from './overlay-value-equality.js';
import { attributeKey, type AttributeMutation, type IfcAttributeValue, type Mutation } from './types.js';

type AttributeNames = readonly string[] | undefined;
type Layout = (id: number) => AttributeNames;
type LayoutForType = (id: number, type: string | null) => AttributeNames;
type Written = { order: number; value: unknown };
type AttributeWrites = Record<'UPDATE_ATTRIBUTE' | 'UPDATE_POSITIONAL_ATTRIBUTE', Map<string, Written>>;
type LegacyMode = 'reconcile' | 'retain' | null;

function latestAttributeWrites(journal: readonly Mutation[]): AttributeWrites {
  const writes: AttributeWrites = { UPDATE_ATTRIBUTE: new Map(), UPDATE_POSITIONAL_ATTRIBUTE: new Map() };
  journal.forEach((row, order) => {
    if (!row.undone && row.attributeName && (row.type === 'UPDATE_ATTRIBUTE' || row.type === 'UPDATE_POSITIONAL_ATTRIBUTE')) {
      writes[row.type].set(attributeKey(row.entityId, row.attributeName), { order, value: row.newValue });
    }
  });
  return writes;
}

/** Legacy snapshots can have two active spellings. Repair only when the rows
 * and journal agree and there is no intervening class or host history to preserve. */
function legacyRows(
  id: number, named: Iterable<[string, AttributeMutation]>, positional: Map<number, IfcAttributeValue>,
  layout: AttributeNames, canReconcile: boolean, writes: () => AttributeWrites,
): { remove: Set<string>; retained: boolean } {
  const remove = new Set<string>();
  let retained = false;
  for (const [key, row] of named) {
    if (!layout) { retained = true; continue; }
    const slot = layout.indexOf(row.attribute);
    if (!positional.has(slot)) continue;
    if (!canReconcile) { retained = true; continue; }
    const history = writes();
    const namedWrite = history.UPDATE_ATTRIBUTE.get(key);
    const slotWrite = history.UPDATE_POSITIONAL_ATTRIBUTE.get(attributeKey(id, `@${slot}`));
    if (!namedWrite || !slotWrite || !sameOverlayValue(namedWrite.value, row.value)
      || !sameOverlayValue(slotWrite.value, positional.get(slot))) {
      retained = true;
      continue;
    }
    if (namedWrite.order > slotWrite.order) {
      Object.assign(row, listOrderBefore(undefined, positional.get(slot)));
      positional.delete(slot);
    } else remove.add(key);
  }
  return { remove, retained };
}

function displacedAttributeIsValid(row: Mutation, layout: AttributeNames): boolean {
  try {
    const displaced = record(row.displacedAttribute);
    const prior = row.type === 'UPDATE_POSITIONAL_ATTRIBUTE' && Object.hasOwn(displaced, 'oldValue');
    if (prior && typeof displaced.oldValue !== 'string') return false;
    if (Object.keys(displaced).length !== (prior ? 3 : 2) || !Object.hasOwn(displaced, 'value')) return false;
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
  layoutForType: LayoutForType,
): Map<string, AttributeNames> {
  const result = new Map<string, AttributeNames>();
  if (!history || !journals.some(journal => journal.some(row => row.displacedAttribute !== undefined))) return result;
  const rows = new Map<string, Mutation>();
  for (const journal of journals) {
    for (const row of journal) rows.set(row.id, row);
  }
  const walk = (stack: readonly string[], undo: boolean) => {
    const layoutByEntity = new Map<number, AttributeNames>();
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
  boundLayout: LayoutForType,
  schema: string | undefined,
  history: OverlaySnapshotHistory | undefined,
  legacy: LegacyMode,
): { invalidHistory: boolean; retainedLegacy: boolean } {
  const parked = new Map(history?.parked.map((row) => [row.expressId, row.type]));
  const declared = schema === 'IFC4' || schema === 'IFC2X3' || schema === 'IFC4X3' || schema === 'IFC5' ? schema : undefined;
  const forgottenClasses = new Map<number, string>();
  for (const [id, rows] of snapshot.forgottenEntityOverlay) {
    const creation = rows.historyEntries.find(row => row.type === 'CREATE_ENTITY' && row.entityId === id);
    if (creation?.attributeName) forgottenClasses.set(id, creation.attributeName);
  }
  const createdClass = (id: number) => snapshot.newEntities.peek(id)?.type ?? parked.get(id) ?? forgottenClasses.get(id);
  const layoutForType: LayoutForType = (id, type) => {
    const classAtStep = type ?? createdClass(id) ?? null;
    return boundLayout(id, classAtStep) ?? (classAtStep ? resolveAttributeNames(classAtStep, declared) : undefined);
  };
  let view: MutablePropertyView | undefined;
  const layouts = new Map<number, readonly string[] | undefined>();
  const layoutFor: Layout = (id) => {
    if (!layouts.has(id)) {
      const forgottenType = snapshot.forgottenEntityOverlay.get(id)?.typeMutation?.newType ?? parked.get(id) ?? forgottenClasses.get(id);
      const names = forgottenType === undefined
        ? (view ??= draft()).getAttributeSlotNames(id) : layoutForType(id, forgottenType);
      layouts.set(id, names);
    }
    return layouts.get(id);
  };

  const journals = [snapshot.mutationHistory, ...Array.from(snapshot.forgottenEntityOverlay.values(), rows => rows.historyEntries)];
  let retainedLegacy = false;
  if (legacy) {
    const retyped = new Set<number>();
    for (const journal of journals) for (const row of journal) {
      if (row.type === 'UPDATE_ENTITY_TYPE') retyped.add(row.entityId);
    }
    const canReconcile = (id: number) => legacy === 'reconcile' && !retyped.has(id);
    let activeWrites: AttributeWrites | undefined;
    const liveWrites = () => activeWrites ??= latestAttributeWrites(snapshot.mutationHistory);
    for (const [id, positional] of snapshot.positionalAttrMutations) {
      const keys = snapshot.attributeKeysByEntity.get(id);
      if (!keys?.size) continue;
      const named = [...keys].map((key): [string, AttributeMutation] => [key, snapshot.attributeMutations.get(key)!]);
      const result = legacyRows(id, named, positional, layoutFor(id), canReconcile(id) && !snapshot.typeMutations.has(id), liveWrites);
      for (const key of result.remove) { keys.delete(key); snapshot.attributeMutations.delete(key); }
      if (positional.size === 0) snapshot.positionalAttrMutations.delete(id);
      if (keys.size === 0) snapshot.attributeKeysByEntity.delete(id);
      retainedLegacy ||= result.retained;
    }
    for (const [id, rows] of snapshot.forgottenEntityOverlay) {
      if (!rows.positionalAttrs?.size || !rows.attributeEntries.length) continue;
      let recorded: AttributeWrites | undefined;
      const result = legacyRows(id, rows.attributeEntries, rows.positionalAttrs, layoutFor(id),
        canReconcile(id) && rows.typeMutation === null, () => recorded ??= latestAttributeWrites(rows.historyEntries));
      rows.attributeEntries = rows.attributeEntries.filter(([key]) => !result.remove.has(key));
      retainedLegacy ||= result.retained;
    }
  }

  const historyLayouts = historyAttributeLayouts(journals, history, layoutFor, layoutForType);
  let invalidInverse = false;
  for (const journal of journals) for (const row of journal) {
    if (row.displacedAttribute === undefined) continue;
    const layout = historyLayouts.has(row.id) ? historyLayouts.get(row.id) : layoutFor(row.entityId);
    if (displacedAttributeIsValid(row, layout)) continue;
    delete row.displacedAttribute;
    // Detached journal metadata cannot make the remaining host steps unsafe.
    invalidInverse ||= historyLayouts.has(row.id);
  }
  return { invalidHistory: invalidInverse, retainedLegacy };
}
