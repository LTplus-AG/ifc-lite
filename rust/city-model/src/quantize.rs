// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The one rule for what may be lost when f64 source geometry becomes f32
//! feature-local vertices, shared by surfaces, height grids and grid seams.
//! Every check is made on the vertices as they are emitted.

use crate::plan_check::{first_overlap, rings_hold, units, TooLarge, P2};
use crate::CityError;
use ifc_lite_geometry::math::v3::{add, dot, sub, tri_normal, V3};

/// Narrowest grid triangle that rounding leaves true, in units of the movement.
const MIN_HEIGHT: f64 = 50.0;

/// How far rounding may move a vertex up or down. Heights are lengths even where
/// the horizontal axes are degrees, so this is a millimetre (for metres) and no
/// height is ever compared with a horizontal size.
const VERTICAL_TOLERANCE: f64 = 1e-3;

/// How far triangles of one surface may reach into each other, in units of the
/// movement. Nearly straight corners turn over by less than this.
const OVERLAP_TOLERANCE: f64 = 4.0;

/// How much of its area a ring may gain, lose or turn out of its plane.
const AREA_TOLERANCE: f64 = 5e-2;

/// The largest movement of a shape's vertices by rounding, along each axis. The
/// axes stay apart: one of them may round exactly, or have another unit.
#[derive(Clone, Copy, Default)]
pub(crate) struct Movement([f64; 3]);
impl Movement {
    pub(crate) fn include(&mut self, other: Self) {
        self.0 = std::array::from_fn(|k| self.0[k].max(other.0[k]));
    }
    pub(crate) fn between(from: V3, to: V3) -> Self {
        Self(sub(to, from).map(f64::abs))
    }
}

fn invalid(message: String) -> CityError {
    CityError::Invalid(message)
}

/// `point` relative to `frame` as f32, plus how far rounding moved it.
pub(crate) fn localize(point: V3, frame: V3) -> Result<([f32; 3], Movement), CityError> {
    let exact = sub(point, frame);
    let local = exact.map(|v| v as f32);
    if local.iter().any(|v| !v.is_finite()) {
        return Err(invalid("feature span exceeds f32 coordinates".into()));
    }
    Ok((local, Movement::between(exact, local.map(f64::from))))
}

/// Where `point` is once a feature with this `frame` has been emitted.
pub(crate) fn emitted(point: V3, frame: V3) -> Result<V3, CityError> {
    Ok(add(frame, localize(point, frame)?.0.map(f64::from)))
}

pub(crate) fn too_large(_: TooLarge) -> CityError {
    CityError::Limit("shape is too large to check for overlaps".into())
}

/// Refuse a planar surface that rounding changed visibly. `axes` is the projection
/// that shows most of it; `rings` and `rounded` are open rings in the same order,
/// and `triangles` are the emitted ones.
pub(crate) fn check_surface(
    rings: &[Vec<V3>],
    rounded: &[[f64; 3]],
    triangles: &[[usize; 3]],
    axes: [usize; 2],
    moved: Movement,
    max_bytes: usize,
) -> Result<(), CityError> {
    let distorted = || invalid("f32 coordinate quantization distorted tessellated surface".into());
    if moved.0[2] > VERTICAL_TOLERANCE {
        return Err(distorted());
    }
    let flat = |p: V3| [p[axes[0]], p[axes[1]]];
    let moved: P2 = axes.map(|k| moved.0[k]);
    let source: Vec<Vec<P2>> = rings.iter().map(|r| r.iter().map(|&p| flat(sub(p, rings[0][0]))).collect()).collect();
    let mut rest = rounded;
    let after: Vec<Vec<P2>> = rings
        .iter()
        .map(|r| {
            let (ring, tail) = rest.split_at(r.len());
            rest = tail;
            ring.iter().map(|&p| flat(p)).collect()
        })
        .collect();
    let visible = sideways(rings, rounded, axes, moved);
    if triangles.is_empty()
        || !areas_hold(rings, rounded, triangles)
        || !rings_hold(&source, &after, visible, max_bytes).map_err(too_large)?
    {
        return Err(distorted());
    }
    // In units of the movement, because the two axes may have different units.
    let unit = units(source.iter().flatten().copied(), moved);
    let corner = |i: usize| {
        let p = flat(rounded[i]);
        [p[0] / unit[0], p[1] / unit[1]]
    };
    let tolerance = if moved != [0.0; 2] { OVERLAP_TOLERANCE } else { 0.0 };
    match first_overlap(triangles.len(), |t| triangles[t].map(corner), tolerance, max_bytes) {
        Ok(None) => Ok(()),
        Ok(Some(_)) => Err(invalid("surface lies on top of itself".into())),
        Err(error) => Err(too_large(error)),
    }
}

/// `moved` in the projection `axes`, where a wall also counts how far its vertices
/// moved apart along the horizontal axis that the projection hides. A common shift
/// of all of them distorts nothing.
fn sideways(rings: &[Vec<V3>], rounded: &[V3], axes: [usize; 2], moved: P2) -> P2 {
    let hidden = 3 - axes[0] - axes[1];
    if hidden == 2 {
        return moved;
    }
    let anchor = rings[0][0];
    let (least, most) = rings
        .iter()
        .flatten()
        .zip(rounded)
        .map(|(p, r)| (r[hidden] - rounded[0][hidden]) - (p[hidden] - anchor[hidden]))
        .fold((0.0f64, 0.0f64), |(least, most), shift| (least.min(shift), most.max(shift)));
    [0, 1].map(|k| if axes[k] == 2 { moved[k] } else { moved[k].max(most - least) })
}

/// Whether every ring keeps its size and direction in space, and the triangles
/// their total area, which also grows where the surface is no longer flat. Only sideways
/// movement counts: heights are limited on their own, and with them left exact
/// the result does not depend on the unit of the horizontal axes.
fn areas_hold(rings: &[Vec<V3>], rounded: &[V3], triangles: &[[usize; 3]]) -> bool {
    let area = |points: &[V3]| {
        points.windows(2).fold([0.0; 3], |sum, pair| add(sum, tri_normal(points[0], pair[0], pair[1])))
    };
    let anchor = rings[0][0];
    let source: Vec<V3> = rings.iter().flatten().map(|&p| sub(p, anchor)).collect();
    let total = |at: &dyn Fn(usize) -> V3| {
        triangles.iter().map(|t| tri_normal(at(t[0]), at(t[1]), at(t[2]))).map(|n| dot(n, n).sqrt()).sum::<f64>()
    };
    let was = total(&|i| source[i]);
    let is = total(&|i| [rounded[i][0] - rounded[0][0], rounded[i][1] - rounded[0][1], source[i][2]]);
    if (is - was).abs() > AREA_TOLERANCE * was {
        return false;
    }
    let mut rest = rounded;
    rings.iter().all(|ring| {
        let (after, tail) = rest.split_at(ring.len());
        rest = tail;
        let source: Vec<V3> = ring.iter().map(|&p| sub(p, ring[0])).collect();
        let drawn: Vec<V3> =
            source.iter().zip(after).map(|(p, r)| [r[0] - after[0][0], r[1] - after[0][1], p[2]]).collect();
        let (was, is) = (area(&source), area(&drawn));
        let change = sub(is, was);
        // A hole without an area has none to lose; `rings_hold` checks its gaps.
        let reach = source.iter().map(|&p| dot(p, p)).fold(0.0, f64::max);
        dot(was, was).sqrt() <= reach * 1e-12 || dot(change, change) <= AREA_TOLERANCE.powi(2) * dot(was, was)
    })
}

/// Order a terrain triangle so it faces source +Z. Also returns the upward
/// normal (twice the area long) and whether the given order already faced up.
pub(crate) fn upward(points: [V3; 3], what: &str) -> Result<([usize; 3], V3, bool), CityError> {
    let n = tri_normal(points[0], points[1], points[2]);
    if n.iter().any(|v| !v.is_finite()) || n[2] == 0.0 {
        return Err(invalid(format!("{what} has nonfinite/zero projected area")));
    }
    Ok(if n[2] < 0.0 {
        ([0, 2, 1], n.map(|v| -v), false)
    } else {
        ([0, 1, 2], n, true)
    })
}

/// The f32 form of an upward terrain triangle, refused if it collapsed, turned
/// over or lost its shape.
pub(crate) fn localize_upward(
    points: [V3; 3],
    frame: V3,
    normal: V3,
    what: &str,
) -> Result<[[f32; 3]; 3], CityError> {
    let mut local = [[0.0f32; 3]; 3];
    for (slot, point) in local.iter_mut().zip(points) {
        *slot = localize(point, frame)?.0;
    }
    check_upward(points.map(|p| sub(p, frame)), local.map(|p| p.map(f64::from)), normal, what)?;
    Ok(local)
}

/// Refuse an upward terrain triangle that is not `drawn` as it was.
pub(crate) fn check_upward(points: [V3; 3], drawn: [V3; 3], normal: V3, what: &str) -> Result<(), CityError> {
    let rounded = tri_normal(drawn[0], drawn[1], drawn[2]);
    if rounded.iter().any(|v| !v.is_finite()) || rounded[2] <= 0.0 || dot(rounded, normal) <= 0.0 {
        return Err(invalid(format!(
            "f32 coordinate quantization collapsed or inverted {what}"
        )));
    }
    let mut moved = Movement::default();
    for (from, to) in points.into_iter().zip(drawn) {
        moved.include(Movement::between(from, to));
    }
    let [x, y, z] = moved.0;
    if z > VERTICAL_TOLERANCE || ([x, y] != [0.0; 2] && narrowest(points, [x, y]) < MIN_HEIGHT) {
        return Err(invalid(format!(
            "f32 coordinate quantization distorted {what}"
        )));
    }
    Ok(())
}

/// The smallest height of a triangle in plan, in units of the movement. In plan
/// only: a difference in height must not make up for a thin triangle.
fn narrowest(points: [V3; 3], moved: P2) -> f64 {
    let unit = units(points.map(|p| [p[0], p[1]]), moved);
    let edge = |i: usize| [0, 1].map(|k| (points[(i + 1) % 3][k] - points[i][k]) / unit[k]);
    let (u, v, w) = (edge(0), edge(1), edge(2));
    let longest = [u, v, w].iter().map(|e| e[0].hypot(e[1])).fold(0.0, f64::max);
    (u[0] * v[1] - u[1] * v[0]).abs() / longest
}
