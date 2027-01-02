// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Exact analytic arc lengths for bounded curves whose geometry is
//! chord-tessellated during sampling (#15022).

mod ellipse;

pub(crate) use ellipse::{ellipse_arc_length, ellipse_local_sample};

use super::station::{AuthoredLengths, ENDPOINT_REL_TOL};
use super::station_map::{horizontal_length, spatial_length, AuthoredDomain};
use crate::{Point3, Result, Vector3};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};

pub(super) const MAX_LENGTH_DEPTH: u32 = 50;
pub(super) const MAX_LENGTH_NODES: usize = 10_000;

/// Minimum straight segment length in file length units. Match the placement
/// sampler so skipped segments do not extend the authored station range.
pub(super) const MIN_LINE_SEGMENT_LENGTH: f64 = 1e-12;

/// Authored horizontal and 3D lengths for a sampled `AlignmentCurve`.
/// Non-planar 3D curves populate only `arc_3d` so a tilted 3D arc never
/// inflates the horizontal XY station domain.
pub(crate) fn authored_sampled_lengths(
    curve: &DecodedEntity,
    samples: &[Point3<f64>],
    decoder: &mut EntityDecoder,
) -> Result<AuthoredLengths> {
    let Some(len) = authored_curve_length(curve, decoder) else {
        return Ok(AuthoredLengths::default());
    };
    let mut z_min = f64::INFINITY;
    let mut z_max = f64::NEG_INFINITY;
    for p in samples {
        z_min = z_min.min(p.z);
        z_max = z_max.max(p.z);
    }
    let planar_horizontal = (z_max - z_min) <= ENDPOINT_REL_TOL * len;
    if planar_horizontal {
        // The 3D length is integrated over authored horizontal stations.
        let horizontal = AuthoredDomain::mapped(curve, len, samples, horizontal_length, decoder)?;
        return Ok(AuthoredLengths {
            horizontal: Some(horizontal),
            arc_3d: Some(AuthoredDomain::unmapped(len)),
        });
    }
    Ok(AuthoredLengths {
        horizontal: None,
        arc_3d: Some(AuthoredDomain::mapped(curve, len, samples, spatial_length, decoder)?),
    })
}

/// Exact analytic arc length of a bounded curve when every constituent
/// segment is densely/faithfully sampled (`IfcCompositeCurve` of IFC4X3
/// `IfcCurveSegment`s or IFC4 `IfcCompositeCurveSegment`s, `IfcTrimmedCurve`
/// over `IfcCircle`/`IfcEllipse`/`IfcLine`, `IfcIndexedPolyCurve`,
/// `IfcPolyline`, `IfcCircle`, `IfcEllipse`).
///
/// Returns `None` on any unsupported, sparse, malformed, or dangling segment so
/// callers fall back to the sampled polyline length without inflating the
/// domain or turning lenient dangling-reference recovery into a hard error.
pub(crate) fn authored_curve_length(
    curve: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Option<f64> {
    let mut budget = MAX_LENGTH_NODES;
    let len = authored_curve_length_inner(curve, decoder, 0, &mut budget)?;
    (len.is_finite() && len > 0.0).then_some(len)
}

fn authored_curve_length_inner(
    curve: &DecodedEntity,
    decoder: &mut EntityDecoder,
    depth: u32,
    budget: &mut usize,
) -> Option<f64> {
    if depth > MAX_LENGTH_DEPTH || *budget == 0 {
        return None;
    }
    *budget -= 1;
    match curve.ifc_type {
        IfcType::IfcCompositeCurve => {
            let items = curve.attr(slot::IfcCompositeCurve::SEGMENTS)?.as_list()?;
            if items.is_empty() {
                return None;
            }
            let mut total = 0.0;
            for item in items {
                let seg_id = item.as_entity_ref()?;
                let seg = decoder.decode_by_id(seg_id).ok()?;
                let seg_len = match seg.ifc_type {
                    IfcType::IfcCurveSegment => {
                        crate::curve_segment::authored_segment_length(&seg, decoder)?
                    }
                    IfcType::IfcCompositeCurveSegment => {
                        let parent_id =
                            seg.ref_at(slot::IfcCompositeCurveSegment::PARENT_CURVE)?;
                        let parent = decoder.decode_by_id(parent_id).ok()?;
                        authored_curve_length_inner(&parent, decoder, depth + 1, budget)?
                    }
                    _ => return None,
                };
                total += seg_len;
            }
            Some(total)
        }
        IfcType::IfcTrimmedCurve => authored_trimmed_curve_length(curve, decoder),
        IfcType::IfcCircle => curve
            .real_at(slot::IfcCircle::RADIUS)
            .filter(|r| r.is_finite() && *r > 0.0)
            .map(|r| std::f64::consts::TAU * r),
        IfcType::IfcEllipse => ellipse::authored_ellipse_length(curve),
        IfcType::IfcPolyline => authored_polyline_length(curve, decoder),
        IfcType::IfcIndexedPolyCurve => authored_indexed_segment_lengths(curve, decoder)
            .map(|lengths| lengths.iter().sum()),
        _ => None,
    }
}

fn authored_trimmed_curve_length(
    curve: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Option<f64> {
    let basis_id = curve.ref_at(slot::IfcTrimmedCurve::BASIS_CURVE)?;
    let basis = decoder.decode_by_id(basis_id).ok()?;
    match basis.ifc_type {
        IfcType::IfcCircle => {
            let decoded = crate::trimmed_curve::decode_trimmed_primitive(
                curve,
                &basis,
                decoder,
                crate::trimmed_curve::TrimRecovery::BasisDefaultsStrictPoints,
            )
            .ok()
            .flatten()?;
            match decoded {
                crate::trimmed_curve::TrimmedPrimitive::Circle {
                    radius,
                    sweep_angle,
                    ..
                } if radius.is_finite() && radius > 0.0 && sweep_angle.is_finite() => {
                    Some(radius * sweep_angle.abs())
                }
                _ => None,
            }
        }
        IfcType::IfcEllipse => ellipse::authored_trimmed_ellipse_length(curve, &basis, decoder),
        IfcType::IfcLine => {
            let decoded = crate::trimmed_curve::decode_trimmed_primitive(
                curve,
                &basis,
                decoder,
                crate::trimmed_curve::TrimRecovery::BasisDefaults,
            )
            .ok()
            .flatten()?;
            match decoded {
                crate::trimmed_curve::TrimmedPrimitive::Line { start, end } => {
                    Some((Vector3::from(end) - Vector3::from(start)).norm())
                }
                _ => None,
            }
        }
        _ => None,
    }
}

fn authored_polyline_length(curve: &DecodedEntity, decoder: &mut EntityDecoder) -> Option<f64> {
    let items = curve.attr(slot::IfcPolyline::POINTS)?.as_list()?;
    if items.len() < 2 {
        return None;
    }
    let mut prev: Option<Point3<f64>> = None;
    let mut total = 0.0;
    for item in items {
        let pid = item.as_entity_ref()?;
        let pt = Point3::from(decoder.point3(pid).ok()?);
        if let Some(p) = prev {
            let len = (pt - p).norm();
            if len >= MIN_LINE_SEGMENT_LENGTH {
                total += len;
            }
        }
        prev = Some(pt);
    }
    Some(total)
}

/// Length of each `Segments` entry, or of the whole point list without them.
pub(super) fn authored_indexed_segment_lengths(
    curve: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Option<Vec<f64>> {
    let points_list = decoder
        .decode_by_id(curve.ref_at(slot::IfcIndexedPolyCurve::POINTS)?)
        .ok()?;
    let (dimension, coord_slot) = match points_list.ifc_type {
        IfcType::IfcCartesianPointList2D => (2, slot::IfcCartesianPointList2D::COORD_LIST),
        IfcType::IfcCartesianPointList3D => (3, slot::IfcCartesianPointList3D::COORD_LIST),
        _ => return None,
    };
    let coord_list = points_list.attr(coord_slot)?.as_list()?;
    let mut all_points = Vec::with_capacity(coord_list.len());
    for coord in coord_list {
        let row = coord.as_list().filter(|r| r.len() == dimension)?;
        all_points.push(Point3::from(crate::curve_source::point_values(row).ok()?));
    }
    let Some(segments_attr) = curve
        .attr(slot::IfcIndexedPolyCurve::SEGMENTS)
        .filter(|a| !a.is_null())
    else {
        let chords = all_points.windows(2).map(|w| (w[1] - w[0]).norm());
        return Some(vec![chords.filter(|&l| l >= MIN_LINE_SEGMENT_LENGTH).sum::<f64>()]);
    };
    let segments = segments_attr.as_list()?;
    let mut lengths = Vec::with_capacity(segments.len());
    for segment in segments {
        let (is_arc, Some(indices)) = crate::profiles::indexed_segment(segment) else {
            return None;
        };
        let mut idx = Vec::with_capacity(indices.len());
        for value in indices {
            let f = value.as_float()?;
            if !f.is_finite() || f < 1.0 || f.fract() != 0.0 {
                return None;
            }
            let zero_based = (f as usize).checked_sub(1)?;
            if zero_based >= all_points.len() {
                return None;
            }
            idx.push(zero_based);
        }
        if is_arc && idx.len() == 3 {
            lengths.push(arc_3pt_length(all_points[idx[0]], all_points[idx[1]], all_points[idx[2]]));
        } else {
            let mut total = 0.0;
            for w in idx.windows(2) {
                let len = (all_points[w[1]] - all_points[w[0]]).norm();
                if len >= MIN_LINE_SEGMENT_LENGTH {
                    total += len;
                }
            }
            lengths.push(total);
        }
    }
    Some(lengths)
}

/// Exact arc length of the 3-point circular arc `(start, mid, end)`.
///
/// Normalises `mid - start` and `end - mid` before measuring `sin(theta)` so
/// collinearity detection is scale-invariant across tiny and huge radii.
/// Falls back to the polyline length (`chord` for in-order collinear points,
/// `|mid - start| + |end - mid|` for folded collinear points) when points are
/// coincident or collinear.
fn arc_3pt_length(start: Point3<f64>, mid: Point3<f64>, end: Point3<f64>) -> f64 {
    let a = mid - start;
    let b = end - mid;
    let chord = vec_norm(end - start);
    if !a.iter().all(|c| c.is_finite()) || !b.iter().all(|c| c.is_finite()) || !chord.is_finite() {
        return f64::NAN;
    }
    let Some((ua, len_a)) = unit_and_len(a) else {
        return chord;
    };
    let Some((ub, len_b)) = unit_and_len(b) else {
        return chord;
    };
    let sin_theta = ua.cross(&ub).norm();
    let cos_theta = ua.dot(&ub);
    if !sin_theta.is_finite() || !cos_theta.is_finite() {
        return f64::NAN;
    }
    if sin_theta <= 1e-12 || chord <= 0.0 {
        return if cos_theta >= 0.0 {
            chord
        } else {
            len_a + len_b
        };
    }
    let half_sweep = sin_theta.atan2(cos_theta);
    // Inscribed angle theorem: chord = 2 * R * sin(half_sweep), so
    // arc length = 2 * R * half_sweep = chord * (half_sweep / sin_theta).
    chord * (half_sweep / sin_theta)
}

fn vec_norm(v: Vector3<f64>) -> f64 {
    if !v.iter().all(|c| c.is_finite()) {
        return f64::NAN;
    }
    let scale = v.x.abs().max(v.y.abs()).max(v.z.abs());
    if scale == 0.0 {
        return 0.0;
    }
    scale * (v / scale).norm()
}

fn unit_and_len(v: Vector3<f64>) -> Option<(Vector3<f64>, f64)> {
    if !v.iter().all(|c| c.is_finite()) {
        return None;
    }
    let scale = v.x.abs().max(v.y.abs()).max(v.z.abs());
    if scale == 0.0 {
        return None;
    }
    let scaled = v / scale;
    let scaled_len = scaled.norm();
    if !(scaled_len.is_finite() && scaled_len > 0.0) {
        return None;
    }
    Some((scaled / scaled_len, scale * scaled_len))
}
