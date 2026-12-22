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
use crate::csg::ClippingProcessor;
use crate::mesh_check::undirected_defect_count;
use crate::program::openings::execute::Execution;
use crate::Mesh;

/// Cut the wall with the gate. If a box replaced an open cut, cut the wall
/// again with open results kept, and take that one if it is less open. The
/// failures and effects handed on are those of the wall returned; the second
/// cut meets the same open result and records its refusal again.
pub(super) fn run(tail: ExactTail<'_>, context: CutContext<'_>) -> (Mesh, bool) {
    let CutContext { execution, clipper, .. } = context;
    let (failures_before, effects_before) = (clipper.failure_count(), execution.mark());
    let again = ExactTail::new(tail.host.clone(), tail.all_openings.clone());
    let (gated, state) = tail.run_passes(context);
    if !state.box_replaced_open_cut || gated.is_empty() {
        return (gated, state.host_mutated);
    }
    let keeping = ClippingProcessor::keeping_open_results();
    let effects = Execution::new(execution.tessellation_quality);
    let (kept, kept_state) = {
        // The first cut must not use up the second one's kernel budget.
        let _budget = crate::kernel::budget::enter_element();
        again.run_passes(CutContext { execution: &effects, clipper: &keeping, ..context })
    };
    if undirected_defect_count(&kept) >= undirected_defect_count(&gated) {
        return (gated, state.host_mutated);
    }
    clipper.truncate_failures(failures_before);
    for failure in keeping.take_failures() {
        clipper.record_failure(failure.op, failure.reason);
    }
    execution.restore(effects_before, effects.finish());
    (kept, kept_state.host_mutated)
}
