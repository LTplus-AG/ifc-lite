// SPDX-License-Identifier: MPL-2.0
//! Making the small cuts of an item that may not stay filled.
use super::{meets, slack_of, Bounds, Small};
use crate::kernel::budget;
use crate::processors::boolean::BooleanClippingProcessor;
use crate::{BoolFailureReason, BoolOp, ClippingProcessor, GroupCut, Mesh};

/// Cut all of `holes` out of `host`, on the allowance for small cuts. One that is refused is
/// on record as the failure it is.
pub(super) fn cut_all(recorder: &BooleanClippingProcessor, host: &mut Mesh, holes: &[Small], scale: f64) {
    let made = budget::small_cuts(|| {
        cut_together(recorder, host, holes, scale);
        Some(())
    });
    if made.is_none() {
        // The allowance was used up before.
        for hole in holes {
            recorder.record_failure(BoolOp::Difference, BoolFailureReason::OperandTooLarge {
                polys_a: host.triangle_count(), polys_b: hole.cutter.triangle_count(),
            });
        }
    }
}

/// Cut `holes` out of `host`, those that lie apart in one go. They are differences of one
/// item, so their order does not change the solid.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn cut_together(recorder: &BooleanClippingProcessor, host: &mut Mesh, holes: &[Small], scale: f64) {
    let clipper = ClippingProcessor::with_unit_scale(scale);
    for group in side_by_side(holes, slack_of(&[&host.bounds()], scale)) {
        if group.len() > 1 {
            let cutters: Vec<&Mesh> = group.iter().map(|&i| &holes[i].cutter).collect();
            let cut = clipper.subtract_operands(host, &cutters);
            // One by one is the answer to anything that is not a clean cut.
            if let (GroupCut::Cut(cut), true) = (cut, clipper.take_failures().is_empty()) {
                *host = cut;
                continue;
            }
        }
        for i in group {
            if let GroupCut::Cut(cut) = clipper.subtract_operand(host, &holes[i].cutter) {
                *host = cut;
            }
            recorder.absorb_failures(clipper.take_failures());
        }
    }
}

/// Groups of holes whose boxes lie more than `gap` apart, in the order of the file.
fn side_by_side(holes: &[Small], gap: f64) -> Vec<Vec<usize>> {
    let boxes: Vec<Bounds> = holes.iter().map(|hole| hole.cutter.bounds()).collect();
    let mut groups: Vec<Vec<usize>> = Vec::new();
    for (i, bounds) in boxes.iter().enumerate() {
        match groups.iter_mut().find(|group| !group.iter().any(|&other| meets(&boxes[other], bounds, gap))) {
            Some(group) => group.push(i),
            None => groups.push(vec![i]),
        }
    }
    groups
}
