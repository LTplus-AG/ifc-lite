/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Mutation } from '@ifc-lite/mutations';
import { recordHistory } from './mutation-history-record.js';
import type { MutationGet, MutationSet } from './mutationSlice.editor.js';
import type { MutationSlice } from './mutationSlice.types.js';

/** Edits of one model that are written but not in history yet. */
interface Held { modelId: string; edits: Mutation[] }

/**
 * Enters edits into history, one store update each or, while `editTogether`
 * runs, all of them in one update when it ends. Only the history waits: each
 * edit is checked and written to its model at once, as always.
 */
export function historyRecorder(set: MutationSet, get: MutationGet): Pick<MutationSlice, 'editTogether' | 'editSeparately'> & {
  record: (modelId: string, mutation: Mutation) => void;
} {
  let held: Held | null = null;
  const enter = (modelId: string, edits: readonly Mutation[]) => {
    if (edits.length > 0) set((state) => recordHistory(state, modelId, edits));
  };
  const enterHeld = () => {
    const waiting = held;
    if (!waiting) return;
    const { modelId, edits } = waiting;
    waiting.edits = [];
    held = null; // An edit a store subscriber makes now enters by itself.
    try {
      enter(modelId, edits);
    } finally {
      held = waiting;
    }
  };
  const run = <T>(action: () => T, together: boolean): T => {
    // An action inside another one starts from a complete history and leaves one behind.
    enterHeld();
    const outer = held;
    const own: Held | null = together ? { modelId: '', edits: [] } : null;
    held = own;
    try {
      return action();
    } finally {
      held = outer;
      // Also when the action throws: what it wrote until then is written, and has to be undoable.
      if (own) enter(own.modelId, own.edits);
    }
  };
  return {
    record: (modelId, mutation) => {
      if (!held) {
        enter(modelId, [mutation]);
        return;
      }
      // One model at a time, so change sets and undo keep the order in which the edits were made.
      if (held.modelId !== modelId) {
        enterHeld();
        held.modelId = modelId;
      }
      held.edits.push(mutation);
    },
    // In a shared room each edit is sent as it is made, and what sends it may read the history.
    editTogether: (action) => run(action, !get().collabSession),
    editSeparately: (action) => run(action, false),
  };
}
