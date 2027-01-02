/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Serialize concurrent main-thread wasm-bindgen initialization (#7036).
 * wasm-bindgen checks its initialized state before its first await, so separate
 * concurrent calls could replace an instance after handles have been created.
 * Only the in-flight attempt is shared; a failed attempt remains retryable.
 */

import init, { type SyncInitInput } from '@ifc-lite/wasm';
import { initWasmWithRetry } from './wasm-init-retry.js';
import { prepareSharedWasmInit, viteAssetError } from './wasm-shared-module.js';

let pending: Promise<void> | null = null;

/** Initialize (or join the initialization of) the main-thread engine. */
export function initMainThreadEngine(binary?: SyncInitInput): Promise<void> {
  if (pending) {
    // A failed default fetch says nothing about a caller's bundled binary.
    // Re-enter after finally clears the failed attempt so concurrent waiters
    // still share one initialization. An attempt we start ourselves can fail.
    return binary ? pending.catch(() => initMainThreadEngine(binary)) : pending;
  }
  const attempt: Promise<void> = initWasmWithRetry(
    // A bundled fetch starts only when cold public init reads its options.
    // Acquisition remains inside the existing delayed transport retry.
    async () => { await init(binary ? { module_or_path: binary } : await prepareSharedWasmInit()); },
    { label: 'ifc-lite-bridge' },
  ).catch((error: unknown) => {
    throw binary ? error : viteAssetError(error, 'wasm');
  }).finally(() => {
    // Only the in-flight call is shared: once it settles, a later init runs
    // wasm-bindgen's own (then immediate) "already initialized" path again.
    if (pending === attempt) pending = null;
  });
  pending = attempt;
  return attempt;
}
