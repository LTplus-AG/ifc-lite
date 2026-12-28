/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The shapes a tool works on, of a model reopened from the browser's stored copy (#14770).
 *
 * Moving, turning, copying and lining up elements measure and preview them from the meshes in memory, and a reopened
 * model has none for its ordinary shapes: the tool found nothing to line up, or showed no preview. These tools have the
 * shapes read into memory first (`withStoredModelsInMemory`), with the memory check, notice and Cancel of a turn. Tools that
 * draw something new or read the stored copy themselves, as the room tool does, do not, and the model stays as light as it is.
 */

import { toast } from '@/components/ui/toast-store';
import type { ViewerState } from '@/store';
import { resolveEntityRef } from '@/store/resolveEntityRef';
import { keepsFlatMeshesStored } from './stored-flat-meshes';
import { StoredModelChangeRefused, withStoredModelsInMemory, type ViewerStoreAccess } from './stored-model-residency';

/** The modeling commands that read meshes of elements that are there already. */
const WORKS_ON_SHAPES: ReadonlySet<string> = new Set([
  'element.align', 'element.array', 'element.mirror', 'element.move', 'element.offset', 'element.paste', 'element.rotate',
  'element.trimExtend', 'split.multi',
]);
/** Those of them that work on the selection, wherever it is: its model need not be the one the session is on. */
const WORKS_ON_SELECTION: ReadonlySet<string> = new Set(['element.array', 'element.mirror', 'element.move', 'element.offset', 'element.rotate']);

/**
 * Bring the shapes of `modelIds` into memory. Settles with whether some came in just now: false when they were there, and
 * after a refusal, which the user is told about. Nothing is said when `signal` withdraws the read or the model was closed.
 */
export async function readToolShapes(api: ViewerStoreAccess, modelIds: Iterable<string>, signal: AbortSignal): Promise<boolean> {
  const { models } = api.getState();
  const stored = Array.from(new Set(modelIds)).filter((id) => { const model = models.get(id); return model && keepsFlatMeshesStored(model); });
  if (stored.length === 0) return false;
  try {
    await withStoredModelsInMemory(api, { modelIds: stored, rewrites: stored, commit() {}, guard: { signal } });
    return !signal.aborted;
  } catch (error) {
    const reason = error instanceof StoredModelChangeRefused ? error.reason : undefined;
    if (signal.aborted || reason === 'closed') return false;
    const message = error instanceof Error ? error.message : String(error);
    if (reason === 'cancelled') toast.info(message);
    else toast.error(message);
    return false;
  }
}

let running: AbortController | undefined;
/** The command ended, or another one starts: it does not wait for shapes any more. */
export function endCommandShapes(): void {
  running?.abort();
  running = undefined;
}

/** The model whose elements `command` works on, in a session on `sessionModelId`. */
function workedOnModel(state: ViewerState, command: string, sessionModelId: string): string {
  const selected = state.selectedEntityId ?? Array.from(state.selectedEntityIds)[0];
  if (!WORKS_ON_SELECTION.has(command) || selected === undefined) return sessionModelId;
  const { modelId } = resolveEntityRef(selected);
  return state.models.has(modelId) ? modelId : sessionModelId;
}

/** Read the shapes `command` works on, in a session on `sessionModelId`; `arrived` runs once they came in, unless the command ended before that. */
export function readCommandShapes(api: ViewerStoreAccess, command: string, sessionModelId: string, arrived: () => void): void {
  endCommandShapes();
  if (!WORKS_ON_SHAPES.has(command)) return;
  const own = running = new AbortController();
  void readToolShapes(api, [workedOnModel(api.getState(), command, sessionModelId)], own.signal).then((came) => {
    if (running !== own) return;
    running = undefined;
    if (came) arrived();
  });
}
