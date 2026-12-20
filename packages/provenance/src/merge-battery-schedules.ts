/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { DEFAULT_MERGE_SEMANTICS, type MergeOp, type MergeSemantics, type ModelState } from './merge-model.js';
import { buildBaseModel, generateClientOps, mulberry32 } from './merge-battery-workload.js';

/** One generated schedule: a base model and both clients' op sets. */
interface Schedule {
  index: number;
  base: ModelState;
  opsA: MergeOp[];
  opsB: MergeOp[];
}

/**
 * The schedule stream shared by the battery and spatial ablation. Generation reads only the
 * seeded PRNG and the op model, so the same seed yields
 * byte-identical schedules in both modes. That is what makes the ablation an
 * ablation (one variable changed) rather than a second experiment; a test
 * pins it.
 */
export function* enumerateSchedules(
  schedules: number,
  seed: number,
  semantics: MergeSemantics = DEFAULT_MERGE_SEMANTICS,
): Generator<Schedule> {
  const rng = mulberry32(seed);
  for (let index = 0; index < schedules; index++) {
    const base = buildBaseModel(rng);
    const opsA = generateClientOps(base, { client: 'a', scheduleIndex: index, rng }, semantics);
    const opsB = generateClientOps(base, { client: 'b', scheduleIndex: index, rng }, semantics);
    yield { index, base, opsA, opsB };
  }
}
