/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { toast } from '@/components/ui/toast';
import { isAbortError } from '@/lib/runs/abort';
import { useViewerStore } from '@/store';

/**
 * Follow a placement command up: at once when it was committed, else when a reopened model's shapes have been read and
 * it is (#14787). A refusal goes to the reposition panel, or to a toast when the user closed the panel meanwhile.
 * A command the user withdrew needs no explanation.
 */
export function whenPlacementCommitted(pending: void | Promise<void>, done: () => void, showError: (message: string) => void): void {
  if (!pending) { done(); return; }
  void pending.then(done).catch((error: unknown) => {
    if (isAbortError(error)) return;
    const message = error instanceof Error ? error.message : String(error);
    if (useViewerStore.getState().repositionOpen) showError(message);
    else toast.error(message);
  });
}
