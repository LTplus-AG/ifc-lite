/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Mutation } from '@ifc-lite/mutations';
import { recordHistories, recordHistory } from './mutation-history-record.js';
import type { MutationGet, MutationSet } from './mutationSlice.editor.js';
import type { MutationSlice } from './mutationSlice.types.js';

/**
 * Enters edits into history, one store update each or, while `editTogether`
 * runs, all of them in one update when it ends. Only the history waits: each
 * edit is checked and written to its model at once, as always.
 */
export function historyRecorder(set: MutationSet, get: MutationGet): {
  record: (modelId: string, mutation: Mutation) => void;
  editTogether: MutationSlice['editTogether'];
} {
  let held: Map<string, Mutation[]> | null = null;
  return {
    record: (modelId, mutation) => {
      if (!held) {
        set((state) => recordHistory(state, modelId, [mutation]));
        return;
      }
      const edits = held.get(modelId);
      if (edits) edits.push(mutation);
      else held.set(modelId, [mutation]);
    },
    editTogether: (action) => {
      // In a shared room each edit is sent as it is made, and what sends it may read the history.
      if (held || get().collabSession) return action();
      const edits = held = new Map<string, Mutation[]>();
      try {
        return action();
      } finally {
        held = null;
        // Also when the action throws: what it wrote until then is written, and has to be undoable.
        if (edits.size > 0) set((state) => recordHistories(state, edits));
      }
    },
  };
}
