/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Writes of single attribute overrides, for `MutablePropertyView`. */

import { resolveAttributeNames } from './schema-attribute-names.js';
import { copyOrder, listOrderBefore } from './list-edit-order.js';
import { beforeChoice, clearClassChoice } from './predefined-type.js';
import { sourceEntityRef } from './source-entity-index.js';
import type { EntityOverlayStateRefs } from './entity-overlay-ops.js';
import { snapshotAttributeValue } from './snapshot-attribute-value.js';
import { attributeKey, generateMutationId, type AttributeMutation, type Mutation, type MutationStoreShape } from './types.js';

/** Resolve only a known IFC layout when the model's schema is known. Without a bound store, slots stay independent. */
export function attributeLayout(store: MutationStoreShape | undefined, id: number, editedType: string | null): readonly string[] | undefined {
  if (!store) return undefined;
  const type = editedType ?? (sourceEntityRef(store, id)?.type ?? store.entities?.getTypeName?.(id));
  const schema = store.schemaVersion;
  return type ? resolveAttributeNames(type, schema === 'IFC2X3' || schema === 'IFC4' || schema === 'IFC4X3' || schema === 'IFC5' ? schema : undefined) : undefined;
}

/** Set a named attribute override on an entity. */
export function writeAttributeOverlay(
  ctx: Pick<EntityOverlayStateRefs, 'modelId' | 'mutationHistory' | 'positionalAttrMutations' | 'markAttributeChanged' | 'indexAttributeOverride' | 'attributeMutations' | 'typeMutations'>
    & { setAttributeMutation(entityId: number, key: string, mutation: AttributeMutation): void },
  entityId: number, attrName: string, value: string, oldValue: string | undefined, skipHistory: boolean, slot?: number, undo?: Mutation,
): Mutation {
  const storedValue = snapshotAttributeValue(value);
  const key = attributeKey(entityId, attrName);
  const previous = ctx.attributeMutations.get(key);
  const before = attrName === 'PredefinedType' ? beforeChoice(ctx, entityId) : undefined;
  // Net changes compare with the file, while undo goes back just one edit.
  const baseValue = previous ? previous.oldValue : oldValue;
  const displaced = slot === undefined ? undefined : ctx.positionalAttrMutations.get(entityId)?.get(slot);
  const hadOverride = previous !== undefined || (slot !== undefined && displaced !== undefined) || Boolean(before?.type?.predefinedType);
  if (slot !== undefined && displaced !== undefined) removePositionalAttributeOverlay(ctx, entityId, slot);
  if (before) clearClassChoice(ctx, entityId);
  ctx.setAttributeMutation(entityId, key, {
    attribute: attrName, value: storedValue, oldValue: snapshotAttributeValue(baseValue),
    ...listOrderBefore(previous, displaced, undo),
  });
  const id = generateMutationId();
  const timestamp = Date.now();
  // Each caller gets its own snapshots so the returned mutation and the journal entry never alias.
  const record = (): Mutation => ({
    id, type: 'UPDATE_ATTRIBUTE', timestamp,
    modelId: ctx.modelId, entityId, attributeName: attrName,
    ...copyOrder(previous),
    ...(before && { predefinedBefore: snapshotAttributeValue(before) }),
    newValue: snapshotAttributeValue(storedValue),
    oldValue: snapshotAttributeValue(previous?.value ?? before?.type?.predefinedType ?? oldValue ?? null),
    ...(!hadOverride ? { oldFromFile: true as const } : {}),
    ...(slot !== undefined && displaced !== undefined ? { displacedAttribute: { index: slot, value: snapshotAttributeValue(displaced) } } : {}),
  });
  if (!skipHistory) ctx.mutationHistory.push(record());
  return record();
}

/** Whether the edit to remove, of slot `index` or else of the name, is not there but PredefinedType has the
 * other spelling. That one has its own removal, and stays, as a value carried by a class change does.
 * A choice of the class itself may have replaced the edit, which is then removed from the journal (#15380). */
export function holdsOtherSpelling(
  ctx: Pick<EntityOverlayStateRefs, 'attributeMutations' | 'positionalAttrMutations' | 'typeMutations'>,
  entityId: number, index: number | undefined, names: readonly string[] | undefined,
): boolean {
  if (index === undefined) {
    return !ctx.attributeMutations.has(attributeKey(entityId, 'PredefinedType'))
      && ctx.positionalAttrMutations.get(entityId)?.has(names?.indexOf('PredefinedType') ?? -1) === true;
  }
  if (names?.[index] !== 'PredefinedType' || ctx.positionalAttrMutations.get(entityId)?.has(index)) return false;
  const type = ctx.typeMutations.get(entityId);
  return !type?.predefinedType && (type !== undefined || ctx.attributeMutations.has(attributeKey(entityId, 'PredefinedType')));
}

/** Remove a positional override, so that the file's own argument shows again. */
export function removePositionalAttributeOverlay(
  ctx: Pick<EntityOverlayStateRefs, 'positionalAttrMutations' | 'markAttributeChanged' | 'indexAttributeOverride'>,
  entityId: number, index: number,
): void {
  const entityMap = ctx.positionalAttrMutations.get(entityId);
  if (!entityMap) return;
  if (entityMap.delete(index)) ctx.markAttributeChanged(entityId, index);
  if (entityMap.size === 0) ctx.positionalAttrMutations.delete(entityId);
  ctx.indexAttributeOverride(entityId);
}
