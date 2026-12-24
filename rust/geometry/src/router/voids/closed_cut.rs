// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A second cut for a host that an opening turned by less than 1° left open.
//!
//! Such an opening is cut as its own box (#14569). In a few two-layer walls
//! that tears the prism cut, for a reason not found yet (#14857). The cut of
//! the opening as its bounds, which every such opening got before #14569, can
//! remove too much or too little, but where it is closed the host stays a
//! solid. It is made only when the first cut is open, and kept only when it
//! is closed itself.

use super::flat_contact::with_bounds;
use super::prism_cut::open_edges;
use super::VoidContext;
use crate::program::openings::execute::Execution;
use crate::telemetry_transaction::capture;
use crate::Mesh;

/// Cut `host`, again if the first cut is open and a second can close it.
pub(crate) fn cut(execution: &Execution, host: Mesh, ctx: &VoidContext, element_id: u32) -> Mesh {
    let own_box = |op: &super::CutterKind| op.cutter().frame().is_some_and(|frame| frame.near_axis_bounds.is_some());
    if !ctx.openings.iter().any(own_box) {
        return execution.apply_void_context(host, ctx, element_id);
    }
    let before = execution.mark();
    let (first, telemetry) = capture(|| execution.apply_void_context(host.clone(), ctx, element_id));
    if open_as_emitted(&first) {
        let trial = Execution::new(execution.tessellation_quality);
        let (second, second_telemetry) =
            capture(|| trial.apply_void_context(host, &with_bounds(ctx, &own_box), element_id));
        // A cut the kernel gave up on returns the host uncut, and closed.
        if !second.is_empty() && !trial.failed() && !open_as_emitted(&second) {
            drop(execution.split_off(before));
            execution.accept(trial);
            second_telemetry.commit();
            return second;
        }
    }
    telemetry.commit();
    first
}

/// Whether `mesh` has an open edge on a 1 mm grid once its degenerate
/// triangles are dropped, as they are before it is emitted.
fn open_as_emitted(mesh: &Mesh) -> bool {
    let mut emitted = mesh.clone();
    emitted.clean_degenerate();
    open_edges(&emitted) != 0
}
