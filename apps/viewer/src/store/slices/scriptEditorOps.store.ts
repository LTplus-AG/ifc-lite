/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Boot-light registry holding the script edit-operation and replacement
 * preservation functions once their lazy chunk evaluates.
 */

import type { applyScriptEditOperations } from '../../lib/llm/script-edit-ops.js';
import type { validateScriptReplacementCandidate } from '../../lib/llm/script-preservation.js';

export interface ScriptEditorOpsRuntime {
  applyScriptEditOperations: typeof applyScriptEditOperations;
  validateScriptReplacementCandidate: typeof validateScriptReplacementCandidate;
}

let runtime: ScriptEditorOpsRuntime | null = null;

export function registerScriptEditorOpsRuntime(next: ScriptEditorOpsRuntime): void {
  runtime = next;
}

export function getScriptEditorOpsRuntime(): ScriptEditorOpsRuntime | null {
  return runtime;
}
