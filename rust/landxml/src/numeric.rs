// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The tolerance and circular-arc rules the alignment, parcel and profile
//! numerics share (#7693). Producers round coordinates and lengths to 4-8
//! decimals, often at georeferenced magnitude (~1e6), so a declared value is
//! checked against the computed one relative to its own scale. Absolute
//! epsilons stay only where they guard a division or a degenerate point.

use crate::alignment::LandXmlRotation;

/// Relative agreement required between a declared and a computed length.
pub(crate) const RELATIVE_LENGTH_TOLERANCE: f64 = 1e-6;

/// Relative agreement required between a declared radius and the
/// centre-to-endpoint distances of a circular arc.
const RELATIVE_RADIUS_TOLERANCE: f64 = 1e-7;

/// Allowed difference between a declared horizontal length and the one its
/// endpoints give, in the document's linear unit. The 1e-6 floor keeps very
/// short primitives from requiring bit-exact producer arithmetic.
pub(crate) fn declared_length_tolerance(length: f64) -> f64 {
    (length * RELATIVE_LENGTH_TOLERANCE).max(1e-6)
}

/// Whether a centre-to-endpoint distance agrees with an arc's radius.
pub(crate) fn matches_radius(distance: f64, radius: f64) -> bool {
    (distance - radius).abs() <= radius * RELATIVE_RADIUS_TOLERANCE
}

/// The LandXML `rot` token of a `Curve`.
pub(crate) fn rotation_from_token(token: &str) -> Option<LandXmlRotation> {
    match token {
        "cw" => Some(LandXmlRotation::Clockwise),
        "ccw" => Some(LandXmlRotation::CounterClockwise),
        _ => None,
    }
}

/// Whether `token` is a valid LandXML `rot` value.
pub(crate) fn is_rotation_token(token: &str) -> bool {
    rotation_from_token(token).is_some()
}

/// The signed sweep from `start` to `end` (math angles, radians) turning in
/// `rotation`, in `[0, τ)` counter-clockwise and `(-τ, 0]` clockwise. Equal
/// angles give zero; each caller decides what a coincident pair means.
pub(crate) fn signed_sweep(start: f64, end: f64, rotation: LandXmlRotation) -> f64 {
    // Each direction reduces its own difference, so a short clockwise arc is
    // never derived as `τ - (nearly τ)`, which cancels its digits (#14048).
    match rotation {
        LandXmlRotation::CounterClockwise => sweep_magnitude(end - start),
        LandXmlRotation::Clockwise => -sweep_magnitude(start - end),
    }
}

/// `delta` reduced into `[0, τ)`, always `+0.0` rather than `-0.0` so the
/// caller's sign alone sets the direction (`evaluate_curve` takes its
/// `signum`). `rem_euclid` rounds a tiny negative delta up to exactly `τ`,
/// outside its own documented range; that is a sweep of just under a full
/// turn, so it maps to the largest value below `τ`. NaN stays NaN.
fn sweep_magnitude(delta: f64) -> f64 {
    let reduced = delta.rem_euclid(std::f64::consts::TAU) + 0.0;
    if reduced >= std::f64::consts::TAU {
        std::f64::consts::TAU.next_down()
    } else {
        reduced
    }
}

/// `(northing, easting)` of the point at math `angle` on a circle.
pub(crate) fn point_on_circle(center: (f64, f64), radius: f64, angle: f64) -> (f64, f64) {
    (
        center.0 + radius * angle.sin(),
        center.1 + radius * angle.cos(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signed_sweep_turns_the_requested_way_and_partitions_the_circle() {
        for (start, end) in [(0.3, 2.2), (2.2, 0.3), (-3.0, 3.0), (1.0, 1.0 + 1e-12)] {
            let ccw = signed_sweep(start, end, LandXmlRotation::CounterClockwise);
            let cw = signed_sweep(start, end, LandXmlRotation::Clockwise);
            assert!(ccw >= 0.0 && cw <= 0.0, "{start} {end}");
            assert!(
                (ccw - cw - std::f64::consts::TAU).abs() < 1e-12,
                "{start} {end}"
            );
        }
    }

    /// #14048: a delta far below `τ`'s spacing used to round to exactly `τ`
    /// counter-clockwise and collapse to `-0.0` clockwise, losing the arc.
    #[test]
    fn signed_sweep_keeps_tiny_arcs_and_stays_in_range() {
        let (start, end) = (0.0, -1e-20);
        let ccw = signed_sweep(start, end, LandXmlRotation::CounterClockwise);
        assert!((0.0..std::f64::consts::TAU).contains(&ccw), "{ccw}");
        assert_eq!(ccw, std::f64::consts::TAU.next_down());
        assert_eq!(signed_sweep(start, end, LandXmlRotation::Clockwise), -1e-20);
        assert_eq!(
            signed_sweep(end, start, LandXmlRotation::CounterClockwise),
            1e-20
        );
    }

    /// #14048: a zero sweep keeps the rotation's sign even from signed-zero
    /// angles, and a NaN angle is not turned into a near-full sweep.
    #[test]
    fn signed_sweep_zero_keeps_rotation_sign_and_nan_propagates() {
        for (start, end) in [(-0.0, 0.0), (0.0, -0.0), (0.0, 0.0), (-0.0, -0.0)] {
            let ccw = signed_sweep(start, end, LandXmlRotation::CounterClockwise);
            let cw = signed_sweep(start, end, LandXmlRotation::Clockwise);
            assert!(ccw == 0.0 && ccw.is_sign_positive(), "{start} {end}");
            assert!(cw == 0.0 && cw.is_sign_negative(), "{start} {end}");
        }
        assert!(signed_sweep(f64::NAN, 1.0, LandXmlRotation::CounterClockwise).is_nan());
        assert!(signed_sweep(1.0, f64::NAN, LandXmlRotation::Clockwise).is_nan());
    }

    /// #14048: a short clockwise sweep is the exact difference, not
    /// `τ - (τ - d)` with `d` rounded at `τ`'s magnitude.
    #[test]
    fn signed_sweep_short_clockwise_arc_has_no_cancellation() {
        let (start, end) = (1.0, 1.0 - 1e-12);
        assert_eq!(
            signed_sweep(start, end, LandXmlRotation::Clockwise),
            -(start - end)
        );
    }

    #[test]
    fn tolerances_are_relative_to_the_value_scale() {
        assert!(matches_radius(25.0 + 2.4e-6, 25.0));
        assert!(!matches_radius(25.0 + 2.6e-6, 25.0));
        assert!((declared_length_tolerance(1.0e4) - 1.0e-2).abs() < 1e-15);
        assert_eq!(declared_length_tolerance(0.5), 1.0e-6);
    }
}
