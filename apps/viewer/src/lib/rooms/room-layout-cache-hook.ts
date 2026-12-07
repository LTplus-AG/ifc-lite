/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Decoupled cache-clear hook for room layouts so `modelSlice` can drop cached
 * layouts on model unload without statically importing `room-layout.ts` (and
 * `@ifc-lite/wasm` / `packages/create/src/in-store/room-layout-*`) into boot.
 */

let clearModelImpl: ((modelId: string) => void) | null = null;

export function registerRoomLayoutClearer(clearer: (modelId: string) => void): void {
  clearModelImpl = clearer;
}

export function clearModelLayouts(modelId: string): void {
  clearModelImpl?.(modelId);
}
