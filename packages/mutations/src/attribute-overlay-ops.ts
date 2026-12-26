/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Writes of single attribute overrides, for `MutablePropertyView`. */

import type { EntityOverlayStateRefs } from './entity-overlay-ops.js';
import { snapshotAttributeValue } from './snapshot-attribute-value.js';
import { attributeKey, generateMutationId, type AttributeMutation, type Mutation } from './types.js';

/** Set a named attribute override on an entity. */
export function writeAttributeOverlay(
  ctx: Pick<EntityOverlayStateRefs, 'modelId' | 'mutationHistory'>
    & { setAttributeMutation(entityId: number, key: string, mutation: AttributeMutation): void },
  entityId: number, attrName: string, value: string, oldValue: string | undefined, skipHistory: boolean,
): Mutation {
  const storedValue = snapshotAttributeValue(value);
  const storedOldValue = snapshotAttributeValue(oldValue);
  ctx.setAttributeMutation(entityId, attributeKey(entityId, attrName), {
    attribute: attrName, value: storedValue, oldValue: storedOldValue,
  });
  const id = generateMutationId();
  const timestamp = Date.now();
  // Each caller gets its own snapshots so the returned mutation and the journal entry never alias.
  const record = (): Mutation => ({
    id, type: 'UPDATE_ATTRIBUTE', timestamp,
    modelId: ctx.modelId, entityId, attributeName: attrName,
    newValue: snapshotAttributeValue(storedValue),
    oldValue: snapshotAttributeValue(storedOldValue ?? null),
  });
  if (!skipHistory) ctx.mutationHistory.push(record());
  return record();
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
