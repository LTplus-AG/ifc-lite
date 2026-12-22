// SPDX-License-Identifier: MPL-2.0

//! Separating axes for the rectangular opening fallback.
//!
//! A host vertex was rounded to f32, but the opening planes are f64. At
//! building coordinates a flush face can land several micrometres outside
//! the box (#584, ISSUE_126). Test all three families of axes with slack in
//! the units of the projection. A false separation would seal the opening.

use crate::csg::Triangle;
use crate::{Point3, Vector3};

const SAT_EPSILON: f64 = 1e-6;

/// Project a box centered at the origin onto an arbitrary axis. Keep the
/// same dot products and accumulation order for the plane and edge tests.
fn projection(half: &Vector3<f64>, axes: &[Vector3<f64>; 3], axis: &Vector3<f64>) -> f64 {
    let mut radius = 0.0;
    for i in 0..3 {
        radius += half[i] * axis.dot(&axes[i]).abs();
    }
    radius
}

fn interval(points: &[Vector3<f64>; 3], axis: &Vector3<f64>) -> (f64, f64) {
    let [a, b, c] = points.map(|v| v.dot(axis));
    (a.min(b).min(c), a.max(b).max(c))
}

pub(super) fn intersects(triangle: &Triangle, min: &Point3<f64>, max: &Point3<f64>) -> bool {
    let center = Point3::new(
        (min.x + max.x) * 0.5,
        (min.y + max.y) * 0.5,
        (min.z + max.z) * 0.5,
    );
    let half = Vector3::new(
        (max.x - min.x) * 0.5,
        (max.y - min.y) * 0.5,
        (max.z - min.z) * 0.5,
    );
    let points = [
        triangle.v0 - center,
        triangle.v1 - center,
        triangle.v2 - center,
    ];
    let [a, b, c] = points;
    let edges = [b - a, c - b, a - c];
    let axes = [Vector3::x(), Vector3::y(), Vector3::z()];

    // The three box axes each use their own coordinate scale.
    for (i, axis) in axes.iter().enumerate() {
        let (lo, hi) = interval(&points, axis);
        let slack = SAT_EPSILON.max(center[i].abs().max(half[i].abs()) * 1e-6);
        if hi < -half[i] - slack || lo > half[i] + slack {
            return false;
        }
    }

    // The triangle normal is not normalized. Both the plane offset and
    // the projected box radius scale with twice the area, so slack must too.
    let normal = edges[0].cross(&edges[2]);
    let offset = a.dot(&normal);
    let radius = projection(&half, &axes, &normal);
    // Scale by the box-plane magnitude, |center| AND |half| as on the box
    // axes: an origin-centred box has |center| ~ 0 but planes at +-|half|.
    let magnitude = (0..3).map(|i| center[i].abs().max(half[i].abs())).fold(0.0, f64::max);
    let slack = SAT_EPSILON.max(magnitude * 1e-6);
    let plane_slack = slack * normal.norm().max(1.0);
    if offset.abs() > radius + plane_slack {
        return false;
    }

    // The nine edge cross products are normalized. Skip parallel edges.
    for box_axis in &axes {
        for edge in &edges {
            let axis = box_axis.cross(edge);
            if axis.norm_squared() < 1e-10 {
                continue;
            }
            let unit = axis.normalize();
            let (lo, hi) = interval(&points, &unit);
            let radius = projection(&half, &axes, &unit);
            if hi < -radius - slack || lo > radius + slack {
                return false;
            }
        }
    }
    true
}
