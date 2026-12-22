/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

use crate::LandXmlProfileEvaluationError;

pub(crate) struct CircularGeometry {
    pub(crate) radius: f64,
    pub(crate) incoming_grade: f64,
    pub(crate) curvature: f64,
    pub(crate) sine_in: f64,
    pub(crate) cosine_in: f64,
    pub(crate) start_tangent: f64,
    pub(crate) end_tangent: f64,
}

/// Validate one circular vertical-curve declaration in length units.
pub(crate) fn circular_geometry(
    incoming_grade: f64,
    outgoing_grade: f64,
    length: Option<f64>,
    radius: Option<f64>,
) -> Result<CircularGeometry, LandXmlProfileEvaluationError> {
    let Some(length) = length.filter(|value| value.is_finite() && *value > 0.0) else {
        return Err(LandXmlProfileEvaluationError::InvalidCurveDeclaration);
    };
    let Some(signed_radius) = radius.filter(|value| value.is_finite() && *value != 0.0) else {
        return Err(LandXmlProfileEvaluationError::InvalidCurveDeclaration);
    };
    let radius = signed_radius.abs();
    let incoming_norm = incoming_grade.hypot(1.0);
    let outgoing_norm = outgoing_grade.hypot(1.0);
    let sine_in = incoming_grade / incoming_norm;
    let sine_out = outgoing_grade / outgoing_norm;
    let cosine_in = incoming_norm.recip();
    let cosine_out = outgoing_norm.recip();
    let grade_delta = outgoing_grade - incoming_grade;
    // LandXML defines no sign for a CircCurve radius, but producers such as
    // 3D-Win write a crest's radius negative. The magnitude is used; a
    // negative radius on a sag contradicts the grades (EDGE-LXMATH-10,
    // #7693; the same rule as packages/create's profile mapping).
    if grade_delta == 0.0 || (signed_radius < 0.0 && grade_delta > 0.0) {
        return Err(LandXmlProfileEvaluationError::InconsistentCircularCurve);
    }
    let dot = cosine_in * cosine_out + sine_in * sine_out;
    let cosine_sum = cosine_in + cosine_out;
    let (tangent_length, expected_length, sine_turn) = if grade_delta.is_finite() {
        let delta = grade_delta.abs();
        // |sin(theta_out - theta_in)| = |delta| / (|n_in| |n_out|).
        let sine_turn = scaled_ratio(&[delta], &[incoming_norm, outgoing_norm]);
        if dot >= 0.0 {
            (
                scaled_ratio(&[radius, delta], &[incoming_norm, outgoing_norm, 1.0 + dot]),
                scaled_ratio(
                    &[radius, delta, cosine_sum],
                    &[incoming_norm, outgoing_norm, 1.0 + dot],
                ),
                sine_turn,
            )
        } else {
            (
                scaled_ratio(&[radius, 1.0 - dot, incoming_norm, outgoing_norm], &[delta]),
                scaled_ratio(
                    &[radius, 1.0 - dot, incoming_norm, outgoing_norm, cosine_sum],
                    &[delta],
                ),
                sine_turn,
            )
        }
    } else {
        let cross = cosine_in * sine_out - sine_in * cosine_out;
        if cross == 0.0 {
            return Err(LandXmlProfileEvaluationError::InconsistentCircularCurve);
        }
        if dot >= 0.0 {
            (
                scaled_ratio(&[radius, cross.abs()], &[1.0 + dot]),
                scaled_ratio(&[radius, cross.abs(), cosine_sum], &[1.0 + dot]),
                cross.abs(),
            )
        } else {
            (
                scaled_ratio(&[radius, 1.0 - dot], &[cross.abs()]),
                scaled_ratio(&[radius, 1.0 - dot, cosine_sum], &[cross.abs()]),
                cross.abs(),
            )
        }
    };
    // sin(theta_out) - sin(theta_in) = tan(delta / 2) *
    // (cos(theta_in) + cos(theta_out)). This stays finite for both nearly
    // parallel steep grades and nearly opposing vertical tangents.
    //
    // Radius and grades fix the curve; the declared length only confirms
    // them. Producers write either that horizontal length or the arc length
    // R * |theta_out - theta_in| (3D-Win does), rounded to a few decimals, so
    // either is accepted under the `declares_length` policy
    // (EDGE-LXMATH-10, #7693; #7754). The tolerance is scale-free: no absolute
    // floor, so a curve authored at any magnitude, down to subnormal spans, is
    // checked at its own scale, and never tighter than 32 ULP. The evaluator
    // sees neither the document's unit nor the written text, so the policy
    // is relative; packages/create applies the same rule.
    let arc_length = scaled_ratio(&[radius, sine_turn.atan2(dot)], &[]);
    if !expected_length.is_finite()
        || !(declares_length(length, expected_length) || declares_length(length, arc_length))
    {
        return Err(LandXmlProfileEvaluationError::InconsistentCircularCurve);
    }
    let curvature = grade_delta.signum() / radius;
    let start_tangent = scaled_ratio(&[tangent_length, cosine_in], &[]);
    let end_tangent = scaled_ratio(&[tangent_length, cosine_out], &[]);
    if !tangent_length.is_finite()
        || !start_tangent.is_finite()
        || !end_tangent.is_finite()
        || start_tangent <= 0.0
        || end_tangent <= 0.0
    {
        return Err(LandXmlProfileEvaluationError::InconsistentCircularCurve);
    }
    Ok(CircularGeometry {
        radius,
        incoming_grade,
        curvature,
        sine_in,
        cosine_in,
        start_tangent,
        end_tangent,
    })
}

/// Policy for a `CircCurve`'s declared length against the arc or horizontal
/// length its radius and grades give (#7754). Agreement is
/// `max(1e-6 * L, min(5e-4 source units, 2e-4 * L), 32 ULP)`: the 1e-6
/// relative base is the shared length tolerance; the second term admits a
/// length written to three decimals (half a unit of the third decimal) but
/// is capped at 2e-4 of L so short or tiny curves stay checked at their own
/// scale; a centimetre of disagreement on a 50 m curve is still refused. The
/// evaluator sees neither the written text nor the unit, so the floor is in
/// source units; `packages/create` applies the same rule with the floor
/// scaled to metres. Pinned by `tests/fixtures/circ-curve-length-vectors.json`
/// on both sides.
pub(crate) const CIRCULAR_LENGTH_ROUNDING_FLOOR: f64 = 5e-4;
pub(crate) const CIRCULAR_LENGTH_ROUNDING_CAP: f64 = 2e-4;

fn declares_length(declared: f64, computed: f64) -> bool {
    let scale = declared.max(computed);
    let rounding = CIRCULAR_LENGTH_ROUNDING_FLOOR.min(scale * CIRCULAR_LENGTH_ROUNDING_CAP);
    let tolerance = (scale * crate::numeric::RELATIVE_LENGTH_TOLERANCE)
        .max(rounding)
        .max(32.0 * ulp(scale));
    computed.is_finite() && tolerance.is_finite() && (declared - computed).abs() <= tolerance
}

fn ulp(value: f64) -> f64 {
    let magnitude = value.abs();
    let gap = magnitude.next_up() - magnitude;
    if gap.is_finite() && gap > 0.0 {
        gap
    } else {
        f64::from_bits(1)
    }
}

fn scaled_ratio(numerators: &[f64], denominators: &[f64]) -> f64 {
    let mut mantissa = 1.0;
    let mut exponent = 0_i32;
    let mut negative = false;
    for value in numerators {
        negative ^= value.is_sign_negative();
        let (part, power) = binary_parts(*value);
        mantissa *= part;
        exponent += power;
    }
    for value in denominators {
        negative ^= value.is_sign_negative();
        let (part, power) = binary_parts(*value);
        mantissa /= part;
        exponent -= power;
    }
    let magnitude = scale_binary(mantissa, exponent);
    if negative {
        -magnitude
    } else {
        magnitude
    }
}

fn scale_binary(mut mantissa: f64, mut exponent: i32) -> f64 {
    while exponent > 1023 {
        mantissa *= 2.0_f64.powi(1023);
        exponent -= 1023;
        if !mantissa.is_finite() {
            return mantissa;
        }
    }
    while exponent < -1022 {
        mantissa *= 2.0_f64.powi(-1022);
        exponent += 1022;
        if mantissa == 0.0 {
            return 0.0;
        }
    }
    mantissa * 2.0_f64.powi(exponent)
}

fn binary_parts(value: f64) -> (f64, i32) {
    let magnitude = value.abs();
    // Zero, infinity and NaN carry no finite exponent: returning them as the
    // mantissa keeps IEEE semantics instead of decoding the all-ones exponent
    // of `Inf`/`NaN` as a finite `2^1024` scale.
    if magnitude == 0.0 || !magnitude.is_finite() {
        return (magnitude, 0);
    }
    let bits = magnitude.to_bits();
    let raw_exponent = ((bits >> 52) & 0x7ff) as i32;
    let fraction = bits & ((1_u64 << 52) - 1);
    if raw_exponent == 0 {
        let (mantissa, exponent) = binary_parts(magnitude * 4_503_599_627_370_496.0);
        (mantissa, exponent - 52)
    } else {
        (
            f64::from_bits((1023_u64 << 52) | fraction),
            raw_exponent - 1023,
        )
    }
}

/// Rise from a curve start, retaining the local sine delta as a separate term.
pub(crate) fn circular_rise(
    geometry: &CircularGeometry,
    horizontal_distance: f64,
) -> Result<f64, LandXmlProfileEvaluationError> {
    if !horizontal_distance.is_finite() {
        return Err(LandXmlProfileEvaluationError::NonFiniteEvaluation);
    }
    let u = geometry.curvature.signum()
        * scaled_ratio(
            &[horizontal_distance],
            &[geometry.radius, geometry.cosine_in],
        );
    let linear = signed_scaled_product(geometry.incoming_grade, u);
    let quadratic = scaled_ratio(&[u, u], &[]);
    let root = 1.0 - linear - linear - quadratic;
    if !u.is_finite() || root < -1.0e-12 {
        return Err(LandXmlProfileEvaluationError::InconsistentCircularCurve);
    }
    let rise = if root.is_finite() {
        // Keep the compensating factors in one exponent-aware ratio. In
        // particular, `horizontal_distance / cosine_in` can overflow while
        // its product with the local sine delta remains finite.
        scaled_ratio(
            &[
                horizontal_distance,
                2.0 * geometry.sine_in + geometry.cosine_in * u,
            ],
            &[geometry.cosine_in, 1.0 + root.max(0.0).sqrt()],
        )
    } else {
        // Near a vertical incoming tangent, `cos(theta) / cosine_in` is not
        // representable even though the circle itself is. Work in the unit
        // tangent coordinates instead: q is the outgoing sine after the
        // separately-represented k*dx increment, and the rationalized rise
        // avoids subtracting the two nearly equal cosines.
        let delta_sine =
            geometry.curvature.signum() * scaled_ratio(&[horizontal_distance], &[geometry.radius]);
        let sine_out = geometry.sine_in + delta_sine;
        if !delta_sine.is_finite() || !sine_out.is_finite() || sine_out.abs() > 1.0 {
            return Err(LandXmlProfileEvaluationError::InconsistentCircularCurve);
        }
        let cosine_out = ((1.0 - sine_out.abs()) * (1.0 + sine_out.abs())).sqrt();
        scaled_ratio(
            &[horizontal_distance, geometry.sine_in + sine_out],
            &[geometry.cosine_in + cosine_out],
        )
    };
    if rise.is_finite() {
        Ok(rise)
    } else {
        Err(LandXmlProfileEvaluationError::NonFiniteEvaluation)
    }
}

fn signed_scaled_product(left: f64, right: f64) -> f64 {
    left.signum() * right.signum() * scaled_ratio(&[left.abs(), right.abs()], &[])
}

#[cfg(test)]
mod tests {
    use super::{circular_geometry, circular_rise, scale_binary, scaled_ratio, CircularGeometry,
        CIRCULAR_LENGTH_ROUNDING_CAP, CIRCULAR_LENGTH_ROUNDING_FLOOR,
    };
    use crate::LandXmlProfileEvaluationError;

    /// #14048: `Inf`/`NaN` have no finite binary exponent.
    #[test]
    fn scaled_ratio_keeps_non_finite_factors_non_finite() {
        assert_eq!(scaled_ratio(&[f64::INFINITY], &[2.0]), f64::INFINITY);
        assert!(scaled_ratio(&[f64::NAN], &[2.0]).is_nan());
        assert_eq!(scaled_ratio(&[3.0], &[f64::INFINITY]), 0.0);
        let sine = std::f64::consts::FRAC_1_SQRT_2;
        let geometry = CircularGeometry {
            radius: f64::MAX * sine,
            incoming_grade: -1.0,
            curvature: 1.0,
            sine_in: -sine,
            cosine_in: sine,
            start_tangent: 1.0,
            end_tangent: 1.0,
        };
        assert!(matches!(
            circular_rise(&geometry, f64::INFINITY),
            Err(LandXmlProfileEvaluationError::NonFiniteEvaluation)
        ));
    }

    /// #7754: the vectors `packages/create` reads too, so the two evaluators
    /// share one declared-length policy.
    #[test]
    fn circ_curve_declared_length_matches_the_shared_vectors() {
        let doc: serde_json::Value = serde_json::from_str(include_str!(
            "../tests/fixtures/circ-curve-length-vectors.json"
        ))
        .expect("vectors parse");
        assert_eq!(
            doc["roundingFloor"].as_f64(),
            Some(CIRCULAR_LENGTH_ROUNDING_FLOOR)
        );
        assert_eq!(
            doc["roundingCap"].as_f64(),
            Some(CIRCULAR_LENGTH_ROUNDING_CAP)
        );
        let vectors = doc["vectors"].as_array().expect("vectors");
        assert!(vectors.len() >= 8);
        for v in vectors {
            let num = |k: &str| v[k].as_f64().expect(k);
            let result = circular_geometry(
                num("gradeIn"),
                num("gradeOut"),
                Some(num("length")),
                Some(num("radius")),
            );
            assert_eq!(
                result.is_ok(),
                v["accepted"].as_bool().expect("accepted"),
                "{}",
                v["label"]
            );
        }
    }

    #[test]
    fn scale_binary_preserves_normal_and_subnormal_exponents() {
        for exponent in [-1022, -1023, -1050, -1074] {
            let value = scale_binary(1.0, exponent);
            assert!(
                value.is_finite() && value > 0.0,
                "2^{exponent} must survive"
            );
        }
        assert_eq!(scale_binary(1.0, -1074).to_bits(), 1);
        assert_eq!(scale_binary(1.0, -1075), 0.0);
        assert!(scale_binary(1.0, 1023).is_finite());
        assert!(scale_binary(2.0, 1023).is_infinite());
    }

    #[test]
    fn scaled_ratio_delays_underflow_until_the_final_result() {
        let min = scaled_ratio(&[1.0, 2.0_f64.powi(-1022)], &[2.0_f64.powi(52)]);
        assert_eq!(min.to_bits(), 1);
        let negative = scale_binary(-1.5, -1074);
        assert!(negative.is_sign_negative());
    }

    #[test]
    fn scaled_ratio_preserves_factor_signs_including_negative_zero() {
        assert_eq!(scaled_ratio(&[-6.0], &[2.0]), -3.0);
        assert_eq!(scaled_ratio(&[6.0], &[-2.0]), -3.0);
        assert_eq!(scaled_ratio(&[-6.0], &[-2.0]), 3.0);
        assert!(scaled_ratio(&[-0.0], &[2.0]).is_sign_negative());
        assert!(scaled_ratio(&[0.0], &[-2.0]).is_sign_negative());
    }
}
