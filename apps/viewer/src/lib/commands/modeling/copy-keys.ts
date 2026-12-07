/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Copy and paste keys of the Model workspace (#6232 C3), bound with the
 * workspace's other keys (`keys-workspace.ts`). Copy fills the workspace's
 * copy buffer; paste runs `element.paste`, at the cursor or, for paste in
 * place, committed at once at the copied plan position on the current
 * storey: copy on one storey, switch storey, paste in place.
 */

import { toast } from '@/components/ui/toast';
import { resolve as translate } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { ensureMutationAuthoringRuntime, isMutationAuthoringRuntimeLoaded } from '@/store/slices/mutationSlice.entry';
import { readCopyClipboard, selectedElements, type CopyVerdict } from './copy-clipboard-store.js';
import { getRegisteredCopySelection, loadCopySelection } from '@/lib/commands/modeling/copy-clipboard-runner.entry';
import { loadEditCommand } from './lazy-edit-commands.js';
import { getModelingCommand } from './registry.js';
import { commitCommand, updateCommandGesture } from './runtime.js';
import type { PasteGesture } from './commands/element-paste.js';

function reportCopyVerdict(verdict: CopyVerdict): boolean {
  if (verdict.ok) {
    toast.success(translate('copyArray.copied', { count: verdict.count, countDisplay: String(verdict.count) }));
    return true;
  }
  if (verdict.reason === null) return false;
  toast.error(verdict.reason);
  return true;
}

let pendingCopy: Promise<boolean> | null = null;
let copyGeneration = 0;

/** Copy the selection. Declines (false) with nothing selected or with page text selected, so the browser copies that. */
export function copyShortcut(options: { hasTextSelection?: () => boolean } = {}): boolean {
  const s = useViewerStore.getState();
  const modelId = s.session?.modelId;
  const hasText = options.hasTextSelection ?? (() => Boolean(globalThis.getSelection?.()?.toString()));
  if (!modelId || hasText()) return false;
  const selected = selectedElements(s);
  if (!selected || selected.modelId !== modelId) return false;
  const capturedIds = selected.ids;
  const copyFn = getRegisteredCopySelection();
  if (copyFn && isMutationAuthoringRuntimeLoaded()) {
    ++copyGeneration;
    pendingCopy = null;
    return reportCopyVerdict(copyFn(s, modelId, capturedIds));
  }
  const generation = ++copyGeneration;
  const run = Promise.all([loadCopySelection(), ensureMutationAuthoringRuntime()]).then(
    ([runCopy]) => {
      if (generation !== copyGeneration) return false;
      const live = useViewerStore.getState();
      if (live.session?.modelId !== modelId) return false;
      reportCopyVerdict(runCopy(live, modelId, capturedIds));
      return true;
    },
    (error: unknown) => {
      console.error('[modeling] Could not load copy runtime', error);
      if (generation === copyGeneration) toast.error('Could not load copy command; try again.');
      return false;
    },
  ).finally(() => {
    if (pendingCopy === run) pendingCopy = null;
  });
  pendingCopy = run;
  return true;
}

let pasteInPlaceGeneration = 0;

function watchPendingPasteCancel(): { isCancelled: () => boolean; cleanup: () => void } {
  const initial = useViewerStore.getState();
  const { session, activeTool } = initial;
  let cancelled = false;
  const unsubscribe = useViewerStore.subscribe((next) => {
    if (next.session !== session || next.activeTool !== activeTool) cancelled = true;
  });
  const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') cancelled = true; };
  globalThis.addEventListener?.('keydown', onKeyDown, true);
  return {
    isCancelled: () => cancelled,
    cleanup: () => {
      unsubscribe();
      globalThis.removeEventListener?.('keydown', onKeyDown, true);
    },
  };
}

/** Start a paste; `inPlace` commits it at once. */
export function pasteShortcut(launch: (id: string) => boolean, inPlace: boolean): boolean {
  const commitInPlace = () => {
    updateCommandGesture((g) => ({ ...(g as PasteGesture), inPlace: true }));
    commitCommand();
  };
  if (pendingCopy) {
    const waitCopy = pendingCopy;
    const generation = ++pasteInPlaceGeneration;
    const guard = watchPendingPasteCancel();
    void waitCopy.then(async (copied) => {
      if (!copied || guard.isCancelled() || generation !== pasteInPlaceGeneration) return;
      if (!readCopyClipboard()) { toast.info(translate('copyArray.paste.empty')); return; }
      if (inPlace && (!getModelingCommand('element.paste') || !isMutationAuthoringRuntimeLoaded())) {
        await loadEditCommand('element.paste');
        if (guard.isCancelled() || generation !== pasteInPlaceGeneration || !readCopyClipboard()) return;
      }
      if (!launch('element.paste') || !inPlace) return;
      commitInPlace();
    }).catch((error: unknown) => console.error('[modeling] Could not complete paste after copy', error))
      .finally(guard.cleanup);
    return true;
  }
  if (!readCopyClipboard()) {
    toast.info(translate('copyArray.paste.empty'));
    return true;
  }
  if (inPlace && (!getModelingCommand('element.paste') || !isMutationAuthoringRuntimeLoaded())) {
    const generation = ++pasteInPlaceGeneration;
    const guard = watchPendingPasteCancel();
    void loadEditCommand('element.paste').then(() => {
      guard.cleanup();
      if (guard.isCancelled() || generation !== pasteInPlaceGeneration || !readCopyClipboard()) return;
      if (!launch('element.paste')) return;
      commitInPlace();
    }, (error: unknown) => {
      guard.cleanup();
      console.error('[modeling] Could not load element.paste', error);
    });
    return true;
  }
  ++pasteInPlaceGeneration;
  if (!launch('element.paste') || !inPlace) return true;
  commitInPlace();
  return true;
}
