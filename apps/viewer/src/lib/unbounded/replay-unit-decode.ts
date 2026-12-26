/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ReadSourceBytes } from './duplicate-records.js';
import { EntityBlockIndex, type EntityBlockSpan, type SerializedEntityBlocks } from './entity-block-index.js';
import { scoutUnitScales } from './scout-unit-scales.js';
import { findStepRecordInBlock, type DecodedStepRecord } from './step-record-decode.js';
import { MAX_BLOCK_READ_BYTES } from './step-record-fetch.js';
import { projectUnitReferences } from './step-unit-decode.js';

export const MAX_REPLAY_UNIT_IDS = 4096;
const MAX_UNIT_READ_BYTES = 64 * 1024 * 1024;

/** Thrown when replay unit lookup exceeds its block, byte, reference, or probe budget. */
export class ReplayUnitBudgetError extends RangeError {
  constructor(message: string) {
    super(message);
    this.name = 'ReplayUnitBudgetError';
  }
}

/** Resolve the final project's units through the same reader as the scout.
 * Scout units are a fallback for files without a project. */
export async function resolveReplayUnits(
  projectIds: Iterable<number>, scoutSeeds: () => AsyncIterable<number>,
  serialized: SerializedEntityBlocks, read: ReadSourceBytes,
) {
  const blocks = EntityBlockIndex.fromSerialized(serialized);
  const units = new Map<number, DecodedStepRecord>();
  const probes = { remaining: MAX_REPLAY_UNIT_IDS * 16 };
  let visits = 0;
  let remaining = MAX_UNIT_READ_BYTES;
  let cached: { start: number; bytes: Uint8Array } | undefined;
  async function lookup(id: number): Promise<DecodedStepRecord | null> {
    if (++visits > MAX_REPLAY_UNIT_IDS) throw new ReplayUnitBudgetError('IFC replay unit reference budget exceeded');
    let spans: EntityBlockSpan[];
    try {
      spans = blocks.findSpansForId(id, probes).sort((a, b) => b.start - a.start);
    } catch (error) {
      if (error instanceof RangeError) throw new ReplayUnitBudgetError(error.message);
      throw error;
    }
    for (const { start, byteLength } of spans) {
      if (byteLength > MAX_BLOCK_READ_BYTES) throw new ReplayUnitBudgetError('IFC replay unit block exceeds read budget');
      if (cached?.start !== start) {
        remaining -= byteLength;
        if (remaining < 0) throw new ReplayUnitBudgetError('IFC replay unit read budget exceeded');
        cached = { start, bytes: await read(start, start + byteLength) };
      }
      const rec = findStepRecordInBlock(cached.bytes, id);
      if (rec) return rec;
    }
    return null;
  }

  let projectAssignment: number | undefined;
  let hasProject = false;
  for (const id of projectIds) {
    const rec = await lookup(id);
    if (rec?.upperType !== 'IFCPROJECT') continue;
    hasProject = true;
    [projectAssignment] = projectUnitReferences(rec);
    units.set(id, rec);
    break;
  }

  const pending = new Set<number>();
  function enqueue(id: number): void {
    pending.add(id);
    if (pending.size > MAX_REPLAY_UNIT_IDS) throw new ReplayUnitBudgetError('IFC replay unit reference budget exceeded');
  }
  if (projectAssignment !== undefined) {
    enqueue(projectAssignment);
  } else if (!hasProject) {
    for await (const seed of scoutSeeds()) enqueue(seed);
  }
  for (const id of pending) {
    if (units.has(id)) continue;
    const rec = await lookup(id);
    if (!rec || (id === projectAssignment && rec.upperType !== 'IFCUNITASSIGNMENT')) continue;
    units.set(id, rec);
    for (const ref of projectUnitReferences(rec)) enqueue(ref);
  }
  return scoutUnitScales(units, hasProject);
}
