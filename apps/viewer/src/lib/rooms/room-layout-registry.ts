/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lightweight teardown hook for the retained Room layout cache so store
 * lifecycle code can clear per-model layouts without statically importing
 * `room-layout.ts`, `@ifc-lite/wasm` (`SpacePlateHandle`), or `@ifc-lite/create`.
 */
let clearModelImpl: ((modelId: string) => void) | null = null;
let clearAllImpl: (() => void) | null = null;

export function registerRoomLayoutClearers(
  clearModel: (modelId: string) => void,
  clearAll: () => void,
): void {
  clearModelImpl = clearModel;
  clearAllImpl = clearAll;
}

export function clearRegisteredModelLayouts(modelId: string): void {
  clearModelImpl?.(modelId);
}

export function clearRegisteredRoomLayouts(): void {
  clearAllImpl?.();
}
