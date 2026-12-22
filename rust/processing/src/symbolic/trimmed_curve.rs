// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `IfcTrimmedCurve` tessellation, split out of `items.rs` to keep that
//! module's dispatch table under the module-size ratchet (#2256 follow-up).

use super::output_cap::SymbolicAccumulator;
use super::rebase::RenderFrameRebase;
use ifc_lite_core::{slot, AttributeValue, DecodedEntity, EntityDecoder, IfcType};

use super::conic::Conic;
use super::primitives::SymbolicPolyline;
use super::transform::{compose_transforms, is_refused, push_finite_point, Transform2D};

/// Tessellate an `IfcTrimmedCurve` whose `BasisCurve` is an `IfcCircle`.
/// Honours `PLANEANGLEUNIT` scaling, `SenseAgreement`, and the wrap across the
/// 0/360 degree seam as the 3D arc does. For trims about a whole turn or more
/// apart the 2D and the 3D arc can differ: the mesh samplers do not use the
/// recovery rule of [`sweep_end`]. Angles are measured in the circle's own
/// placement basis, and both `IfcTrimmingSelect` forms (parameter and Cartesian
/// point) are accepted — see [`resolve_trim`].
///
/// Near-collinear arcs collapse to a straight segment. The test is purely
/// RELATIVE (sagitta vs chord): a big circle is not by itself a straight
/// line, and the absolute `radius > 100.0` that used to sit here flattened
/// genuinely curved long-radius arcs.
#[allow(clippy::too_many_arguments)]
pub(super) fn extract_trimmed_curve(
    item: &DecodedEntity,
    decoder: &mut EntityDecoder,
    express_id: u32,
    ifc_type: &str,
    rep_identifier: &str,
    unit_scale: f64,
    transform: &Transform2D,
    rebase: RenderFrameRebase,
    out: &mut SymbolicAccumulator,
) {
    let Some(basis_ref) = item.get_ref(slot::IfcTrimmedCurve::BASIS_CURVE.index()) else { return };
    let Ok(basis_curve) = decoder.decode_by_id(basis_ref) else { return };
    if basis_curve.ifc_type != IfcType::IfcCircle {
        return;
    }
    // The trim angles are measured in the circle's OWN placement basis, not
    // in world X/Y: `IfcCircle.Position.RefDirection` defines local +X and the
    // angles run from there. `Conic::read` is the same reader the circle and
    // ellipse items use, so a dangling or absent `Position` gives the arc an
    // unresolved elevation (`null`), not a finite 0.0.
    let Some(mut circle) = Conic::read(&basis_curve, decoder, unit_scale) else {
        return;
    };
    let (basis, radius) = (&circle.basis, circle.semi_a);

    let angle_scale = decoder.plane_angle_to_radians();
    // MasterRepresentation (attr 4) picks the form when the SET carries both.
    let prefer_cartesian = item
        .get(slot::IfcTrimmedCurve::MASTER_REPRESENTATION.index())
        .and_then(|v| v.as_enum())
        .is_some_and(|s| s.trim_matches('.').eq_ignore_ascii_case("CARTESIAN"));
    let raw_trim1 = resolve_trim(
        item.get(slot::IfcTrimmedCurve::TRIM1.index()),
        decoder,
        basis,
        unit_scale,
        angle_scale,
        prefer_cartesian,
    );
    let raw_trim2 = resolve_trim(
        item.get(slot::IfcTrimmedCurve::TRIM2.index()),
        decoder,
        basis,
        unit_scale,
        angle_scale,
        prefer_cartesian,
    );
    let sense = item
        .get_bool(slot::IfcTrimmedCurve::SENSE_AGREEMENT.index())
        .unwrap_or(true);

    // An ABSENT trim takes the basis domain bound, as the mesh sampler does.
    // An authored trim that resolves to no angle (a refused or dangling point,
    // one at the centre) rejects the curve instead of fabricating that bound.
    let (Some(start_angle), Some(end_angle)) = (
        raw_trim1.resolve_or(0.0),
        raw_trim2.resolve_or(std::f64::consts::TAU),
    ) else {
        return;
    };
    if !start_angle.is_finite() || !end_angle.is_finite() {
        return;
    }
    let measured = matches!(raw_trim1, Trim::Point(_)) || matches!(raw_trim2, Trim::Point(_));
    let end_angle = sweep_end(start_angle, end_angle, sense, !measured);

    // Trims are read in the authored curve frame; only then compose its
    // complete 3D Position with the product frame before projecting (#7779).
    circle.basis = compose_transforms(transform, &circle.basis);
    let world_y = rebase.elevation(circle.basis.tz);
    let (start_x, start_y) = circle.point_at(start_angle);
    let (end_x, end_y) = circle.point_at(end_angle);
    let chord_dx = end_x - start_x;
    let chord_dy = end_y - start_y;
    let chord_len = chord_dx.hypot(chord_dy);
    // A sweep of at least a half turn passes through two opposite points, so
    // it is never a straight segment whatever its chord (a near-full turn has
    // a short one). Under a half turn the sagitta test decides:
    // sagitta/chord = tan(sweep/4)/2, under 0.02 below 0.16 rad. A former
    // `radius > chord_len * 10.0` term flattened 355 degree arcs (G2).
    let angle_span = (end_angle - start_angle).abs();
    let is_near_collinear = if angle_span >= std::f64::consts::PI {
        false
    } else if angle_span == 0.0 || (circle.basis.m00 == 0.0 && circle.basis.m01 == 0.0
        && circle.basis.m10 == 0.0 && circle.basis.m11 == 0.0)
    {
        true // A genuinely stationary trim/projection still emits its two endpoints.
    } else if chord_len > 0.0 && chord_is_monotone(&circle, start_angle, end_angle, chord_dx, chord_dy) {
        let mid_angle = (start_angle + end_angle) / 2.0;
        let (mid_x, mid_y) = circle.point_at(mid_angle);
        // Keep the projected-shape test translation invariant. World-coordinate
        // products cancel a georeferenced small arc's sagitta (#7779).
        let mid_dx = mid_x - start_x;
        let mid_dy = mid_y - start_y;
        let sagitta = (chord_dx * mid_dy - chord_dy * mid_dx).abs() / chord_len;
        sagitta < chord_len * 0.02
    } else {
        false // Coincident endpoints or a reversal can hide a nonempty arc (#7914).
    };

    if is_near_collinear {
        let (sx, sy) = rebase.plan(start_x, start_y);
        let (ex, ey) = rebase.plan(end_x, end_y);
        // The fully composed basis can be refused by ambient placement
        // admission too; reject the whole chord just like the sampled branch.
        if !sx.is_finite() || !sy.is_finite() || !ex.is_finite() || !ey.is_finite() {
            return;
        }
        let points = vec![sx, sy, ex, ey];
        out.push_polyline(SymbolicPolyline {
            express_id,
            ifc_type: ifc_type.to_string(),
            points,
            closed: false,
            world_y,
            representation: rep_identifier.to_string(),
        });
    } else {
        let arc_length = (end_angle - start_angle).abs();
        let num_segments = ((arc_length * radius / 0.1) as usize).max(8).min(64);
        let mut points = Vec::with_capacity((num_segments + 1) * 2);
        for i in 0..=num_segments {
            let t = i as f64 / num_segments as f64;
            let angle = start_angle + t * (end_angle - start_angle);
            let (wx, wy) = circle.point_at(angle);
            let (x, y) = rebase.plan(wx, wy);
            push_finite_point(&mut points, x, y);
        }
        if points.len() >= 4 {
            out.push_polyline(SymbolicPolyline {
                express_id,
                ifc_type: ifc_type.to_string(),
                points,
                closed: false,
                world_y,
                representation: rep_identifier.to_string(),
            });
        }
    }
}

/// For a sub-half-turn projected circle, the tangent's component along the
/// chord can change sign at most once. Opposite endpoint signs therefore
/// prove an interior extremum; a chord would discard that part of the arc.
fn chord_is_monotone(circle: &Conic, start: f64, end: f64, dx: f64, dy: f64) -> bool {
    let along = |angle: f64| {
        let (sin, cos) = angle.sin_cos();
        let tx = -circle.basis.m00 * sin + circle.basis.m01 * cos;
        let ty = -circle.basis.m10 * sin + circle.basis.m11 * cos;
        tx * dx + ty * dy
    };
    let (a, b) = (along(start), along(end));
    (a >= 0.0 && b >= 0.0) || (a <= 0.0 && b <= 0.0)
}

/// The end angle of the arc from `start` toward the trim angle `end`, swept
/// counter-clockwise when `sense` holds and clockwise otherwise.
///
/// Trims within one turn of each other need at most one seam wrap. IFC gives no
/// exact reading of trims further apart. What happens to them here is a recovery
/// rule, not a specified meaning: whole turns are dropped and the remainder along
/// the sense is drawn, so `0..450` degrees is the quarter arc to 90 when `sense`
/// holds and the arc of 270 degrees when not. Distinct trims on the same angle
/// (`0..TAU` with either sense) are one full turn; equal trims stay a stationary
/// point.
///
/// An authored parameter carries the file's degree factor, often rounded, so
/// `0..360` lands just short of the turn (`0.0174532925199`) or just past it
/// (`0.0174533`); both are the full turn. `parametric` says both angles are
/// such parameters. Angles measured from points get no slack at the short end:
/// two near-coincident points either side of the +-PI seam bound a short arc.
///
/// The recovery rule has one exception to the remainder. Parameters that span a
/// turn or more along the sense and end barely past it are a full turn:
/// `0..6.2832`, `0..360` under a factor of `0.0175`, or an authored `0..362` in
/// degrees. Up to 0.1 radians past the turn read so. The rounding of a factor
/// adds up with each turn, so from the sixth turn the allowance grows, up to ten
/// turns.
fn sweep_end(start: f64, end: f64, sense: bool, parametric: bool) -> f64 {
    use std::f64::consts::{PI, TAU};
    /// 360 degrees at a factor of six significant digits is 3e-6 off.
    const FULL_TURN_SLACK: f64 = 1e-5;
    /// About 5.7 degrees, far from the quarter turn that `0..450` leaves.
    const NEAR_TURN_EXCESS: f64 = 0.1;
    /// Per whole turn: 360 degrees at a factor of 0.0175 is 0.0168 past it.
    const ROUNDED_TURN_EXCESS: f64 = 0.02;
    /// Ten turns allow 0.2 rad, far from the quarter turn of a real arc.
    const MAX_ROUNDED_TURNS: f64 = 10.0;
    let turn = if sense { TAU } else { -TAU };
    let along = |to: f64| if sense { to - start } else { start - to };
    let authored = along(end);
    let turns = (authored / TAU).floor().min(MAX_ROUNDED_TURNS);
    let excess = (ROUNDED_TURN_EXCESS * turns).max(NEAR_TURN_EXCESS);
    if parametric && authored >= TAU && authored.rem_euclid(TAU) <= excess {
        return start + turn;
    }
    let mut swept = if along(end) < 0.0 { end + turn } else { end };
    if !(0.0..=TAU + FULL_TURN_SLACK).contains(&along(swept)) {
        swept = start + turn.signum() * along(end).rem_euclid(TAU);
    }
    let slack = if parametric { FULL_TURN_SLACK } else { 0.0 };
    let same_angle = along(swept) <= slack && (end - start).abs() > PI;
    if same_angle || along(swept) > TAU {
        start + turn
    } else {
        swept
    }
}

/// One resolved `IfcTrimmingSelect`.
#[derive(Clone, Copy)]
enum Trim {
    /// No trim authored: the caller uses the basis domain bound.
    Absent,
    /// An authored `IfcParameterValue`, scaled to radians.
    Parameter(f64),
    /// The angle of an authored `IfcCartesianPoint`.
    Point(f64),
    /// Authored, but no usable angle: refused, dangling, or the centre point.
    Unusable,
}

impl Trim {
    fn resolve_or(self, default: f64) -> Option<f64> {
        match self {
            Trim::Absent => Some(default),
            Trim::Parameter(angle) | Trim::Point(angle) => Some(angle),
            Trim::Unusable => None,
        }
    }
}

/// Resolve one `IfcTrimmingSelect` SET to an angle in RADIANS on the circle.
///
/// `IfcTrimmingSelect` is `IfcParameterValue | IfcCartesianPoint`, and the
/// SET may carry one of each (`SET [1:2]`). The parser hands a typed value
/// `IFCPARAMETERVALUE(1.57)` back as `AttributeValue::Typed` and a
/// point as an `EntityRef`, so both members have to be inspected by shape —
/// looking only at `.first()` silently dropped point-first sets and
/// point-only sets alike, leaving the caller with its full-circle default.
///
/// For a circle the parameter IS the angle, in `PLANEANGLEUNIT`. A Cartesian
/// trim is converted by expressing the point in the circle's local basis and
/// taking `atan2` there, which is why `basis` is needed: the same rotation
/// that places the arc also defines where angle zero points.
fn resolve_trim(
    attr: Option<&AttributeValue>,
    decoder: &mut EntityDecoder,
    basis: &Transform2D,
    unit_scale: f64,
    angle_scale: f64,
    prefer_cartesian: bool,
) -> Trim {
    let Some(members) = attr.and_then(|a| a.as_list()).filter(|m| !m.is_empty()) else {
        return Trim::Absent;
    };
    let mut from_parameter = None;
    let mut from_cartesian = None;
    for member in members {
        match member {
            AttributeValue::EntityRef(id) => {
                if from_cartesian.is_none() {
                    match cartesian_trim_angle(*id, decoder, basis, unit_scale) {
                        Ok(angle) => from_cartesian = angle,
                        // A refused point drops the curve (#7678 D15).
                        Err(e) if is_refused(&e) => return Trim::Unusable,
                        Err(_) => {}
                    }
                }
            }
            other => {
                // A typed `IFCPARAMETERVALUE(..)` is read through by `as_float`;
                // a bare number is accepted too, since exporters emit both.
                if from_parameter.is_none() {
                    from_parameter = other.as_float().map(|v| v * angle_scale);
                }
            }
        }
    }
    let point = from_cartesian.map(Trim::Point);
    let parameter = from_parameter.map(Trim::Parameter);
    let trim = if prefer_cartesian {
        point.or(parameter)
    } else {
        parameter.or(point)
    };
    trim.unwrap_or(Trim::Unusable)
}

/// Angle of an `IfcCartesianPoint` trim, measured in the circle's local basis.
/// `Ok(None)` for a point without a direction from the centre.
fn cartesian_trim_angle(
    point_id: u32,
    decoder: &mut EntityDecoder,
    basis: &Transform2D,
    unit_scale: f64,
) -> ifc_lite_core::Result<Option<f64>> {
    let [px, py, pz] = decoder.point3(point_id)?;
    let dx = px * unit_scale - basis.tx;
    let dy = py * unit_scale - basis.ty;
    let dz = pz * unit_scale - if basis.tz.is_nan() { 0.0 } else { basis.tz };
    // Position is an orthonormal IFC frame. Invert its FULL 3D basis, not
    // the already foreshortened XY block, when reading Cartesian trims.
    let local_x = basis.m00 * dx + basis.m10 * dy + basis.m20 * dz;
    let local_y = basis.m01 * dx + basis.m11 * dy + basis.m21 * dz;
    if !local_x.is_finite() || !local_y.is_finite() || (local_x == 0.0 && local_y == 0.0) {
        return Ok(None);
    }
    Ok(Some(local_y.atan2(local_x)))
}
