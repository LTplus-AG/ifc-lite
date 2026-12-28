// SPDX-License-Identifier: MPL-2.0
//! Unit tangents which cannot be recovered from an open chain of chords.
use crate::{math::tol::PARAM_EPS, Point3, Vector3};
use ifc_lite_core::IfcType;

#[derive(Debug, Clone)]
pub(super) enum SweepTangents {
    /// Gradient directrices keep their own vertical for the fallback roll.
    Evaluated(Vec<Vector3<f64>>),
    /// One station per distinct sample, including the seam just once.
    Periodic(Vec<Vector3<f64>>),
}

impl SweepTangents {
    pub(super) fn for_samples(
        kind: &IfcType,
        points: &mut Vec<Point3<f64>>,
        evaluated: Option<Vec<Vector3<f64>>>,
    ) -> Option<Self> {
        if matches!(kind, IfcType::IfcCircle | IfcType::IfcEllipse) {
            return cyclic_tangents(points).map(Self::Periodic);
        }
        evaluated.map(Self::Evaluated)
    }

    pub(super) fn vectors(&self) -> &[Vector3<f64>] {
        match self {
            Self::Evaluated(t) | Self::Periodic(t) => t,
        }
    }
}

/// The conic sampler has already resolved the units, trims and wrap. A full
/// turn repeats its first point up to trig roundoff. Measure that gap
/// relative to the chord across the seam, so a short arc or the two close
/// sides of a thin ellipse cannot close on a model-space tolerance.
#[inline(never)]
fn cyclic_tangents(points: &mut Vec<Point3<f64>>) -> Option<Vec<Vector3<f64>>> {
    if points.len() < 4 {
        return None;
    }
    let n = points.len() - 1;
    // The central difference estimates length per radian at the seam.
    let speed = (points[1] - points[n - 1]).norm() * (n as f64 / (2.0 * std::f64::consts::TAU));
    if !speed.is_finite() || speed == 0.0 || (points[n] - points[0]).norm() > speed * PARAM_EPS {
        return None;
    }

    // On either uniformly sampled conic the symmetric chord is tangent even
    // at station zero. All rotations are about the same plane normal, so
    // parallel transport around the loop returns to the first frame.
    let mut tangents = Vec::with_capacity(n);
    for i in 0..n {
        let chord = points[(i + 1) % n] - points[(i + n - 1) % n];
        let length = chord.norm();
        if !length.is_finite() || length == 0.0 {
            return None;
        }
        tangents.push(chord / length);
    }
    points.pop();
    Some(tangents)
}
