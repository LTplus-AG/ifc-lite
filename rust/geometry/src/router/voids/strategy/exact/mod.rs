// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Stage C, the exact tail: the coaxial union, the disjoint batch, the
//! sequential exact cut and the #635 fallback, run by [`ExactTail::run`] in
//! that order over the prepared cutters of one host.

use crate::csg::ClippingProcessor;
use crate::program::openings::execute::Execution;
use crate::router::voids::CutterKind;
use crate::{Mesh, Point3};
use rustc_hash::FxHashMap;

mod batch;
mod batch_plan;
mod fallback_635;
pub(in crate::router::voids) mod prepare;
mod sequential;
#[cfg(feature = "csg_manifold_gate")]
mod shell_retry;
#[cfg(feature = "csg_topology_gate")]
mod whole_wall_choice;

/// One host's exact-tail bookkeeping, indexed like the prepared openings.
pub(in crate::router::voids) struct ExactState {
    /// Openings already cut (by the coaxial union or a batched group); the
    /// later passes skip them.
    consumed: Vec<bool>,
    /// Disjoint groups of opening indices (len >= 2 only); each is cut INLINE
    /// at its first member's position in the sequential loop, so the relative
    /// order of batched vs sequential cutters matches the pure sequential
    /// pass — only the order WITHIN a group (mutually disjoint cutters, the
    /// provably order-free case) is collapsed.
    groups: Vec<Vec<(usize, Mesh)>>,
    group_of: FxHashMap<usize, usize>,
    /// Set on every successful cut; while false, a group's admission-time
    /// extended cutters are still valid and reused verbatim.
    host_mutated: bool,
    /// The host's triangles before `refine_dense_host` split them.
    unsplit_triangles: usize,
    /// A #635 box replaced a cut that only the topology gate refused.
    #[cfg(feature = "csg_topology_gate")]
    box_replaced_open_cut: bool,
}

impl ExactState {
    fn new(opening_count: usize, unsplit_triangles: usize) -> Self {
        Self {
            consumed: vec![false; opening_count],
            groups: Vec::new(),
            group_of: FxHashMap::default(),
            host_mutated: false,
            unsplit_triangles,
            #[cfg(feature = "csg_topology_gate")]
            box_replaced_open_cut: false,
        }
    }

    /// The triangles a cut of `host` is judged by (`cut_retains_triangles`).
    /// The first cut merges the ones that `refine_dense_host` added, so until
    /// then the host counts as it was before (#15126).
    fn triangles_before(&self, host: &Mesh) -> usize {
        if self.host_mutated { host.triangle_count() } else { self.unsplit_triangles }
    }

    /// The coaxial footprint-union prepass over the whole opening set, which
    /// marks what it cut consumed and records whether the host changed.
    fn coaxial_union(
        &mut self,
        execution: &Execution,
        result: &mut Mesh,
        all_openings: &[&CutterKind],
        clipper: &ClippingProcessor,
    ) {
        execution.coaxial_union_prepass(result, all_openings, &mut self.consumed, &mut self.host_mutated, self.unsplit_triangles, clipper);
    }
}

/// What every exact pass reads besides the host and the opening.
#[derive(Clone, Copy)]
pub(in crate::router::voids) struct CutContext<'a> {
    pub(in crate::router::voids) execution: &'a Execution,
    pub(in crate::router::voids) clipper: &'a ClippingProcessor,
    pub(in crate::router::voids) original_host: &'a Mesh,
    #[cfg(feature = "csg_manifold_gate")]
    pub(in crate::router::voids) unextended_rectangles: &'a [[Point3<f64>; 2]],
    /// The host's bounds before the exact passes (the extension reference).
    pub(in crate::router::voids) wall_min: Point3<f64>,
    pub(in crate::router::voids) wall_max: Point3<f64>,
}

/// How the per-opening loop continues after a sequential cut.
enum Flow<'a> {
    /// Cut, or nothing to cut: the next opening.
    Next,
    /// The host was consumed: no opening after this one runs.
    Stop,
    /// The kernel failed on an opening that reaches the host: run #635 now.
    Fallback(fallback_635::Fallback<'a>),
}

/// One host's exact tail: it owns the evolving host and its state, and
/// borrows the prepared cutters for as long as it runs.
pub(in crate::router::voids) struct ExactTail<'a> {
    host: Mesh,
    all_openings: Vec<&'a CutterKind>,
    state: ExactState,
}

impl<'a> ExactTail<'a> {
    pub(in crate::router::voids) fn new(host: Mesh, unsplit_triangles: usize, all_openings: Vec<&'a CutterKind>) -> Self {
        let state = ExactState::new(all_openings.len(), unsplit_triangles);
        Self { host, all_openings, state }
    }

    /// Cut the host and hand it back with whether any pass changed it.
    pub(in crate::router::voids) fn run(self, context: CutContext<'_>) -> (Mesh, bool) {
        #[cfg(feature = "csg_topology_gate")]
        {
            whole_wall_choice::run(self, context)
        }
        #[cfg(not(feature = "csg_topology_gate"))]
        {
            let (host, state) = self.run_passes(context);
            (host, state.host_mutated)
        }
    }

    /// Run the exact passes in their frozen order. The order is the statement order below:
    /// the coaxial union over the whole set, the batch plan over what it left,
    /// then per opening its batch (cut at the group's first member), its
    /// sequential cut and, on a kernel miss, its #635 fallback. Changing it
    /// is a geometry and diagnostics change (`mesh-determinism.md`).
    fn run_passes(mut self, context: CutContext<'_>) -> (Mesh, ExactState) {
        let CutContext { execution, clipper, wall_min, wall_max, .. } = context;
        let (host, all_openings, state) = (&mut self.host, &self.all_openings, &mut self.state);
        // COAXIAL FOOTPRINT-UNION for OVERLAPPING clusters (issue #129, flag
        // `IFC_LITE_VOID_UNION`). Overlapping cutters can't join the disjoint batch
        // below and otherwise fall to the O(N) sequential exact path; this fuses
        // each overlapping coaxial cluster into disjoint re-extruded prisms and cuts
        // them in one `subtract_mesh_many`. See `coaxial_union`. Marks consumed
        // openings so the batch + sequential loops skip them; a cluster that fails
        // any guard is left unconsumed for the exact path (never worse than exact).
        state.coaxial_union(execution, host, all_openings, clipper);
        state.plan_groups(execution, host, all_openings, wall_min, wall_max);
        for (opening_idx, opening) in all_openings.iter().enumerate() {
            if state.consumed[opening_idx] {
                continue; // already handled by a batched disjoint group
            }
            if state.cut_group(host, all_openings, clipper, opening_idx) {
                continue; // this opening was handled with its group
            }
            match state.cut_one(host, opening, context) {
                Flow::Next => {}
                Flow::Stop => break,
                Flow::Fallback(attempt) => {
                    #[cfg(feature = "csg_manifold_gate")]
                    if attempt.gate_rejected {
                        // Synthesized cutters extend through the host. A
                        // recovery must preserve the recess's original depth.
                        let unextended = context.unextended_rectangles.get(opening_idx)
                            .map(|&[min, max]| crate::GeometryRouter::make_box_mesh(min, max));
                        let cutter = unextended.as_ref().unwrap_or(attempt.opening_mesh);
                        match shell_retry::try_cut(host, cutter) {
                            Some(shell_retry::Retry::Cut(retry)) => {
                                clipper.truncate_failures(attempt.failures_before);
                                *host = retry;
                                state.host_mutated = true;
                                continue;
                            }
                            Some(shell_retry::Retry::NoOverlap) => {
                                clipper.truncate_failures(attempt.failures_before);
                                continue;
                            }
                            None => {}
                        }
                    }
                    execution.record_incomplete_cut();
                    state.fallback_635(host, context, attempt);
                }
            }
        }
        (self.host, self.state)
    }
}
