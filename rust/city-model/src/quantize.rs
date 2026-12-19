// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The one rule for what may be lost when f64 source geometry becomes f32
//! feature-local vertices, shared by surfaces, height grids and grid seams.
//! Every check is made on the vertices as they are emitted.

use crate::plan_check::{first_overlap, rings_hold, TooLarge, P2};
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

/// The largest sideways and vertical movement of a shape's vertices by rounding.
#[derive(Clone, Copy, Default)]
pub(crate) struct Movement {
    sideways: f64,
    vertical: f64,
}
impl Movement {
    pub(crate) fn include(&mut self, other: Self) {
        self.sideways = self.sideways.max(other.sideways);
        self.vertical = self.vertical.max(other.vertical);
    }
    pub(crate) fn largest(self) -> f64 {
        self.sideways.max(self.vertical)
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
    let moved = sub(local.map(f64::from), exact);
    let movement = Movement {
        sideways: moved[0].hypot(moved[1]),
        vertical: moved[2].abs(),
    };
    Ok((local, movement))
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
    if moved.vertical > VERTICAL_TOLERANCE {
        return Err(distorted());
    }
    let flat = |p: V3| [p[axes[0]], p[axes[1]]];
    let unit: P2 = axes.map(|k| if k == 2 { moved.vertical } else { moved.sideways });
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
    if triangles.is_empty() || !rings_hold(&source, &after, unit, max_bytes).map_err(too_large)? {
        return Err(distorted());
    }
    // In units of the movement, because the two axes may have different units.
    let scale = unit.map(|u| if u > 0.0 { 1.0 / u } else { 1.0 });
    let corner = |i: usize| {
        let p = flat(rounded[i]);
        [p[0] * scale[0], p[1] * scale[1]]
    };
    let tolerance = if unit[0] > 0.0 && unit[1] > 0.0 { OVERLAP_TOLERANCE } else { 0.0 };
    match first_overlap(triangles.len(), |t| triangles[t].map(corner), tolerance, max_bytes) {
        Ok(None) => Ok(()),
        Ok(Some(_)) => Err(invalid("surface lies on top of itself".into())),
        Err(error) => Err(too_large(error)),
    }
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
    let mut moved = Movement::default();
    for (slot, point) in local.iter_mut().zip(points) {
        let (rounded, shift) = localize(point, frame)?;
        *slot = rounded;
        moved.include(shift);
    }
    let [a, b, c] = local.map(|p| p.map(f64::from));
    let rounded = tri_normal(a, b, c);
    if rounded.iter().any(|v| !v.is_finite()) || rounded[2] <= 0.0 || dot(rounded, normal) <= 0.0 {
        return Err(invalid(format!(
            "f32 coordinate quantization collapsed or inverted {what}"
        )));
    }
    // In plan only: a difference in height must not make up for a thin triangle.
    let length = |p: V3, q: V3| (q[0] - p[0]).hypot(q[1] - p[1]);
    let longest = length(points[0], points[1]).max(length(points[1], points[2])).max(length(points[2], points[0]));
    if moved.vertical > VERTICAL_TOLERANCE || normal[2].abs() < longest * moved.sideways * MIN_HEIGHT {
        return Err(invalid(format!(
            "f32 coordinate quantization distorted {what}"
        )));
    }
    Ok(local)
}
