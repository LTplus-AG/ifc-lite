// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Opt-in #6516 actual-work counters, outside speculative telemetry rollback.
//! Fixed storage, no clock, source identity, names, coordinates or raw logs.
//! The diagnostic caller drains after each canonical job; totals alone do not
//! establish which route dominates time. Never enabled by a shipping feature.

use std::cell::RefCell;
use serde::Serialize;

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Counters {
    /// Operand arity buckets: zero, one, two, three, four-or-more.
    pub union_calls_by_arity: [u64; 5],
    pub coordinate_preserving_unions: u64,
    pub union_arrangements: u64,
    pub union_operand_triangles: u64,
    pub union_initial_budget_trips: u64,
    pub union_retry_eligible: u64,
    pub union_triangle_cap_exclusions: u64,
    pub union_closure_checks: u64,
    pub union_closure_passes: u64,
    pub union_retries: u64,
    pub union_retry_successes: u64,
    pub union_retries_exhausted: u64,
    pub staged_mixed_attempts: u64,
    pub staged_planar_refusals: u64,
    pub staged_correction_cutters: u64,
    pub staged_disabled_correction_refusals: u64,
    pub staged_residual_calls: u64,
    /// A retry with merged footprints left an opening for the kernel (#13918).
    pub staged_residual_refusals: u64,
    pub staged_correction_refusals: u64,
    pub staged_topology_refusals: u64,
    pub staged_commits: u64,
    pub prism_attempts: u64,
    /// Same documented reason order as take_prism_defers; actual attempts,
    /// including work later discarded by a staged route.
    pub prism_defers: [u64; 10],
    pub prism_candidate_successes: u64,
    pub prism_candidate_openings: u64,
    pub prism_residual_openings: u64,
    pub single_subtract_calls: u64,
    pub single_changed_results: u64,
    pub single_retessellated_results: u64,
    pub single_retessellated_input_triangles: u64,
    pub single_retessellated_output_triangles: u64,
    pub group_subtract_calls: u64,
    /// subtract, union, intersection, clip; includes speculative operations.
    pub csg_operations: [u64; 4],
    pub csg_operand_triangles: [u64; 4],
    /// KernelError (open-topology accept), KernelOutputInvalid,
    /// OperandTooLarge, other. No error text; an entry need not mean rejection.
    pub csg_failures: [u64; 4],
    pub coaxial_union_attempts: u64,
    pub coaxial_promoted_refusals: u64,
    pub coaxial_preserving_refusals: u64,
    pub coaxial_subtract_refusals: u64,
    pub coaxial_commits: u64,
    /// #8156 abutting-cutter prepass: padded-AABB candidate pairs rejected for
    /// want of a facing plane pair, then the groups formed, and every group's
    /// outcome — refused for spending its budget, refused for anything else
    /// (nothing welded, nonconforming, open, or the wrong volume), or merged.
    /// `groups == budget_refusals + refusals + merges` always. An unchanged
    /// corpus row reads very differently depending on whether the prepass never
    /// fired or fired and was refused, so both are measured.
    pub abutting_no_facing_pair: u64,
    pub abutting_groups: u64,
    pub abutting_budget_refusals: u64,
    pub abutting_refusals: u64,
    pub abutting_merges: u64,
    /// EmptyHost, NoOverlap, BudgetTripped, Nonconforming, Unchanged,
    /// InvalidOutput, GateRejected. Actual group attempts, including rollback.
    pub group_rejections: [u64; 7],
    pub batch_conforming_arrangements: u64,
    pub batch_nonconforming_arrangements: u64,
    pub batch_conforming_misses: u64,
    pub batch_volume_checked_misses: u64,
    pub batch_weld_preserves_kernel_triangles: u64,
    pub batch_weld_changes_kernel_triangles: u64,
    pub aabb_fallback_attempts: u64,
    pub aabb_fallback_commits: u64,
    pub aabb_fallback_input_triangles: u64,
    pub aabb_fallback_output_triangles: u64,
    pub ring_simplifier_calls: u64,
    /// Vertices at canonical simplifier entry, after the caller's rim weld.
    pub ring_simplifier_input_vertices: u64,
    /// Includes the final sweep that removes no vertices.
    pub ring_simplifier_sweeps: u64,
    pub ring_simplifier_live_vertex_visits: u64,
    /// Actual keep-mask lookups, including unsuccessful neighbour candidates.
    pub ring_simplifier_prev_probes: u64,
    pub ring_simplifier_next_probes: u64,
    pub ring_simplifier_removals: u64,
    /// Circular steps from the current vertex, including the successful probe;
    /// adjacent neighbours have distance one. Maxima across all calls, not sums.
    pub ring_simplifier_max_prev_probe_distance: u64,
    pub ring_simplifier_max_next_probe_distance: u64,
}

/// #6537 call-local work, merged once without per-probe thread-local access.
/// This module and its fixed-sized storage exist only with opening-perf-trace.
#[derive(Default)]
pub(crate) struct RingSimplifierWork {
    pub input_vertices: u64,
    pub sweeps: u64,
    pub live_vertex_visits: u64,
    pub prev_probes: u64,
    pub next_probes: u64,
    pub removals: u64,
    pub max_prev_probe_distance: u64,
    pub max_next_probe_distance: u64,
}

impl RingSimplifierWork {
    pub fn record(self) {
        record(|c| {
            c.ring_simplifier_calls = c.ring_simplifier_calls.saturating_add(1);
            c.ring_simplifier_input_vertices = c.ring_simplifier_input_vertices
                .saturating_add(self.input_vertices);
            c.ring_simplifier_sweeps = c.ring_simplifier_sweeps.saturating_add(self.sweeps);
            c.ring_simplifier_live_vertex_visits = c.ring_simplifier_live_vertex_visits
                .saturating_add(self.live_vertex_visits);
            c.ring_simplifier_prev_probes = c.ring_simplifier_prev_probes
                .saturating_add(self.prev_probes);
            c.ring_simplifier_next_probes = c.ring_simplifier_next_probes
                .saturating_add(self.next_probes);
            c.ring_simplifier_removals = c.ring_simplifier_removals.saturating_add(self.removals);
            c.ring_simplifier_max_prev_probe_distance = c.ring_simplifier_max_prev_probe_distance
                .max(self.max_prev_probe_distance);
            c.ring_simplifier_max_next_probe_distance = c.ring_simplifier_max_next_probe_distance
                .max(self.max_next_probe_distance);
        });
    }
}

thread_local! {
    static COUNTERS: RefCell<Counters> = RefCell::new(Counters::default());
}

#[doc(hidden)]
pub(crate) fn record(update: impl FnOnce(&mut Counters)) {
    COUNTERS.with(|c| update(&mut c.borrow_mut()));
}

/// Drain only the calling worker. Fixed-size counters cannot retain model data.
#[doc(hidden)]
pub fn take() -> Counters {
    COUNTERS.with(|c| std::mem::take(&mut *c.borrow_mut()))
}
