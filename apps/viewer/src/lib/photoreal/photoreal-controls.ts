/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolve as t } from '@/i18n/registry';
import { toast } from '@/components/ui/toast-store';
import {
  setPhotorealNoticeHandler, startPhotoreal, stopPhotoreal, type PhotorealNotice,
} from './photoreal-host.js';
import type { PhotorealBlocker } from './photoreal-watch.js';
import { photorealActive, type PhotorealStartOutcome } from './photoreal-state.js';

export { notifyPhotorealFrame, registerPhotorealHost } from './photoreal-host.js';

const RENDER_BLOCKED_KEY = {
  section: 'ribbon.view.renderBlockedSection',
  world: 'ribbon.view.renderBlockedWorld',
  empty: 'ribbon.view.renderBlockedEmpty',
} as const satisfies Record<PhotorealBlocker, string>;

/** A view Render mode cannot draw yet, in the user's language. */
export function renderBlockedMessage(blocker: PhotorealBlocker): string {
  return t(RENDER_BLOCKED_KEY[blocker]);
}

/** Why Render mode is off, as a toast: a view it cannot draw yet is info, a failure is an error. */
function showRenderNotice(notice: PhotorealNotice): void {
  if (notice.kind === 'blocked') toast.info(renderBlockedMessage(notice.blocker));
  else toast.error(t('ribbon.view.renderFailed', { reason: notice.message }));
}
// At load, not on first toggle: a session started from the palette or by
// automation reports its notices the same way.
setPhotorealNoticeHandler(showRenderNotice);


export { stopPhotoreal as stopRender };

/** Start and say how it ended; a refusal is a notice unless it is a quiet empty scene. */
export async function startRenderWithOutcome(
  { quietWhenEmpty = false }: { quietWhenEmpty?: boolean } = {},
): Promise<PhotorealStartOutcome> {
  try {
    await startPhotoreal();
    return photorealActive() ? 'started' : 'cancelled';
  } catch (error) {
    const blocker = (error as { blocker?: PhotorealBlocker } | null)?.blocker;
    if (blocker === 'empty' && quietWhenEmpty) return 'empty';
    reportStartFailure(error);
    return 'failed';
  }
}

function reportStartFailure(error: unknown): void {
  const blocker = (error as { blocker?: PhotorealBlocker } | null)?.blocker;
  if (blocker) {
    showRenderNotice({ kind: 'blocked', blocker });
    return;
  }
  console.error('[photoreal] Render mode failed to start', error);
  showRenderNotice({ kind: 'failed', message: error instanceof Error ? error.message : String(error) });
}
