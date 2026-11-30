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
  // Only the run on screen: the raw run (the panel shows it filtered by the exclusions), so an exclusion
  // change does not make it look replaced; a cleared or newer run is not submitted under its name.
  const state = useViewerStore.getState();
  if (!published || state.clashRawResult !== published.result) return 'no-run';
  // The exclusions in force now, so the host gets the findings the panel shows.
  // The exclusions and review decisions in force now, so the host gets the findings and decisions the panel shows.
  const context = { ...published.context, exclusionRules: [...state.clashExclusions], reviews: new Map(state.clashReviews) };
  const events = await deliverPublished(published.result, context, registrations);
  return events.every((event) => event.ok) ? 'submitted' : 'failed';
}
