// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `IfcCartesianTransformationOperator` (2D / 3D, uniform + non-uniform): the
//! `IfcMappedItem` MappingTarget operator, parsed into a 4x4.

use crate::axis_projection::{operator_axis_is_replaced, operator_xz_axes};
use crate::placement::note_axis_substitution;
use crate::kernel::{rational, Sign};
use crate::math::tol;
use crate::{Point3, Result, Vector3};
use ifc_lite_core::{slot, AttributeValue, DecodedEntity, EntityDecoder, IfcType};
use nalgebra::Matrix4;

/// Parse the shared IFC transformation-operator layout and authored frame.
pub(crate) fn parse_transformation_operator(
    entity: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Result<Matrix4<f64>> {
    // IfcCartesianTransformationOperator3D has:
    // 0: Axis1 (IfcDirection) - X axis direction (optional)
    // 1: Axis2 (IfcDirection) - Y axis direction (optional)
    // 2: LocalOrigin (IfcCartesianPoint) - translation
    // 3: Scale (IfcReal) - X axis scale (optional, defaults to 1.0)
    // 4: Axis3 (IfcDirection) - Z axis direction (optional, for 3D only)
    // IfcCartesianTransformationOperator3DNonUniform adds:
    // 5: Scale2 (IfcReal) - Y axis scale (defaults to Scale)
    // 6: Scale3 (IfcReal) - Z axis scale (defaults to Scale)
    // Without honoring attrs 5+6, every non-uniform mapped item collapses
    // to its X scale on all three axes — the drywall-panel pieces in the
    // wall-elemented-case fixture (issue #845 follow-up) ended up as
    // tiny cubes instead of tall narrow strips covering the wall area.
    //
    // The 2D subtypes have NO Axis3: `IfcCartesianTransformationOperator2D`
    // stops at Scale (attr 3), and `…2DnonUniform` puts Scale2 at attr 4 —
    // exactly where the 3D form keeps Axis3. Reading the 3D layout on a 2D
    // operator therefore both LOST Scale2 (it was read from attr 5, which
    // does not exist) and fed a REAL to the Axis3 direction parse. #1985
    // #7880: reject wrong record types before any typed-slot access.
    let is_2d = match entity.ifc_type {
        IfcType::IfcCartesianTransformationOperator2D
            | IfcType::IfcCartesianTransformationOperator2DnonUniform => true,
        IfcType::IfcCartesianTransformationOperator3D
            | IfcType::IfcCartesianTransformationOperator3DnonUniform => false,
        ref other => return Err(crate::placement::unsupported(decoder, entity.id, other.clone()).into()),
    };

    // LocalOrigin is mandatory under the leaf rule (#7779 / #7906):
    // missing and unreadable points are refused and counted, never invented.
    let origin = crate::placement::mesh_point_at(entity, slot::IfcCartesianTransformationOperator::LOCAL_ORIGIN.index(), decoder)?
        .map(Point3::from)
        .ok_or_else(|| decoder.refuse_malformed(entity.id))?;

    // Get Scale (attribute 3). For IfcCartesianTransformationOperator3DNonUniform
    // this is Scale1 (X axis only); attrs 5+6 supply per-axis Y and Z scales,
    // defaulting to Scale1 when omitted.
    // A non-finite Scale would poison every vertex of the mapped item (the same
    // class the zero-Axis guard below defends against), so it falls back to 1.0.
    // Zero and negative pass through: zero collapses the item, and a negative
    // scale is a reflection that real exporters do write (Scale = -1), which the
    // 3D matrix represents exactly.
    let scale = finite_scale(entity, slot::IfcCartesianTransformationOperator::SCALE, 1.0);
    let is_non_uniform = matches!(
        entity.ifc_type,
        IfcType::IfcCartesianTransformationOperator2DnonUniform
            | IfcType::IfcCartesianTransformationOperator3DnonUniform
    );
    // 2DnonUniform: Scale2 at attr 4 (no Axis3, no Scale3).
    // 3DnonUniform: Scale2 at attr 5, Scale3 at attr 6.
    let (scale_y, scale_z) = match (is_non_uniform, is_2d) {
        (false, _) => (scale, scale),
        (true, true) => (finite_scale(entity, slot::IfcCartesianTransformationOperator2DnonUniform::SCALE2, scale), scale),
        (true, false) => (
            finite_scale(entity, slot::IfcCartesianTransformationOperator3DnonUniform::SCALE2, scale),
            finite_scale(entity, slot::IfcCartesianTransformationOperator3DnonUniform::SCALE3, scale),
        ),
    };

    // Get Axis1 (raw local X, attribute 0), defaulting to +X when absent/null.
    // Directions are read under the leaf rule: one that does not read is
    // refused and counted, never a ratio of 0.
    let axis1 = slot::IfcCartesianTransformationOperator::AXIS1.index();
    let x_ratios: Vector3<f64> = decoder
        .direction3_at(entity, axis1)?
        .map_or_else(Vector3::x, Vector3::from);

    let y_ratios = decoder
        .direction3_at(entity, slot::IfcCartesianTransformationOperator::AXIS2.index())?
        .map(|d| {
            // In 2D, Z projects out exactly. Drop it before bounding so it
            // cannot shrink a usable XY direction until its square is zero.
            let mut y = Vector3::from(d);
            if is_2d {
                y.z = 0.0;
            }
            y
        });
    let x_axis_raw = bounded_direction(x_ratios);
    let x_axis_raw = base_axis_2d_x(entity, is_2d, x_axis_raw, y_ratios.map(bounded_direction));

    // Get Axis3 (raw local Z, attribute 4 for 3D), defaulting to +Z. The 2D
    // subtypes have no Axis3 attribute (attr 4 is Scale2 there), so the 2D
    // plane normal is always +Z.
    let z_ratios: Vector3<f64> = if is_2d {
        Vector3::z()
    } else {
        let axis3 = slot::IfcCartesianTransformationOperator3D::AXIS3.index();
        decoder
            .direction3_at(entity, axis3)?
            .map_or_else(Vector3::z, Vector3::from)
    };

    // Orthonormalize (Gram-Schmidt), guarding every normalize so a malformed
    // IfcDirection((0,0,0)) or an Axis1 parallel to Axis3 cannot produce a NaN
    // transform that silently poisons bounds/RTC/instancing/export. A zero
    // Axis3 falls back to +Z; a zero-or-parallel Axis1 keeps the valid Z and
    // takes a deterministic perpendicular X (mirrors build_axis2_matrix). Only
    // the truly degenerate operator reorients, and it always stays finite.
    if operator_axis_is_replaced(bounded_direction(z_ratios), x_axis_raw) {
        note_axis_substitution();
    }
    let [x_axis, z_axis] = operator_xz_axes(bounded_direction(z_ratios), x_axis_raw);
    // Y = Z × X (IfcSecondProjAxis' result whenever Axis2 agrees with the
    // right-handed frame). A supplied Axis2 that DISAGREES — the
    // mirroring/left-handed frames some exporters write — is honoured by
    // projecting it perpendicular to Z and X, matching IfcSecondProjAxis;
    // ignoring it silently un-mirrored those items. The agreeing case keeps
    // the exact cross-product bits, so the frozen output corpus is
    // bit-identical. #1985
    // An OMITTED 3D Axis2 is IfcSecondProjAxis' constant +Y, projected: with
    // Axis1 = -X (or Axis3 = -Z) it is a mirror, as in IfcOpenShell (#8308).
    // Taking the authored branch keeps `$` and (0,1,0) bit-identical; a +Y in
    // the Z-X plane (undefined) keeps Z × X. An omitted 2D Axis2 is
    // IfcOrthogonalComplement(Axis1), i.e. Z × X.
    let cross_y = z_axis.cross(&x_axis).normalize();
    let y_arg = match y_ratios {
        None if !is_2d => Some(Vector3::new(0.0, 1.0, 0.0)),
        authored => authored,
    };
    let y_axis = second_axis(y_arg, [x_ratios, z_ratios], &x_axis, &z_axis, &cross_y);

    // Build transformation matrix. Each axis is scaled by its
    // per-axis factor (Scale / Scale2 / Scale3) so non-uniform
    // operators produce the authored anisotropic transform.
    let mut transform = Matrix4::identity();
    transform[(0, 0)] = x_axis.x * scale;
    transform[(1, 0)] = x_axis.y * scale;
    transform[(2, 0)] = x_axis.z * scale;
    transform[(0, 1)] = y_axis.x * scale_y;
    transform[(1, 1)] = y_axis.y * scale_y;
    transform[(2, 1)] = y_axis.z * scale_y;
    transform[(0, 2)] = z_axis.x * scale_z;
    transform[(1, 2)] = z_axis.y * scale_z;
    transform[(2, 2)] = z_axis.z * scale_z;
    transform[(0, 3)] = origin.x;
    transform[(1, 3)] = origin.y;
    transform[(2, 3)] = origin.z;

Ok(transform)
}

/// IfcSecondProjAxis: the supplied (or default) Axis2 projected perpendicular to
/// Z and X. That leaves only the line of `cross_y` (Z × X), so Axis2 decides one
/// thing: whether Y is `cross_y` or, for a mirror, its opposite.
///
/// The decision is relative to Axis2's own ratios as authored, so it does not
/// depend on their magnitude (#14257). Axis2's component along `cross_y` has to
/// exceed [`tol::COARSE_DIRECTION_MIN_LEN`] of the largest ratio it is built from. A
/// term whose `cross_y` component is itself below that tolerance counts as
/// uncertainty in full: the component can be nothing but rounding, which a huge
/// ratio would turn into a direction. An exact zero adds nothing, so
/// (1e200, -1, 0) against Axis1 = +X is still a mirror. An Axis2 that does not
/// pass, nearly parallel to the Z-X plane, takes `cross_y`.
///
/// But a zero in `cross_y` can be a small ratio of Axis1 or Axis3 that rounding
/// took away. An Axis2 with the same ratio, or equal to that axis, then seems to
/// lie off it. So a mirror also has to be one by [`is_mirror_of`].
fn second_axis(
    y_arg: Option<Vector3<f64>>,
    xz_ratios: [Vector3<f64>; 2],
    x_axis: &Vector3<f64>,
    z_axis: &Vector3<f64>,
    cross_y: &Vector3<f64>,
) -> Vector3<f64> {
    let Some(ratios) = y_arg else {
        return *cross_y;
    };
    let (mut along, mut uncertain, mut largest) = (0.0, 0.0, 0.0_f64);
    for (ratio, component) in ratios.iter().zip(cross_y.iter()) {
        let term = ratio * component;
        along += term;
        if component.abs() > tol::COARSE_DIRECTION_MIN_LEN {
            largest = largest.max(ratio.abs());
        } else {
            uncertain += term.abs();
        }
    }
    let undecided = uncertain + tol::COARSE_DIRECTION_MIN_LEN * largest;
    let mirror = along < -undecided;
    if along <= undecided && !mirror {
        // Axis2 names neither side, so `cross_y` stands in for it.
        note_axis_substitution();
    }
    if !mirror || !is_mirror_of(xz_ratios, ratios, along) {
        return *cross_y;
    }
    // A mirror. The projection keeps its frozen output bits where it lies on that
    // line. A short one is mostly rounding, and one made with an Axis1 nearly
    // parallel to Axis3 leans out of it, so those take the line itself. It squares
    // the ratios, so it needs the bounded ones.
    let raw = bounded_direction(ratios);
    let projected = raw - z_axis * raw.dot(z_axis);
    let projected = projected - x_axis * projected.dot(x_axis);
    let projected = projected / projected.norm();
    // `<=`, so a projection of no length (NaN) takes the line too.
    if (projected + cross_y).norm() <= tol::PARALLEL_EPS {
        projected
    } else {
        -*cross_y
    }
}

/// Whether Axis2 lies on the mirrored side of the Axis1 and Axis3 the frame was
/// built from, all three as authored or their defaults: the exact sign of
/// Axis3 · (Axis1 × Axis2). `BigRational` takes every finite `f64`, subnormal ones
/// too, and the decoder refuses any other, so nothing overflows or rounds. (A 2D
/// Axis2 that fixes X itself lies on Z × X and never gets here.)
///
/// Where the frame took another axis for one that is too short or parallel to the
/// other, the ratios do not describe it. There `along`, Axis2's component along the
/// frame's own Z × X, decides. An Axis2 equal to the replaced axis is as short, or
/// lies as close to Axis3, so the tolerance refuses it at every length.
fn is_mirror_of([x, z]: [Vector3<f64>; 2], y: Vector3<f64>, along: f64) -> bool {
    // Beside a replaced axis, Axis2 mirrors only with a tilt above the tolerance,
    // both as a length and as a part of its largest ratio.
    if operator_axis_is_replaced(bounded_direction(z), bounded_direction(x)) {
        return along < -tol::COARSE_DIRECTION_MIN_LEN * y.amax().max(1.0);
    }
    rational::orient3d_exact(z.into(), x.into(), y.into(), [0.0; 3]) == Sign::Negative
}

/// IfcBaseAxis, 2D form: with no Axis1, an authored Axis2 fixes the frame and
/// X is its clockwise perpendicular (Axis2.y, -Axis2.x). The 3D form derives X
/// from Axis3 instead (IfcFirstProjAxis) and never from Axis2. The
/// derived-profile reader this one replaced honoured this (#7791).
fn base_axis_2d_x(
    entity: &DecodedEntity,
    is_2d: bool,
    x_axis_raw: Vector3<f64>,
    y_axis_raw: Option<Vector3<f64>>,
) -> Vector3<f64> {
    let axis1_absent = entity.attr(slot::IfcCartesianTransformationOperator::AXIS1)
        .is_none_or(|attr| matches!(attr, AttributeValue::Null | AttributeValue::Derived));
    match y_axis_raw {
        Some(d) if is_2d && axis1_absent && d.xy().amax() > 0.0 => {
            let x = Vector3::new(d.y, -d.x, 0.0);
            // `operator_xz_axes` refuses a raw X this short, but it is still the
            // direction Axis2 fixes: bring it to unit magnitude (#14257).
            if x.norm() > tol::AXIS_MIN_LEN {
                x
            } else {
                x / x.amax()
            }
        }
        _ => x_axis_raw,
    }
}

/// An `IfcDirection` carries only a direction, but its ratios are any finite
/// reals. Squaring a ratio beyond ~1e154 overflows the norm to +inf, so
/// `try_normalize` returned a ZERO vector instead of refusing, and the frame
/// built from it had a NaN or zero column. Scale such a direction down by an
/// exact power of two, only far enough to bring its largest ratio to ~2^500:
/// squares stay finite, and a ratio is rounded only where it is more than ~2^1500
/// times smaller than the largest. Where none was rounded, every later product,
/// sum and normalization carries the same bits as the unscaled direction wherever
/// that was finite. Where one was, it can be zero: [`second_axis`] reads the side
/// of Axis2 from the authored ratios for that reason. (Dividing by the largest
/// ratio rounded each ratio, and pushing it to ~1 made a mixed-magnitude
/// direction's small ratios subnormal.) Directions up to ~2^500 are untouched
/// (frozen corpus), and tiny ratios keep the canonical fallback axis (#7955).
#[inline]
fn bounded_direction(v: Vector3<f64>) -> Vector3<f64> {
    let k = binary_exponent(v.amax()) - 500;
    if k > 0 {
        v * pow2(-k)
    } else {
        v
    }
}

/// `floor(log2(m))` of a finite positive `m` (-1023 for a subnormal).
#[inline]
fn binary_exponent(m: f64) -> i32 {
    ((m.to_bits() >> 52) & 0x7ff) as i32 - 1023
}

/// Exactly `2^k`, for `k` in `-1022..=1023`.
#[inline]
fn pow2(k: i32) -> f64 {
    f64::from_bits(((1023 + k) as u64) << 52)
}

/// A scale attribute, falling back to `default` when absent or non-finite. One
/// that is there but does not read is counted: the file gives another size
/// (#14799).
fn finite_scale(entity: &DecodedEntity, scale: slot::Slot<slot::kind::Real>, default: f64) -> f64 {
    if let Some(value) = entity.real_at(scale).filter(|v| v.is_finite()) {
        return value;
    }
    if !matches!(entity.attr(scale), None | Some(AttributeValue::Null | AttributeValue::Derived)) {
        note_axis_substitution();
    }
    default
}

#[cfg(test)]
#[path = "operator_axis2_tests.rs"]
mod axis2_tests;

#[cfg(test)]
mod tests {
    use super::*;

    // A zero IfcDirection((0,0,0)) as Axis1 made a bare normalize() emit NaN, and
    // the operator matrix was returned Ok, silently poisoning every mapped vertex.
    // The matrix must now be finite; its LocalOrigin is still mandatory (#7779).
    #[test]
    fn cartesian_transformation_operator_zero_axis_stays_finite() {
        let content = "\
#1=IFCDIRECTION((0.,0.,0.));
#2=IFCCARTESIANPOINT((0.,0.,0.));
#3=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#1,$,#2,$,$);
";
        let mut decoder = EntityDecoder::new(content);
        let entity = decoder.decode_by_id(3).unwrap();
        let m = parse_transformation_operator(&entity, &mut decoder)
            .expect("operator should still parse");
        assert!(m.iter().all(|v| v.is_finite()), "NaN in transform matrix: {m:?}");
    }

    // #1985: `IfcCartesianTransformationOperator2DnonUniform` keeps Scale2 at
    // attribute 4 (it has no Axis3). Reading the 3D layout took Scale2 from the
    // nonexistent attribute 5 — so Y silently fell back to the X scale — and fed
    // attribute 4 (a REAL) to the Axis3 direction parse.
    #[test]
    fn operator_2d_non_uniform_reads_scale2_from_attribute_4() {
        let content = "\
#1=IFCCARTESIANPOINT((0.,0.));
#2=IFCCARTESIANTRANSFORMATIONOPERATOR2DNONUNIFORM($,$,#1,2.,5.);
";
        let mut decoder = EntityDecoder::new(content);
        let entity = decoder.decode_by_id(2).unwrap();
        let m = parse_transformation_operator(&entity, &mut decoder)
            .expect("2D non-uniform operator should parse");
        assert!((m[(0, 0)] - 2.0).abs() < 1e-12, "X scale: {m:?}");
        assert!((m[(1, 1)] - 5.0).abs() < 1e-12, "Y scale (Scale2, attr 4): {m:?}");
        // No Scale3 on the 2D form: Z keeps the uniform Scale, and the plane
        // normal stays +Z (attribute 4 must NOT have been read as Axis3).
        assert!((m[(2, 2)] - 2.0).abs() < 1e-12, "Z scale: {m:?}");
        assert!(m[(0, 2)].abs() < 1e-12 && m[(1, 2)].abs() < 1e-12, "Z axis: {m:?}");
    }

    // A frame WITHOUT a mirror (Axis2 agreeing with Axis3 × Axis1) must
    // stay bit-identical to the plain cross product, so the frozen output corpus
    // is unperturbed by the Axis2 support above. Axis3 = -X keeps the omitted
    // twin right-handed too: its +Y default projects onto Axis3 × Axis1. With
    // Axis3 = +X it would be a mirror (#8308, `operator_axis2_tests.rs`).
    #[test]
    fn consistent_axis2_keeps_the_cross_product_bits() {
        let with_axis2 = "\
#1=IFCDIRECTION((0.,0.6,0.8));
#2=IFCDIRECTION((0.,0.8,-0.6));
#3=IFCDIRECTION((-1.,0.,0.));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#1,#2,#4,$,#3);
";
        let without_axis2 = "\
#1=IFCDIRECTION((0.,0.6,0.8));
#3=IFCDIRECTION((-1.,0.,0.));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#1,$,#4,$,#3);
";
        let parse = |content: &str| {
            let mut decoder = EntityDecoder::new(content);
            let entity = decoder.decode_by_id(5).unwrap();
            parse_transformation_operator(&entity, &mut decoder).expect("operator should parse")
        };
        let a = parse(with_axis2);
        let b = parse(without_axis2);
        assert_eq!(
            a.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
            b.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
            "a consistent Axis2 must not perturb the derived frame"
        );
    }
}
