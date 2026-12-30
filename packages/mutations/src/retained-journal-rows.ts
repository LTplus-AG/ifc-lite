/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Journal rows that a replay keeps without repeating the edit itself. */
import { historyRow } from './indexed-mutation-history.js';
import { generateMutationId, type Mutation, type NewEntity } from './types.js';

/** A retained deletion keeps its local ID unless a journal row, even an undone one, already owns it. */
export function retainedDeletion(history: Mutation[], row: Mutation, modelId: string): Mutation {
  const local = row.modelId === modelId && typeof row.id === 'string' && row.id.length > 0;
  const id = local && !historyRow(history, row.id) ? row.id : generateMutationId();
  return { ...row, id, modelId };
}

/** Put a restored entity's creation at its journal position without writing the entity again. */
export function recordRestoredCreation(history: Mutation[], mutation: Mutation, entity: NewEntity | undefined, modelId: string): boolean {
  if (!entity?.creationId || entity.creationId !== mutation.id) return false;
  if (!historyRow(history, mutation.id)) {
    history.push({ id: mutation.id, type: 'CREATE_ENTITY', timestamp: mutation.timestamp, modelId,
      entityId: entity.expressId, attributeName: entity.type });
  }
  return true;
}
