// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A second cut for a host that an opening turned by less than 1° left open,
//! or in which the kernel gave up on an opening.
//!
//! Such an opening is cut as its own box (#14569). The two-layer prism-cut
//! coplanar tear (#14857) is resolved directly in `prism_cut`, while this
//! second cut remains as a safety net where sliver cleanup still reopens the
//! first cut (such as grazing slab faces or the exact route). The cut of the
//! opening as its bounds, which every such opening got before #14569, can
//! remove too much or too little, but where it is closed the host stays a
//! solid. It is made only when the first cut is open once its slivers are
//! dropped, or when the kernel gave up on part of it: the host is then closed,
//! but may lack the opening. It is kept only when it is closed itself after
//! the same step and the kernel did not give up on it.

use super::flat_contact::with_bounds;
use super::prism_cut::open_edges;
use super::VoidContext;
use crate::program::openings::execute::Execution;
use crate::telemetry_transaction::capture;
use crate::Mesh;

/// Cut `host`, again if the first cut is open or incomplete and a second is
/// neither.
pub(super) fn cut(execution: &Execution, host: Mesh, ctx: &VoidContext, element_id: u32) -> Mesh {
    let own_box = |op: &super::CutterKind| op.cutter().frame().is_some_and(|frame| frame.near_axis_bounds.is_some());
    if !ctx.openings.iter().any(own_box) {
        return execution.apply_void_context(host, ctx, element_id);
    }
    // A vertical recess below the floor declined the original stage.
    // Stop before any retry can replace it with its larger bounds (#14853).
    if super::flat_contact::split_recess(&host, ctx) {
        let floor = super::admission::min_opening_volume(execution.tessellation_quality);
        if let super::CutterKind::DiagonalRectangular(tool, _) = ctx.openings[0].translated(host.origin) {
            use super::admission::{admit_cutter, below_split_floor, CutterRejection};
            let filtered = match admit_cutter(&tool, host.bounds(), floor) {
                Ok(_) => below_split_floor(&tool, floor),
                Err(reason) => matches!(reason, CutterRejection::BelowVolumeFloor),
            };
            if filtered {
                execution.record_incomplete_cut();
                return host;
            }
        }
    }
    let before = execution.mark();
    let (first, telemetry) = capture(|| execution.apply_void_context(host.clone(), ctx, element_id));
    // The ordinary cut may already have proved complete containment. Its
    // empty answer is what execute() uses to mark a consumed host.
    if first.is_empty() {
        telemetry.commit();
        return first;
    }
    if super::flat_contact::split_recess(&host, ctx) {
        // Never retry a shallow split-wall recess as a penetrating box.
        // If the prism fails, attempt the unextended exact cut directly.
        if !execution.gave_up_since(before) && valid_split_cut(&host, ctx, &first) {
            telemetry.commit();
            return first;
        }
        let rejected_retry = if super::prism_cut::enabled() {
            let trial = Execution::new(execution.tessellation_quality);
            let (retry, effects) = capture(|| trial.cut_in_host_frame(host.clone(), ctx, element_id));
            if !trial.failed() && !trial.gave_up_since(0)
                && (retry.is_empty() || valid_split_cut(&host, ctx, &retry))
            {
                drop(execution.split_off(before));
                execution.accept(trial);
                effects.commit();
                return retry;
            }
            Some(trial)
        } else {
            None
        };
        reject_split(execution, before, rejected_retry);
        return host;
    }
    if execution.gave_up_since(before) || open_without_slivers(&first) {
        let trial = Execution::new(execution.tessellation_quality);
        let (second, second_telemetry) =
            capture(|| trial.apply_void_context(host, &with_bounds(ctx, &own_box), element_id));
        // A cut the kernel gave up on returns the host uncut, and closed.
        let given_up = trial.failed() || trial.gave_up_since(0);
        if !second.is_empty() && !given_up && !open_without_slivers(&second) {
            drop(execution.split_off(before));
            execution.accept(trial);
            second_telemetry.commit();
            return second;
        }
    }
    telemetry.commit();
    first
}

/// No geometry was accepted. Preserve reached failures from both attempts
/// in order without publishing a discarded cut, consumption or route count.
fn reject_split(execution: &Execution, before: usize, retry: Option<Execution>) {
    let mut rejected = execution.split_off(before);
    if let Some(trial) = retry {
        rejected.append(trial.finish());
    }
    execution.restore(before, rejected.failures_only());
    execution.record_incomplete_cut();
}

/// An overcut can be completely closed (#14853). It cannot remove more
/// material than the cutter contains, allowing for rounding on the surface.
fn valid_split_cut(host: &Mesh, ctx: &VoidContext, cut: &Mesh) -> bool {
    use crate::mesh_check::{signed_volume, surface_area, Degenerate, EdgeLedger, VertexKey};
    let [super::CutterKind::DiagonalRectangular(tool, _)] = ctx.openings.as_slice() else { return false };
    let Some(area) = surface_area(host) else { return false };
    let slack = area * crate::kernel::mesh_bridge::SNAP_GRID;
    let removed = signed_volume(host).abs() - signed_volume(cut).abs();
    !cut.is_empty() && removed >= -slack && removed <= signed_volume(tool).abs() + slack
        && [VertexKey::BitsZeroFolded, VertexKey::GridMul(1e3)].into_iter().all(|key| {
            EdgeLedger::build(cut, key, Degenerate::SkipTriangle).directed_closed()
        })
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
