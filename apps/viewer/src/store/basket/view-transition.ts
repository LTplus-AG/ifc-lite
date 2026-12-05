/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A saved view's camera transition when it sets none. */
export const DEFAULT_TRANSITION_MS = 700;

/**
 * The duration a saved view's activation hands the camera tween; zero or less
 * snaps. A non-finite value takes the default, as the playback step does: the
 * camera would otherwise never finish the tween.
 */
export function viewTransitionMs(view: { transitionMs?: number | null }): number {
  const ms = view.transitionMs ?? DEFAULT_TRANSITION_MS;
  return Number.isFinite(ms) ? ms : DEFAULT_TRANSITION_MS;
}
