/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #13914: when a main-thread stream may keep its file in wasm across yields.
 *
 * A held file outlives the batch that reads it, so while its stream is
 * suspended it occupies heap that was free between calls before #13914. Two
 * rules keep every other load's allocations where they were:
 * - one holder per wasm instance: a new stream hands back the file any other
 *   stream holds before it marshals its own input, then copies per call
 *   itself, so overlapping streams run base's one-transient-copy schedule;
 * - room to spare: a stream holds only while the ungrown heap could still
 *   take the held file and another load's copy and caches besides.
 */

/** The wasm32 ceiling `.cargo/config.toml` links (`--max-memory`). */
const WASM_HEAP_MAX_BYTES = 4 * 1024 ** 3;

/**
 * Ungrown heap a held file needs, in multiples of the file: the held file,
 * another load's per-call copy, and room for that load's derived caches.
 */
export const HELD_SOURCE_HEADROOM_FACTOR = 4;

/**
 * Release callbacks of the streams holding a file. A realm has one wasm
 * instance, so one registry covers every `IfcAPI` sharing its heap.
 */
const holders = new Set<() => void>();

/** The `IfcAPI` calls a stream needs to hold its file, all optional for older builds. */
export interface HeldSourceApi {
  setSourceBytes?: unknown;
  buildPrePassOnceFromSource?: unknown;
  processGeometryBatchFromSource?: unknown;
  contentGeneration?: unknown;
  sourceToken?: unknown;
  releaseSourceBytes?: unknown;
  hasSourceBytes?(): boolean;
  getMemory?(): unknown;
}

/**
 * Whether a stream over `byteLength` bytes may hold its file on `api`.
 *
 * Always hands back the files other streams hold first, before this stream
 * marshals anything, and then answers no: the displaced stream copies per call
 * from its next batch, and so does this one. Also no for a build without the
 * held-source calls, for a file already installed (someone else's), and when
 * the heap lacks room. A stream that answers yes must {@link trackHeldSource}.
 */
export function claimHeldSource(api: HeldSourceApi, byteLength: number): boolean {
  const displaced = holders.size > 0;
  for (const release of [...holders]) {
    holders.delete(release);
    // A holder whose IfcAPI was freed has nothing left to hand back.
    try { release(); } catch { /* freed */ }
  }
  return !displaced
    && typeof api.setSourceBytes === 'function'
    && typeof api.buildPrePassOnceFromSource === 'function'
    && typeof api.processGeometryBatchFromSource === 'function'
    && typeof api.contentGeneration === 'function'
    && typeof api.sourceToken === 'function'
    && typeof api.releaseSourceBytes === 'function'
    && typeof api.hasSourceBytes === 'function'
    && !api.hasSourceBytes()
    && heapHasRoomToHold(api, byteLength);
}

/** The heap never shrinks, so its grown size bounds what is in use from above. */
function heapHasRoomToHold(api: HeldSourceApi, byteLength: number): boolean {
  const memory = api.getMemory?.() as { buffer?: { byteLength?: unknown } } | undefined;
  const grown = memory?.buffer?.byteLength;
  return typeof grown === 'number'
    && WASM_HEAP_MAX_BYTES - grown >= HELD_SOURCE_HEADROOM_FACTOR * byteLength;
}

/** Register a holding stream's release so the next stream can hand its file back. */
export function trackHeldSource(release: () => void): void {
  holders.add(release);
}

/** Forget a stream that no longer holds its file. */
export function untrackHeldSource(release: () => void): void {
  holders.delete(release);
}
