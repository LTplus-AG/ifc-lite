/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Dropping a wasm-bindgen wrapper without masking the error being unwound.
 *
 * Callers free deterministically, mostly from a `finally`, because the instance
 * holds wasm heap (a file-sized source copy in the geometry worker) that waiting
 * for GC would keep alive in a never-shrinking heap.
 *
 * `free()` can legitimately throw: a call that trapped never released its borrow,
 * so wasm-bindgen answers "attempted to take ownership of Rust value while it was
 * borrowed", and it also raises on a wrapper whose pointer is already null. Thrown
 * from a `finally`, that secondary error replaced the trap itself (#14132). A throw
 * means the block was NOT returned to the wasm allocator, so it leaves a debug line.
 */

let freeFailureLogged = false;

/**
 * Free `instance`, tolerating a wrapper that is already invalid. Never throws.
 *
 * Logged **once per module instance**, i.e. once per realm. Some callers are
 * per-entity and per-batch recovery paths, which one bad model can drive
 * thousands of times in a single load; a per-occurrence line there is a flood,
 * not diagnostics.
 */
export function freeWasmInstanceQuietly(instance: { free: () => void } | null | undefined): void {
  try {
    instance?.free();
  } catch (err) {
    if (freeFailureLogged) return;
    freeFailureLogged = true;
    const msg =
      '[WASM] Freeing an engine handle threw, so its memory stays in the wasm heap ' +
        '(logged once per realm):';
    if (typeof window === 'undefined' && Boolean((globalThis as { process?: { versions?: { node?: string } } }).process?.versions?.node)) {
      console.error(msg, err);
    } else {
      console.debug(msg, err);
    }
  }
}
