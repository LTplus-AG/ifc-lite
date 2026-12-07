// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! In-plane axes of a plane's oriented box.
//!
//! Vertical and sloped planes use the up axis: `v` is up (or the fall line of
//! a slope) and `u` horizontal, which is how walls and ramps are measured.
//! Horizontal planes have no such direction, so they get the minimum-area
//! rectangle of their projected voxel means (rotating calipers over the convex
//! hull): PCA axes would turn a square room's box by an arbitrary angle.
use super::normals::{canonical_sign, cross, dot, sub, unit, Vec3};
use super::refit::plane_basis;
use ifc_lite_geometry::math::v2;

type P2 = [f64; 2];

fn turn(o: P2, a: P2, b: P2) -> f64 {
    v2::cross(v2::sub(a, o), v2::sub(b, o))
}

/// Andrew's monotone chain; counter-clockwise, collinear points dropped.
pub(crate) fn convex_hull(mut points: Vec<P2>) -> Vec<P2> {
    points.sort_by(|a, b| a[0].total_cmp(&b[0]).then(a[1].total_cmp(&b[1])));
    points.dedup();
    if points.len() < 3 {
        return points;
    }
    let mut hull: Vec<P2> = Vec::with_capacity(2 * points.len());
    for pass in 0..2 {
        let start = hull.len();
        let iter: Box<dyn Iterator<Item = &P2>> =
            if pass == 0 { Box::new(points.iter()) } else { Box::new(points.iter().rev()) };
        for &p in iter {
            while hull.len() >= start + 2 && turn(hull[hull.len() - 2], hull[hull.len() - 1], p) <= 0. {
                hull.pop();
            }
            hull.push(p);
        }
        hull.pop();
    }
    hull
}

/// Unit direction (in the 2D frame) of the minimum-area enclosing rectangle's
/// first side; the hull edges are the only candidates.
pub(crate) fn min_area_direction(hull: &[P2]) -> P2 {
    min_area_rectangle(hull).0
}

/// [`min_area_direction`] with the rectangle's extent along that direction
/// and across it.
pub(crate) fn min_area_rectangle(hull: &[P2]) -> (P2, [f64; 2]) {
    if hull.len() < 2 {
        return ([1., 0.], [0.; 2]);
    }
    let mut best = ([1., 0.], [0.; 2], f64::INFINITY);
    let mut supports = [0; 4];
    let mut limits = [0; 4];
    for i in 0..hull.len() {
        let (a, b) = (hull[i], hull[(i + 1) % hull.len()]);
        let length = (b[0] - a[0]).hypot(b[1] - a[1]);
        if length == 0.0 {
            continue;
        }
        let [x, y] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
        let directions = [[x, y], [-x, -y], [-y, x], [y, -x]];
        let bounds = std::array::from_fn::<_, 4, _>(|side| {
            let [u, v] = directions[side];
            let dot = |position| {
                let [px, py]: P2 = hull[position % hull.len()];
                px * u + py * v
            };
            let support = &mut supports[side];
            if limits[side] == 0 {
                *support = (1..hull.len()).fold(0, |best, j| if dot(j) > dot(best) { j } else { best });
                limits[side] = *support + hull.len();
            } else {
                // As the edge turns around the convex hull, its four extreme
                // vertices advance in the same order and make at most one lap.
                while *support < limits[side] && dot(*support + 1) >= dot(*support) {
                    *support += 1;
                }
            }
            dot(*support)
        });
        let extent = [bounds[0] + bounds[1], bounds[2] + bounds[3]];
        if extent[0] * extent[1] < best.2 {
            best = ([x, y], extent, extent[0] * extent[1]);
        }
    }
    (best.0, best.1)
}

/// (u, v) with u x v = normal.
pub(crate) fn axes(normal: Vec3, horizontal: bool, up: Vec3, members: impl Iterator<Item = Vec3>) -> (Vec3, Vec3) {
    if !horizontal {
        if let Some(v) = unit(sub(up, normal.map(|x| x * dot(up, normal)))) {
            return (cross(v, normal), v);
        }
    }
    let (u0, v0) = plane_basis(normal);
    let hull = convex_hull(members.map(|d| [dot(d, u0), dot(d, v0)]).collect());
    let e = min_area_direction(&hull);
    let u = canonical_sign(std::array::from_fn(|k| u0[k] * e[0] + v0[k] * e[1]));
    (u, cross(normal, u))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn issue_6870_min_area_rectangle_follows_a_rotated_square() {
        let angle = 0.3_f64;
        let (c, s) = (angle.cos(), angle.sin());
        let square: Vec<P2> = (0..=20)
            .flat_map(|i| (0..=20).map(move |j| (i as f64 / 20., j as f64 / 20.)))
            .map(|(x, y)| [c * x - s * y, s * x + c * y])
            .collect();
        let hull = convex_hull(square);
        assert!(hull.len() >= 4 && hull.len() < 80, "boundary only: {}", hull.len());
        let e = min_area_direction(&hull);
        // Either side of the square: the direction is 0.3 rad modulo 90 degrees.
        let folded = e[1].atan2(e[0]).rem_euclid(std::f64::consts::FRAC_PI_2);
        assert!((folded - angle).abs() < 1e-9, "{folded}");
    }
    #[test]
    fn issue_12540_calipers_match_exhaustive_support_on_an_asymmetric_hull() {
        let points = (0..1024).map(|i| {
            let angle = i as f64 * std::f64::consts::TAU / 1024.;
            let radius = 1.0 + 0.13 * (3.0 * angle).sin();
            [radius * angle.cos(), 2.0 * radius * angle.sin()]
        });
        let hull = convex_hull(points.collect());
        let (_, [width, depth]) = min_area_rectangle(&hull);
        let expected = (0..hull.len()).map(|i| {
            let [dx, dy] = v2::sub(hull[(i + 1) % hull.len()], hull[i]);
            let length = dx.hypot(dy);
            let (mut lo, mut hi) = ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]);
            for &[x, y] in &hull {
                let along = (dx * x + dy * y) / length;
                let across = (-dy * x + dx * y) / length;
                lo = [lo[0].min(along), lo[1].min(across)];
                hi = [hi[0].max(along), hi[1].max(across)];
            }
            (hi[0] - lo[0]) * (hi[1] - lo[1])
        }).fold(f64::INFINITY, f64::min);
        assert!((width * depth - expected).abs() < 1e-10);
    }

}
