/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * "Submit to host" (lazy): deliver the clash run on screen to the listeners
 * registered with `delivery: 'on-submit'`, in the same run document every-run
 * listeners receive at publish.
 */

import { useViewerStore } from '@/store';
import { clashRunRegistrations } from './host-run-listeners';
import { deliverPublished, lastPublishedClashRun } from './host-run-publish';

/** `failed`: the run document could not be built, so the host got `{ ok: false, error }` instead. */
export type ClashRunSubmitOutcome = 'submitted' | 'failed' | 'no-listener' | 'no-run';

export async function submitClashRunToHost(): Promise<ClashRunSubmitOutcome> {
  const registrations = clashRunRegistrations('on-submit');
  if (registrations.length === 0) return 'no-listener';
  const published = lastPublishedClashRun();
  // Only the run the panel shows: a cleared or replaced result is not submitted under the new one's name.
  if (!published || useViewerStore.getState().clashResult !== published.result) return 'no-run';
  const events = await deliverPublished(published.result, published.context, registrations);
  return events.every((event) => event.ok) ? 'submitted' : 'failed';
}
