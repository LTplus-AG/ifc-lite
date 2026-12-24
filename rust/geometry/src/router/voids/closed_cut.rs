// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Another cut for a host that an opening turned by less than 1° left open,
//! or in which the kernel gave up on an opening.
//!
//! Such an opening is cut as its own box (#14569). In a few two-layer walls
//! that tears the prism cut, for a reason not found yet (#14857). The cut of
//! the opening as its bounds, which every such opening got before #14569, can
//! remove too much or too little, but where it is closed the host stays a
//! solid. It is made only when the first cut is open once its slivers are
//! dropped, or when the kernel gave up on part of it: the host is then closed,
//! but may lack the opening. It is kept only when it is closed itself after
//! the same step and the kernel did not give up on it.
//!
//! A wall whose parametric cut would drop the turn of an opening (#14855) goes
//! back to that cut first. It keeps two recesses apart that their bounds join.

use super::flat_contact::with_bounds;
use super::prism_cut::open_edges;
use super::VoidContext;
use crate::program::openings::execute::Execution;
use crate::telemetry_transaction::capture;
use crate::Mesh;

/// Cut `host`, again if the first cut is open or incomplete and another is
/// neither.
pub(crate) fn cut(execution: &Execution, host: Mesh, ctx: &VoidContext, element_id: u32) -> Mesh {
    let own_box = |op: &super::CutterKind| op.cutter().frame().is_some_and(|frame| frame.near_axis_bounds.is_some());
    let bounds = || ctx.openings.iter().any(own_box).then(|| with_bounds(ctx));
    let turned = ctx.param.as_ref().filter(|param| param.drops_a_turn());
    if turned.is_none() && !ctx.openings.iter().any(own_box) {
        return execution.apply_void_context(host, ctx, element_id);
    }
    let before = execution.mark();
    let (first, telemetry) = capture(|| execution.apply_void_context(host.clone(), ctx, element_id));
    if execution.gave_up_since(before) || open_without_slivers(&first) {
        let straight = turned.map(|param| VoidContext { param: Some(param.straightened()), ..ctx.clone() });
        for other in straight.into_iter().chain(std::iter::once_with(bounds).flatten()) {
            let trial = Execution::new(execution.tessellation_quality);
            let (next, next_telemetry) = capture(|| trial.apply_void_context(host.clone(), &other, element_id));
            // A cut the kernel gave up on returns the host uncut, and closed.
            let given_up = trial.failed() || trial.gave_up_since(0);
            if !next.is_empty() && !given_up && !open_without_slivers(&next) {
                drop(execution.split_off(before));
                execution.accept(trial);
                next_telemetry.commit();
                return next;
            }
        }
    }
    telemetry.commit();
    first
}

/// Whether `mesh` has an open edge on a 1 mm grid once its triangles thinner
/// than the kernel grid are dropped. This is stricter than the cleanup before
/// output (`clean_void_output`), which keeps or repairs such triangles: a cut
/// that is closed only by a needle is made again too.
fn open_without_slivers(mesh: &Mesh) -> bool {
    let mut cleaned = mesh.clone();
    cleaned.clean_degenerate();
    open_edges(&cleaned) != 0
}

#[cfg(test)]
#[path = "closed_cut_tests.rs"]
mod tests;
