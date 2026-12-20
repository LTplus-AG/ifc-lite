/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Derived-cut sensitivity (G4 item 7).
 *
 * **The 9 is a property of two modelling choices, and its sensitivity is
 * published with it.** {@link runDerivedCutSensitivity} re-scores the same
 * 1,000 schedules under the 2x2 of {@link MergeSemantics}. Measured, seed
 * 20260724:
 *
 * | cuts / containment | enforced | off |
 * |---|---|---|
 * | lazy (B4.2 default) | **9** (3 apply-failed, 6 diverged) | 9 (0, 9) |
 * | derived (IFC + this repo) | **3** (3, 0) | **0** |
 *
 * (schedule stream pinned to the baseline, so each cell is an attribution of
 * the SAME 9 events. Regenerating the stream under each variant's own
 * semantics gives 3 / 13 / **1**.)
 *
 * So: the G4 reviewers' 9 -> 3 REPRODUCES exactly, by both methods, and their
 * final 1 reproduces under the regenerating method (0 under the
 * schedule-matched one). But their *decomposition* -- "3 from containment, 6
 * from the lazy cut" -- does not hold as a partition. Turning containment off
 * ALONE leaves the count at 9: the three containment rejections become three
 * divergences of the stale cut instead. The stored lazy cut is the dominant
 * mechanism and sustains all 9 on its own; containment is load-bearing only
 * once the cut is derived. Neither number may be quoted without the other.
 *
 * The residual 1 in the regenerated derived/off cell is worth naming, but NOT
 * as a survivor of the 9: the schedule-matched derived/off cell is 0, so none
 * of the original 9 survives both corrections. This one comes from a stream
 * regenerated under derived/off semantics, i.e. it is a different schedule that
 * the baseline never drew. (Corrected 2026-07-29 by the G4 re-attestation,
 * which caught the earlier "the only one of the 9" phrasing as false.) It is
 * worth naming because it is the only conflict in the whole grid with an IFC
 * basis: client A adds an opening hosted in `element:1-8` while client B
 * removes `element:1-8`, so one order applies and the other cannot. That is
 * `IfcRelVoidsElement` referential
 * integrity, which IFC really does impose, and the spatial rule is the only
 * half of the predicate that catches it (the add's `writtenNodes` are fresh
 * ids, structurally disjoint from the remove; only the host-region union in
 * `computeMergeOpFootprint` intersects it).
 */

import { DEFAULT_EPSILON_MM } from './footprint.js';
import { runSpatialAblation } from './merge-battery-ablation.js';
import type { MergeBatteryOptions } from './merge-battery.js';
import { DEFAULT_MERGE_SEMANTICS, type MergeSemantics } from './merge-model.js';

/** One cell of the sensitivity grid: the ablation re-scored under one choice
 *  of {@link MergeSemantics}. */
export interface SensitivityVariant {
  /** Short human label, e.g. `'derived cuts + containment off'`. */
  label: string;
  /** Semantics the schedules were scored under. When `containment` is `'off'`
   *  the conflict predicate is not sound for this op model (see
   *  {@link runDerivedCutSensitivity}), so the cell measures the model, not the
   *  predicate. */
  semantics: MergeSemantics;
  /** Semantics the schedule STREAM was generated under. When this differs
   *  from `semantics`, the variant is schedule-MATCHED to the baseline: one
   *  variable changed, and the count is a per-schedule attribution of the
   *  baseline's unsound merges. When it equals `semantics`, the variant is
   *  self-consistent: a different world, not an attribution. */
  generatorSemantics: MergeSemantics;
  /** True when `generatorSemantics` equals `semantics` (see above). */
  schedulesRegenerated: boolean;
  autoMerged: number;
  flaggedConflicts: number;
  /** The number under study: unsound auto-merges with the spatial rule
   *  ablated, under these semantics. */
  unsoundAutoMerges: number;
  unsoundApplyFailed: number;
  unsoundDiverged: number;
  unsoundScheduleIndices: readonly number[];
}

/**
 * The G4 item 7 sensitivity: how much of B4.2's headline "9 unsound
 * auto-merges without the spatial rule" is a property of the two modelling
 * choices in merge-model.ts rather than of the merge problem.
 *
 * The G4 red-team review's claim, stated precisely so it can be right or
 * wrong: the 9 decompose by mechanism into 3 apply-failures from the invented
 * containment invariant and 6 divergences from the stored (lazy) cut, and so
 * "make the cut eager or derived, as IFC and this codebase do" drops the 9 to
 * 3, and dropping containment as well takes it to 1.
 *
 * Method. The **primary** grid ({@link DerivedCutSensitivityReport.matched})
 * holds the SCHEDULE STREAM at the baseline semantics and changes only the
 * semantics the schedules are scored under. That is what makes the numbers an
 * attribution of the SAME 9 events: `generateClientOps` drops candidates its
 * own replica rejects, so regenerating under containment-off would produce
 * different op sets and a count that cannot be lined up against the baseline's
 * schedule indices. The **secondary** grid
 * ({@link DerivedCutSensitivityReport.regenerated}) does regenerate, which
 * answers the different and also fair question "what would the bet have
 * measured if the model had always worked that way". Both are reported,
 * because quoting only the flattering one is the failure mode this whole
 * exercise exists to correct.
 *
 * Precondition on the `containment: 'off'` column. The footprint soundness
 * argument in `merge-model-footprint.ts` (`computeMergeOpFootprint`, "Scope
 * of the soundness argument") holds only under `containment: 'enforced'`: it
 * needs an opening's current bounds to lie inside its host so that an opening
 * op's region necessarily meets a host op's. With containment off, openings may
 * overhang and the predicate under-approximates by construction. The two
 * containment-off cells are therefore measurements of the OP MODEL under a
 * predicate that is not sound for it -- read them as "how much of the count
 * survives this modelling choice", never as soundness measurements of the
 * shipping predicate, and never against the exam's "zero unsound auto-merges"
 * bar, which is defined over the enforced semantics.
 *
 * Nothing here gates: it is a measurement of how load-bearing two modelling
 * choices are, and a sensitivity analysis that could fail an exam would just
 * be an exam.
 */
export interface DerivedCutSensitivityReport {
  schedules: number;
  seed: number;
  epsilonMm: number;
  /** Schedule stream pinned to {@link DEFAULT_MERGE_SEMANTICS}; only the
   *  scoring semantics change. `lazyEnforced` IS the published ablation. */
  matched: {
    lazyEnforced: SensitivityVariant;
    derivedEnforced: SensitivityVariant;
    lazyNoContainment: SensitivityVariant;
    derivedNoContainment: SensitivityVariant;
  };
  /** Schedule stream regenerated under each variant's own semantics. */
  regenerated: {
    derivedEnforced: SensitivityVariant;
    lazyNoContainment: SensitivityVariant;
    derivedNoContainment: SensitivityVariant;
  };
  elapsedMs: number;
}

const SENSITIVITY_CELLS = [
  { key: 'lazyEnforced', label: 'lazy cuts + containment enforced (B4.2 baseline)', cuts: 'lazy', containment: 'enforced' },
  { key: 'derivedEnforced', label: 'derived cuts + containment enforced', cuts: 'derived', containment: 'enforced' },
  { key: 'lazyNoContainment', label: 'lazy cuts + containment off', cuts: 'lazy', containment: 'off' },
  { key: 'derivedNoContainment', label: 'derived cuts + containment off', cuts: 'derived', containment: 'off' },
] as const;

async function runSensitivityCell(
  label: string,
  semantics: MergeSemantics,
  generatorSemantics: MergeSemantics,
  options: { schedules: number; seed: number; epsilonMm: number },
): Promise<SensitivityVariant> {
  const ablation = await runSpatialAblation({
    schedules: options.schedules,
    seed: options.seed,
    epsilonMm: options.epsilonMm,
    // Certificate sampling is off: this run measures the predicate, and
    // re-verifying certificates issued under an ablated predicate AND a
    // variant op model would only re-derive what the run already knows.
    verifyEvery: 0,
    semantics,
    generatorSemantics,
  });
  return {
    label,
    semantics,
    generatorSemantics,
    schedulesRegenerated:
      semantics.cuts === generatorSemantics.cuts && semantics.containment === generatorSemantics.containment,
    autoMerged: ablation.autoMerged,
    flaggedConflicts: ablation.flaggedConflicts,
    unsoundAutoMerges: ablation.unsoundAutoMerges,
    unsoundApplyFailed: ablation.unsoundApplyFailed,
    unsoundDiverged: ablation.unsoundDiverged,
    unsoundScheduleIndices: ablation.unsoundScheduleIndices,
  };
}

/** Run the {@link DerivedCutSensitivityReport} grid. */
export async function runDerivedCutSensitivity(
  options: MergeBatteryOptions = {},
): Promise<DerivedCutSensitivityReport> {
  const schedules = options.schedules ?? 1000;
  const seed = options.seed ?? 20260724;
  const epsilonMm = options.epsilonMm ?? DEFAULT_EPSILON_MM;
  const shared = { schedules, seed, epsilonMm };
  const start = performance.now();

  const matched: Record<string, SensitivityVariant> = {};
  const regenerated: Record<string, SensitivityVariant> = {};
  for (const cell of SENSITIVITY_CELLS) {
    const semantics: MergeSemantics = { cuts: cell.cuts, containment: cell.containment };
    matched[cell.key] = await runSensitivityCell(cell.label, semantics, DEFAULT_MERGE_SEMANTICS, shared);
    if (cell.key === 'lazyEnforced') continue;
    regenerated[cell.key] = await runSensitivityCell(cell.label, semantics, semantics, shared);
  }

  return {
    schedules,
    seed,
    epsilonMm,
    matched: matched as DerivedCutSensitivityReport['matched'],
    regenerated: regenerated as DerivedCutSensitivityReport['regenerated'],
    elapsedMs: performance.now() - start,
  };
}
