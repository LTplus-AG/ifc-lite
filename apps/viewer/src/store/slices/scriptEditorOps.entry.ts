/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Default (eager) entry for Node tests; Vite aliases this to `scriptEditorOps.lazy.ts`. */

import { scriptEditorOpsRuntime } from '../../lib/llm/script-edit-ops-runtime.js';
import type { ScriptEditorOpsRuntime } from './scriptEditorOps.store.js';

export function getScriptEditorOps(): ScriptEditorOpsRuntime | null {
  return scriptEditorOpsRuntime;
}

export function ensureScriptEditorOpsRuntime(): Promise<ScriptEditorOpsRuntime> {
  return Promise.resolve(scriptEditorOpsRuntime);
}
