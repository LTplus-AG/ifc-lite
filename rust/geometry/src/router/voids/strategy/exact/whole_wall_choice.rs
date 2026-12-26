// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! With `csg_topology_gate`, a wall whose open kernel cuts were replaced by
//! #635 boxes keeps whichever of the two is less open (#14533).
//!
//! The box adds no reveal faces, so it can leave far more open edges than the
//! cut it replaced. The choice covers the whole wall: chosen per opening, one
//! wall could mix openings with and without reveals.

use super::{CutContext, ExactTail};
use crate::mesh_check::undirected_defect_count;
use crate::program::openings::execute::Execution;
use crate::Mesh;

/// Cut the wall with the gate. If a box replaced an open cut, cut the wall
/// again with open results kept, and take that one if it is less open. The
/// failures and effects handed on are those of the wall returned; the second
/// cut meets the same open result and records its refusal again. Both cuts count
/// against the element's one kernel budget; a second cut that exhausts it is dropped.
pub(super) fn run(tail: ExactTail<'_>, context: CutContext<'_>) -> (Mesh, bool) {
    let CutContext { execution, clipper, .. } = context;
    let (failures_before, effects_before) = (clipper.failure_count(), execution.mark());
    let again = ExactTail::new(tail.host.clone(), tail.state.unsplit_triangles, tail.all_openings.clone());
    let (gated, state) = tail.run_passes(context);
    if !state.box_replaced_open_cut || gated.is_empty() {
        return (gated, state.host_mutated);
    }
    let keeping = clipper.keeping_open_results();
    let effects = Execution::new(execution.tessellation_quality);
    let (kept, kept_state) =
        again.run_passes(CutContext { execution: &effects, clipper: &keeping, ..context });
    if keeping.has_operand_too_large_since(0) || !less_open(&kept, &gated) {
        return (gated, state.host_mutated);
    }
    clipper.truncate_failures(failures_before);
    for failure in keeping.take_failures() {
        clipper.record_failure(failure.op, failure.reason);
    }
    execution.restore(effects_before, effects.finish());
    (kept, kept_state.host_mutated)
}

/// A mesh without a usable triangle counts as the most open one, so a second
/// cut that comes back empty never replaces the wall.
fn less_open(kept: &Mesh, gated: &Mesh) -> bool {
    undirected_defect_count(kept) < undirected_defect_count(gated)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Point3;

    #[test]
    fn a_second_cut_without_triangles_never_replaces_the_wall_14533() {
        let closed = crate::GeometryRouter::make_box_mesh(Point3::origin(), Point3::new(5.0, 0.3, 3.0));
        let mut open = closed.clone();
        open.indices.truncate(open.indices.len() - 3);
        assert!(less_open(&closed, &open), "premise: the less open wall is taken");
        assert!(!less_open(&open, &open), "a tie keeps the first cut");
        let mut only_points = closed.clone();
        only_points.indices.clear();
        for empty in [Mesh::new(), only_points] {
            assert!(!less_open(&empty, &open), "an empty second cut would lose the wall");
        }
    }
}
