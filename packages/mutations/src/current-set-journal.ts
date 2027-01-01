/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { overlayRowKey } from './overlay-row-key.js';
import type { SetRenameContext } from './set-rename-edits.js';
import type { Mutation } from './types.js';

type Members = Pick<SetRenameContext, 'propertyKeysByEntity' | 'quantityKeysByEntity'
  | 'propertyMutations' | 'quantityMutations' | 'propertyTargets' | 'quantityTargets'>;

/** Only redirect historical addresses for rows actually moved by a record rename.
 * Effective changes omit unit-only edits and explicit writes of the saved value.
 * Replay and undo continue to read the original journal (#15089). */
export function currentSetJournal(state: Members, rows: Mutation[], owner?: number): Mutation[] {
  const moved = new Map<string, string>();
  for (const kind of ['property', 'quantity'] as const) {
    const keys = kind === 'property' ? state.propertyKeysByEntity : state.quantityKeysByEntity;
    const edits = kind === 'property' ? state.propertyMutations : state.quantityMutations;
    const targets = kind === 'property' ? state.propertyTargets : state.quantityTargets;
    for (const id of owner === undefined ? keys.keys() : [owner]) {
      for (const key of keys.get(id) ?? []) {
        const sources = edits.get(key)?.setRenameSources;
        if (!sources) continue;
        const target = targets.get(key);
        if (!target) continue;
        for (const source of sources) {
          const prior = overlayRowKey(id, source, target[1]);
          if (!edits.has(prior)) moved.set(kind + prior, target[0]);
        }
      }
    }
  }
  if (!moved.size) return rows;
  return rows.map(row => {
    if (row.psetName === undefined || !row.propName || row.setGlobalId !== undefined) return row;
    const kind = row.type.endsWith('_PROPERTY') ? 'property' : row.type.endsWith('_QUANTITY') ? 'quantity' : undefined;
    if (!kind) return row;
    const name = moved.get(kind + overlayRowKey(row.entityId, row.psetName, row.propName));
    return name !== undefined ? { ...row, psetName: name } : row;
  });
}
