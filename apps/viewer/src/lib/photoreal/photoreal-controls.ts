/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { registerEnglish, resolve as t } from '@/i18n/registry';
import { renderNoticesEn } from '@/i18n/catalogues/render-notices.en';
import { toast } from '@/components/ui/toast-store';
import { setPhotorealNoticeHandler, togglePhotoreal, type PhotorealNotice } from './photoreal-host.js';
import type { PhotorealBlocker } from './photoreal-watch.js';

export { notifyPhotorealFrame, registerPhotorealHost } from './photoreal-host.js';

const RENDER_BLOCKED_KEY = {
  section: 'ribbon.view.renderBlockedSection',
  'lens-shift': 'ribbon.view.renderBlockedLensShift',
  world: 'ribbon.view.renderBlockedWorld',
  empty: 'ribbon.view.renderBlockedEmpty',
} as const satisfies Record<PhotorealBlocker, string>;

/** Why Render mode is off, as a toast: a view it cannot draw yet is info, a failure is an error. */
function showRenderNotice(notice: PhotorealNotice): void {
  if (notice.kind === 'blocked') toast.info(t(RENDER_BLOCKED_KEY[notice.blocker]));
  else toast.error(t('ribbon.view.renderFailed', { reason: notice.message }));
}
// At load, not on first toggle: a session started from the palette or by
// automation reports its notices the same way.
registerEnglish(renderNoticesEn);
setPhotorealNoticeHandler(showRenderNotice);

export async function toggleRenderFromCommand(): Promise<void> {
  try {
    await togglePhotoreal();
  } catch (error) {
    const blocker = (error as { blocker?: PhotorealBlocker } | null)?.blocker;
    if (blocker) {
      showRenderNotice({ kind: 'blocked', blocker });
      return;
    }
    console.error('[photoreal] Render mode failed to start', error);
    showRenderNotice({ kind: 'failed', message: error instanceof Error ? error.message : String(error) });
  }
}
