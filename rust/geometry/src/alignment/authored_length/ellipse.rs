// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Exact elliptic arc lengths for bare and trimmed `IfcEllipse` curves (#15022).

use crate::{Point3, Vector3};
use ifc_lite_core::{slot, AttributeValue, DecodedEntity, EntityDecoder};
use std::f64::consts::{FRAC_PI_2, PI, TAU};

/// Positive half `(node, weight)` pairs for 8-point Gauss-Legendre quadrature on `[-1, 1]`.
const GL8: [(f64, f64); 4] = [
    (0.1834346424956498, 0.362683783378362),
    (0.525532409916329, 0.31370664587788727),
    (0.7966664774136267, 0.22238103445337448),
    (0.9602898564975363, 0.10122853629037626),
];

const MAX_ADAPTIVE_DEPTH: u32 = 20;

struct EllipseFrame {
    center: Point3<f64>,
    x_axis: Vector3<f64>,
    y_axis: Vector3<f64>,
    semi_axis1: f64,
    semi_axis2: f64,
}

/// Full perimeter of a bare `IfcEllipse`.
pub(super) fn authored_ellipse_length(curve: &DecodedEntity) -> Option<f64> {
    let (semi_axis1, semi_axis2) = ellipse_semi_axes(curve)?;
    Some(ellipse_arc_length(semi_axis1, semi_axis2, 0.0, TAU))
}

/// Arc length of an `IfcTrimmedCurve` whose `BasisCurve` is an `IfcEllipse`,
/// matching [`crate::profiles::ProfileProcessor`]'s 3D ellipse trim decoding.
pub(super) fn authored_trimmed_ellipse_length(
    trimmed: &DecodedEntity,
    basis: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Option<f64> {
    let (semi_axis1, semi_axis2) = ellipse_semi_axes(basis)?;
    let position_attr = basis.attr(slot::IfcEllipse::POSITION)?;
    let position = decoder.resolve_ref(position_attr).ok().flatten()?;
    let matrix = crate::placement::Axis2Placement::read(&position, decoder)
        .ok()?
        .matrix();
    let frame = EllipseFrame {
        center: Point3::new(matrix[(0, 3)], matrix[(1, 3)], matrix[(2, 3)]),
        x_axis: Vector3::new(matrix[(0, 0)], matrix[(1, 0)], matrix[(2, 0)]),
        y_axis: Vector3::new(matrix[(0, 1)], matrix[(1, 1)], matrix[(2, 1)]),
        semi_axis1,
        semi_axis2,
    };

    let trims = crate::trimmed_curve::TrimSelectors::read(trimmed);
    let angle_scale = decoder.plane_angle_to_radians();
    if !angle_scale.is_finite() {
        return None;
    }
    let start_angle =
        ellipse_trim_angle(trims.first, trims.cartesian, &frame, angle_scale, decoder)?
            .unwrap_or(0.0);
    let mut end_angle =
        ellipse_trim_angle(trims.second, trims.cartesian, &frame, angle_scale, decoder)?
            .unwrap_or(TAU);

    if trims.sense && end_angle < start_angle {
        end_angle += TAU;
    } else if !trims.sense && end_angle > start_angle {
        end_angle -= TAU;
    }

    Some(ellipse_arc_length(
        semi_axis1,
        semi_axis2,
        start_angle,
        end_angle,
    ))
}

fn ellipse_semi_axes(ellipse: &DecodedEntity) -> Option<(f64, f64)> {
    let semi_axis1 = ellipse
        .real_at(slot::IfcEllipse::SEMI_AXIS1)
        .filter(|r| r.is_finite() && *r > 0.0)?;
    let semi_axis2 = ellipse
        .real_at(slot::IfcEllipse::SEMI_AXIS2)
        .filter(|r| r.is_finite() && *r > 0.0)?;
    Some((semi_axis1, semi_axis2))
}

fn ellipse_trim_angle(
    attr: Option<&AttributeValue>,
    prefer_cartesian: bool,
    frame: &EllipseFrame,
    angle_scale: f64,
    decoder: &mut EntityDecoder,
) -> Option<Option<f64>> {
    let Some(list) = attr.and_then(AttributeValue::as_list) else {
        return Some(None);
    };
    let mut param: Option<f64> = None;
    let mut point: Option<Point3<f64>> = None;

    for item in list {
        if let Some(value) = item.typed_value("IFCPARAMETERVALUE") {
            let v = value.as_float().filter(|f| f.is_finite())?;
            param = Some(v);
        } else if let Some(id) = item.as_entity_ref() {
            let coords = decoder.point3(id).ok()?;
            point = Some(Point3::from(coords));
        } else if item.as_typed().is_none() && item.as_list().is_none() {
            let Some(v) = item.as_float() else {
                continue;
            };
            if !v.is_finite() {
                return None;
            }
            param = Some(v);
        }
    }

    let use_point = (prefer_cartesian && point.is_some()) || param.is_none();
    if use_point {
        let Some(p) = point else {
            return Some(None);
        };
        let d = p - frame.center;
        let lx = d.dot(&frame.x_axis);
        let ly = d.dot(&frame.y_axis);
        let angle = (ly / frame.semi_axis2).atan2(lx / frame.semi_axis1);
        return angle.is_finite().then_some(Some(angle));
    }
    let angle = param? * angle_scale;
    angle.is_finite().then_some(Some(angle))
}

/// Exact arc length of `P(t) = a cos(t) X + b sin(t) Y` as `t` sweeps
/// monotonically between `start` and `end` (radians).
pub(crate) fn ellipse_arc_length(a: f64, b: f64, start: f64, end: f64) -> f64 {
    if !(a.is_finite()
        && b.is_finite()
        && a > 0.0
        && b > 0.0
        && start.is_finite()
        && end.is_finite())
    {
        return f64::NAN;
    }
    let span = (end - start).abs();
    if span == 0.0 {
        return 0.0;
    }
    if !span.is_finite() {
        return f64::NAN;
    }
    if a == b {
        return a * span;
    }

    let scale = a.max(b);
    let na = a / scale;
    let nb = b / scale;
    let half_turns = (span / PI).floor();
    let rem = (span - half_turns * PI).max(0.0);
    let mut total = 0.0;
    if half_turns > 0.0 {
        total += half_turns * 2.0 * ellipse_quarter_agm(na.min(nb));
    }
    if rem > 0.0 {
        let lo = start.min(end).rem_euclid(PI);
        let hi = lo + rem;
        let mut prev = lo;
        for boundary in [FRAC_PI_2, PI, 3.0 * FRAC_PI_2] {
            if prev < boundary && boundary < hi {
                total += adaptive_ellipse(na, nb, prev, boundary, 0);
                prev = boundary;
            }
        }
        total += adaptive_ellipse(na, nb, prev, hi, 0);
    }
    scale * total
}

/// Evaluate local 2D position `(x, y)` and unit tangent `(tx, ty)` at arc
/// length `target` in `[0, perimeter]` along `P(t) = (a cos t, b sin t)`.
pub(crate) fn ellipse_local_sample(
    a: f64,
    b: f64,
    target: f64,
    perimeter: f64,
) -> ([f64; 2], [f64; 2]) {
    if target <= 0.0 || target >= perimeter {
        return ([a, 0.0], [0.0, 1.0]);
    }
    let theta = ellipse_angle_at_length(a, b, target, perimeter);
    let (sin_t, cos_t) = theta.sin_cos();
    let tx = -a * sin_t;
    let ty = b * cos_t;
    let max_t = tx.abs().max(ty.abs());
    let (ux, uy) = if max_t > 0.0 {
        let sx = tx / max_t;
        let sy = ty / max_t;
        let norm = (sx * sx + sy * sy).sqrt();
        (sx / norm, sy / norm)
    } else {
        (0.0, 1.0)
    };
    ([a * cos_t, b * sin_t], [ux, uy])
}

/// Invert arc length `target` in `[0, perimeter]` along the full ellipse
/// `P(t) = a cos(t) X + b sin(t) Y` (`0 <= t <= 2*pi`) via safeguarded Newton.
fn ellipse_angle_at_length(a: f64, b: f64, target: f64, perimeter: f64) -> f64 {
    if target <= 0.0 {
        return 0.0;
    }
    if target >= perimeter {
        return TAU;
    }
    if a == b {
        return target / a;
    }
    let scale = a.max(b);
    let na = a / scale;
    let nb = b / scale;
    let mut lo = 0.0;
    let mut hi = TAU;
    let mut theta = TAU * (target / perimeter);
    for _ in 0..32 {
        let current = ellipse_arc_length(a, b, 0.0, theta);
        let diff = current - target;
        if diff.abs() <= 64.0 * f64::EPSILON * perimeter {
            return theta;
        }
        if diff < 0.0 {
            lo = theta;
        } else {
            hi = theta;
        }
        let (s, c) = theta.sin_cos();
        let ax = na * s;
        let by = nb * c;
        let speed = scale * (ax * ax + by * by).sqrt();
        let next = if speed > 0.0 {
            theta - diff / speed
        } else {
            0.5 * (lo + hi)
        };
        theta = if next > lo && next < hi {
            next
        } else {
            0.5 * (lo + hi)
        };
    }
    theta
}

/// Complete quarter-perimeter `E(k)` for unit semi-major axis and semi-minor
/// axis `r` in `(0, 1]` via the arithmetic-geometric mean.
fn ellipse_quarter_agm(r: f64) -> f64 {
    if r <= f64::EPSILON {
        return 1.0;
    }
    let mut a = 1.0;
    let mut b = r;
    let mut c_sq_sum = (1.0 - r) * (1.0 + r);
    let mut power = 1.0;
    for _ in 0..32 {
        let a_next = 0.5 * (a + b);
        let b_next = (a * b).sqrt();
        let c = 0.5 * (a - b);
        power *= 2.0;
        c_sq_sum += power * c * c;
        a = a_next;
        b = b_next;
        if c <= 4.0 * f64::EPSILON * a {
            break;
        }
    }
    (FRAC_PI_2 / a) * (1.0 - 0.5 * c_sq_sum)
}

fn gl8_ellipse(na: f64, nb: f64, lo: f64, hi: f64) -> f64 {
    let mid = 0.5 * (lo + hi);
    let half = 0.5 * (hi - lo);
    let mut sum = 0.0;
    for &(node, weight) in &GL8 {
        let dx = half * node;
        let (s1, c1) = (mid - dx).sin_cos();
        let (s2, c2) = (mid + dx).sin_cos();
        let ax1 = na * s1;
        let by1 = nb * c1;
        let ax2 = na * s2;
        let by2 = nb * c2;
        sum += weight * ((ax1 * ax1 + by1 * by1).sqrt() + (ax2 * ax2 + by2 * by2).sqrt());
    }
    half * sum
}

fn adaptive_ellipse(na: f64, nb: f64, lo: f64, hi: f64, depth: u32) -> f64 {
    let whole = gl8_ellipse(na, nb, lo, hi);
    let mid = 0.5 * (lo + hi);
    let combined = gl8_ellipse(na, nb, lo, mid) + gl8_ellipse(na, nb, mid, hi);
    if depth >= MAX_ADAPTIVE_DEPTH
        || (combined - whole).abs() <= 64.0 * f64::EPSILON * combined
    {
        return combined;
    }
    adaptive_ellipse(na, nb, lo, mid, depth + 1) + adaptive_ellipse(na, nb, mid, hi, depth + 1)
}
