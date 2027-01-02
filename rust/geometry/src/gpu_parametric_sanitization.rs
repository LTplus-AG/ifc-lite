// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::gpu_parametric_wire::stable_wire_ring;
use crate::profile::Profile2D;
use nalgebra::Point2;

/// The share of the area that sanitizing may change. Rounding already has 0.0009
/// of the 0.001 that the volumes of both paths may differ by.
pub(super) const SANITIZED_AREA_LIMIT: f64 = 0.00005;

/// How much of the profile's area sanitizing changed, as a share of what is
/// left. `kept` has the rings of `raw` without some of their vertices.
///
/// A dropped vertex turns by less than a millionth, but on a long thin strip
/// even that is a visible part of the width (#15210). Every triangle between a
/// dropped run and its chord counts, so a bump and a dent do not cancel out.
pub(super) fn sanitized_area_change(raw: &Profile2D, kept: &Profile2D) -> f64 {
    sanitized_change(raw, kept, |a, b, c| (b - a).perp(&(c - a)), twice_ring_area)
}

fn sanitized_change(
    raw: &Profile2D,
    kept: &Profile2D,
    triangle: impl Fn(Point2<f64>, Point2<f64>, Point2<f64>) -> f64,
    measure: impl Fn(&[Point2<f64>]) -> f64,
) -> f64 {
    let (mut changed, mut area) = (0.0, 0.0);
    let raw_holes = raw.holes.iter().filter(|ring| !ring.is_empty());
    let raws = std::iter::once(&raw.outer).chain(raw_holes);
    for (i, (raw, kept)) in raws
        .zip(std::iter::once(&kept.outer).chain(&kept.holes))
        .enumerate()
    {
        let Some(start) = raw.iter().position(|p| Some(p) == kept.first()) else {
            return f64::INFINITY;
        };
        let mut next = kept.iter().cycle().skip(1).peekable();
        let (mut chord, mut last) = (raw[start], raw[start]);
        for &p in raw.iter().cycle().skip(start + 1).take(raw.len()) {
            changed += triangle(chord, last, p).abs();
            last = p;
            if next.next_if_eq(&&p).is_some() {
                chord = p;
            }
        }
        let ring = measure(kept);
        area += if i == 0 { ring } else { -ring };
    }
    if area > 0.0 {
        changed / area
    } else {
        f64::INFINITY
    }
}

fn twice_ring_area(ring: &[Point2<f64>]) -> f64 {
    let ring: Vec<_> = ring.iter().map(|p| [p.x, p.y]).collect();
    2.0 * crate::math::v2::polygon_area(&ring).abs()
}

pub(super) fn sweep_change_allowed(
    raw: &Profile2D,
    kept: &Profile2D,
    axis: Option<[f32; 3]>,
) -> bool {
    // pack-sweeps.ts sanitizes the rounded wire rings again. Removing one
    // point can expose a second removable neighbour (#15452). Check even
    // when the first removal cost zero area, before either fast return.
    if !std::iter::once(&kept.outer).chain(&kept.holes).all(|ring| stable_wire_ring(ring)) {
        return false;
    }
    if raw.outer == kept.outer && raw.holes == kept.holes {
        return true;
    }
    let area_change = sanitized_area_change(raw, kept);
    if area_change == 0.0 {
        return true;
    }
    if area_change > SANITIZED_AREA_LIMIT {
        return false;
    }
    let Some([x, y, _]) = axis else { return true };
    // #15452. Coordinates are already relative to the axis. The volume swept
    // by a triangle is proportional to area times its centroid's signed
    // radius. Angle, axis normalization and the factor 1/6 cancel in the ratio.
    let radius = |p: Point2<f64>| f64::from(y) * p.x - f64::from(x) * p.y;
    let triangle = |a: Point2<f64>, b: Point2<f64>, c: Point2<f64>| {
        (b - a).perp(&(c - a)) * (radius(a) + radius(b) + radius(c))
    };
    // A changed contour straddling the axis has no single radius sign.
    let mut sides = (false, false);
    for &p in raw.outer.iter().chain(raw.holes.iter().flatten()) {
        sides.0 |= radius(p) < 0.0;
        sides.1 |= radius(p) > 0.0;
    }
    if sides == (true, true) {
        return false;
    }
    // Signed fan for concave rings. Only the removed triangles are counted
    // individually in absolute value, so a peak cannot hide a dent.
    let moment = |ring: &[Point2<f64>]| {
        ring[1..]
            .windows(2)
            .map(|w| triangle(ring[0], w[0], w[1]))
            .sum::<f64>()
            .abs()
    };
    sanitized_change(raw, kept, triangle, moment) <= SANITIZED_AREA_LIMIT
}
