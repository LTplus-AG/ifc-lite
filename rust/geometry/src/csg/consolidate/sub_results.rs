// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The consolidations one consolidation runs on its own input, each run once.
//!
//! A consolidation that retains a fold or a thin cell compares its output
//! against the same input consolidated with that retention switched off, and
//! each of those does the same. With a fold and thin cells on one host the
//! comparisons meet: fold-free then cell-free and cell-free then fold-free
//! are the same call. Every call below the first takes the same mesh, unit
//! scale and use, and no prism host, so the three retention switches name it.
//! Keeping each result makes nine passes six on such a host (`ISSUE_129`
//! #61300 cut in its root frame) and changes no output.

use super::{
    buckets::{self, BucketKey, Buckets},
    conform::{close_needle_gaps, Needle, PlanBucket, PlanRegion},
    plane_merge, ConsolidationOutcome, ConsolidationUse, Mesh,
};
use crate::csg::ClippingProcessor;
use rustc_hash::FxHashSet;
use std::collections::HashSet;
use std::rc::Rc;

/// Input-only plane bucketing shared across every recursive switch pass on the
/// same mesh so `buckets::build` and rounding-split merging run once, not 6×.
pub(super) struct SharedGeometry {
    pub(super) buckets: Buckets,
    pub(super) merged_bucket_keys: HashSet<BucketKey>,
}

struct SharedState {
    geometry: Rc<SharedGeometry>,
    /// Per-bucket baseline `PlanBucket` snapshot, recorded right before a
    /// recursive pass (after `candidates::emit`, with `region.cached` CDT
    /// populated). [`clone_plan`] copies only the immutable baseline rings and
    /// that cache, so conform mutations made earlier never reach the snapshot.
    baseline_plans: Vec<Option<PlanBucket>>,
    scale_bits: u64,
    usage: ConsolidationUse,
}

/// Clone a baseline `PlanBucket` in unconformed state (`raw_conformed: None`,
/// `changed: false`, conformed rings copied directly from baseline rings).
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn clone_plan(plan: &PlanBucket) -> PlanBucket {
    PlanBucket {
        bid: plan.bid,
        normal: plan.normal,
        origin: plan.origin,
        u_axis: plan.u_axis,
        v_axis: plan.v_axis,
        raw: plan.raw.clone(),
        raw_conformed: None,
        regions: plan
            .regions
            .iter()
            .map(|r| PlanRegion {
                outer: r.outer.clone(),
                holes: r.holes.clone(),
                outer_conformed: r.outer.clone(),
                holes_conformed: r.holes.clone(),
                outer_welded: r.outer_welded.clone(),
                holes_welded: r.holes_welded.clone(),
                changed: false,
                cached: r.cached.clone(),
                cached_conformed: None,
                corners: r.corners.clone(),
                corners_conformed: None,
            })
            .collect(),
        retry: plan.retry.clone(),
    }
}

/// What one kept result depends on besides the mesh: the unit scale (as bits),
/// the use, and `(preserve_supported, preserve_folds, preserve_connected)`.
type ResultKey = (u64, ConsolidationUse, (bool, bool, bool));

/// Results keyed by [`ResultKey`]. At most eight per input in production, so a
/// scan beats a map. Also shares bucketed geometry and baseline CDT plans
/// across recursive passes on the same input mesh.
#[derive(Default)]
pub(super) struct SubResults {
    results: Vec<(ResultKey, Mesh)>,
    shared: Option<SharedState>,
    /// The needles every consolidation of this input left out of a torn result.
    pub(super) dropped: Vec<Needle>,
    /// The last result came from the #14833 retry, which moves corners.
    pub(super) retried: bool,
}

impl ClippingProcessor {
    /// Borrowed counterpart of [`Self::consolidate_closing_gaps`]: `None` when
    /// `mesh` itself is returned untouched.
    pub(super) fn consolidate_closing_gaps_borrowed(
        mesh: &Mesh,
        length_unit_scale: f64,
        preserve_supported: bool,
        preserve_folds: bool,
        usage: ConsolidationUse,
        preserve_connected: bool,
        prism_host: Option<&Mesh>,
    ) -> Option<ConsolidationOutcome> {
        let mut subs = SubResults::default();
        let mut outcome = Self::consolidate_borrowed(
            mesh, length_unit_scale, preserve_supported, preserve_folds, usage, preserve_connected,
            prism_host, &mut subs,
        )?;
        if !subs.dropped.is_empty() && !crate::resource::is_stopped() {
            close_needle_gaps(&mut outcome.mesh, &subs.dropped, length_unit_scale);
        }
        Some(outcome)
    }

    /// One consolidation with those it runs on its own input, then the needles
    /// they dropped put back where the adopted mesh has a gap for them. Last on
    /// purpose: every comparison above sees the meshes it was measured on, so
    /// this adds triangles to the established result and picks no other one.
    pub(super) fn consolidate_closing_gaps(
        mesh: Mesh,
        length_unit_scale: f64,
        preserve_supported: bool,
        preserve_folds: bool,
        usage: ConsolidationUse,
        preserve_connected: bool,
        prism_host: Option<&Mesh>,
    ) -> ConsolidationOutcome {
        Self::consolidate_closing_gaps_borrowed(
            &mesh, length_unit_scale, preserve_supported, preserve_folds, usage, preserve_connected,
            prism_host,
        )
        .unwrap_or_else(|| ConsolidationOutcome::established(mesh))
    }
}

impl SubResults {
    /// Return (or build once) the bucketed geometry for `mesh` under `(scale, usage)`.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn shared_geometry(
        &mut self,
        mesh: &Mesh,
        length_unit_scale: f64,
        usage: ConsolidationUse,
    ) -> Rc<SharedGeometry> {
        let scale_bits = length_unit_scale.to_bits();
        let valid = self
            .shared
            .as_ref()
            .is_some_and(|s| s.scale_bits == scale_bits && s.usage == usage);
        if !valid {
            let mut buckets = buckets::build(mesh);
            let merged_bucket_keys = plane_merge::merge_rounding_split_buckets(&mut buckets);
            let n = buckets.len();
            self.shared = Some(SharedState {
                geometry: Rc::new(SharedGeometry { buckets, merged_bucket_keys }),
                baseline_plans: (0..n).map(|_| None).collect(),
                scale_bits,
                usage,
            });
        }
        Rc::clone(&self.shared.as_ref().expect("shared state initialized").geometry)
    }

    /// Cached baseline plans slice for the active `(scale, usage)`.
    pub(super) fn baseline_plans(&self) -> &[Option<PlanBucket>] {
        self.shared.as_ref().map_or(&[], |s| s.baseline_plans.as_slice())
    }

    /// Snapshot non-supported baseline plans (post-CDT, with conformed copies
    /// reset to their untouched baseline rings) lazily right before recursing.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn record_baseline_plans(
        &mut self,
        plans: &[PlanBucket],
        supported_bids: &FxHashSet<u32>,
    ) {
        let Some(shared) = self.shared.as_mut() else { return; };
        for plan in plans {
            if supported_bids.contains(&plan.bid) {
                continue;
            }
            if let Some(slot) = shared.baseline_plans.get_mut(plan.bid as usize) {
                if slot.is_none() {
                    *slot = Some(clone_plan(plan));
                }
            }
        }
    }

    /// `mesh` consolidated under the given switches: computed on the first
    /// request, cloned on a later one.
    pub(super) fn run(
        &mut self,
        mesh: &Mesh,
        length_unit_scale: f64,
        preserve_supported: bool,
        preserve_folds: bool,
        usage: ConsolidationUse,
        preserve_connected: bool,
    ) -> Mesh {
        // The scale and use belong in the key: `shared_geometry` rebuilds its
        // state when either changes, and a result made under the old pair must
        // not answer for the new one.
        let switches = (preserve_supported, preserve_folds, preserve_connected);
        let key = (length_unit_scale.to_bits(), usage, switches);
        if let Some((_, known)) = self.results.iter().find(|(seen, _)| *seen == key) {
            return known.clone();
        }
        let result = ClippingProcessor::consolidate_with_outcome(
            mesh.clone(), length_unit_scale, preserve_supported, preserve_folds, usage, preserve_connected,
            None, self,
        )
        .mesh;
        self.results.push((key, result.clone()));
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kernel::{arrangement::box_mesh, mesh_bridge::tris_to_mesh};

    /// A kept result is the result the direct call gives, under every switch
    /// setting, and each setting is computed once.
    #[test]
    fn a_kept_result_is_the_direct_result() {
        let cube = tris_to_mesh(&box_mesh([0.0; 3], [1.0; 3]));
        let mut subs = SubResults::default();
        for round in 0..2 {
            for bits in 0..8u8 {
                let (supported, folds, connected) = (bits & 1 != 0, bits & 2 != 0, bits & 4 != 0);
                let direct = ClippingProcessor::consolidate_with_use(
                    cube.clone(), 1.0, supported, folds, ConsolidationUse::ClosedOutput, connected);
                let kept = subs.run(&cube, 1.0, supported, folds, ConsolidationUse::ClosedOutput, connected);
                assert_eq!(kept.positions, direct.positions, "round {round} switches {bits:03b}");
                assert_eq!(kept.indices, direct.indices, "round {round} switches {bits:03b}");
            }
            assert_eq!(subs.results.len(), 8, "round {round}");
        }
    }

    /// A result kept under one unit scale and use does not answer a request
    /// under another: each pair is computed, and matches its direct call.
    #[test]
    fn a_kept_result_does_not_answer_another_scale_or_use() {
        let cube = tris_to_mesh(&box_mesh([0.0; 3], [1.0; 3]));
        let mut subs = SubResults::default();
        let contexts = [
            (1.0, ConsolidationUse::ClosedOutput),
            (0.001, ConsolidationUse::ClosedOutput),
            (0.001, ConsolidationUse::BooleanOperand),
        ];
        for (n, &(scale, usage)) in contexts.iter().enumerate() {
            let direct = ClippingProcessor::consolidate_with_use(cube.clone(), scale, true, true, usage, true);
            let kept = subs.run(&cube, scale, true, true, usage, true);
            assert_eq!(kept.positions, direct.positions, "context {n}");
            assert_eq!(kept.indices, direct.indices, "context {n}");
            assert_eq!(subs.results.len(), n + 1, "context {n} is computed, not reused");
        }
    }
}
