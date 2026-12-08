/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The "Save view" command (lazy): hand the current view to the host and say how it went. The host stores it (it may
 * first ask for a name, or refuse), so success here is "handed over", never "saved": the host reports its own outcome.
 */

import { resolve as t } from '@/i18n/registry';
import { toast } from '@/components/ui/toast';
import { useViewerStore } from '@/store';
import { saveViewToHost } from './host-view-bridge';
import { HostViewTooLargeError } from './host-view';

export async function runSaveHostView(): Promise<void> {
  const state = useViewerStore.getState();
  if (state.models.size === 0 && !state.geometryResult) {
    toast.info(t('ribbon.view.saveHostViewNoModel'));
    return;
  }
  const event = await saveViewToHost();
  if (event.ok) toast.info(t('ribbon.view.saveHostViewDone'));
  else if (event.error instanceof HostViewTooLargeError) {
    const { list, count, max } = event.error;
    toast.error(t(list === 'hidden' ? 'ribbon.view.saveHostViewTooManyHidden' : 'ribbon.view.saveHostViewTooManyIsolated', { count: count.toLocaleString(), max: max.toLocaleString() }));
  } else toast.error(t('ribbon.view.saveHostViewFailed', { reason: event.error.message }));
}
