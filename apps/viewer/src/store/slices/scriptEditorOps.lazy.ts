/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Browser boot-light facade for `scriptSlice.editor-ops.ts`, aliased in
 * `vite-aliases.ts`. Keeps `lib/llm/script-edit-ops*`, `script-preservation`,
 * `script-detached-scope`, `mask-script-literals`, and `script-scan-helpers`
 * off the eager startup bundle until Chat/LLM/agent script editing loads.
 */

import {
  getScriptEditorOpsRuntime,
  registerScriptEditorOpsRuntime,
  type ScriptEditorOpsRuntime,
} from './scriptEditorOps.store.js';

export function createScriptEditorOpsLazy(
  load: () => Promise<ScriptEditorOpsRuntime>,
  readRegistered: () => ScriptEditorOpsRuntime | null = () => null,
) {
  let local: ScriptEditorOpsRuntime | null = null;
  let loading: Promise<ScriptEditorOpsRuntime> | null = null;

  return {
    getScriptEditorOps(): ScriptEditorOpsRuntime | null {
      return local ?? readRegistered();
    },

    ensureScriptEditorOpsRuntime(): Promise<ScriptEditorOpsRuntime> {
      const existing = local ?? readRegistered();
      if (existing) return Promise.resolve(existing);
      loading ??= load()
        .then((loaded) => {
          local = loaded;
          return loaded;
        })
        .catch((error: unknown) => {
          loading = null;
          throw error;
        });
      return loading;
    },
  };
}

const defaultLazy = createScriptEditorOpsLazy(
  () => import('../../lib/llm/script-edit-ops-runtime.js').then((mod) => {
    registerScriptEditorOpsRuntime(mod.scriptEditorOpsRuntime);
    return mod.scriptEditorOpsRuntime;
  }),
  getScriptEditorOpsRuntime,
);

export const { getScriptEditorOps, ensureScriptEditorOpsRuntime } = defaultLazy;
