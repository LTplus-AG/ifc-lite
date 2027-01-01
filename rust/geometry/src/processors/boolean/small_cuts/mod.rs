// SPDX-License-Identifier: MPL-2.0
//! What fast loading does with a cutter that is small beside its host (#16101).
//!
//! Leaving such cuts out is what makes steel with many copes and notches load quickly
//! (#1286). It also left holes of up to 99 litres filled. So every cut is made now, unless it
//! is proven to be small and not to go through: in a slender part no more than 2 litres, in
//! a flat one a recess of less than a litre, and no more than a few litres of one part
//! together. Any doubt means that the cut is made.
//!
//! The decision is made on the finished item: what is a recess at first can go through once
//! another cutter has taken the wall behind it. So small cuts wait until the other cuts of
//! the item are made (`program/boolean/held.rs`), and are then made one by one, as in
//! full mode, or left out ([`settle`]). It reads the meshes and not the class of the product,
//! because products of different classes share items of equal content.
//!
//! Small cuts have a work allowance of their own, so no other cut of the product is refused
//! for them.

mod convex;
mod openings;

use super::cut_heuristics::cutter_below_skip_ratio;
use super::BooleanClippingProcessor;
use crate::exact_topology::strict_closed_mesh;
use crate::kernel::budget;
use crate::mesh_check::{signed_volume_about, volume_reference};
use crate::{BoolFailureReason, BoolOp, ClippingProcessor, Mesh, Point3};
pub(crate) use convex::Convex;
use convex::{apart, cut_through, triangle};
use openings::{groups, Reached};

/// A part whose second-longest side reaches this many metres is flat or bulky, not
/// slender. One millimetre under 0.9 m, so that rounding does not decide for a part
/// that is exactly 0.9 m wide.
const SLENDER_BELOW_M: f64 = 0.899;
/// What a cut left out of a slender part takes at most, in litres.
const SLENDER_UP_TO_L: f64 = 2.0;
/// A cut left out of a flat part takes less than this.
const FLAT_BELOW_L: f64 = 1.0;
/// All of them together, in one item: of a slender part,
const SLENDER_TOGETHER_L: f64 = 4.0;
/// and of a flat one, of which they take no more than this share either.
const FLAT_TOGETHER_L: f64 = 3.0;
const FLAT_TOGETHER_SHARE: f64 = 0.005;
/// What counts as contact, in metres: one step of the kernel's grid in a file in metres.
const CONTACT_M: f64 = 1.0 / 65_536.0;
/// Where the stored corners are further apart than this many metres, as they are far from
/// the origin, nothing can be proven and every cut is made.
const COARSE_FROM_M: f64 = 0.000_1;
/// An edge beside a cutter is at least this many metres away from it.
const BESIDE_M: f64 = 0.001;

pub(super) type V = [f64; 3];
/// The corners of a bounding box.
pub(super) type Bounds = (Point3<f32>, Point3<f32>);

/// A small cut that waits until the other cuts of its item are made.
#[derive(Debug)]
pub(crate) struct Small {
    pub(crate) cutter: Mesh,
    /// `None` if it is not proven to be convex.
    pub(crate) convex: Option<Convex>,
}

pub(super) fn sides((min, max): &Bounds) -> V {
    [max.x - min.x, max.y - min.y, max.z - min.z].map(f64::from)
}

/// Two steps of an f32 at the corner furthest from the origin: how far apart two corners may
/// be stored that are one place in the file.
fn rounding_of(boxes: &[&Bounds]) -> f64 {
    let reach = boxes.iter().flat_map(|(min, max)| [min, max]).flat_map(|corner| corner.iter())
        .fold(0.0_f32, |reach, v| reach.max(v.abs()));
    f64::from(reach) * f64::from(f32::EPSILON) * 2.0
}

/// How far apart two corners may be and still be one place, in the units of the meshes:
/// the contact, or the rounding if that is more. In millimetres it is from 64 m on.
fn slack_of(boxes: &[&Bounds], scale: f64) -> f64 {
    (CONTACT_M / scale).max(rounding_of(boxes))
}

/// Whether two boxes come closer than `gap`.
fn meets((a_min, a_max): &Bounds, (b_min, b_max): &Bounds, gap: f64) -> bool {
    (0..3).all(|k| {
        f64::from(a_min[k]) <= f64::from(b_max[k]) + gap && f64::from(b_min[k]) <= f64::from(a_max[k]) + gap
    })
}

/// What `cutter` leaves of `host`, if it covers the whole section and the rest is a closed
/// solid: then two planes at most do what the kernel would do. Any other small cut has to
/// wait, with the cutter as a solid if it is proven to be convex. Both are in units of
/// `scale` metres.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn cut_off(host: &Mesh, cutter: &Mesh, scale: f64) -> Result<Mesh, Option<Convex>> {
    let (host_box, cutter_box) = (host.bounds(), cutter.bounds());
    let slack = slack_of(&[&host_box, &cutter_box], scale);
    if slack * scale > COARSE_FROM_M {
        return Err(None);
    }
    let convex = Convex::of(cutter, slack).ok_or(None)?;
    let rounding = rounding_of(&[&host_box, &cutter_box]);
    let planes = if apart(&host_box, &cutter_box) { None } else { convex.through(host, rounding) };
    planes.and_then(|planes| cut_through(host, &planes)).ok_or(Some(convex))
}

/// The finished item, for which it is decided what may stay filled.
struct Part {
    bounds: Bounds,
    slack: f64,
    scale: f64,
    slender: bool,
    /// The litres that all cuts left out of it take at most.
    together: f64,
}

impl Part {
    fn of(host: &Mesh, scale: f64) -> Self {
        let bounds = host.bounds();
        let mut ordered = sides(&bounds).map(|side| side * scale);
        ordered.sort_by(f64::total_cmp);
        let slender = ordered[1] < SLENDER_BELOW_M;
        let together = match slender {
            true => SLENDER_TOGETHER_L,
            // An open part has no volume to take a share of.
            false if !strict_closed_mesh(host) => 0.0,
            false => {
                let litres = signed_volume_about(host, &volume_reference(host)).abs() * scale.powi(3) * 1000.0;
                FLAT_TOGETHER_L.min(litres * FLAT_TOGETHER_SHARE)
            }
        };
        Self { slack: slack_of(&[&bounds], scale), bounds, scale, slender, together }
    }

    /// The cutter takes no more litres than this. The boxes are taken two steps of an f32
    /// larger than they are stored, so that what is a litre in the file is not less here.
    fn litres(&self, cutter: &Bounds) -> f64 {
        let shared: f64 = (0..3).map(|k| {
            let (low, high) = (self.bounds.0[k].max(cutter.0[k]), self.bounds.1[k].min(cutter.1[k]));
            let step = f64::from(low.abs().max(high.abs())) * f64::from(f32::EPSILON) * 2.0;
            (f64::from(high) - f64::from(low)).max(0.0) + step
        }).product();
        shared * self.scale.powi(3) * 1000.0
    }

    fn small_enough(&self, litres: f64) -> bool {
        if self.slender { litres <= SLENDER_UP_TO_L } else { litres < FLAT_BELOW_L }
    }

    /// Which of the `held` cuts have to be made. The others are proven to be small and not
    /// to go through.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn to_cut(&self, host: &Mesh, held: &[Small]) -> Vec<bool> {
        let boxes: Vec<Bounds> = held.iter().map(|small| small.cutter.bounds()).collect();
        let litres: Vec<f64> = boxes.iter().map(|cutter| self.litres(cutter)).collect();
        let mut cut: Vec<bool> = held.iter().zip(&boxes).zip(&litres).map(|((small, cutter), &litres)| {
            small.convex.is_none() || !self.small_enough(litres)
                || !cutter_below_skip_ratio(sides(&self.bounds), sides(cutter))
                || (!self.slender && self.spans_thickness(cutter))
        }).collect();
        // Those that turn out to go through count as well: a limit for each one alone would
        // let hundreds of them add up.
        let maybe: Vec<usize> = (0..held.len()).filter(|&i| !cut[i]).collect();
        if maybe.iter().map(|&i| litres[i]).sum::<f64>() > self.together {
            return vec![true; held.len()];
        }
        let near: Vec<&Bounds> = maybe.iter().map(|&i| &boxes[i]).collect();
        for group in groups(&near, self.slack) {
            let group: Vec<usize> = group.into_iter().map(|i| maybe[i]).collect();
            let cutters: Vec<(&Convex, &Bounds)> = group.iter()
                .filter_map(|&i| Some((held[i].convex.as_ref()?, &boxes[i]))).collect();
            // Cutters that meet are one cut: two halves of a hole are not two recesses.
            if !self.small_enough(group.iter().map(|&i| litres[i]).sum()) || self.goes_through(host, &cutters) {
                group.iter().for_each(|&i| cut[i] = true);
            }
        }
        cut
    }

    /// Whether the cutters, which meet each other, may come out of the part on another side
    /// than they go in.
    fn goes_through(&self, host: &Mesh, cutters: &[(&Convex, &Bounds)]) -> bool {
        // A cut through the whole section opens a slender part in one place if it takes the
        // end as well, so there has to be something left beside it.
        if self.slender && !self.runs_beside(host, cutters) {
            return true;
        }
        let Some(reached) = Reached::of(host, cutters, self.slack) else { return true };
        match self.slender {
            true => !reached.one_opening(),
            // A notch across the edge of a slab opens it in one place, and can be seen from
            // both sides.
            false => reached.faces_away() || !reached.one_opening(),
        }
    }

    /// Whether an edge of the part passes the cutters from one end to the other outside
    /// their boxes. In a member that lies along an axis most cuts have such an edge.
    fn runs_beside(&self, host: &Mesh, cutters: &[(&Convex, &Bounds)]) -> bool {
        let side = sides(&self.bounds);
        let along = (1..3).fold(0, |long, k| if side[k] > side[long] { k } else { long });
        let gap = BESIDE_M / self.scale;
        let first = cutters.iter().fold(f32::INFINITY, |first, (_, cutter)| first.min(cutter.0[along]));
        let last = cutters.iter().fold(f32::NEG_INFINITY, |last, (_, cutter)| last.max(cutter.1[along]));
        let from = f64::from(first.max(self.bounds.0[along])) + gap;
        let to = f64::from(last.min(self.bounds.1[along])) - gap;
        let outside = |p: V, q: V, (min, max): &Bounds| (0..3).any(|k| k != along
            && (p[k].min(q[k]) > f64::from(max[k]) + gap || p[k].max(q[k]) < f64::from(min[k]) - gap));
        from < to && (0..host.triangle_count()).any(|t| {
            let corners = triangle(host, t);
            (0..3).any(|i| {
                let (p, q) = (corners[i], corners[(i + 1) % 3]);
                p[along].min(q[along]) <= from && p[along].max(q[along]) >= to
                    && cutters.iter().all(|(_, cutter)| outside(p, q, cutter))
            })
        })
    }

    /// Whether the box of the cutter spans the shortest side of that of the part. Such a
    /// cut goes through a part that lies along an axis, so nothing else is asked.
    fn spans_thickness(&self, (min, max): &Bounds) -> bool {
        let side = sides(&self.bounds);
        let k = (1..3).fold(0, |thin, k| if side[k] < side[thin] { k } else { thin });
        f64::from(min[k]) <= f64::from(self.bounds.0[k]) + self.slack
            && f64::from(max[k]) >= f64::from(self.bounds.1[k]) - self.slack
    }
}

/// The cuts of one round of [`settle`]: `holes` in the order they have in the file, each cut
/// out of `host` as it is then with the operation of full mode (`SolidBooleanPlan::evaluate`),
/// but on the allowance for small cuts. One that is refused leaves the part as it was and is
/// on record. It is not tried again, as full mode may do with a chain (`recut_chain`).
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn cut_all(recorder: &BooleanClippingProcessor, host: &mut Mesh, holes: &[Small], scale: f64) {
    for Small { cutter, .. } in holes {
        let made = budget::small_cuts(|| {
            let clipper = ClippingProcessor::with_unit_scale(scale);
            let cut = clipper.subtract_operand(host, cutter).into_mesh();
            recorder.absorb_failures(clipper.take_failures());
            Some(cut)
        });
        match made {
            Some(Some(cut)) => *host = cut,
            Some(None) => {}
            // The allowance was used up before.
            None => recorder.record_failure(BoolOp::Difference, BoolFailureReason::OperandTooLarge {
                polys_a: host.triangle_count(), polys_b: cutter.triangle_count(),
            }),
        }
    }
}

/// The finished item: `host` without the `held` cuts, but for those that may stay filled.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn settle(recorder: &BooleanClippingProcessor, mut host: Mesh, mut held: Vec<Small>, scale: f64) -> Mesh {
    // One that stays inside the part can still go through once a pocket is cut, so those
    // left are looked at again after every cut.
    loop {
        let bounds = host.bounds();
        held.retain(|small| !host.is_empty() && !apart(&bounds, &small.cutter.bounds())
            && !small.convex.as_ref().is_some_and(|solid| solid.misses(&host)));
        if held.is_empty() {
            return host;
        }
        let mut to_cut = Part::of(&host, scale).to_cut(&host, &held).into_iter();
        let (now, later): (Vec<_>, Vec<_>) = held.into_iter().partition(|_| to_cut.next().unwrap_or(true));
        if now.is_empty() {
            return host;
        }
        held = later;
        cut_all(recorder, &mut host, &now, scale);
    }
}

#[cfg(test)]
#[path = "../small_cuts_tests.rs"]
mod tests;
#[cfg(test)]
#[path = "../small_recess_tests.rs"]
mod recess_tests;
