// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Finite contact needed before pulling a coincident jamb cap into a void.

use super::super::super::flush::flush_band_at;
use super::{CutterFrame, Point3, BAND_FRACTION};

/// How a host facet in a cap's band meets the cap, weakest first.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Contact {
    /// Not over the cutter's footprint.
    Clear,
    /// Over the footprint, within the cap band (a millimetre or more) of its plane.
    Band,
    /// Over the footprint and within the flush band: the cap rests on it.
    On,
}

/// The flush band where this cutter sits. One value per cutter, so the skin
/// sample and the facet test draw the same line. Read at all eight corners of
/// the frame box: on a turned frame `lo` and `hi` can both sit nearer the
/// origin than a mixed corner (half as far at 45 degrees).
pub(in super::super) fn flush_band(f: &CutterFrame) -> f64 {
    let corner = |i: usize| {
        let pick = |k: usize, lo: f64, hi: f64| if i >> k & 1 == 0 { lo } else { hi };
        f.point_at(pick(0, f.lo.x, f.hi.x), pick(1, f.lo.y, f.hi.y), pick(2, f.lo.z, f.hi.z))
    };
    flush_band_at((0..8).map(|i| corner(i).coords.amax()).fold(0.0, f64::max))
}

/// The contact of a host facet with the cap at `cap` along the axis, judged
/// against the cutter's [`flush_band`] `band`. A facet
/// may tilt up to ten degrees off the cap, so its distance is read where it
/// matters: over the part of the facet that lies inside the cutter's
/// footprint. A vertex beside the footprint, or the one listed first, decides
/// nothing here; whether a facet is asked at all is still `detect`'s test on
/// its first vertex. A facet that only reaches the pad around the footprint
/// has no such part: it is in the band, as before, and never on the cap. A
/// facet with a coordinate that is not a finite number keeps the pull-in.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn contact(f: &CutterFrame, triangle: [Point3<f64>; 3], cap: f64, band: f64) -> Contact {
    if !overlaps(f, triangle) {
        return Contact::Clear;
    }
    let Some(part) = over_footprint(f, triangle) else {
        return Contact::On;
    };
    if part.is_empty() {
        return Contact::Band;
    }
    if part.iter().all(|p| p[2] - cap > band) || part.iter().all(|p| cap - p[2] > band) {
        Contact::Band
    } else {
        Contact::On
    }
}

fn footprint_pad(f: &CutterFrame) -> [f64; 2] {
    std::array::from_fn(|k| (f.hi[k] - f.lo[k]).max(1.0) * BAND_FRACTION)
}

/// #14980: a rotated cutter's frame box can reach another pocket's floor.
/// Reject that contact only if a facet edge separates the entire projected
/// cutter, including the same padding as `overlaps`. Any separating axis
/// suffices. All vertices count, so no assumption about the cap triangulation
/// or a convex profile is needed.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn cutter_contact(
    f: &CutterFrame,
    cutter: &crate::Mesh,
    triangle: [Point3<f64>; 3],
    cap: f64,
    band: f64,
) -> Contact {
    let found = contact(f, triangle, cap, band);
    // Bound the extra work per contacting facet by one unindexed box.
    let (points, tail) = cutter.positions.as_chunks::<3>();
    if found == Contact::Clear || points.is_empty() || points.len() > 36 || !tail.is_empty() {
        return found;
    }
    let [u, v] = footprint_pad(f);
    for i in 0..3 {
        let a = triangle[i];
        let axis = f.depth().cross(&(triangle[(i + 1) % 3] - a));
        let pad = u * axis.dot(&f.frame.cross_a).abs() + v * axis.dot(&f.frame.cross_b).abs();
        let b = axis.dot(&(triangle[(i + 1) % 3] - a));
        let c = axis.dot(&(triangle[(i + 2) % 3] - a));
        if !pad.is_finite() || !b.is_finite() || !c.is_finite() {
            return found;
        }
        let lo = b.min(c).min(0.0) - pad;
        let hi = b.max(c).max(0.0) + pad;
        let project = |&p: &[f32; 3]| axis.dot(&(Point3::from(p.map(f64::from)) - a));
        if points.iter().all(|p| project(p) < lo) || points.iter().all(|p| project(p) > hi) {
            return Contact::Clear;
        }
    }
    found
}

/// The part of `triangle` over the cutter's footprint, in frame coordinates.
/// `None` when a coordinate is not a finite number.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn over_footprint(f: &CutterFrame, triangle: [Point3<f64>; 3]) -> Option<Vec<[f64; 3]>> {
    let axes = [f.frame.cross_a, f.frame.cross_b, f.depth()];
    // The facet in frame coordinates, clipped to the footprint one side at a
    // time. Every point kept is a point of the facet: nothing is extrapolated.
    let mut part: Vec<[f64; 3]> = triangle.iter().map(|v| axes.map(|axis| v.coords.dot(&axis))).collect();
    if part.iter().flatten().any(|x| !x.is_finite()) {
        return None;
    }
    for (k, bound, above) in [(0, f.lo.x, true), (0, f.hi.x, false), (1, f.lo.y, true), (1, f.hi.y, false)] {
        let inside = |p: &[f64; 3]| if above { p[k] >= bound } else { p[k] <= bound };
        let mut kept = Vec::with_capacity(part.len() + 1);
        for (i, a) in part.iter().enumerate() {
            let b = &part[(i + 1) % part.len()];
            if inside(a) {
                kept.push(*a);
            }
            if inside(a) != inside(b) {
                let t = (bound - a[k]) / (b[k] - a[k]);
                kept.push([0, 1, 2].map(|j| a[j] + t * (b[j] - a[j])));
            }
        }
        part = kept;
    }
    Some(part)
}

/// Conservative triangle/footprint intersection by the separating-axis test.
/// The frame box contains the whole cutter profile; admitting extra contact
/// preserves the established pull-in. Reuse its existing footprint band and
/// retain that pull-in when arithmetic cannot establish finite separation.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn overlaps(f: &CutterFrame, triangle: [Point3<f64>; 3]) -> bool {
    let projected = triangle.map(|p| {
        [
            p.coords.dot(&f.frame.cross_a),
            p.coords.dot(&f.frame.cross_b),
        ]
    });
    let lo = [f.lo.x, f.lo.y];
    let hi = [f.hi.x, f.hi.y];
    let pad = footprint_pad(f);
    let rectangle = [
        [lo[0] - pad[0], lo[1] - pad[1]],
        [hi[0] + pad[0], lo[1] - pad[1]],
        [hi[0] + pad[0], hi[1] + pad[1]],
        [lo[0] - pad[0], hi[1] + pad[1]],
    ];
    if projected
        .iter()
        .chain(&rectangle)
        .flatten()
        .any(|x| !x.is_finite())
    {
        return true;
    }
    let axes = std::array::from_fn::<_, 5, _>(|i| match i {
        0 => [1.0, 0.0],
        1 => [0.0, 1.0],
        _ => {
            let a = projected[i - 2];
            let b = projected[(i - 1) % 3];
            [a[1] - b[1], b[0] - a[0]]
        }
    });
    for axis in axes {
        let a = projected.map(|p| p[0] * axis[0] + p[1] * axis[1]);
        let b = rectangle.map(|p| p[0] * axis[0] + p[1] * axis[1]);
        if a.iter().chain(&b).any(|x| !x.is_finite()) {
            return true;
        }
        let min = |v: &[f64]| v.iter().copied().fold(f64::INFINITY, f64::min);
        let max = |v: &[f64]| v.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        if min(&a) > max(&b) || min(&b) > max(&a) {
            return false;
        }
    }
    true
}

#[cfg(test)]
#[path = "exit_cap_local_tests.rs"]
mod tests;
