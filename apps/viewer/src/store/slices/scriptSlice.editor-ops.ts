/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ensureScriptEditorOpsRuntime, getScriptEditorOps } from '@/store/slices/scriptEditorOps.entry';
import type { ScriptSlice } from './scriptSlice.js';

type ScriptSliceSet = (partial: Partial<ScriptSlice> | ((state: ScriptSlice) => Partial<ScriptSlice>)) => void;
type ScriptSliceGet = () => ScriptSlice;

type ScriptEditorOpsActionKey =
  | 'setScriptCursorContext'
  | 'registerScriptEditorApplyAdapter'
  | 'applyScriptEditOps'
  | 'replaceScriptContentFallback'
  | 'beginAssistantScriptTurn'
  | 'commitAssistantScriptTurn'
  | 'rollbackAssistantScriptTurn'
  | 'resetScriptEditorForNewChat'
  | 'setScriptHistoryState'
  | 'undoScriptEditor'
  | 'redoScriptEditor';

export function createScriptEditorOpsActions(
  set: ScriptSliceSet,
  get: ScriptSliceGet,
): Pick<ScriptSlice, ScriptEditorOpsActionKey> {
  return {
    setScriptCursorContext: (scriptEditorSelection) => set({ scriptEditorSelection }),

    registerScriptEditorApplyAdapter: (scriptEditorApplyAdapter) => set({ scriptEditorApplyAdapter }),

    applyScriptEditOps: (ops, options) => {
      const runtime = getScriptEditorOps();
      if (!runtime) {
        void ensureScriptEditorOpsRuntime().catch((error: unknown) => {
          console.warn('[scriptSlice] Failed to load script editor operations runtime:', error);
        });
        return {
          ok: false,
          error: 'Script editor operations runtime is not loaded yet.',
          appliedOpIds: [],
          status: 'semantic_error',
        };
      }
      const state = get();
      const result = runtime.applyScriptEditOperations({
        content: state.scriptEditorContent,
        selection: state.scriptEditorSelection,
        revision: state.scriptEditorRevision,
        operations: ops,
        priorAcceptedOps: options?.priorAcceptedOps,
        acceptedBaseRevision: options?.acceptedBaseRevision,
        baseContentSnapshot: options?.baseContentSnapshot,
        intent: options?.intent,
      });

      if (!result.ok) {
        return {
          ok: false,
          error: result.error,
          appliedOpIds: [],
          status: result.status,
          diagnostic: result.diagnostic,
        };
      }

      const appliedSet = new Set(state.scriptAppliedOpIds);
      result.appliedOpIds.forEach((id) => appliedSet.add(id));
      state.scriptEditorApplyAdapter?.apply(result.content, result.selection, {
        userEvent: 'assistant-turn',
        changes: result.changes,
      });
      set({
        scriptEditorContent: result.content,
        scriptEditorSelection: result.selection,
        scriptEditorRevision: result.revision,
        scriptEditorDirty: true,
        scriptAppliedOpIds: appliedSet,
      });
      return { ok: true, appliedOpIds: result.appliedOpIds, status: result.status };
    },

    replaceScriptContentFallback: (scriptEditorContent, options) => {
      const runtime = getScriptEditorOps();
      if (!runtime) {
        void ensureScriptEditorOpsRuntime().catch((error: unknown) => {
          console.warn('[scriptSlice] Failed to load script editor operations runtime:', error);
        });
        return {
          ok: false,
          error: 'Script editor operations runtime is not loaded yet.',
          appliedOpIds: [],
          status: 'semantic_error',
        };
      }
      const state = get();
      const replacementCheck = runtime.validateScriptReplacementCandidate({
        previousContent: state.scriptEditorContent,
        candidateContent: scriptEditorContent,
        intent: options?.intent ?? 'create',
        source: options?.source ?? 'code_block_fallback',
      });
      if (!replacementCheck.ok) {
        return {
          ok: false,
          error: replacementCheck.diagnostic?.message,
          appliedOpIds: [],
          status: 'semantic_error',
          diagnostic: replacementCheck.diagnostic,
        };
      }

      const nextRevision = state.scriptEditorRevision + 1;
      const selection = { from: scriptEditorContent.length, to: scriptEditorContent.length };
      state.scriptEditorApplyAdapter?.apply(scriptEditorContent, selection, { userEvent: 'assistant-turn' });
      set({
        scriptEditorContent,
        scriptEditorDirty: true,
        scriptEditorRevision: nextRevision,
        scriptEditorSelection: selection,
        scriptAppliedOpIds: new Set(),
      });
      return { ok: true, appliedOpIds: [], status: 'ok' };
    },

    beginAssistantScriptTurn: () => {
      const state = get();
      set({
        scriptAssistantTurnSnapshot: {
          content: state.scriptEditorContent,
          selection: state.scriptEditorSelection,
        },
      });
    },

    commitAssistantScriptTurn: () => {
      set({ scriptAssistantTurnSnapshot: null });
    },

    rollbackAssistantScriptTurn: () => {
      const state = get();
      const snapshot = state.scriptAssistantTurnSnapshot;
      if (!snapshot) return;
      state.scriptEditorApplyAdapter?.apply(snapshot.content, snapshot.selection, { userEvent: 'assistant-turn' });
      set({
        scriptEditorContent: snapshot.content,
        scriptEditorSelection: snapshot.selection,
        // Restore content, never the revision number: a client may hold a revision
        // issued during the turn, and reusing it would let that edit hit this source.
        scriptEditorRevision: state.scriptEditorRevision + 1,
        scriptEditorDirty: true,
        scriptAppliedOpIds: new Set(),
        scriptAssistantTurnSnapshot: null,
      });
    },

    resetScriptEditorForNewChat: () => {
      const state = get();
      const scriptEditorContent = '';
      const scriptEditorSelection = { from: 0, to: 0 };
      state.scriptEditorApplyAdapter?.apply(scriptEditorContent, scriptEditorSelection, {
        userEvent: 'new-chat-reset',
      });
      set({
        activeScriptId: null,
        scriptEditorContent,
        scriptEditorDirty: false,
        scriptExecutionState: 'idle',
        scriptLastResult: null,
        scriptLastError: null,
        scriptLastDiagnostics: [],
        scriptDeleteConfirmId: null,
        scriptEditorRevision: state.scriptEditorRevision + 1,
        scriptEditorSelection,
        scriptAppliedOpIds: new Set(),
        scriptAssistantTurnSnapshot: null,
      });
    },

    setScriptHistoryState: (scriptCanUndo, scriptCanRedo) => set({ scriptCanUndo, scriptCanRedo }),

    undoScriptEditor: () => {
      get().scriptEditorApplyAdapter?.undo();
    },

    redoScriptEditor: () => {
      get().scriptEditorApplyAdapter?.redo();
    },
  };
}
