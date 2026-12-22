/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Property battery for merge soundness: randomized two-client operation
 * schedules must produce zero unsound auto-merges, while still reporting the
 * conflict rate.
 *
 * Every schedule: build a randomized base model (merge-battery-workload.ts:
 * seeded mulberry32, the PRNG dag-engine.test.ts uses; no Date.now / bare
 * Math.random anywhere), have two simulated clients each derive an op set
 * against their own replica of the base, then:
 *
 * - run {@link createCommutationCertificate}. If it certifies, the schedule
 *   was AUTO-MERGED: the certificate's own internal check already replayed
 *   both orders and required byte-identical convergence, and this battery
 *   counts any `apply-failed` / `non-commutative` outcome (predicate said
 *   "safe", replay disagreed) as an UNSOUND AUTO-MERGE. The exam bar is
 *   exactly zero of those across all schedules.
 * - if it refuses with `conflict`, the schedule is FLAGGED. Ground truth is
 *   then computed where computable ({@link attemptBothOrders}): if both
 *   orders replay cleanly AND converge byte-identically, the ops actually
 *   commuted and the flag was a FALSE CONFLICT; if either order fails to
 *   apply or the orders diverge, the flag was a true conflict.
 *
 * Reported rates:
 * - `conflictRate`   = flaggedConflicts / schedules.
 * - `falseConflictRate` = falseConflicts / groundTruthConvergent, where
 *   groundTruthConvergent = autoMerged + falseConflicts (every schedule
 *   whose ground truth is "commutes"). This is the soundness criterion
 *   quantity (below 20%, or provable auto-merge is
 *   "technically true but practically annoying").
 *
 * A sample of issued certificates (every `verifyEvery`-th) is additionally
 * pushed through {@link verifyCommutationCertificate}; any failure is
 * reported (and fails the validation -- a certificate that does not verify is
 * worthless).
 *
 * ## Spatial decomposition (spatial-rule ablation)
 *
 * The G2 red-team review (packages/provenance/test/merge-battery.test.ts §4)
 * showed that under the v0 op model the SPATIAL half of the conflict
 * predicate could not produce a true conflict at all: application was purely
 * per-node, so node-disjoint ops always commuted byte-identically, and every
 * spatial-only flag was false by construction. The op model now carries
 * host/opening coupling (containment rejection + lazy void re-cut, in
 * merge-model-hosting.ts, applied by `applyOp` in merge-model.ts), so the
 * workload's base model (`merge-battery-workload.ts`) plants real hosts with
 * real openings and its client generator edits both sides of that relationship.
 *
 * To make the finding falsifiable rather than merely re-run, every flagged
 * schedule is classified by WHICH rule fired -- structural-only, spatial-only
 * or both -- and ground truth is tallied per class. The two key numbers are
 * {@link MergeBatteryReport.spatialFiredFalseConflictRate}
 * (over-approximation restricted to schedules where the spatial rule fired)
 * and {@link MergeBatteryReport.spatialOnlyTrueConflicts} (conflicts that
 * ONLY the spatial rule caught -- if that is zero, the rule earns nothing and
 * the pre-committed consequence is to delete it).
 */

import { DEFAULT_EPSILON_MM } from './footprint.js';
import { DEFAULT_MERGE_SEMANTICS, type MergeSemantics } from './merge-model.js';
import {
  attemptBothOrders,
  createCommutationCertificate,
  verifyCommutationCertificate,
} from './commutation.js';
import { enumerateSchedules } from './merge-battery-schedules.js';

export { buildBaseModel, generateClientOps, mulberry32, type Rng } from './merge-battery-workload.js';
export { runSpatialAblation, type SpatialAblationReport } from './merge-battery-ablation.js';
export {
  runDerivedCutSensitivity,
  type DerivedCutSensitivityReport,
  type SensitivityVariant,
} from './merge-battery-sensitivity.js';

export interface MergeBatteryOptions {
  /** Default 1000 (the merge-soundness validation count). */
  schedules?: number;
  /** Default 20260724. */
  seed?: number;
  /** Default {@link DEFAULT_EPSILON_MM}. */
  epsilonMm?: number;
  /** Verify every N-th issued certificate end to end (0 disables).
   *  Default 25. */
  verifyEvery?: number;
  /**
   * Op-model semantics the schedules are SCORED under -- applied, replayed,
   * certified. Default {@link DEFAULT_MERGE_SEMANTICS} (the B4.2 semantics
   * every published number was measured under). The G4 item 7 sensitivity
   * variants pass `{ cuts: 'derived' }` and/or `{ containment: 'off' }` here.
   */
  semantics?: MergeSemantics;
  /**
   * Op-model semantics the SCHEDULE STREAM is generated under. Deliberately
   * separate from {@link MergeBatteryOptions.semantics} and defaulting to
   * {@link DEFAULT_MERGE_SEMANTICS} in both cases, because a sensitivity
   * variant that changes generation AND scoring changes two variables: the
   * generator drops candidates its own replica rejects, so containment-off
   * generation yields different op sets and the resulting count could not be
   * attributed to the schedules the headline was measured on. Set it equal to
   * `semantics` to ask the other question (what the world looks like if the
   * model had always worked that way); `runDerivedCutSensitivity` reports
   * both.
   */
  generatorSemantics?: MergeSemantics;
}

/** Ground-truth tally for one class of flagged schedule (B4.2). */
interface ConflictClassTally {
  flagged: number;
  /** Ground truth says the orders genuinely do not commute. */
  trueConflicts: number;
  /** Ground truth says they commuted: the flag was over-approximation. */
  falseConflicts: number;
  /** Of `trueConflicts`: an order failed to apply (a spatial rejection, or a
   *  target the other client removed). */
  trueApplyFailed: number;
  /** Of `trueConflicts`: both orders applied but produced different bytes
   *  (in this model: a stale void cut). */
  trueDiverged: number;
}

export interface MergeBatteryReport {
  schedules: number;
  seed: number;
  epsilonMm: number;
  /** Schedules the predicate cleared and the merge converged on. */
  autoMerged: number;
  /** Predicate said "no conflict" but replay failed or diverged. The exam
   *  bar is exactly zero. */
  unsoundAutoMerges: number;
  unsoundScheduleIndices: readonly number[];
  flaggedConflicts: number;
  /** Flagged, and ground truth confirms the orders genuinely do not commute
   *  (an order fails to apply, or the orders diverge). */
  trueConflicts: number;
  /** Flagged, but both orders replay cleanly and converge byte-identically:
   *  the ops commuted and the flag was over-approximation. */
  falseConflicts: number;
  /** autoMerged + falseConflicts: every schedule whose ground truth is
   *  "commutes". */
  groundTruthConvergent: number;
  conflictRate: number;
  /** falseConflicts / groundTruthConvergent (0 when the denominator is 0). */
  falseConflictRate: number;
  /**
   * Flagged schedules split by WHICH half of the predicate fired, with ground
   * truth per class (B4.2; the decomposition the G2 red-team review computed
   * by hand). Classification is at schedule level: a schedule is
   * `structuralOnly` if no flagged cross pair was spatial, `spatialOnly` if
   * none was structural, `both` otherwise. The three `flagged` counts sum to
   * {@link MergeBatteryReport.flaggedConflicts}.
   */
  byRule: {
    structuralOnly: ConflictClassTally;
    spatialOnly: ConflictClassTally;
    both: ConflictClassTally;
  };
  /** Schedules where the spatial rule fired at all (spatialOnly + both). */
  spatialFiredFlagged: number;
  spatialFiredTrueConflicts: number;
  spatialFiredFalseConflicts: number;
  /**
   * THE B4.2 exam number: false-conflict rate RESTRICTED to schedules where
   * the spatial rule fired -- `spatialFiredFalseConflicts /
   * spatialFiredFlagged`. Measured against the plan's < 20% bar.
   */
  spatialFiredFalseConflictRate: number;
  /**
   * THE B4.2 kill number: conflicts that ONLY the spatial rule caught. Under
   * the v0 (purely per-node) op model this was provably 0, which is what made
   * the spatial half of the predicate unfalsifiable. If it is still 0 under
   * the coupled semantics, the pre-committed consequence is to delete the
   * spatial rule.
   */
  spatialOnlyTrueConflicts: number;
  /** spatialFiredFalseConflictRate < 0.2 (the plan's bar, restricted). */
  spatialKillCriterionPass: boolean;
  /** spatialOnlyTrueConflicts > 0: the spatial rule earns its place. */
  spatialRuleContributes: boolean;
  certificatesIssued: number;
  certificatesVerified: number;
  certificateFailures: number;
  /** Zero unsound auto-merges AND zero certificate verification failures. */
  examPass: boolean;
  /** falseConflictRate < 0.2 (plan section 5, M4). */
  killCriterionPass: boolean;
  elapsedMs: number;
}

export async function runMergeBattery(options: MergeBatteryOptions = {}): Promise<MergeBatteryReport> {
  const schedules = options.schedules ?? 1000;
  const seed = options.seed ?? 20260724;
  const epsilonMm = options.epsilonMm ?? DEFAULT_EPSILON_MM;
  const verifyEvery = options.verifyEvery ?? 25;
  const semantics = options.semantics ?? DEFAULT_MERGE_SEMANTICS;
  const generatorSemantics = options.generatorSemantics ?? DEFAULT_MERGE_SEMANTICS;

  const start = performance.now();

  let autoMerged = 0;
  const unsoundScheduleIndices: number[] = [];
  let flaggedConflicts = 0;
  let trueConflicts = 0;
  let falseConflicts = 0;
  let certificatesIssued = 0;
  let certificatesVerified = 0;
  let certificateFailures = 0;

  const emptyTally = (): ConflictClassTally => ({
    flagged: 0,
    trueConflicts: 0,
    falseConflicts: 0,
    trueApplyFailed: 0,
    trueDiverged: 0,
  });
  const byRule = { structuralOnly: emptyTally(), spatialOnly: emptyTally(), both: emptyTally() };

  for (const { index: s, base, opsA, opsB } of enumerateSchedules(schedules, seed, generatorSemantics)) {
    const outcome = await createCommutationCertificate({
      base,
      opsA,
      opsB,
      epsilonMm,
      clientA: 'client-a',
      clientB: 'client-b',
      semantics,
    });

    if (outcome.ok) {
      autoMerged++;
      certificatesIssued++;
      if (verifyEvery > 0 && certificatesIssued % verifyEvery === 0) {
        const verification = await verifyCommutationCertificate(outcome.certificate, base, opsA, opsB, { semantics });
        certificatesVerified++;
        if (!verification.ok) certificateFailures++;
      }
    } else if (outcome.reason === 'conflict') {
      flaggedConflicts++;
      const anyStructural = outcome.conflicts.some((c) => c.result.structural);
      const anySpatial = outcome.conflicts.some((c) => c.result.spatial);
      const tally = anyStructural && anySpatial ? byRule.both : anySpatial ? byRule.spatialOnly : byRule.structuralOnly;
      tally.flagged++;
      const truth = attemptBothOrders(base, opsA, opsB, semantics);
      if (truth.status === 'converged') {
        falseConflicts++;
        tally.falseConflicts++;
      } else {
        trueConflicts++;
        tally.trueConflicts++;
        if (truth.status === 'apply-failed') tally.trueApplyFailed++;
        else tally.trueDiverged++;
      }
    } else {
      // apply-failed / non-commutative on a predicate-approved pair: the
      // definition of an unsound auto-merge.
      unsoundScheduleIndices.push(s);
    }
  }

  const elapsedMs = performance.now() - start;
  const groundTruthConvergent = autoMerged + falseConflicts;
  const conflictRate = schedules === 0 ? 0 : flaggedConflicts / schedules;
  const falseConflictRate = groundTruthConvergent === 0 ? 0 : falseConflicts / groundTruthConvergent;
  const unsoundAutoMerges = unsoundScheduleIndices.length;

  const spatialFiredFlagged = byRule.spatialOnly.flagged + byRule.both.flagged;
  const spatialFiredTrueConflicts = byRule.spatialOnly.trueConflicts + byRule.both.trueConflicts;
  const spatialFiredFalseConflicts = byRule.spatialOnly.falseConflicts + byRule.both.falseConflicts;
  const spatialFiredFalseConflictRate =
    spatialFiredFlagged === 0 ? 0 : spatialFiredFalseConflicts / spatialFiredFlagged;

  return {
    schedules,
    seed,
    epsilonMm,
    autoMerged,
    unsoundAutoMerges,
    unsoundScheduleIndices,
    flaggedConflicts,
    trueConflicts,
    falseConflicts,
    groundTruthConvergent,
    conflictRate,
    falseConflictRate,
    byRule,
    spatialFiredFlagged,
    spatialFiredTrueConflicts,
    spatialFiredFalseConflicts,
    spatialFiredFalseConflictRate,
    spatialOnlyTrueConflicts: byRule.spatialOnly.trueConflicts,
    spatialKillCriterionPass: spatialFiredFalseConflictRate < 0.2,
    spatialRuleContributes: byRule.spatialOnly.trueConflicts > 0,
    certificatesIssued,
    certificatesVerified,
    certificateFailures,
    examPass: unsoundAutoMerges === 0 && certificateFailures === 0,
    killCriterionPass: falseConflictRate < 0.2,
    elapsedMs,
  };
}

/* Wilson score interval (G4 review item 5)                              */
/* ------------------------------------------------------------------ */

/** z for a two-sided 95% normal interval. */
export const Z_95 = 1.959963984540054;

export interface WilsonInterval {
  low: number;
  high: number;
}

/**
 * Wilson score interval for a binomial proportion -- the interval to quote on
 * the restricted false-conflict rate, whose denominator (schedules where the
 * spatial rule fired) is small enough that the normal approximation is
 * misleading and small enough that a bare point estimate oversells its own
 * precision. The G4 red-team review computed [28.2%, 54.7%] for 20/49; this
 * function is what the gate script quotes, and a test pins that value so the
 * number in the report is derived rather than transcribed.
 *
 * Wilson rather than Wald: Wald's interval on 20/49 would be symmetric about
 * the point estimate and can leave [0, 1] entirely for extreme proportions,
 * which is exactly the regime a "zero unsound merges" style claim lives in.
 */
export function wilsonInterval(successes: number, trials: number, z: number = Z_95): WilsonInterval {
  if (!Number.isFinite(successes) || !Number.isFinite(trials) || successes < 0 || trials < 0) {
    throw new Error('@ifc-lite/provenance: wilsonInterval: successes and trials must be non-negative finite numbers');
  }
  if (successes > trials) {
    throw new Error(`@ifc-lite/provenance: wilsonInterval: successes (${successes}) exceeds trials (${trials})`);
  }
  // A non-finite or negative z silently produces NaN / an inverted interval,
  // which would be printed as a confidence interval by the gate script.
  if (!Number.isFinite(z) || z < 0) {
    throw new Error(`@ifc-lite/provenance: wilsonInterval: z (${z}) must be a non-negative finite number`);
  }
  // No trials, no information: the honest interval is the whole range, not a
  // point at zero.
  if (trials === 0) return { low: 0, high: 1 };
  const p = successes / trials;
  const z2 = z * z;
  const denominator = 1 + z2 / trials;
  const centre = (p + z2 / (2 * trials)) / denominator;
  const margin = (z / denominator) * Math.sqrt((p * (1 - p)) / trials + z2 / (4 * trials * trials));
  return { low: Math.max(0, centre - margin), high: Math.min(1, centre + margin) };
}
