/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lightweight wake channel so opening `SpaceMousePanel` mounts the deferred
 * `SpaceMouseControlsHost` before the user clicks "Connect" (preserving the
 * synchronous WebHID `requestDevice()` user gesture).
 */

let requested = false;
const listeners = new Set<() => void>();

export function requestSpaceMouseHost(): void {
  if (requested) return;
  requested = true;
  for (const listener of listeners) listener();
}

export function isSpaceMouseHostRequested(): boolean {
  return requested;
}

export function subscribeSpaceMouseHostRequest(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Test-only reset so isolated suites do not inherit prior SpaceMouse wake state. */
export function resetSpaceMouseHostRequestForTests(): void {
  requested = false;
}
