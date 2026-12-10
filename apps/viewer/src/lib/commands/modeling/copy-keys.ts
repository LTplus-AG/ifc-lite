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
import { isMutationAuthoringRuntimeLoaded } from '@/store/slices/mutationSlice.entry';
import { copySelectionToClipboard, readCopyClipboard, subscribeCopyClipboard } from './copy-clipboard.js';
import { loadEditCommand } from './lazy-edit-commands.js';
import { getModelingCommand } from './registry.js';
import { commitCommand, updateCommandGesture } from './runtime.js';
import type { PasteGesture } from './commands/element-paste.js';

/** Copy the selection. Declines (false) with nothing selected or with page text selected, so the browser copies that. */
export function copyShortcut(options: { hasTextSelection?: () => boolean } = {}): boolean {
  const s = useViewerStore.getState();
  const modelId = s.session?.modelId;
  const hasText = options.hasTextSelection ?? (() => Boolean(globalThis.getSelection?.()?.toString()));
  if (!modelId || hasText()) return false;
  const verdict = copySelectionToClipboard(s, modelId);
  if (verdict.ok) {
    toast.success(translate('copyArray.copied', { count: verdict.count, countDisplay: String(verdict.count) }));
    return true;
  }
  if (verdict.reason === null) return false;
  toast.error(verdict.reason);
  return true;
}

type LaunchCommand = (id: string) => boolean;
let pendingPasteInPlace: { launches: LaunchCommand[]; cancel: () => void } | null = null;

function commitPasteInPlace(launch: LaunchCommand): void {
  if (!launch('element.paste')) return;
  updateCommandGesture((gesture) => ({ ...(gesture as PasteGesture), inPlace: true }));
  commitCommand();
}

function queuePasteInPlace(launch: LaunchCommand): void {
  if (pendingPasteInPlace) {
    pendingPasteInPlace.launches.push(launch);
    return;
  }

  const { session, activeTool } = useViewerStore.getState();
  const pending = { launches: [launch], cancel };
  pendingPasteInPlace = pending;
  const unsubscribe = useViewerStore.subscribe((state) => {
    if (state.session !== session || state.activeTool !== activeTool) cancel();
  });
  const unsubscribeClipboard = subscribeCopyClipboard(cancel);
  globalThis.addEventListener?.('keydown', onKeyDown, true);

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') cancel();
  }

  function cancel(): void {
    if (pendingPasteInPlace !== pending) return;
    pendingPasteInPlace = null;
    unsubscribe();
    unsubscribeClipboard();
    globalThis.removeEventListener?.('keydown', onKeyDown, true);
  }

  void loadEditCommand('element.paste').then(() => {
    if (pendingPasteInPlace !== pending) return;
    // Release the wait listeners before replay: each paste changes the session itself.
    cancel();
    for (const queuedLaunch of pending.launches) commitPasteInPlace(queuedLaunch);
  }).catch((error: unknown) => {
    cancel();
    console.error('[modeling] Could not complete paste in place:', error);
  });
}

/** Start a paste; `inPlace` commits it as soon as its command is ready. */
export function pasteShortcut(launch: LaunchCommand, inPlace: boolean): boolean {
  if (!readCopyClipboard()) {
    toast.info(translate('copyArray.paste.empty'));
    return true;
  }
  if (!inPlace) {
    pendingPasteInPlace?.cancel();
    launch('element.paste');
  } else if (pendingPasteInPlace || !getModelingCommand('element.paste') || !isMutationAuthoringRuntimeLoaded()) {
    queuePasteInPlace(launch);
  } else {
    commitPasteInPlace(launch);
  }
  return true;
}
