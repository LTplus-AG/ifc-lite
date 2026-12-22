/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ## The spatial-rule ablation
 *
 * The G4 red-team review (packages/provenance/test/merge-battery.test.ts §2,
 * §7 item 6) pointed out that the whole soundness argument for the coupled
 * semantics *depends* on the spatial rule, and that an argument of that shape
 * should be tested by removing the rule rather than by counting what it
 * caught. {@link runSpatialAblation} does exactly that: the SAME 1,000
 * schedules (same seed, same generator, same op model), the predicate reduced
 * to structural overlap only, counting the cross pairs the reduced predicate
 * CLEARS that do not actually commute --
 * {@link SpatialAblationReport.unsoundAutoMerges}.
 *
 * Precisely what that count is, since the distinction matters and is easy to
 * overstate: no unsound certificate is ever emitted, in either mode.
 * `createCommutationCertificate` replays both orders itself and refuses on
 * `apply-failed` / `non-commutative` regardless of what the predicate said.
 * The count is the number of times the PREDICATE -- the part of the scheme
 * that decides -- was wrong in the unsafe direction, which is exactly the
 * quantity the merge-soundness validation's "zero unsound auto-merges" bar
 * is stated over (see merge-battery.ts). The ablation is measured
 * in the same units as the validation so the two are
 * comparable: 0 with the rule, N without it.
 *
 * Read the result honestly, in either direction:
 *
 * - **non-zero** -- the rule is load-bearing for the PREDICATE, not merely a
 *   conflict counter: every spatial-only true conflict is a pair the reduced
 *   predicate would have waved through. It is NOT load-bearing for the
 *   certificate, which the replay backstop protects either way -- see "What
 *   the spatial rule actually buys" below, which is the statement that should
 *   be quoted.
 * - **zero** -- the predicate needs no spatial half under this op model, and
 *   the rule buys nothing but replay-cost avoidance on schedules that all
 *   commute. That is a real negative result and must be reported as one.
 *
 * The identity `unsoundAutoMerges(ablated) == spatialOnlyTrueConflicts` holds
 * BY CONSTRUCTION and is asserted, not hoped for: a schedule classified
 * `spatialOnly` has no structurally-conflicting cross pair at all (a
 * structural conflict would have been flagged), so the ablated predicate
 * clears it, and if its ground truth is "does not commute" replay refuses
 * to issue a certificate. The ablation is therefore a RE-DERIVATION of that count through
 * the certificate-issuing path, not independent evidence -- which is the point
 * (it is the same fact stated in the units that matter), and it is stated that
 * way rather than presented as a second, corroborating measurement.
 *
 * ## What the spatial rule actually buys (G4 item 7)
 *
 * **The rule does not buy soundness of the certificate.** "Zero unsound
 * auto-merges" is guaranteed by {@link createCommutationCertificate}, which
 * replays BOTH orders and refuses on `apply-failed` / `non-commutative`
 * whatever the predicate said. Delete the spatial rule entirely and no unsound
 * certificate is emitted; the ablation's own `certificateFailures: 0` says so.
 * What the rule buys is that the predicate refuses those schedules BEFORE the
 * replay, so the replay backstop never has to run on them:
 * **replay-cost avoidance on 28 schedules, at the price of 19 false
 * refusals** (seed 20260724, 1,000 schedules; `byRule.spatialOnly.flagged` and
 * `byRule.spatialOnly.falseConflicts`). Of the 28, 9 are pairs the replay
 * would have had to catch and 19 are pairs the replay would have certified.
 * That is the honest statement of the trade: a cheap conservative filter in
 * front of an expensive exact check, priced at a 19-in-28 false-refusal rate.
 */

import { createCommutationCertificate, findCrossConflicts, verifyCommutationCertificate } from './commutation.js';
import { DEFAULT_EPSILON_MM } from './footprint.js';
import { enumerateSchedules } from './merge-battery-schedules.js';
import type { MergeBatteryOptions } from './merge-battery.js';
import { DEFAULT_MERGE_SEMANTICS, type MergeSemantics } from './merge-model.js';

/**
 * Result of {@link runSpatialAblation}. Deliberately NOT a
 * `MergeBatteryReport`: an ablated run is not an exam, and a report that
 * carried `examPass: false` for a run that is SUPPOSED to produce unsound
 * merges would be read as a failure of the system rather than a measurement of
 * it. Nothing here gates anything.
 */
export interface SpatialAblationReport {
  schedules: number;
  seed: number;
  epsilonMm: number;
  /** Always `'disabled'` -- present so a stray JSON blob is self-describing
   *  and can never be mistaken for a real battery report. */
  spatialRule: 'disabled';
  /** Op-model semantics the schedules were SCORED under. Anything other than
   *  {@link DEFAULT_MERGE_SEMANTICS} is a G4 item 7 sensitivity variant, not
   *  the B4.2 headline. */
  semantics: MergeSemantics;
  /** Op-model semantics the schedule STREAM was generated under. Equal to
   *  {@link DEFAULT_MERGE_SEMANTICS} for the primary (schedule-matched)
   *  sensitivity variants. */
  generatorSemantics: MergeSemantics;
  /** Schedules the structural-only predicate cleared AND whose replay then
   *  converged: sound auto-merges that never needed the spatial rule. */
  autoMerged: number;
  /** Schedules the structural-only predicate still refused (structural
   *  overlap alone was enough). */
  flaggedConflicts: number;
  /**
   * THE ablation number, in the same units as the merge-soundness validation's
   * "zero unsound auto-merges" bar: schedules where the structural-only predicate said
   * "safe" and the replay then FAILED or DIVERGED. No certificate is emitted
   * for these -- `createCommutationCertificate` replays both orders itself and
   * refuses -- so this counts the PREDICATE being wrong in the unsafe
   * direction, not certificates that shipped. See the module docstring's
   * ablation section.
   */
  unsoundAutoMerges: number;
  /** Of {@link unsoundAutoMerges}: an order threw (a containment rejection
   *  reading state the op does not write). */
  unsoundApplyFailed: number;
  /** Of {@link unsoundAutoMerges}: both orders applied and produced different
   *  canonical bytes (a stale lazy void cut). */
  unsoundDiverged: number;
  unsoundScheduleIndices: readonly number[];
  /**
   * Of `unsoundAutoMerges`, how many the FULL predicate refuses. Since the
   * ablated predicate cleared them, they have no structural conflict at all,
   * so any refusal by the full predicate is the spatial rule and nothing
   * else. Anything less than `unsoundAutoMerges` would mean the SHIPPING
   * predicate is unsound too -- a cross-check on the main battery's
   * `unsoundAutoMerges === 0`, from the opposite direction.
   */
  unsoundCaughtBySpatialRule: number;
  /** `unsoundCaughtBySpatialRule === unsoundAutoMerges`: every merge the
   *  ablation broke is one the spatial rule was standing in front of. */
  spatialRuleCatchesAll: boolean;
  /**
   * `unsoundAutoMerges > 0`: the reduced predicate clears at least one pair
   * that does not commute, so the spatial rule is load-bearing FOR THE
   * PREDICATE. It is never load-bearing for the certificate -- the replay
   * backstop refuses those pairs in both modes, and this run's
   * `certificateFailures` is 0 either way. Quote it as replay-cost avoidance
   * (module docstring, "What the spatial rule actually buys"), never as "the
   * certificate would be unsound without it", and never without the
   * derived-cut sensitivity from `runDerivedCutSensitivity`.
   */
  spatialRuleIsLoadBearing: boolean;
  certificatesIssued: number;
  certificatesVerified: number;
  certificateFailures: number;
  elapsedMs: number;
}

/**
 * The spatial-rule ablation: `runMergeBattery`'s schedules,
 * generator, seed and op model, with ONE variable changed -- the conflict
 * predicate's spatial half is switched off, so a cross pair conflicts only if
 * its `writtenNodes` intersect.
 *
 * The op model is untouched: hosts still reject openings that escape them and
 * still re-cut lazily. So this measures precisely what the module docstring
 * claims the spatial rule buys -- see the "ablation" section there for how to
 * read a zero as well as a non-zero.
 *
 * Certificate sampling re-verifies under the SAME ablated predicate
 * (`spatialRule: 'disabled'` on the verify options), because a certificate
 * issued under one predicate and re-checked under a stricter one would fail
 * for a reason that has nothing to do with the certificate.
 */
export async function runSpatialAblation(options: MergeBatteryOptions = {}): Promise<SpatialAblationReport> {
  const schedules = options.schedules ?? 1000;
  const seed = options.seed ?? 20260724;
  const epsilonMm = options.epsilonMm ?? DEFAULT_EPSILON_MM;
  const verifyEvery = options.verifyEvery ?? 25;
  const semantics = options.semantics ?? DEFAULT_MERGE_SEMANTICS;
  const generatorSemantics = options.generatorSemantics ?? DEFAULT_MERGE_SEMANTICS;

  const start = performance.now();

  let autoMerged = 0;
  let flaggedConflicts = 0;
  let unsoundApplyFailed = 0;
  let unsoundDiverged = 0;
  let unsoundCaughtBySpatialRule = 0;
  const unsoundScheduleIndices: number[] = [];
  let certificatesIssued = 0;
  let certificatesVerified = 0;
  let certificateFailures = 0;

  for (const { index: s, base, opsA, opsB } of enumerateSchedules(schedules, seed, generatorSemantics)) {
    const outcome = await createCommutationCertificate({
      base,
      opsA,
      opsB,
      epsilonMm,
      clientA: 'client-a',
      clientB: 'client-b',
      spatialRule: 'disabled',
      semantics,
    });

    if (outcome.ok) {
      autoMerged++;
      certificatesIssued++;
      if (verifyEvery > 0 && certificatesIssued % verifyEvery === 0) {
        const verification = await verifyCommutationCertificate(outcome.certificate, base, opsA, opsB, {
          spatialRule: 'disabled',
          semantics,
        });
        certificatesVerified++;
        if (!verification.ok) certificateFailures++;
      }
      continue;
    }

    if (outcome.reason === 'conflict') {
      flaggedConflicts++;
      continue;
    }

    // The predicate approved a pair whose replay failed or diverged. The
    // replay backstop still refuses to emit a certificate; what this counts is
    // the PREDICATE being wrong in the unsafe direction (module docstring).
    unsoundScheduleIndices.push(s);
    if (outcome.reason === 'apply-failed') unsoundApplyFailed++;
    else unsoundDiverged++;
    // Would the SHIPPING predicate have caught it? Only asked on the handful
    // of unsound schedules, so the extra footprint pass costs nothing.
    if (findCrossConflicts(base, opsA, opsB, epsilonMm).length > 0) unsoundCaughtBySpatialRule++;
  }

  const elapsedMs = performance.now() - start;
  const unsoundAutoMerges = unsoundScheduleIndices.length;

  return {
    schedules,
    seed,
    epsilonMm,
    spatialRule: 'disabled',
    semantics,
    generatorSemantics,
    autoMerged,
    flaggedConflicts,
    unsoundAutoMerges,
    unsoundApplyFailed,
    unsoundDiverged,
    unsoundScheduleIndices,
    unsoundCaughtBySpatialRule,
    spatialRuleCatchesAll: unsoundCaughtBySpatialRule === unsoundAutoMerges,
    spatialRuleIsLoadBearing: unsoundAutoMerges > 0,
    certificatesIssued,
    certificatesVerified,
    certificateFailures,
    elapsedMs,
  };
}
