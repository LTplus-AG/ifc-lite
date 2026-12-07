/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Global ⌘D / Ctrl+D shortcut for duplicating the selected entity.
 *
 * Lives outside `useKeyboardControls` so the camera-movement loop
 * stays focused on its job; the duplicate flow doesn't need
 * keyState tracking or per-frame work, just a one-shot trigger.
 *
 * Gated like the right-click menu's Duplicate, through the shared
 * `mutationPermission` predicate (Edit mode, collab role, editable model)
 * and a live mutation view (#6233).
 */

import { useEffect } from 'react';
import { useViewerStore, resolveEntityRef } from '@/store';
import { canMutate, mutationDenialKey, mutationPermission } from '@/store/mutation-permission';
import { ensureModelMutationView, ensureMutationAuthoringRuntime, isMutationAuthoringRuntimeLoaded } from '@/store/slices/mutationSlice.entry';
import { normalizeMutationModelId } from '@/sdk/adapters/model-compat';
import { toast } from '@/components/ui/toast';
import { useTranslation } from '@/i18n';
import { registerKeyboardCommand } from '@/lib/commands/dispatcher';

export function useDuplicateShortcut() {
  const { t } = useTranslation();

  useEffect(() => {
    let disposed = false;
    const unregister = registerKeyboardCommand('edit.duplicate', (e) => {
      const initial = useViewerStore.getState();
      const selectedId = initial.selectedEntityId;
      if (selectedId === null) return false;

      const ref = resolveEntityRef(selectedId);
      if (!ref) return false;

      // From here on the shortcut is ours: returning nothing suppresses the
      // browser's bookmark default even when the duplicate is refused.
      const permission = mutationPermission(initial, ref.modelId);
      if (!permission.allowed) {
        toast.info(t(mutationDenialKey(permission.reason)));
        return;
      }

      // ⌘D + Shift = +Z (up), ⌘D + Alt = +Y (north), default = +X (east).
      const direction = e.shiftKey ? '+Z' : e.altKey ? '+Y' : '+X';
      const execute = () => {
        if (disposed) return;
        const live = useViewerStore.getState();
        if (live.selectedEntityId !== selectedId) return;
        const livePerm = mutationPermission(live, ref.modelId);
        if (!livePerm.allowed) {
          toast.info(t(mutationDenialKey(livePerm.reason)));
          return;
        }
        if (canMutate(live, ref.modelId) && !live.mutationViews.has(normalizeMutationModelId(live, ref.modelId))) {
          ensureModelMutationView(useViewerStore, ref.modelId);
        }
        const refreshed = useViewerStore.getState();
        if (!refreshed.mutationViews.has(normalizeMutationModelId(refreshed, ref.modelId))) return;
        const result = refreshed.duplicateEntity(ref.modelId, ref.expressId, direction);
        if ('error' in result) {
          toast.error(`Couldn't duplicate: ${result.error}`);
        } else {
          refreshed.setSelectedEntityId(result.globalId);
          toast.success(`Duplicated as #${result.expressId} (${direction}) — undo to remove`);
        }
      };

      if (isMutationAuthoringRuntimeLoaded()) execute();
      else void ensureMutationAuthoringRuntime().then(execute, (err) => console.error('[shortcuts] Failed to load authoring runtime for duplicate:', err));
    });
    return () => { disposed = true; unregister(); };
  }, [t]);
}
