// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `IfcCartesianTransformationOperator` (2D / 3D, uniform + non-uniform): the
//! `IfcMappedItem` MappingTarget operator, parsed into a 4x4.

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
    let origin = Point3::from(decoder.point3_at(
        entity,
        slot::IfcCartesianTransformationOperator::LOCAL_ORIGIN.index(),
    )?.ok_or_else(|| decoder.refuse_malformed(entity.id))?);

    // Get Scale (attribute 3). For IfcCartesianTransformationOperator3DNonUniform
    // this is Scale1 (X axis only); attrs 5+6 supply per-axis Y and Z scales,
    // defaulting to Scale1 when omitted.
    // A non-finite Scale would poison every vertex of the mapped item (the same
    // class the zero-Axis guard below defends against), so it falls back to 1.0.
    // Zero and negative pass through: zero collapses the item, and a negative
    // scale is a reflection that real exporters do write (Scale = -1), which the
    // 3D matrix represents exactly.
    let scale = match entity.real_at(slot::IfcCartesianTransformationOperator::SCALE) {
        Some(v) if v.is_finite() => v,
        _ => 1.0,
    };
    let is_non_uniform = matches!(
        entity.ifc_type,
        IfcType::IfcCartesianTransformationOperator2DnonUniform
            | IfcType::IfcCartesianTransformationOperator3DnonUniform
    );
    // 2DnonUniform: Scale2 at attr 4 (no Axis3, no Scale3).
    // 3DnonUniform: Scale2 at attr 5, Scale3 at attr 6.
    let (scale_y, scale_z) = match (is_non_uniform, is_2d) {
        (false, _) => (scale, scale),
        (true, true) => (finite_scale(entity.real_at(slot::IfcCartesianTransformationOperator2DnonUniform::SCALE2), scale), scale),
        (true, false) => (
            finite_scale(entity.real_at(slot::IfcCartesianTransformationOperator3DnonUniform::SCALE2), scale),
            finite_scale(entity.real_at(slot::IfcCartesianTransformationOperator3DnonUniform::SCALE3), scale),
        ),
    };

    // Get Axis1 (raw local X, attribute 0), defaulting to +X when absent/null.
    // Directions are read under the leaf rule: one that does not read is
    // refused and counted, never a ratio of 0.
    let x_axis_raw = decoder
        .direction3_at(entity, slot::IfcCartesianTransformationOperator::AXIS1.index())?
        .map_or_else(|| Vector3::new(1.0, 0.0, 0.0), |d| bounded_direction(Vector3::from(d)).0);

    // Get Axis2 (raw local Y, attribute 1), used below only when its
    // projection is INCONSISTENT with Axis3 × Axis1 (see the y_axis derivation).
    // Its rescale factor is kept: the projection threshold is absolute.
    let (y_axis_raw, y_scale) = match decoder
        .direction3_at(entity, slot::IfcCartesianTransformationOperator::AXIS2.index())?
    {
        Some(d) => {
            let (v, scale) = bounded_direction(Vector3::from(d));
            (Some(v), scale)
        }
        None => (None, 1.0),
    };

    let x_axis_raw = base_axis_2d_x(entity, is_2d, x_axis_raw, y_axis_raw);

    // Get Axis3 (raw local Z, attribute 4 for 3D), defaulting to +Z. The 2D
    // subtypes have no Axis3 attribute (attr 4 is Scale2 there), so the 2D
    // plane normal is always +Z.
    let z_axis_raw = if is_2d {
        Vector3::new(0.0, 0.0, 1.0)
    } else {
        decoder
            .direction3_at(entity, slot::IfcCartesianTransformationOperator3D::AXIS3.index())?
            .map_or_else(|| Vector3::new(0.0, 0.0, 1.0), |d| bounded_direction(Vector3::from(d)).0)
    };

    // Orthonormalize (Gram-Schmidt), guarding every normalize so a malformed
    // IfcDirection((0,0,0)) or an Axis1 parallel to Axis3 cannot produce a NaN
    // transform that silently poisons bounds/RTC/instancing/export. A zero
    // Axis3 falls back to +Z; a zero-or-parallel Axis1 keeps the valid Z and
    // takes a deterministic perpendicular X (mirrors build_axis2_matrix). Only
    // the truly degenerate operator reorients, and it always stays finite.
    let [x_axis, z_axis] = crate::axis_projection::operator_xz_axes(z_axis_raw, x_axis_raw);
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
    let y_arg = match y_axis_raw {
        None if !is_2d => Some(Vector3::new(0.0, 1.0, 0.0)),
        authored => authored,
    };
    let y_axis = match y_arg {
        Some(raw) => {
            let projected = raw - z_axis * raw.dot(&z_axis);
            let projected = projected - x_axis * projected.dot(&x_axis);
            // Admit the projection as the unscaled Axis2 would have been
            // admitted: a rescaled huge Axis2 keeps its authored mirror. Its
            // projection can be ~1e-200, whose squared norm underflows, so
            // normalize it by its largest component first.
            let unit = if y_scale == 1.0 {
                projected.try_normalize(tol::COARSE_DIRECTION_MIN_LEN)
            } else {
                let pm = projected.amax();
                (pm > 0.0)
                    .then(|| projected / pm)
                    .filter(|u| u.norm() * pm * y_scale > tol::COARSE_DIRECTION_MIN_LEN)
                    .map(|u| u.normalize())
            };
            match unit {
                // Consistent with the right-handed frame (dot ≈ 1): keep the
                // cross product verbatim.
                Some(v) if v.dot(&cross_y) < 1.0 - 1e-9 => v,
                _ => cross_y,
            }
        }
        None => cross_y,
    };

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
        Some(d) if is_2d && axis1_absent && d.xy().norm() > 1e-9 => Vector3::new(d.y, -d.x, 0.0),
        _ => x_axis_raw,
    }
}

/// An `IfcDirection` carries only a direction, but its ratios are any finite
/// reals. Squaring a ratio beyond ~1e154 overflows the norm to +inf, so
/// `try_normalize` returned a ZERO vector instead of refusing, and the frame
/// built from it had a NaN or zero column. Rescale such a direction by its
/// largest ratio; ordinary magnitudes keep their exact bits (frozen corpus).
/// Tiny ratios are left alone: below the normalization threshold they take the
/// canonical fallback axis, which the retained mapping path mirrors (#7955).
/// Returns the rescaled direction and the factor it was divided by.
#[inline]
fn bounded_direction(v: Vector3<f64>) -> (Vector3<f64>, f64) {
    let m = v.amax();
    if m > 1e100 { (v / m, m) } else { (v, 1.0) }
}

/// A per-axis scale attribute, falling back to `default` when absent or non-finite.
#[inline]
fn finite_scale(value: Option<f64>, default: f64) -> f64 {
    match value {
        Some(v) if v.is_finite() => v,
        _ => default,
    }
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

    // #1985: Axis2 was never read, so a MIRRORING frame (Axis2 anti-parallel to
    // Axis3 × Axis1) was silently un-mirrored into a right-handed one.
    #[test]
    fn operator_honours_a_mirroring_axis2() {
        let content = "\
#1=IFCDIRECTION((1.,0.,0.));
#2=IFCDIRECTION((0.,-1.,0.));
#3=IFCDIRECTION((0.,0.,1.));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#1,#2,#4,$,#3);
";
        let mut decoder = EntityDecoder::new(content);
        let entity = decoder.decode_by_id(5).unwrap();
        let m = parse_transformation_operator(&entity, &mut decoder)
            .expect("mirroring operator should parse");
        assert!(
            (m[(1, 1)] + 1.0).abs() < 1e-12,
            "Y axis must follow the supplied Axis2 (mirror), got {m:?}"
        );
        assert!(
            m.determinant() < 0.0,
            "a mirroring frame must keep its negative determinant: {m:?}"
        );
    }

    // The same frame WITHOUT the mirror (Axis2 agreeing with Axis3 × Axis1) must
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

    // A finite IfcDirection of magnitude 1e200 overflowed the norm to +inf, so
    // `try_normalize` returned (0,0,0): Axis3 gave a NaN Y column, Axis2 a zero
    // one (det 0), and a 2D Axis2 collapsed X and Y. Each must equal the frame
    // of the same direction at unit magnitude.
    #[test]
    fn huge_direction_ratios_build_the_unit_magnitude_frame_14048() {
        let cases = [
            ("#3=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#2,$,#1);", "(0.,0.,1.0E200)", "(0.,0.,1.)"),
            ("#3=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,#1,#2,$,$);", "(0.,-1.0E200,0.)", "(0.,-1.,0.)"),
            ("#3=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#1,$,#2,$,$);", "(1.0E200,1.0E200,0.)", "(1.,1.,0.)"),
            ("#3=IFCCARTESIANTRANSFORMATIONOPERATOR2D($,#1,#2,$);", "(1.0E200,1.0E200)", "(1.,1.)"),
        ];
        for (record, huge, unit) in cases {
            let parse = |ratios: &str| {
                let point = if record.contains("2D(") { "(0.,0.)" } else { "(0.,0.,0.)" };
                let content = format!("#1=IFCDIRECTION({ratios});\n#2=IFCCARTESIANPOINT({point});\n{record}\n");
                let mut decoder = EntityDecoder::new(&content);
                let entity = decoder.decode_by_id(3).unwrap();
                parse_transformation_operator(&entity, &mut decoder).expect("operator should parse")
            };
            let (m, expected) = (parse(huge), parse(unit));
            assert!(m.iter().all(|v| v.is_finite()), "{record} {huge}: NaN in {m:?}");
            assert!((m.determinant().abs() - 1.0).abs() < 1e-12, "{record} {huge}: det {}", m.determinant());
            assert!((m - expected).amax() < 1e-12, "{record} {huge}: {m:?} != {expected:?}");
        }
    }

    // Rescaling a huge Axis2 must not change whether its projection is
    // admitted: (1e101, -1e94, 0) projects to -1e94 Y (a mirror), but after
    // dividing by 1e101 the projection was 1e-7, below the absolute 1e-6
    // threshold, and the mirror was dropped. After dividing (1e200, -1, 0)
    // by 1e200 the projection is 1e-200, whose squared norm underflows to 0
    // (dropping the mirror too), and (1e156, -2e-6, 0) left a subnormal
    // projection that normalized to a non-unit Y. Explicit Axis1 = +X, 3D and 2D.
    #[test]
    fn huge_axis2_keeps_its_authored_mirror_14048() {
        let mut cases = Vec::new();
        for y in ["1.0E101,-1.0E94", "1.0E200,-1.", "1.0E170,-1.", "1.0E156,-2.0E-6"] {
            cases.push(("#4=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#1,#2,#3,$,$);", "(0.,0.,0.)", "(1.,0.,0.)".to_string(), format!("({y},0.)")));
            cases.push(("#4=IFCCARTESIANTRANSFORMATIONOPERATOR2D(#1,#2,#3,$);", "(0.,0.)", "(1.,0.)".to_string(), format!("({y})")));
        }
        for (record, point, axis1, axis2) in cases {
            let content = format!("#1=IFCDIRECTION({axis1});\n#2=IFCDIRECTION({axis2});\n#3=IFCCARTESIANPOINT({point});\n{record}\n");
            let mut decoder = EntityDecoder::new(&content);
            let entity = decoder.decode_by_id(4).unwrap();
            let m = parse_transformation_operator(&entity, &mut decoder).expect("operator should parse");
            let y = m.fixed_view::<3, 1>(0, 1);
            assert!((y.norm() - 1.0).abs() < 1e-12, "{record} {axis2}: |Y| = {}: {m:?}", y.norm());
            assert!((m[(1, 1)] + 1.0).abs() < 1e-12, "{record} {axis2}: Y must be the authored -Y: {m:?}");
            assert!((m.determinant() + 1.0).abs() < 1e-12, "{record} {axis2}: det {}", m.determinant());
        }
    }
}
