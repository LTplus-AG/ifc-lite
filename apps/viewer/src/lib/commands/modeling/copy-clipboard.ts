/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Model workspace's copy buffer (#6232 C3): Ctrl+C remembers which
 * elements to copy and where the first one's placement sits on its storey;
 * `element.paste` writes copies of them lined up with the cursor, on the
 * workspace's storey. It holds element ids, not their data: a paste copies
 * the elements as they are then, and refuses one deleted in between.
 */

import { createCopyContext, productStoreyOrigin } from '@ifc-lite/create';
import type { ViewerState } from '@/store';
import { modelEditTarget } from '@/store/slices/mutation-modelling-records';
import { copySources } from './copy-elements.js';
import {
  registerCopySelectionRunner, selectedElements, writeCopyClipboard,
  type CopyVerdict,
} from './copy-clipboard-store.js';

export {
  clearCopyClipboard, readCopyClipboard, selectedElements, subscribeCopyClipboard,
  type CopyClipboard, type CopyVerdict,
} from './copy-clipboard-store.js';

/**
 * Put the selection of `modelId` in the copy buffer. `reason: null` means
 * nothing is selected there: the key is not ours to take.
 */
export function copySelectionToClipboard(s: ViewerState, modelId: string, selectedIds?: readonly number[]): CopyVerdict {
  const ids = selectedIds ?? (() => {
    const selected = selectedElements(s);
    return selected && selected.modelId === modelId ? selected.ids : null;
  })();
  if (!ids || ids.length === 0) return { ok: false, reason: null };
  const sources = copySources(s, modelId, ids);
  if ('refusal' in sources) return { ok: false, reason: sources.refusal };
  const target = modelEditTarget(s, modelId);
  let origin: ReturnType<typeof productStoreyOrigin> = null;
  try {
    origin = target ? productStoreyOrigin(createCopyContext(target.dataStore, target.editor), sources.ids[0]) : null;
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  if (!origin) return { ok: false, reason: 'The selected element has no placement to copy from' };
  writeCopyClipboard({ modelId, ids: sources.ids, base: origin.origin });
  return { ok: true, count: sources.ids.length };
}

registerCopySelectionRunner(copySelectionToClipboard);
