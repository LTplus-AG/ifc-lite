/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { AmbiguousSetKeyError } from './composite-encoding.js';
import {
  conflictPredicate,
  unionAabb,
  DEFAULT_EPSILON_MM,
  type Aabb,
  type Footprint,
  type SpatialRuleMode,
} from './footprint.js';
import {
  applyOps,
  buildStateDag,
  canonicalStateBytes,
  computeMergeOpFootprint,
  DEFAULT_MERGE_SEMANTICS,
  OpApplicationError,
  type MergeOp,
  type MergeSemantics,
  type ModelState,
} from './merge-model.js';
import { PayloadDomainError } from './node-hash.js';
import type { OpConflict, OpSetSummary } from './commutation.js';

export interface CrossAnalysis {
  fpsA: Footprint[];
  fpsB: Footprint[];
  conflicts: OpConflict[];
}

/** One structure-DAG build, both op sets footprinted, every cross pair (one
 *  op from A, one from B) run through `conflictPredicate`. Ops within a
 *  single client's set are sequenced by that client and never checked
 *  against each other. */
export function analyzeCrossPairs(
  base: ModelState,
  opsA: readonly MergeOp[],
  opsB: readonly MergeOp[],
  epsilonMm: number,
  spatialRule: SpatialRuleMode,
): CrossAnalysis {
  const dag = buildStateDag(base);
  const fpsA = opsA.map((op) => computeMergeOpFootprint(dag, base, op));
  const fpsB = opsB.map((op) => computeMergeOpFootprint(dag, base, op));
  const conflicts: OpConflict[] = [];
  for (const fpA of fpsA) {
    for (const fpB of fpsB) {
      const result = conflictPredicate(fpA, fpB, { epsilonMm, spatialRule });
      if (result.conflict) conflicts.push({ aOpId: fpA.opId, bOpId: fpB.opId, result });
    }
  }
  return { fpsA, fpsB, conflicts };
}

/** Cross-pair conflict scan (see {@link analyzeCrossPairs}), conflicts only.
 *  `spatialRule` defaults to `'enabled'`; `'disabled'` is the spatial-rule ablation
 *  (structural overlap only). */
export function findCrossConflicts(
  base: ModelState,
  opsA: readonly MergeOp[],
  opsB: readonly MergeOp[],
  epsilonMm: number = DEFAULT_EPSILON_MM,
  spatialRule: SpatialRuleMode = 'enabled',
): OpConflict[] {
  return analyzeCrossPairs(base, opsA, opsB, epsilonMm, spatialRule).conflicts;
}

export type ReplayOutcome =
  | { status: 'converged'; merged: ModelState }
  | { status: 'diverged' }
  | { status: 'apply-failed'; order: 'ab' | 'ba'; message: string };

/** Replay base+A+B and base+B+A; report convergence. This is the computable
 *  ground truth the battery scores false conflicts against. `semantics`
 *  selects the op model (default {@link DEFAULT_MERGE_SEMANTICS}); the G4
 *  item 7 sensitivity variants replay the SAME schedules under a different
 *  one. */
export function attemptBothOrders(
  base: ModelState,
  opsA: readonly MergeOp[],
  opsB: readonly MergeOp[],
  semantics: MergeSemantics = DEFAULT_MERGE_SEMANTICS,
): ReplayOutcome {
  let ab: ModelState;
  try {
    ab = applyOps(applyOps(base, opsA, semantics), opsB, semantics);
  } catch (err) {
    if (err instanceof OpApplicationError) return { status: 'apply-failed', order: 'ab', message: err.message };
    throw err;
  }
  let ba: ModelState;
  try {
    ba = applyOps(applyOps(base, opsB, semantics), opsA, semantics);
  } catch (err) {
    if (err instanceof OpApplicationError) return { status: 'apply-failed', order: 'ba', message: err.message };
    throw err;
  }
  const bytes: string[] = [];
  for (const [order, state] of [['ab', ab], ['ba', ba]] as const) {
    try {
      bytes.push(canonicalStateBytes(state));
    } catch (err) {
      // A state the node hash rejects can never be committed, so the merge fails.
      if (err instanceof AmbiguousSetKeyError || err instanceof PayloadDomainError) {
        return { status: 'apply-failed', order, message: err.message };
      }
      throw err;
    }
  }
  if (bytes[0] !== bytes[1]) return { status: 'diverged' };
  return { status: 'converged', merged: ab };
}

export function summarize(client: string, ops: readonly MergeOp[], fps: readonly Footprint[]): OpSetSummary {
  const written = new Set<string>();
  const regions: Aabb[] = [];
  for (const fp of fps) {
    for (const id of fp.writtenNodes) written.add(id);
    if (fp.region) regions.push(fp.region);
  }
  return {
    client,
    opIds: ops.map((op) => op.opId),
    writtenNodes: [...written].sort(),
    region: regions.length > 0 ? unionAabb(regions) : null,
  };
}
