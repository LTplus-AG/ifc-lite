// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The one rule for what may be lost when f64 source geometry becomes f32
//! feature-local vertices, shared by surfaces, height grids and grid seams.
//! A collapsed or inverted triangle is always refused.

use crate::CityError;
use ifc_lite_geometry::math::v3::{dot, sub, tri_normal, V3};

/// How far rounding may move a vertex, as a share of its own shape's extent.
/// Relative, so it holds for metres and degrees and for shapes of any size; not
/// an area rule, because micrometres change a millimetre-wide sliver by percents.
const MOVEMENT_TOLERANCE: f64 = 1e-2;

fn invalid(message: String) -> CityError {
    CityError::Invalid(message)
}

/// `point` relative to `frame` as f32, plus how far rounding moved it.
pub(crate) fn localize(point: V3, frame: V3) -> Result<([f32; 3], f64), CityError> {
    let exact = sub(point, frame);
    let local = exact.map(|v| v as f32);
    if local.iter().any(|v| !v.is_finite()) {
        return Err(invalid("feature span exceeds f32 coordinates".into()));
    }
    let moved = sub(local.map(f64::from), exact);
    Ok((local, dot(moved, moved).sqrt()))
}

/// Whether rounding kept a shape true: `moved` is its largest vertex movement.
/// Callers refuse collapsed triangles separately.
pub(crate) fn keeps_shape(points: &[V3], moved: f64) -> bool {
    let anchor = points[0];
    let extent = points
        .iter()
        .flat_map(|&p| sub(p, anchor))
        .fold(0.0f64, |extent, v| extent.max(v.abs()));
    moved <= extent * MOVEMENT_TOLERANCE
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
    let mut moved = 0.0f64;
    for (slot, point) in local.iter_mut().zip(points) {
        let (rounded, shift) = localize(point, frame)?;
        *slot = rounded;
        moved = moved.max(shift);
    }
    let [a, b, c] = local.map(|p| p.map(f64::from));
    let rounded = tri_normal(a, b, c);
    if rounded.iter().any(|v| !v.is_finite()) || rounded[2] <= 0.0 || dot(rounded, normal) <= 0.0 {
        return Err(invalid(format!(
            "f32 coordinate quantization collapsed or inverted {what}"
        )));
    }
    if !keeps_shape(&points, moved) {
        return Err(invalid(format!(
            "f32 coordinate quantization distorted {what}"
        )));
    }
    Ok(local)
}
