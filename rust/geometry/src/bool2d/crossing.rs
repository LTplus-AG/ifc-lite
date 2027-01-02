// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::staged_grid::shared_overlay;
use super::{ccw_paths, profile_to_paths};
use crate::profile::Profile2D;
use i_overlay::core::fill_rule::FillRule;
use i_overlay::core::overlay_rule::OverlayRule;
use i_overlay::i_float::float::rect::FloatRect;
use nalgebra::Point2;
use rustc_hash::FxHashSet;

type Ring = Vec<[f64; 2]>;

/// The footprints with those whose outlines cross fused into one (#13918).
///
/// Where two outlines cross, the odd-coverage precursor of
/// [`super::subtract_staged_2d_counted`] has holes that touch in a point, and
/// no closed extrusion can carry those. Every other footprint, overlapping or
/// not, comes back as it was, because fusing it would change the residual
/// cutter's input for nothing (#4617). The covered area stays the same.
///
/// `None` when no outlines cross, when `footprints.len()` exceeds
/// [`crate::rect_fast::MAX_FAST_OPENINGS`], when a fused group is not one
/// simple outline, such as crossing trenches around a remaining core, or when
/// the outlines cannot be compared.
pub(crate) fn merge_crossing_footprints(
    profile: &Profile2D,
    footprints: &[Vec<Point2<f64>>],
) -> Option<Vec<Vec<Point2<f64>>>> {
    if !(2..=crate::rect_fast::MAX_FAST_OPENINGS).contains(&footprints.len()) {
        return None;
    }
    let rings = ccw_paths(footprints.iter().map(Vec::as_slice));
    let host = profile_to_paths(profile);
    if !comparable(&host, &rings) {
        return None;
    }
    let overlay = shared_overlay(&host, &rings);
    let boxes: Vec<_> = rings.iter().map(|ring| bounds(ring)).collect();
    // Each footprint's group, named after its first member.
    let mut group: Vec<usize> = (0..rings.len()).collect();
    for i in 0..rings.len() {
        for j in i + 1..rings.len() {
            let (a, b) = (group[i], group[j]);
            if a == b || !boxes_meet(&boxes[i], &boxes[j]) {
                continue;
            }
            if has_point_contact(&overlay(
                &rings[i..=i],
                &rings[j..=j],
                OverlayRule::Xor,
                FillRule::NonZero,
            )) {
                let (lo, hi) = (a.min(b), a.max(b));
                for g in &mut group {
                    if *g == hi {
                        *g = lo;
                    }
                }
            }
        }
    }
    if group.iter().enumerate().all(|(i, &g)| i == g) {
        return None;
    }
    let mut merged = Vec::new();
    for first in (0..rings.len()).filter(|&i| group[i] == i) {
        let members: Vec<Ring> = (first..rings.len())
            .filter(|&i| group[i] == first)
            .map(|i| rings[i].clone())
            .collect();
        if members.len() == 1 {
            merged.push(footprints[first].clone());
            continue;
        }
        let union = overlay(&members, &[], OverlayRule::Union, FillRule::NonZero);
        let [shape] = union.as_slice() else {
            return None;
        };
        let [outline] = shape.as_slice() else {
            return None;
        };
        if has_point_contact(&union) {
            return None;
        }
        merged.push(outline.iter().map(|p| Point2::new(p[0], p[1])).collect());
    }
    Some(merged)
}

/// Whether these outlines can be compared with one another.
fn comparable(host: &[Ring], rings: &[Ring]) -> bool {
    FloatRect::with_iter(host.iter().chain(rings).flatten()).is_ok()
}

/// Whether the boundary passes through one point twice. All vertices come from
/// one integer grid, so equal points have equal bits.
fn has_point_contact(shapes: &[Vec<Ring>]) -> bool {
    let mut seen = FxHashSet::default();
    shapes
        .iter()
        .flatten()
        .flatten()
        .any(|p| !seen.insert(p.map(f64::to_bits)))
}

fn bounds(ring: &[[f64; 2]]) -> ([f64; 2], [f64; 2]) {
    ring.iter()
        .fold(([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]), |(lo, hi), p| {
            (
                [lo[0].min(p[0]), lo[1].min(p[1])],
                [hi[0].max(p[0]), hi[1].max(p[1])],
            )
        })
}

fn boxes_meet(a: &([f64; 2], [f64; 2]), b: &([f64; 2], [f64; 2])) -> bool {
    (0..2).all(|k| a.0[k] <= b.1[k] && b.0[k] <= a.1[k])
}

#[cfg(test)]
#[path = "crossing_tests.rs"]
mod tests;
