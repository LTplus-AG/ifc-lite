/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The ribbon and palette read this without loading the Render host. */
let status: 'unavailable' | 'off' | 'on' = 'unavailable';
const listeners = new Set<() => void>();

export function readPhotorealStatus() { return status; }
export function photorealActive(): boolean { return status === 'on'; }
export function photorealAvailable(): boolean { return status !== 'unavailable'; }

export function subscribePhotoreal(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function publishPhotorealStatus(available: boolean, active: boolean): void {
  status = active ? 'on' : available ? 'off' : 'unavailable';
  for (const listener of listeners) listener();
}
