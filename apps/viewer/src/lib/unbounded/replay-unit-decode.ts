/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ReadSourceBytes } from './duplicate-records.js';
import { EntityBlockIndex, type SerializedEntityBlocks } from './entity-block-index.js';
import { findStepRecordInBlock, type DecodedStepRecord } from './step-record-decode.js';
import { MAX_BLOCK_READ_BYTES } from './step-record-fetch.js';
import { projectUnitReferences, resolveProjectUnitScales } from './step-unit-decode.js';

const MAX_UNIT_IDS = 4096;
const MAX_UNIT_READ_BYTES = 64 * 1024 * 1024;

/** Resolve the projects and units identified by the scout using their actual
 * final definitions. The reader masks the shadowed spans before decoding. */
export async function resolveReplayUnits(seeds: Iterable<number>, serialized: SerializedEntityBlocks, read: ReadSourceBytes) {
  const pending = new Set<number>(seeds);
  const blocks = EntityBlockIndex.fromSerialized(serialized);
  const units = new Map<number, DecodedStepRecord>();
  const probes = { remaining: MAX_UNIT_IDS * 16 };
  let remaining = MAX_UNIT_READ_BYTES;
  let cached: { start: number; bytes: Uint8Array } | undefined;
  for (const id of pending) {
    if (pending.size > MAX_UNIT_IDS) throw new RangeError('IFC replay unit reference budget exceeded');
    const spans = blocks.findSpansForId(id, probes).sort((a, b) => b.start - a.start);
    for (const { start, byteLength } of spans) {
      if (byteLength > MAX_BLOCK_READ_BYTES) throw new RangeError('IFC replay unit block exceeds read budget');
      if (cached?.start !== start) {
        remaining -= byteLength;
        if (remaining < 0) throw new RangeError('IFC replay unit read budget exceeded');
        cached = { start, bytes: await read(start, start + byteLength) };
      }
      const rec = findStepRecordInBlock(cached.bytes, id);
      if (!rec) continue;
      units.set(id, rec);
      for (const ref of projectUnitReferences(rec)) pending.add(ref);
      break;
    }
  }
  return resolveProjectUnitScales(units);
}
