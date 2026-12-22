// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! B-spline / NURBS attribute parsing (control points, weights, knot
//! vectors), split out of `bspline.rs` (the pure math) to stay under the
//! module-size ratchet.

use crate::{Error, Point3, Result};
use ifc_lite_core::{slot, AttributeValue, DecodedEntity, EntityDecoder};

/// Read a whole row or reject it. Dropping one value would shift the
/// remaining knots, multiplicities or weights to different control points.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn numbers<T>(row: &[AttributeValue], read: fn(&AttributeValue) -> Option<T>) -> Option<Vec<T>> {
    let mut values = Vec::new();
    for entry in row {
        values.push(read(entry)?);
    }
    Some(values)
}

pub(super) fn weight_row(row: &[AttributeValue]) -> Option<Vec<f64>> {
    numbers(row, |v| v.as_float().filter(|w| w.is_finite() && *w > 0.0))
}

/// Scale rational weights so the largest lies in [1, 2), unless they are all
/// `ORDINARY`. One factor for the whole curve or surface leaves a NURBS
/// unchanged, and weights near `f64::MAX` overflowed its weighted sums
/// (#14225). It is a power of two, which divides exactly down to `LEAST`; a
/// weight that far below the largest is raised to it. That moves no point
/// another weight holds, but it must not become 0: at a point it holds alone
/// it is the denominator.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn normalise_weights(rows: &mut [Vec<f64>]) {
    /// `f64`'s exponent bits: a normal value masked by them is the power of
    /// two at or below it.
    const EXPONENT: u64 = 0x7FF0_0000_0000_0000;
    /// Far below any weight that moves a point, and still normal once
    /// multiplied by a basis value and a coordinate.
    const LEAST: f64 = 1e-280;
    /// Weights whose sums and products stay far inside `f64`'s range.
    const ORDINARY: std::ops::RangeInclusive<f64> = 1e-100..=1e100;
    if rows.iter().flatten().all(|weight| ORDINARY.contains(weight)) {
        return;
    }
    let largest = rows.iter().flatten().copied().fold(f64::MIN_POSITIVE, f64::max);
    let scale = f64::from_bits(largest.to_bits() & EXPONENT);
    for weight in rows.iter_mut().flatten() {
        *weight = (*weight / scale).max(LEAST);
    }
}

/// Parse rational weights from IfcRationalBSplineSurfaceWithKnots.
/// Attribute 12: WeightsData (LIST of LIST of REAL), mandatory.
///
/// Every weight must be a finite number > 0 (#7687). A non-numeric entry was
/// skipped, shortening its row so every later weight sat on the wrong control
/// point (the PROC-S21 index shift), and missing WeightsData was evaluated as
/// if unweighted; both refuse the surface now. The grid shape is checked
/// against the control points by [`check_weights_match`].
pub(crate) fn parse_rational_weights(bspline: &DecodedEntity) -> Result<Vec<Vec<f64>>> {
    let malformed = || Error::geometry("RationalBSplineSurface WeightsData is missing or malformed".to_string());
    let rows = bspline.get(slot::IfcRationalBSplineSurfaceWithKnots::WEIGHTS_DATA.index()).and_then(|a| a.as_list()).ok_or_else(malformed)?;
    let mut weights = Vec::new();
    for row in rows {
        weights.push(row.as_list().and_then(weight_row).ok_or_else(malformed)?);
    }
    normalise_weights(&mut weights);
    Ok(weights)
}

/// Refuse rational weights whose grid is not the control-point grid: one
/// weight per control point, row for row.
pub(super) fn check_weights_match(weights: &[Vec<f64>], control_points: &[Vec<Point3<f64>>]) -> Result<()> {
    let same_shape = weights.len() == control_points.len()
        && weights.iter().zip(control_points).all(|(w, row)| w.len() == row.len());
    if same_shape {
        Ok(())
    } else {
        Err(Error::geometry(
            "RationalBSplineSurface WeightsData does not match the control-point grid".to_string(),
        ))
    }
}

/// A list attribute of numbers, refusing any entry that is not one: dropping
/// it would shift every later knot or multiplicity (#7687, PROC-S21).
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn numeric_list<T>(
    bspline: &DecodedEntity,
    index: usize,
    what: &str,
    read: fn(&AttributeValue) -> Option<T>,
) -> Result<Vec<T>> {
    let row = bspline
        .get(index)
        .ok_or_else(|| Error::geometry(format!("BSplineSurface missing {what}")))?
        .as_list()
        .ok_or_else(|| Error::geometry(format!("Expected {what} list")))?;
    numbers(row, read).ok_or_else(|| Error::geometry(format!("BSplineSurface {what} entry is not a number")))
}

/// Read the `ControlPointsList` grid's `(row_count, max_row_len)` straight
/// from the raw attribute list — no `CartesianPoint` reference is resolved or
/// decoded. Callers use this to size-check a surface BEFORE paying for
/// [`parse_control_points`]'s decode-everything walk (#4901): a hostile file
/// can declare millions of point references, and decoding all of them before
/// any cap is checked is itself the unbounded-work hole a downstream cap
/// closes too late to matter. Returns `(0, 0)` if attribute 2 is missing or
/// not a list — [`parse_control_points`] still runs and reports that
/// specific error; this is a fast pre-check, not a replacement.
pub(super) fn control_point_grid_dims(bspline: &DecodedEntity) -> (usize, usize) {
    let Some(rows) = bspline.get(slot::IfcBSplineSurface::CONTROL_POINTS_LIST.index()).and_then(|a| a.as_list()) else {
        return (0, 0);
    };
    let max_row_len = rows.iter().filter_map(|row| row.as_list()).map(<[_]>::len).max().unwrap_or(0);
    (rows.len(), max_row_len)
}

/// Parse control points from B-spline surface entity
pub(super) fn parse_control_points(
    bspline: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Result<Vec<Vec<Point3<f64>>>> {
    // Attribute 2: ControlPointsList (LIST of LIST of IfcCartesianPoint)
    let cp_list_attr = bspline
        .get(slot::IfcBSplineSurface::CONTROL_POINTS_LIST.index())
        .ok_or_else(|| Error::geometry("BSplineSurface missing ControlPointsList".to_string()))?;

    let rows = cp_list_attr
        .as_list()
        .ok_or_else(|| Error::geometry("Expected control point list".to_string()))?;

    let mut result = Vec::with_capacity(rows.len());

    for row in rows {
        let cols = row
            .as_list()
            .ok_or_else(|| Error::geometry("Expected control point row".to_string()))?;

        result.push(point_row(cols, decoder)?);
    }

    Ok(result)
}

/// A B-spline curve and one row of a surface both require a point at
/// every position. A missing reference would misalign knots and weights.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn point_row(cols: &[AttributeValue], decoder: &mut EntityDecoder) -> Result<Vec<Point3<f64>>> {
    let mut points = Vec::with_capacity(cols.len());
    for col in cols {
        let id = col.as_entity_ref().ok_or_else(|| {
            Error::geometry("BSplineSurface control point is not a reference".to_string())
        })?;
        let [x, y, z] = decoder.point3(id)?;
        points.push(Point3::new(x, y, z));
    }
    Ok(points)
}

/// Per-knot multiplicity ceiling. Real knot multiplicities are bounded by
/// degree+1 (<= ~12 for any practical NURBS); this leaves ~100x headroom while
/// stopping an attacker-controlled multiplicity (e.g. 500_000_000) from driving
/// a multi-gigabyte allocation.
const MAX_KNOT_MULTIPLICITY: i64 = 1024;
/// Total expanded-knot ceiling. A legitimate knot vector is `n_control_points +
/// degree + 1` entries (dozens); 1<<16 is unreachable for any real model. On a
/// malformed file that exceeds it we return an EMPTY vector, so the caller's
/// `knots.len() <= degree` guard rejects the curve/surface rather than sampling a
/// silently-truncated (wrong) knot vector.
const MAX_EXPANDED_KNOTS: usize = 1 << 16;

/// Expand knot vector based on multiplicities
pub(super) fn expand_knots(knot_values: &[f64], multiplicities: &[i64]) -> Vec<f64> {
    let mut expanded = Vec::new();
    for (knot, &mult) in knot_values.iter().zip(multiplicities.iter()) {
        // Negative multiplicities are already inert (`0..mult` is an empty
        // range); clamp the upper end so one entry cannot request a huge push.
        let mult = mult.clamp(0, MAX_KNOT_MULTIPLICITY);
        for _ in 0..mult {
            expanded.push(*knot);
            if expanded.len() > MAX_EXPANDED_KNOTS {
                return Vec::new();
            }
        }
    }
    expanded
}

/// Parse knot vectors from B-spline surface entity
pub(super) fn parse_knot_vectors(bspline: &DecodedEntity) -> Result<(Vec<f64>, Vec<f64>)> {
    // IFCBSPLINESURFACEWITHKNOTS attributes:
    // 0: UDegree
    // 1: VDegree
    // 2: ControlPointsList (already parsed)
    // 3: SurfaceForm
    // 4: UClosed
    // 5: VClosed
    // 6: SelfIntersect
    // 7: UMultiplicities (LIST of INTEGER)
    // 8: VMultiplicities (LIST of INTEGER)
    // 9: UKnots (LIST of REAL)
    // 10: VKnots (LIST of REAL)
    // 11: KnotSpec

    let u_mults = numeric_list(bspline, slot::IfcBSplineSurfaceWithKnots::U_MULTIPLICITIES.index(), "UMultiplicities", AttributeValue::as_int)?;
    let v_mults = numeric_list(bspline, slot::IfcBSplineSurfaceWithKnots::V_MULTIPLICITIES.index(), "VMultiplicities", AttributeValue::as_int)?;
    let u_knot_values = numeric_list(bspline, slot::IfcBSplineSurfaceWithKnots::U_KNOTS.index(), "UKnots", AttributeValue::as_float)?;
    let v_knot_values = numeric_list(bspline, slot::IfcBSplineSurfaceWithKnots::V_KNOTS.index(), "VKnots", AttributeValue::as_float)?;

    // Expand knot vectors with multiplicities
    let u_knots = expand_knots(&u_knot_values, &u_mults);
    let v_knots = expand_knots(&v_knot_values, &v_mults);

    Ok((u_knots, v_knots))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expand_knots_caps_hostile_multiplicity() {
        // A single attacker-controlled multiplicity is clamped, so it can never
        // drive a multi-gigabyte allocation (pre-fix: 1_000_000 pushed entries).
        let knots = expand_knots(&[0.0, 1.0], &[1_000_000, 1]);
        assert!(
            knots.len() <= MAX_KNOT_MULTIPLICITY as usize + 1,
            "multiplicity not clamped: got {}",
            knots.len()
        );

        // A knot vector whose total expansion exceeds the ceiling bails to EMPTY,
        // so the caller's `len <= degree` guard rejects it rather than sampling a
        // silently-truncated (wrong) knot vector.
        let many: Vec<f64> = (0..100).map(|i| i as f64).collect();
        let mults = vec![MAX_KNOT_MULTIPLICITY; 100]; // 100 * 1024 > MAX_EXPANDED_KNOTS
        assert!(expand_knots(&many, &mults).is_empty());
    }

    #[test]
    fn expand_knots_keeps_valid_vectors() {
        assert_eq!(
            expand_knots(&[0.0, 0.5, 1.0], &[2, 1, 2]),
            vec![0.0, 0.0, 0.5, 1.0, 1.0]
        );
    }
}

#[cfg(test)]
#[path = "bspline_leaf_tests.rs"]
mod leaf_tests;
