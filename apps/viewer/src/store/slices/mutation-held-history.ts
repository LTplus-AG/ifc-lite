/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Mutation } from '@ifc-lite/mutations';
import { recordHistories, recordHistory, type HistoryEdit } from './mutation-history-record.js';
import type { MutationGet, MutationSet } from './mutationSlice.editor.js';
import type { MutationSlice } from './mutationSlice.types.js';

/** The running `editTogether`: its store, and the edits it wrote that are not in history yet. */
let held: { get: MutationGet; edits: HistoryEdit[] } | null = null;

/**
 * Refuse to start code that reads history as it goes while edits wait outside
 * it. It would take them for unwritten: miss its own edits, or accept a review
 * that they made stale.
 */
export function assertHistoryComplete(): void {
  if (held) throw new Error('A transaction or another editTogether cannot run inside editTogether');
}

/**
 * Enters edits into history, one store update each or, while `editTogether`
 * runs, all of them in one update when it ends. Only the history waits: each
 * edit is checked and written to its model at once, as always.
 */
export function historyRecorder(set: MutationSet, get: MutationGet): Pick<MutationSlice, 'editTogether'> & {
  record: (modelId: string, mutation: Mutation) => void;
} {
  return {
    record: (modelId, mutation) => {
      if (held?.get === get) held.edits.push({ modelId, mutation });
      else set((state) => recordHistory(state, modelId, [mutation]));
    },
    editTogether: (action) => {
      assertHistoryComplete();
      // In a shared room each edit is sent as it is made, and what sends it may read the history.
      if (get().collabSession) return action();
      const edits: HistoryEdit[] = [];
      held = { get, edits };
      try {
        return action();
      } finally {
        held = null;
        // Also when the action throws: what it wrote until then is written, and has to be undoable.
        if (edits.length > 0) set((state) => recordHistories(state, edits));
      }
    },
  };
}
