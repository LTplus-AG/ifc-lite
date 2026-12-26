// SPDX-License-Identifier: MPL-2.0
import { historyForEntity, historyRow } from './indexed-mutation-history.js';
import type { Mutation, NewEntity } from './types.js';

/** Put a restored entity's creation at its journal position without writing the entity again. */
export function recordRestoredCreation(
  history: Mutation[], mutation: Mutation, entity: NewEntity | undefined, modelId: string, uniqueCreation: boolean,
): boolean {
  if (!entity || typeof mutation.id !== 'string' || !mutation.id) return false;
  if (entity.creationId === undefined) {
    // Older relationship payloads have no provenance token. Use a single,
    // class-matched row to recover attachment order without assigning a token.
    const relation = 'IFCRELDEFINESBYPROPERTIES';
    if (!uniqueCreation || entity.type.toUpperCase() !== relation
      || typeof mutation.attributeName !== 'string' || mutation.attributeName.toUpperCase() !== relation) return false;
    if (historyForEntity(history, entity.expressId).some(row => row.type === 'CREATE_ENTITY' && row.id !== mutation.id)) return false;
  } else if (entity.creationId !== mutation.id) {
    return false;
  }
  const existing = historyRow(history, mutation.id);
  if (existing) return existing.type === 'CREATE_ENTITY' && existing.entityId === entity.expressId;
  history.push({ id: mutation.id, type: 'CREATE_ENTITY', timestamp: mutation.timestamp, modelId,
    entityId: entity.expressId, attributeName: entity.type });
  return true;
}
