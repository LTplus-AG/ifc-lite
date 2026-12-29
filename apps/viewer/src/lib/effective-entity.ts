/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { recordSchemaOf } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { resolveEffectiveEntityRecord, type IfcDataStore } from '@ifc-lite/parser';

export interface EffectiveEntity {
  type: string;
  attributes: unknown[];
}

/** One entity as the current session holds it: deleted reads as null, edits applied. */
export function readEffectiveEntity(
  source: Pick<IfcDataStore, 'getEntity'> & Partial<Pick<IfcDataStore, 'schemaVersion' | 'sharedFile'>>,
  entityId: number,
  view?: MutablePropertyView | null,
): EffectiveEntity | null {
  if (view?.isDeleted?.(entityId)) return null;
  const created = view?.readNewEntity?.(entityId) ?? view?.getNewEntity?.(entityId) ?? null;
  const base = created ?? source.getEntity(entityId);
  return base && withSessionEdits(source, entityId, base, view);
}

/** `base` with the session's edits of it applied, whether or not the session deleted the entity since. */
export function withSessionEdits(
  source: Partial<Pick<IfcDataStore, 'schemaVersion'>>,
  entityId: number,
  base: EffectiveEntity,
  view?: MutablePropertyView | null,
): EffectiveEntity {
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
    recordSchemaOf(source),
  );
  return { type: resolved.type, attributes: resolved.attributes };
}
