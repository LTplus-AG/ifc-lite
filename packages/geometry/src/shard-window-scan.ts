/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A shard scan that copies only its own byte range into wasm (out-of-core
 * ingest, `?perf.ooc`). `scanEntityIndexShard` takes the bytes it scans as a
 * wasm-bindgen `&[u8]`, so handing it the whole file copies the whole file into
 * every scanning worker's wasm memory, which never shrinks again: exactly the
 * per-worker source copy out-of-core ingest exists to remove.
 *
 * Here a worker hands it a window: one byte before `rangeStart` (so the scan
 * starts mid-file exactly as it does on the whole file, `EntityScanner::new_at`)
 * through `rangeEnd` plus a margin for the record that crosses `rangeEnd`. The
 * scanner only reads forward, so the window scan equals the whole-file scan
 * until it reads the window's end. A result is accepted only where it cannot
 * have: the shard found its handoff, and nothing but STEP whitespace and closed
 * comments lies between its last record and that handoff (a record the window
 * cut, or one the scanner skipped there, would leave its own bytes in that gap),
 * and the scan dropped no record as malformed, or the window reached the end of
 * the file. A record the window cuts outside a string is dropped as malformed
 * and the scanner re-hunts from inside it, so `#n=X(...);` text in its strings
 * would scan as records and could pass the gap check on its own; a genuinely
 * malformed record therefore sends its shard to the serial pre-pass, which is
 * correct, only slower. Otherwise the window grows, by at
 * most {@link SHARD_WINDOW_MAX_MARGIN_BYTES}: a shard that cannot be confirmed
 * within that (one inside a single huge record, a refused record at its end)
 * returns null, and the load takes the serial pre-pass, which copies nothing
 * into the geometry workers either.
 */

import type { ShardColumns } from './worker-prepass-source.js';
import { SAB_SUB_WINDOW_THRESHOLD_BYTES, SHARD_WINDOW_MARGIN_BYTES, SHARD_WINDOW_MAX_MARGIN_BYTES } from './ooc-limits.js';

/**
 * What `scanEntityIndexShard` returns; offsets relative to the bytes it was given (`handoff` is the start of the
 * first record at or after the range end, or -1 at the end of the bytes).
 */
export type ShardScanColumns = ShardColumns;

/** A windowed shard scan that no window up to the margin cap could confirm: the load takes the serial pre-pass. */
export interface GeometryWorkerShardRefusedMessage { type: 'shard-result'; shardIndex: number; windowRefused: true }

/** The wasm call a shard scan makes (`IfcAPI.scanEntityIndexShard`). */
export interface ShardScanApi {
  /** `withTypes` asks for the interned type columns the out-of-core sparse pre-pass needs. */
  scanEntityIndexShard(data: Uint8Array, rangeStart: number, rangeEnd: number, withTypes?: boolean | null): ShardScanColumns;
}

export { SHARD_WINDOW_MARGIN_BYTES, SHARD_WINDOW_MAX_MARGIN_BYTES };

const isStepSpace = (b: number): boolean => b === 0x20 || b === 0x0a || b === 0x0d || b === 0x09;

/** Did this window scan end the way the whole-file scan does? */
export function isWindowScanComplete(window: Uint8Array, shard: ShardScanColumns, rangeStartInWindow = 0): boolean {
  const n = shard.ids.length;
  if (shard.handoff < 0 || (shard.malformedStarts?.length ?? 0) > 0) return false;
  const checkFrom = n > 0 ? shard.starts[n - 1] + shard.lengths[n - 1] : rangeStartInWindow;
  if (n === 0 && shard.handoff < checkFrom) return false;
  for (let i = checkFrom; i < shard.handoff; i++) {
    if (window[i] === 0x2f && window[i + 1] === 0x2a) { // a closed `/* */` comment, as the scanner skips it
      let close = i + 2;
      while (close + 1 < shard.handoff && !(window[close] === 0x2a && window[close + 1] === 0x2f)) close++;
      if (close + 1 >= shard.handoff) return false;
      i = close + 1;
    } else if (!isStepSpace(window[i])) return false;
  }
  return true;
}

/**
 * What to do with one window's scan: `accept` it, `refuse` the shard (a malformed record at EOF, where no larger
 * margin can change the scan, refuses as it does mid-file), or `grow` the margin and scan again.
 */
export function windowScanVerdict(
  window: Uint8Array, shard: ShardScanColumns, rangeStartInWindow: number, atEof: boolean,
): 'accept' | 'refuse' | 'grow' {
  if (atEof) return shard.malformedStarts?.length ? 'refuse' : 'accept';
  return isWindowScanComplete(window, shard, rangeStartInWindow) ? 'accept' : 'grow';
}

/** Shift window-relative offsets back to file offsets, in place. */
export function rebaseShardColumns(shard: ShardScanColumns, base: number): ShardScanColumns {
  if (base === 0) return shard;
  for (let i = 0; i < shard.starts.length; i++) shard.starts[i] += base;
  if (shard.oversizedIdStarts) for (let i = 0; i < shard.oversizedIdStarts.length; i++) shard.oversizedIdStarts[i] += base;
  if (shard.malformedStarts) for (let i = 0; i < shard.malformedStarts.length; i++) shard.malformedStarts[i] += base;
  if (shard.handoff >= 0) shard.handoff += base;
  return shard;
}

/** Sub-window cap for huge SAB shards so WASM linear memory stays <= ~32 MiB. */
const SAB_SUB_WINDOW_BYTES = 16 << 20;

function scanSingleWindow(
  bytes: Uint8Array,
  rangeStart: number,
  rangeEnd: number,
  scan: (window: Uint8Array, rangeStart: number, rangeEnd: number) => ShardScanColumns,
  marginBytes: number,
  maxMarginBytes: number,
): ShardScanColumns | null {
  const from = rangeStart > 0 ? rangeStart - 1 : 0;
  for (let margin = Math.min(Math.max(1, marginBytes), maxMarginBytes); ; margin = Math.min(margin * 8, maxMarginBytes)) {
    const to = Math.min(bytes.length, rangeEnd + margin);
    const window = bytes.subarray(from, to);
    const shard = scan(window, rangeStart - from, rangeEnd - from);
    const verdict = windowScanVerdict(window, shard, rangeStart - from, to === bytes.length);
    if (verdict === 'accept') return rebaseShardColumns(shard, from);
    if (verdict === 'refuse' || margin === maxMarginBytes) return null;
  }
}

/**
 * Scan `[rangeStart, rangeEnd)` of `bytes` through windows (see the module
 * comment). `scan` is `scanEntityIndexShard`; the result's offsets are file
 * offsets, as from a scan of the whole file. Null when no window up to the
 * largest margin could be confirmed.
 */
export function scanShardWindowed(
  bytes: Uint8Array,
  rangeStart: number,
  rangeEnd: number,
  scan: (window: Uint8Array, rangeStart: number, rangeEnd: number) => ShardScanColumns,
  marginBytes = SHARD_WINDOW_MARGIN_BYTES,
  maxMarginBytes = SHARD_WINDOW_MAX_MARGIN_BYTES,
): ShardScanColumns | null {
  if (rangeEnd - rangeStart <= SAB_SUB_WINDOW_THRESHOLD_BYTES) {
    return scanSingleWindow(bytes, rangeStart, rangeEnd, scan, marginBytes, maxMarginBytes);
  }
  const parts: ShardScanColumns[] = [];
  let cursor = rangeStart;
  let finalHandoff = -1;
  while (cursor < rangeEnd) {
    const subEnd = Math.min(rangeEnd, cursor + SAB_SUB_WINDOW_BYTES);
    const sub = scanSingleWindow(bytes, cursor, subEnd, scan, marginBytes, maxMarginBytes);
    if (!sub) return null;
    parts.push(sub);
    finalHandoff = sub.handoff;
    if (finalHandoff < 0 || finalHandoff >= rangeEnd) break;
    cursor = finalHandoff;
  }
  if (parts.length === 1) return parts[0];
  return mergeSubWindowShards(parts, finalHandoff);
}

/** Concatenate contiguous, non-overlapping sub-window scans into one shard result. */
export function mergeSubWindowShards(parts: ShardScanColumns[], handoff: number): ShardScanColumns {
  if (parts.length === 0) {
    return {
      ids: new Uint32Array(0),
      starts: new Uint32Array(0),
      lengths: new Uint32Array(0),
      classes: new Uint8Array(0),
      handoff,
      oversizedIdStarts: new Uint32Array(0),
    };
  }
  if (parts.length === 1) {
    return { ...parts[0], handoff };
  }
  let total = 0;
  let refusals = 0;
  let malformedCount = 0;
  let malformedKnown = true;
  let hasTypes = true;
  for (const p of parts) {
    total += p.ids.length;
    refusals += p.oversizedIdStarts?.length ?? 0;
    malformedCount += p.malformedStarts?.length ?? 0;
    if (!p.malformedStarts) malformedKnown = false;
    if (!p.typeIndices || !p.typeStrings || p.typeIndices.length !== p.ids.length) hasTypes = false;
  }
  const ids = new Uint32Array(total);
  const starts = new Uint32Array(total);
  const lengths = new Uint32Array(total);
  const classes = new Uint8Array(total);
  const oversizedIdStarts = new Uint32Array(refusals);
  const malformedStarts = new Uint32Array(malformedCount);
  let typeIndices: Uint16Array | undefined;
  let typeStrings: string[] | undefined;
  if (hasTypes) {
    const strMap = new Map<string, number>();
    const names: string[] = [];
    const remaps: Uint16Array[] = [];
    const identityRemap: boolean[] = [];
    let overflow = false;
    for (const p of parts) {
      const strs = p.typeStrings!;
      const remap = new Uint16Array(strs.length);
      let isIdentity = true;
      for (let k = 0; k < strs.length; k++) {
        let idx = strMap.get(strs[k]);
        if (idx === undefined) {
          idx = names.length;
          if (idx > 0xffff) { overflow = true; break; }
          names.push(strs[k]);
          strMap.set(strs[k], idx);
        }
        if (idx !== k) isIdentity = false;
        remap[k] = idx;
      }
      if (overflow) break;
      remaps.push(remap);
      identityRemap.push(isIdentity);
    }
    if (!overflow) {
      typeIndices = new Uint16Array(total);
      typeStrings = names;
      let o = 0;
      for (let i = 0; i < parts.length; i++) {
        const src = parts[i].typeIndices!;
        if (identityRemap[i]) {
          typeIndices.set(src, o);
          o += src.length;
        } else {
          const remap = remaps[i];
          for (let k = 0; k < src.length; k++) typeIndices[o++] = remap[src[k]];
        }
      }
    }
  }
  let o = 0;
  let ro = 0;
  let mo = 0;
  for (const p of parts) {
    ids.set(p.ids, o);
    starts.set(p.starts, o);
    lengths.set(p.lengths, o);
    classes.set(p.classes, o);
    o += p.ids.length;
    if (p.oversizedIdStarts?.length) { oversizedIdStarts.set(p.oversizedIdStarts, ro); ro += p.oversizedIdStarts.length; }
    if (p.malformedStarts?.length) { malformedStarts.set(p.malformedStarts, mo); mo += p.malformedStarts.length; }
  }
  return {
    ids, starts, lengths, classes, handoff, oversizedIdStarts,
    ...(malformedKnown ? { malformedStarts } : {}),
    ...(typeIndices && typeStrings ? { typeIndices, typeStrings } : {}),
  };
}

/**
 * {@link scanShardWindowed} through `api`. A runtime that refuses a view over shared memory at the wasm boundary
 * gets a copy of the window (at most its range plus the margin, which on a small file can reach EOF); `onViewRefused` hears the refusal first, and may rethrow.
 */
export function scanShardWindowedOn(
  api: ShardScanApi,
  bytes: Uint8Array,
  rangeStart: number,
  rangeEnd: number,
  onViewRefused: (error: unknown) => void,
): ShardScanColumns | null {
  return scanShardWindowed(bytes, rangeStart, rangeEnd, (window, start, end) => {
    try {
      return api.scanEntityIndexShard(window, start, end, true);
    } catch (error) {
      onViewRefused(error);
      return api.scanEntityIndexShard(window.slice(), start, end, true);
    }
  });
}
