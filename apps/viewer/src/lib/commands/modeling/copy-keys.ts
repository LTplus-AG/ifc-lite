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

import { shownRefusal } from '@/lib/refusal';
import { toast } from '@/components/ui/toast';
import { resolve as translate } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { ensureMutationAuthoringRuntime, isMutationAuthoringRuntimeLoaded } from '@/store/slices/mutationSlice.entry';
import { readCopyClipboard, selectedElements, subscribeCopyClipboard, type CopyVerdict } from './copy-clipboard-store.js';
import { getRegisteredCopySelection, loadCopySelection } from '@/lib/commands/modeling/copy-clipboard-runner.entry';
import { isCommandRuntimeLoaded, loadEditCommand } from './lazy-edit-commands.js';
import { getModelingCommand } from './registry.js';
import { commitCommand, updateCommandGesture } from './runtime.js';
import type { PasteGesture } from './commands/element-paste.js';

function reportCopyVerdict(verdict: CopyVerdict): boolean {
  if (verdict.ok) {
    toast.success(translate('copyArray.copied', { count: verdict.count, countDisplay: String(verdict.count) }));
    return true;
  }
  if (verdict.reason === null) return false;
  toast.error(shownRefusal(verdict));
  return true;
}

let pendingCopy: Promise<boolean> | null = null;
let publishingCopy: Promise<boolean> | null = null;
let copyGeneration = 0;

/** Copy the selection. Declines (false) with nothing selected or with page text selected, so the browser copies that. */
export function copyShortcut(options: { hasTextSelection?: () => boolean } = {}): boolean {
  const s = useViewerStore.getState();
  const session = s.session;
  const modelId = session?.modelId;
  const hasText = options.hasTextSelection ?? (() => Boolean(globalThis.getSelection?.()?.toString()));
  if (!session || !modelId || hasText()) return false;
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
      if (live.session?.entry !== session.entry) return false;
      publishingCopy = run;
      try {
        const verdict = runCopy(live, modelId, capturedIds);
        reportCopyVerdict(verdict);
        return verdict.ok;
      } finally {
        publishingCopy = null;
      }
    },
    (error: unknown) => {
      console.error('[modeling] Could not load copy runtime', error);
      if (generation === copyGeneration) toast.error(translate('notices.edit.copyNotLoaded'));
      return false;
    },
  ).finally(() => {
    if (pendingCopy === run) pendingCopy = null;
  });
  pendingCopy = run;
  return true;
}

type LaunchCommand = (id: string) => boolean;
type PasteRequest = { launch: LaunchCommand; inPlace: boolean };
let pendingPaste: { copy: Promise<boolean> | null; requests: PasteRequest[]; cancel: () => void } | null = null;

function executePaste({ launch, inPlace }: PasteRequest): void {
  if (!launch('element.paste') || !inPlace) return;
  updateCommandGesture((gesture) => ({ ...(gesture as PasteGesture), inPlace: true }));
  commitCommand();
}

function pasteRuntimeReady(): boolean {
  return Boolean(getModelingCommand('element.paste')) && isCommandRuntimeLoaded();
}

function queuePaste(request: PasteRequest, copy: Promise<boolean> | null): void {
  if (pendingPaste) {
    pendingPaste.requests.push(request);
    return;
  }

  const { session, activeTool } = useViewerStore.getState();
  const pending = { copy, requests: [request], cancel };
  pendingPaste = pending;
  const unsubscribe = useViewerStore.subscribe((state) => {
    if (state.session !== session || state.activeTool !== activeTool) cancel();
  });
  const unsubscribeClipboard = subscribeCopyClipboard(() => {
    // A paste requested during Copy expects that specific publication.
    if (!copy || publishingCopy !== copy) cancel();
  });
  globalThis.addEventListener?.('keydown', onKeyDown, true);

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') cancel();
  }

  function cancel(): void {
    if (pendingPaste !== pending) return;
    pendingPaste = null;
    unsubscribe();
    unsubscribeClipboard();
    globalThis.removeEventListener?.('keydown', onKeyDown, true);
  }

  async function complete(): Promise<void> {
    if (copy && !(await copy)) return;
    if (pendingPaste !== pending || !readCopyClipboard()) return;
    if (pending.requests.some((queued) => queued.inPlace) && !pasteRuntimeReady()) {
      await loadEditCommand('element.paste');
    }
    if (pendingPaste !== pending) return;
    // Release the listeners before replay: the commands change the session.
    cancel();
    for (const queued of pending.requests) executePaste(queued);
  }

  void complete().catch((error: unknown) => {
    console.error('[modeling] Could not complete paste:', error);
  }).finally(cancel);
}

/** Start a paste; in-place requests commit as soon as their command is ready. */
export function pasteShortcut(launch: LaunchCommand, inPlace: boolean): boolean {
  const copy = pendingCopy;
  if (!inPlace || (copy && pendingPaste?.copy !== copy)) pendingPaste?.cancel();
  if (!copy && !readCopyClipboard()) {
    toast.info(translate('copyArray.paste.empty'));
    return true;
  }
  const request = { launch, inPlace };
  if (copy || (inPlace && (pendingPaste || !pasteRuntimeReady()))) queuePaste(request, copy);
  else executePaste(request);
  return true;
}
