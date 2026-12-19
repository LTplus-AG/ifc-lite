// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The one rule for what may be lost when f64 source geometry becomes f32
//! feature-local vertices, shared by surfaces, height grids and grid seams.
//! A collapsed or inverted triangle is always refused.

use crate::CityError;
use ifc_lite_geometry::math::v3::{add, dist, dot, scale, sub, tri_normal, V3};

/// How far rounding may move a vertex sideways, as a share of the shape's
/// narrowest part. Source units may be metres or degrees, so no length works here.
const NARROWEST_TOLERANCE: f64 = 2e-2;

/// Sideways movement that is harmless however thin a part is, as a share of the
/// shape's horizontal extent: 0.1 mm in 10 m. Real surfaces have such slivers.
const HARMLESS: f64 = 1e-5;

/// How far rounding may move a vertex up or down. Heights are lengths even where
/// the horizontal axes are degrees, so this is a millimetre (for metres) and no
/// height is ever compared with a horizontal size.
const VERTICAL_TOLERANCE: f64 = 1e-3;

/// Vertex-to-edge distances to measure for one shape, about 10 ms of work.
/// Only a shape far from its origin for its size is measured at all.
const MAX_DISTANCES: usize = 1_000_000;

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

fn to_segment(p: V3, a: V3, b: V3) -> f64 {
    let (ab, ap) = (sub(b, a), sub(p, a));
    let length2 = dot(ab, ab);
    let t = if length2 > 0.0 { (dot(ap, ab) / length2).clamp(0.0, 1.0) } else { 0.0 };
    dist(p, add(a, scale(ab, t)))
}

/// Whether rounding kept a planar shape true. `moved` is its largest vertex
/// movement; `rings` are open. What counts is the narrowest part, not the size:
/// a slit, a thin hole or one squeezed grid row can close while every triangle
/// around it stays large. Callers refuse collapsed triangles separately.
pub(crate) fn keeps_shape(rings: &[&[V3]], moved: Movement) -> bool {
    if moved.vertical > VERTICAL_TOLERANCE {
        return false;
    }
    let anchor = rings[0][0];
    let extent = rings[0]
        .iter()
        .map(|&p| sub(p, anchor))
        .fold(0.0f64, |extent, d| extent.max(d[0].abs()).max(d[1].abs()));
    if moved.sideways <= extent * HARMLESS {
        return true;
    }
    let count = rings.iter().map(|r| r.len()).sum::<usize>();
    if count.saturating_mul(count) > MAX_DISTANCES {
        return false;
    }
    let needed = moved.sideways / NARROWEST_TOLERANCE;
    // Parts that touch in the source (a hole on its outline) stay touching.
    let touching = extent * 1e-12;
    let edges = || rings.iter().flat_map(|r| (0..r.len()).map(|i| (r[i], r[(i + 1) % r.len()])));
    rings.iter().copied().flatten().all(|&p| {
        edges()
            .filter(|&(a, b)| p != a && p != b)
            .map(|(a, b)| to_segment(p, a, b))
            .all(|distance| distance >= needed || distance <= touching)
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
    if !keeps_shape(&[&points], moved) {
        return Err(invalid(format!(
            "f32 coordinate quantization distorted {what}"
        )));
    }
    Ok(local)
}
