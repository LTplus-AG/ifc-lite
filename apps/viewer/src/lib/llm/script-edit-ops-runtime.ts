/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy runtime bundle for script edit operations and replacement validation.
 * Imported by lazy Chat/LLM/agent consumers so `scriptSlice` stays off the
 * startup bundle in Vite browser builds (`scriptEditorOps.lazy.ts`).
 */

import { applyScriptEditOperations } from './script-edit-ops.js';
import { validateScriptReplacementCandidate } from './script-preservation.js';
import {
  registerScriptEditorOpsRuntime,
  type ScriptEditorOpsRuntime,
} from '@/store/slices/scriptEditorOps.store';

export const scriptEditorOpsRuntime: ScriptEditorOpsRuntime = {
  applyScriptEditOperations,
  validateScriptReplacementCandidate,
};

/** Ensure the runtime is registered in the shared boot-light store. */
export function ensureScriptEditorOpsRegistered(): ScriptEditorOpsRuntime {
  registerScriptEditorOpsRuntime(scriptEditorOpsRuntime);
  return scriptEditorOpsRuntime;
}

registerScriptEditorOpsRuntime(scriptEditorOpsRuntime);
