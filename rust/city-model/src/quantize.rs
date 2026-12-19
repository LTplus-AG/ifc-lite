// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The one rule for what may be lost when f64 source geometry becomes f32
//! feature-local vertices, shared by surfaces, height grids and grid seams.
//! A collapsed or inverted triangle is always refused.

use crate::CityError;
use ifc_lite_geometry::math::v3::{dot, sub, tri_normal, V3};

/// Relative area change accepted outright.
const AREA_TOLERANCE: f64 = 1e-4;
/// Vertex movement, in source units, below which area is not compared: a sliver
/// a few millimetres wide changes area by percents when its corners move by
/// micrometres, yet is still in the right place.
const VERTEX_TOLERANCE: f64 = 1e-4;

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

/// Whether rounding kept `actual` area true to `expected`, given the largest
/// vertex movement. Callers refuse collapsed triangles separately.
pub(crate) fn keeps_area(expected: f64, actual: f64, moved: f64) -> bool {
    actual.is_finite()
        && (moved <= VERTEX_TOLERANCE || (actual - expected).abs() <= expected * AREA_TOLERANCE)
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

/// Refuse an upward terrain triangle whose f32 form collapsed, turned over or
/// lost its projected area.
pub(crate) fn check_upward(
    local: [[f32; 3]; 3],
    normal: V3,
    moved: f64,
    what: &str,
) -> Result<(), CityError> {
    let [a, b, c] = local.map(|p| p.map(f64::from));
    let rounded = tri_normal(a, b, c);
    if rounded.iter().any(|v| !v.is_finite()) || rounded[2] <= 0.0 || dot(rounded, normal) <= 0.0 {
        return Err(invalid(format!(
            "f32 coordinate quantization collapsed or inverted {what}"
        )));
    }
    if !keeps_area(normal[2], rounded[2], moved) {
        return Err(invalid(format!(
            "f32 coordinate quantization distorted {what} area"
        )));
    }
    Ok(())
}
