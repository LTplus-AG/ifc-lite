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

import { shownRefusal } from '@/lib/refusal';
import { useEffect } from 'react';
import { useViewerStore, resolveEntityRef } from '@/store';
import { canMutate, mutationDenialKey, mutationPermission } from '@/store/mutation-permission';
import { ensureModelMutationView, ensureMutationAuthoringRuntime, isMutationAuthoringRuntimeLoaded } from '@/store/slices/mutationSlice.entry';
import type { DuplicateDirection } from '@/store/slices/mutationSlice';
import { normalizeMutationModelId } from '@/sdk/adapters/model-compat';
import { toast } from '@/components/ui/toast';
import { useTranslation } from '@/i18n';
import { registerKeyboardCommand } from '@/lib/commands/dispatcher';

export function useDuplicateShortcut() {
  const { t } = useTranslation();

  useEffect(() => {
    let pending: { directions: DuplicateDirection[]; cancel: () => void } | null = null;

    const execute = (selectedId: number, direction: DuplicateDirection) => {
      const live = useViewerStore.getState();
      if (live.selectedEntityId !== selectedId) return;
      const ref = resolveEntityRef(selectedId);
      const permission = mutationPermission(live, ref.modelId);
      if (!permission.allowed) {
        toast.info(t(mutationDenialKey(permission.reason)));
        return;
      }
      if (canMutate(live, ref.modelId) && !live.mutationViews.has(normalizeMutationModelId(live, ref.modelId))) {
        ensureModelMutationView(useViewerStore, ref.modelId);
      }
      const refreshed = useViewerStore.getState();
      if (refreshed.selectedEntityId !== selectedId || !refreshed.mutationViews.has(normalizeMutationModelId(refreshed, ref.modelId))) return;
      const result = refreshed.duplicateEntity(ref.modelId, ref.expressId, direction);
      if ('error' in result) {
        toast.error(t('notices.edit.duplicateFailed', { reason: shownRefusal(result, t) }));
        return;
      }
      if (useViewerStore.getState().selectedEntityId === selectedId) refreshed.setSelectedEntityId(result.globalId);
      toast.success(t('notices.edit.duplicated', { id: result.expressId, direction }));
      return result.globalId;
    };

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
      if (pending) {
        pending.directions.push(direction);
        return;
      }
      if (isMutationAuthoringRuntimeLoaded()) {
        execute(selectedId, direction);
        return;
      }

      const directions: DuplicateDirection[] = [direction];
      const unsubscribe = useViewerStore.subscribe((state) => {
        if (state.selectedEntityId !== selectedId) cancel();
      });
      const cancel = () => {
        pending = null;
        unsubscribe();
      };
      pending = { directions, cancel };
      void ensureMutationAuthoringRuntime().then(() => {
        if (pending?.directions !== directions) return;
        cancel();
        // Each press uses the copy selected by the preceding press.
        let expectedSelection = selectedId;
        for (const next of directions) {
          if (useViewerStore.getState().selectedEntityId !== expectedSelection) break;
          expectedSelection = execute(expectedSelection, next) ?? expectedSelection;
        }
      }, (error: unknown) => {
        if (pending?.directions === directions) cancel();
        console.error('[shortcuts] Failed to load authoring runtime for duplicate:', error);
      });
    });
    return () => { pending?.cancel(); unregister(); };
  }, [t]);
}
