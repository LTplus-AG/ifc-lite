/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcAPI } from '@ifc-lite/wasm';
import type { EntityBlockSpan } from './entity-block-index.js';

const RANGE_BYTES = 8192;
const MAX_RANGES = 32768;

interface RecordRange extends EntityBlockSpan {
  minId: number;
  maxId: number;
}

interface Columns {
  ids: Uint32Array;
  starts: Uint32Array;
  lengths: Uint32Array;
  malformedStarts: Uint32Array;
  oversizedIdStarts: Uint32Array;
}

/** The scanner emits monotonic blocks. Only narrow a block when the shard
 * scanner agrees on both boundaries and strictly increasing record IDs. */
function subdivide(bytes: Uint8Array, start: number, scan: Columns): RecordRange[] | undefined {
  const { ids, starts, lengths, malformedStarts, oversizedIdStarts } = scan;
  const last = ids.length - 1;
  if (malformedStarts.length || oversizedIdStarts.length || starts[0] !== 0 ||
    starts[last]! + lengths[last]! !== bytes.length) return;

  const ranges: RecordRange[] = [];
  let first = 0;
  for (let i = 0; i <= last; i++) {
    if (i && ids[i]! <= ids[i - 1]!) return;
    const offset = starts[first]!;
    const byteLength = starts[i]! + lengths[i]! - offset;
    if (byteLength >= RANGE_BYTES || i === last) {
      ranges.push({ minId: ids[first]!, maxId: ids[i]!, start: start + offset, byteLength });
      first = i + 1;
    }
  }
  return ranges;
}

function requested(ids: Uint32Array, range: RecordRange): boolean {
  let lo = 0, hi = ids.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (ids[mid]! < range.minId) lo = mid + 1;
    else hi = mid;
  }
  return lo < ids.length && ids[lo]! <= range.maxId;
}

/** Per mesh task, across batch resets. Never retain source bytes or WASM
 * views. A full cache leaves other blocks on the original bounded path. */
export class SparseBlockRanges {
  private readonly blocks = new Map<number, RecordRange[]>();
  private remaining = MAX_RANGES;

  canLearn(block: EntityBlockSpan): boolean {
    return this.remaining > 0 && block.byteLength > RANGE_BYTES && !this.blocks.has(block.start);
  }

  learn(api: Pick<IfcAPI, 'scanEntityIndexShard'>, start: number, bytes: Uint8Array): void {
    if (!this.remaining) return;
    const columns: Columns = api.scanEntityIndexShard(bytes, 0, bytes.length, false);
    const parts = subdivide(bytes, start, columns);
    if (parts && parts.length <= this.remaining) {
      this.blocks.set(start, parts);
      this.remaining -= parts.length;
    }
  }

  select(block: EntityBlockSpan, ids: Uint32Array, probes: { remaining: number }): EntityBlockSpan[] {
    const parts = this.blocks.get(block.start);
    if (!parts) return [block];
    return parts.filter(range => {
      if (--probes.remaining < 0) throw new RangeError('IFC block lookup budget exceeded');
      return requested(ids, range);
    });
  }
}
