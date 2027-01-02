// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A chain of solid cuts in which one was refused at the element's work limit is
//! cut a second time from its base (#16102).
//!
//! The plates of a layered slab are written as the plate minus the recesses of every
//! layer, and most of those only touch the plate. Each still ran a full cut that
//! removed nothing but spent the limit, so the recess in the plate itself was refused.
//!
//! The second time a cutter is left out if its box ends where that of the host begins; a
//! chain without such a cutter is not cut again. That changes how the host is
//! triangulated for the cuts after it, so it is not done the first time: a chain that
//! stays within the limit comes out as it always did.
//!
//! The second result counts only when nothing was lost on the way, it is closed and it is
//! no larger than the first one. Every cutter that isn't left out and isn't apart has to
//! be reported as cutting. And the cuts that the first pass made have to take away as much
//! again: a refused cut leaves the solid as it was, so at the first refused one both
//! passes have made the same cuts, and their volumes are compared there. Otherwise the
//! first result stays, with what it recorded.
//!
//! The work comes out of an allowance of its own, one for all chains of an element
//! ([`budget::recut_chain`]), so no later cut is refused for it. An element with such a
//! chain can therefore cost one more element limit than before, even if the first result
//! stays, and no other element more.
use super::state::{Frame, Steps, Value};
use super::BooleanMachine;
use crate::exact_topology::strict_closed_mesh;
use crate::kernel::budget;
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::mesh_check::{signed_volume_about, surface_area, volume_reference};
use crate::processors::boolean::records_a_loss;
use crate::processors::boolean::small_cuts::cut_off;
use crate::processors::boolean::solid_execution::SolidBooleanPlan;
use crate::processors::BooleanClippingProcessor;
use crate::{BoolFailure, BoolFailureReason, BoolOp, ClippingProcessor, GroupCut, GroupReject, Mesh, Result};
use std::ops::Range;

/// The solid cuts of one spine so far.
pub(super) struct Chain {
    base: Mesh,
    /// One for each cut; `None` for a small one that waits until the others are made.
    cutters: Vec<Option<Mesh>>,
    /// What each cut recorded, as places in the failure log.
    records: Vec<Range<usize>>,
    /// The solid at the first cut that lost something. A refused cut leaves it as it was,
    /// so it has every cut before that one.
    sound: Option<Mesh>,
    length_unit_scale: f64,
}

impl BooleanMachine {
    /// The solid/solid step. A small cut may have to wait (`held.rs`). Reads no source.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn solid(&mut self, mut steps: Steps, plan: SolidBooleanPlan, host: Mesh,
        (second, explained): Value, exact: u8, recorder: &BooleanClippingProcessor) -> Result<()> {
        let small = plan.is_small(&host, &second);
        let waits = small && self.small_cuts_wait(&steps);
        // After a refused cut none is made at once: the chain would not be cut again.
        let sound = steps.chain.as_ref().is_none_or(|chain| chain.sound.is_none());
        let cut = waits.then(|| match sound && self.leaves_small_cuts_out() {
            true => cut_off(&host, &second, plan.length_unit_scale),
            false => Err(None),
        });
        let chain = self.chain_with(&mut steps, &plan, &host, &second, matches!(cut, Some(Err(_))));
        let start = recorder.failure_mark();
        let mut result = match cut {
            Some(Ok(left)) => (left, false),
            Some(Err(convex)) => {
                self.hold(second, convex, plan.length_unit_scale);
                (host, false)
            }
            None => {
                let mut input = Some((host, second));
                // No other cut of the product is refused for a small one, so once the
                // allowance for these is used up it is refused and not charged to the product.
                let made = budget::small_cuts_if(small && !budget::in_second_cut(), || {
                    let (host, second) = input.take()?;
                    Some(plan.evaluate(recorder, host, second, explained, exact, &|| steps.certain(recorder)))
                });
                match (made, input) {
                    (Some(made), _) => made?,
                    (None, Some((host, second))) => {
                        recorder.record_failure(BoolOp::Difference, BoolFailureReason::OperandTooLarge {
                            polys_a: host.triangle_count(), polys_b: second.triangle_count(),
                        });
                        (host, false)
                    }
                    (None, None) => return Err(super::stale()),
                }
            }
        };
        let mut chain = chain.map(|mut chain| {
            chain.records.push(start..recorder.failure_mark());
            if chain.sound.is_none() && recorder.lost_since(start) {
                chain.sound = Some(result.0.clone());
            }
            chain
        });
        // After the last step the whole chain may be cut again.
        let whole = chain.take_if(|_| steps.nodes.is_empty());
        if let Some(mesh) = whole.and_then(|chain| chain.cut_again(steps.mark, &result.0, recorder)) {
            result = (mesh, false);
        }
        self.applied(steps, result)?;
        if let (Some(chain), Some(Frame::Steps(steps))) = (chain, self.frames.last_mut()) {
            steps.chain = Some(chain);
        }
        Ok(())
    }

    /// The chain with this step in it. `None` unless the step and all before it are solid
    /// cuts of the item's own host, of which there are at least two. One that `waits` is
    /// not in the second pass either: it comes after both.
    fn chain_with(&self, steps: &mut Steps, plan: &SolidBooleanPlan, host: &Mesh, cutter: &Mesh,
        waits: bool) -> Option<Box<Chain>> {
        let before = steps.chain.take();
        let begins = !steps.stepped && !steps.nodes.is_empty();
        if plan.operator != BoolOp::Difference || cutter.is_empty() || self.in_second_operand()
            || !(begins || before.is_some()) {
            return None;
        }
        let mut chain = before.unwrap_or_else(|| Box::new(Chain {
            base: host.clone(), cutters: Vec::new(), records: Vec::new(), sound: None,
            length_unit_scale: plan.length_unit_scale,
        }));
        chain.cutters.push((!waits).then(|| cutter.clone()));
        Some(chain)
    }
}

impl Chain {
    /// The solid after a second pass over the chain, whose records then replace those of
    /// the `first`. `mark`: the failure log before the spine.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn cut_again(self, mark: usize, first: &Mesh, recorder: &BooleanClippingProcessor) -> Option<Mesh> {
        let mut log = recorder.take_failures_since(mark);
        let of_a_cut = |place: usize| self.records.iter().any(|cut| cut.contains(&(mark + place)));
        if let Some(refused) = self.first_refused(mark, &log) {
            // What was lost while an operand was read stays lost.
            let lost = log.iter().enumerate()
                .any(|(place, failure)| !of_a_cut(place) && records_a_loss(std::slice::from_ref(failure)));
            if !lost {
                let again = budget::recut_chain(|| self.without_contacts(refused));
                if let Some((mesh, mut records)) = again.filter(|(mesh, _)| no_larger(mesh, first)) {
                    let mut places = 0..;
                    log.retain(|_| !places.next().is_some_and(of_a_cut));
                    log.append(&mut records);
                    recorder.absorb_failures(log);
                    return Some(mesh);
                }
            }
        }
        recorder.absorb_failures(log);
        None
    }

    /// The first refused cut, if it was refused at the limit, a cutter only touches, and
    /// no cut was made from there on. One that was made would have had another solid before
    /// it than the second time, and the passes could not be compared.
    fn first_refused(&self, mark: usize, log: &[BoolFailure]) -> Option<usize> {
        let of = |cut: &Range<usize>| log.get(cut.start - mark..cut.end - mark).unwrap_or_default();
        let refused = self.records.iter().position(|cut| records_a_loss(of(cut)))?;
        let at_the_limit = of(&self.records[refused]).iter()
            .any(|failure| matches!(failure.reason, BoolFailureReason::OperandTooLarge { .. }));
        let made_later = self.cutters.iter().zip(&self.records).skip(refused)
            .any(|(cutter, cut)| cutter.is_some() && cut.is_empty());
        let comparable = at_the_limit && !made_later;
        (comparable && self.cutters.iter().flatten().any(|cutter| ClippingProcessor::only_touches(&self.base, cutter)))
            .then_some(refused)
    }

    /// Cut every cutter from the base that does more than touch it. At the cut that was
    /// `refused` the solid has to be as large as it was the first time.
    fn without_contacts(&self, refused: usize) -> Option<(Mesh, Vec<BoolFailure>)> {
        let clipper = ClippingProcessor::with_unit_scale(self.length_unit_scale);
        let (mut host, mut records) = (self.base.clone(), Vec::new());
        for (place, cutter) in self.cutters.iter().enumerate() {
            if place == refused && self.as_large_as_before(&host, refused) != Some(true) {
                return None;
            }
            let Some(cutter) = cutter.as_ref().filter(|cutter| !ClippingProcessor::only_touches(&host, cutter)) else {
                continue;
            };
            let cut = clipper.subtract_operand(&host, cutter);
            let recorded = clipper.take_failures();
            host = after(host, cut, &recorded)?;
            records.extend(recorded);
        }
        (!host.is_empty() && strict_closed_mesh(&host)).then_some((host, records))
    }

    /// Whether `host` is as large as the first pass had it before the cut that was
    /// `refused`. The faces of the cutters in between may be off by a [`step`]. Those of the
    /// base start out the same and can only differ by going through the kernel's grid in one
    /// pass and not in the other. `None` where there is nothing to measure.
    fn as_large_as_before(&self, host: &Mesh, refused: usize) -> Option<bool> {
        let made = self.cutters.iter().zip(&self.records).take(refused).filter(|(_, cut)| cut.is_empty());
        let cutters = made.filter_map(|(cutter, _)| cutter.as_ref()).map(surface_area).sum::<Option<f64>>()?;
        let rounding = cutters * step(&self.base) + surface_area(&self.base)? * SNAP_GRID;
        let about = volume_reference(&self.base);
        let before = signed_volume_about(self.sound.as_ref()?, &about);
        Some((signed_volume_about(host, &about) - before).abs() <= rounding)
    }
}

/// The solid after `cut`, which was made on `host` and `recorded` this. A cutter that is
/// not apart has to be reported as cutting, so that none is dropped without a record.
/// `None` if something was lost, if the kernel found nothing to cut, or if it isn't sure.
fn after(host: Mesh, cut: GroupCut, recorded: &[BoolFailure]) -> Option<Mesh> {
    match cut {
        _ if records_a_loss(recorded) => None,
        GroupCut::Cut(left) => Some(left),
        GroupCut::Rejected(GroupReject::NoOverlap) => Some(host),
        GroupCut::Retessellated(_) | GroupCut::Rejected(_) => None,
    }
}

/// Whether `again` holds no more than `first`: it was made with every cut that `first` has.
fn no_larger(again: &Mesh, first: &Mesh) -> bool {
    let Some(area) = surface_area(first) else { return false; };
    let about = volume_reference(first);
    signed_volume_about(again, &about) <= signed_volume_about(first, &about) + area * step(first)
}

/// How far a face of `mesh` may be off: a step of the kernel's grid or of the stored corners.
fn step(mesh: &Mesh) -> f64 {
    let (low, high) = mesh.bounds();
    let furthest = low.coords.abs().max().max(high.coords.abs().max());
    SNAP_GRID.max(f64::from(furthest * f32::EPSILON))
}

#[cfg(test)]
#[path = "chain_tests.rs"]
mod tests;
