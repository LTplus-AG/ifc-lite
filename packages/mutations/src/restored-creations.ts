/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Mutation, NewEntity } from './types.js';

/**
 * The creation a restored entity takes from a journal (#15365). A body with a
 * `creationId` keeps it, so only that row matches. An older payload has none:
 * it takes the only creation row of its express id, unless that row records
 * another class. With several rows nothing says which one it is, and the body
 * stays without a creation, as one that existed before the journal.
 */
export function restoredCreations(mutations: readonly Mutation[]): (row: Mutation, entity: NewEntity | undefined) => NewEntity | undefined {
  const rows = new Map<number, number>();
  for (const { type, entityId, undone } of mutations) {
    if (type === 'CREATE_ENTITY' && !undone) rows.set(entityId, (rows.get(entityId) ?? 0) + 1);
  }
  return (row, entity) => {
    if (!entity || entity.creationId || rows.get(row.entityId) !== 1) return entity;
    const { expressId, type } = entity;
    if ((row.attributeName ?? type).trim().toUpperCase() !== type.trim().toUpperCase()) return entity;
    return { expressId, type, attributes: [], creationId: row.id };
  };
}
