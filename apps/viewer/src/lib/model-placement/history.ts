/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { Mutation } from '@ifc-lite/mutations';
import type { ViewerState } from '@/store';
import { isOutOfMemory } from '@/services/opfs-cache/out-of-memory';
import { toast } from '@/components/ui/toast-store';
import { resolve } from '@/i18n/registry';
import { mutationDenialKey, transientMutationDenialReason } from '@/store/mutation-permission';
import { loadingPlacementRefusal } from './loading-refusal';
import { gapOnTop, hasHistory } from '@/store/slices/mutation-history-gap';
import { compareOperations } from './operation-order';

/** Replay every model at the top of the same federated Bulk run. Each model's
 * mutation slice still owns its own stack and applies its own inverse. */
function replayFederatedMutationRun(state: ViewerState, modelId: string, direction: 'undo' | 'redo'): void {
  const stacks = state[direction === 'undo' ? 'undoStacks' : 'redoStacks'];
  const top = stacks.get(modelId)?.at(-1);
  const tag = top && state.mutationBatchTags.get(top.id);
  // A step that is gone is told for this model alone.
  if (!tag || gapOnTop(stacks.get(modelId))) {
    state[direction](modelId);
    return;
  }
  const modelIds = [...stacks].filter(([, stack]) =>
    stack.length > 0 && state.mutationBatchTags.get(stack[stack.length - 1].id) === tag,
  ).map(([id]) => id);
  // Preflight every matching model so a lost step above any of them consumes its notice before moving any tagged step.
  const blocked = modelIds.find((id) => gapOnTop(stacks.get(id)));
  if (blocked !== undefined) {
    state[direction](blocked);
    return;
  }
  for (const id of modelIds) state[direction](id);
}

/** Preserve active-model authoring scope, interleaving workspace translations
 * by commit order. Redo reverses undo's order (oldest undone operation first). */
export function replayWorkspaceHistory(state: ViewerState, direction: 'undo' | 'redo'): void {
  const hasPreview = state.modelPlacement.preview?.delta.some((value) => value !== 0);
  const denial = transientMutationDenialReason();
  if (denial) {
    if (hasPreview || hasWorkspaceHistory(state, direction)) toast.info(resolve(mutationDenialKey(denial)));
    return;
  }
  if (hasPreview) {
    state.closeReposition();
    return;
  }
  const placement = state.modelPlacement[direction].at(-1);
  const modelId = state.activeModelId;
  const stack = modelId ? state[direction === 'undo' ? 'undoStacks' : 'redoStacks'].get(modelId) : undefined;
  const mutation = gapOnTop(stack)?.command ?? stack?.at(-1);
  const reference = state[direction === 'undo' ? 'referenceUndo' : 'referenceRedo']?.at(-1);
  const candidates = [
    ...(placement ? [{ command: placement, replay: () => {
      const refusal = loadingPlacementRefusal(state.modelPlacement, placement.before.keys());
      if (refusal) { toast.info(refusal); return; }
      try {
        if (direction === 'undo') state.undoModelTranslation();
        else state.redoModelTranslation();
      } catch (error) {
        if (!isOutOfMemory(error)) throw error;
        const model = [...placement.before.keys()].map(id => state.models.get(id)?.name ?? id).join(', ');
        toast.error(resolve('modelLoad.storedTooLarge', { model }));
      }
    } }] : []),
    ...(mutation && modelId ? [{ command: mutation, replay: () => replayFederatedMutationRun(state, modelId, direction) }] : []),
    ...(reference ? [{ command: reference, replay: () => state.replayAppearanceReference(direction) }] : []),
  ];
  candidates.sort((a, b) => direction === 'undo' ? compareOperations(b.command, a.command) : compareOperations(a.command, b.command));
  candidates[0]?.replay();
}

export function hasWorkspaceHistory(state: ViewerState, direction: 'undo' | 'redo'): boolean {
  return state.modelPlacement[direction].length > 0
    || (state[direction === 'undo' ? 'referenceUndo' : 'referenceRedo']?.length ?? 0) > 0
    || (state.activeModelId !== null && hasHistory(state[direction === 'undo' ? 'undoStacks' : 'redoStacks'].get(state.activeModelId)));
}

/** The model an authoring dialog (Bulk editor, CSV import) targets when it
 * opens: the active one, whose history Undo replays, else the first (#5958). */
export function defaultAuthoringModelId(models: ReadonlyArray<{ id: string }>, activeModelId: string | null): string {
  return models.find((m) => m.id === activeModelId)?.id ?? models[0]?.id ?? '';
}

/**
 * Record a chunked run that writes straight to `modelId`'s view (Bulk editor,
 * CSV import) as each chunk lands. One batch id makes the run ONE undo step
 * (#5861); recording as it goes keeps an edit made during one of its yields
 * in commit order, so undoing the run cannot overwrite it; and the first
 * recorded chunk makes the model active (once, so a switch mid-run sticks),
 * because Ctrl+Z and the ribbon Undo replay only the active model's history
 * (#5958).
 */
export function recordRun(getState: () => ViewerState, modelId: string, sharedBatchId?: string): (mutations: readonly Mutation[]) => void {
  let batchId: string | undefined = sharedBatchId;
  return (mutations) => {
    const state = getState();
    if (mutations.length === 0) return;
    if (batchId === undefined && state.activeModelId !== modelId && state.models.has(modelId)) state.setActiveModel(modelId);
    batchId = state.recordMutationBatch(modelId, mutations, batchId) ?? batchId;
  };
}
