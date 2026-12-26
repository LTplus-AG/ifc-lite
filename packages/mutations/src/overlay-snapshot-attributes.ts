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

type AttributeNames = readonly string[] | undefined;
type Layout = (id: number) => AttributeNames;
type LayoutForType = (id: number, type: string | null) => AttributeNames;
type Written = { order: number; value: unknown; layout: AttributeNames };

function recordedAttributeWrites(journal: readonly Mutation[], layoutForType: LayoutForType) {
  const active = new Map<string, Written>(), observed = new Map<string, Written>();
  const atStep = new Map<number, AttributeNames>();
  journal.forEach((row, order) => {
    const { entityId, attributeName } = row;
    if (row.type === 'UPDATE_ENTITY_TYPE' && !row.undone) {
      const type = row.entityType ?? row.newValue;
      atStep.set(entityId, typeof type === 'string' ? layoutForType(entityId, type) : undefined);
    }
    if (!attributeName || (row.type !== 'UPDATE_ATTRIBUTE' && row.type !== 'UPDATE_POSITIONAL_ATTRIBUTE')) return;
    if (!atStep.has(entityId)) atStep.set(entityId, layoutForType(entityId, null));
    const layout = atStep.get(entityId), key = attributeKey(entityId, attributeName);
    if (!row.undone) active.set(key, { order, value: row.newValue, layout });
    const value = row.undone ? row.oldValue : row.newValue;
    if (value === undefined || (row.undone && value === null && !row.oldValueCleared)) observed.delete(key);
    else observed.set(key, { order, value, layout });
  });
  return { active, observed };
}

/** Reconcile legacy duplicates only when the writes addressed the same slot before the final retype. */
function losingNamedRows(
  id: number, named: Iterable<[string, AttributeMutation]>, positional: Map<number, IfcAttributeValue>,
  layout: readonly string[], writes: () => ReturnType<typeof recordedAttributeWrites>,
): Set<string> {
  const remove = new Set<string>();
  for (const [key, row] of named) {
    const slot = layout.indexOf(row.attribute);
    if (!positional.has(slot)) continue;
    const slotKey = attributeKey(id, `@${slot}`), positionalValue = positional.get(slot);
    const { active, observed } = writes();
    const namedEdit = observed.get(key), slotEdit = observed.get(slotKey);
    if (namedEdit && slotEdit && sameOverlayValue(namedEdit.value, row.value) && sameOverlayValue(slotEdit.value, positionalValue)) {
      const latest = namedEdit.order > slotEdit.order ? namedEdit : slotEdit;
      if (latest.layout && latest.layout[slot] !== row.attribute) continue;
    }
    const namedWrite = active.get(key), slotWrite = active.get(slotKey);
    if (!namedWrite || !slotWrite || !sameOverlayValue(namedWrite.value, row.value)
      || !sameOverlayValue(slotWrite.value, positionalValue)) {
      throw new TypeError(`Ambiguous named and positional attribute in snapshot: #${id}.${row.attribute}.`);
    }
    if (namedWrite.order > slotWrite.order) positional.delete(slot);
    else remove.add(key);
  }
  return remove;
}

function displacedAttributeIsValid(row: Mutation, layout: AttributeNames): boolean {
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
): string | undefined {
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

  let activeWrites: ReturnType<typeof recordedAttributeWrites> | undefined;
  const liveWrites = () => activeWrites ??= recordedAttributeWrites(snapshot.mutationHistory, layoutForType);
  let repaired = false;
  for (const [id, positional] of snapshot.positionalAttrMutations) {
    const keys = snapshot.attributeKeysByEntity.get(id);
    if (!keys?.size) continue;
    const layout = layoutFor(id);
    if (!layout) continue;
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
    if (!layout) continue;
    let recorded: ReturnType<typeof recordedAttributeWrites> | undefined;
    const before = rows.positionalAttrs.size;
    const remove = losingNamedRows(id, rows.attributeEntries, rows.positionalAttrs, layout, () => recorded ??= recordedAttributeWrites(rows.historyEntries, layoutForType));
    rows.attributeEntries = rows.attributeEntries.filter(([key]) => !remove.has(key));
    repaired ||= remove.size > 0 || before !== rows.positionalAttrs.size;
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
  if (invalidInverse) return 'An overlay snapshot has an invalid displaced attribute in its undo history.';
  if (repaired && history) return 'This legacy snapshot recorded overlapping attribute edits without a reliable undo history.';
}
