/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isStepString, stepAttributeText } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { effectiveSlotValue, type EffectiveEntityRecord, resolveEffectiveEntityRecord, type IfcDataStore } from '@ifc-lite/parser';

export interface EffectiveEntity {
  type: string;
  attributes: unknown[];
}

/** An authored attribute as text; `''` when it is unset (`$`), derived (`*`) or not text. */
export function effectiveText(value: unknown): string {
  if (isStepString(value)) return value.literal;
  const text = typeof value === 'string' ? value.trim() : '';
  return text === '*' ? '' : stepAttributeText(text);
}

/** The text a created entity's named attribute is exported with. */
export function effectiveRecordText(record: EffectiveEntityRecord, name: string): string {
  return effectiveText(effectiveSlotValue(record, record.names.indexOf(name)));
}

/** One entity as the current session holds it: deleted reads as null, edits applied. */
export function readEffectiveEntity(
  source: Pick<IfcDataStore, 'getEntity'> & Partial<Pick<IfcDataStore, 'schemaVersion'>>,
  entityId: number,
  view?: MutablePropertyView | null,
): EffectiveEntity | null {
  if (view?.isDeleted?.(entityId)) return null;
  const created = view?.readNewEntity?.(entityId) ?? view?.getNewEntity?.(entityId) ?? null;
  const base = created ?? source.getEntity(entityId);
  if (!base) return null;
  if (!view) return base;
  const retype = view.getEntityTypeMutation?.(entityId)?.newType;
  const named = view.getAttributeMutationsForEntity?.(entityId) ?? [];
  const positional = view.getPositionalMutationsForEntity?.(entityId);
  if (!retype && named.length === 0 && (!positional || positional.size === 0)) {
    return base;
  }
  const resolved = resolveEffectiveEntityRecord(
    base,
    {
      retype,
      named: named.map(({ name, value }) => [name, value] as const),
      positional: positional ?? [],
    },
    source.schemaVersion,
  );
  return { type: resolved.type, attributes: resolved.attributes };
}
