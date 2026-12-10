// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Corner mitres of a surface-curve sweep along a polyline (#13107).
use super::super::super::disk::MAX_MITRE_STRETCH;
use crate::math::tol::{ANGLE_EPS, CURVE_JUNCTION_EPS, DIRECTION_MIN_LEN};
use crate::{Point3, Vector3};

/// The mitre at one polyline vertex.
#[derive(Debug, Clone, Copy)]
pub(super) struct Mitre {
    /// The bisector of the two legs, the normal of the mitre plane.
    pub(super) tangent: Vector3<f64>,
    /// The unit direction in the mitre plane, within the plane of the turn,
    /// that the section stretches along.
    across: Vector3<f64>,
    /// 1 / cos(half the turn): how far the section stretches along `across`.
    stretch: f64,
    /// The unit directions of the leg into and out of the corner.
    legs: [Vector3<f64>; 2],
}

impl Mitre {
    /// The Axis1 both legs' frames (`axis1_along` a leg) take, turned about
    /// the turn's axis onto the mitre plane. Stretched, that frame places each
    /// leg's own section as the mitre plane cuts it. `None` when a leg has no
    /// Axis1 or the two disagree: no one section then meets both legs.
    pub(super) fn legs_axis1(
        &self,
        axis1_along: impl Fn(&Vector3<f64>) -> Option<Vector3<f64>>,
    ) -> Option<Vector3<f64>> {
        let turned = |leg: &Vector3<f64>| {
            let axis1 = axis1_along(leg)?;
            let turn = leg.cross(&self.tangent);
            let (sin, cos) = (turn.norm(), leg.dot(&self.tangent));
            let k = turn.try_normalize(DIRECTION_MIN_LEN)?;
            Some(axis1 * cos + k.cross(&axis1) * sin + k * (k.dot(&axis1) * (1.0 - cos)))
        };
        let [incoming, outgoing] = self.legs.each_ref().map(turned);
        let (incoming, outgoing) = (incoming?, outgoing?);
        ((incoming - outgoing).norm() < ANGLE_EPS).then_some(incoming)
    }

    /// `axis` of a section frame in the mitre plane, stretched along `across`.
    pub(super) fn stretched(&self, axis: Vector3<f64>) -> Vector3<f64> {
        axis + self.across * (self.across.dot(&axis) * (self.stretch - 1.0))
    }
}

/// The mitre at each vertex of a polyline directrix, as IfcOpenShell builds
/// these solids. Each leg sweeps the section square to itself; at a corner
/// both legs end on the plane that bisects the turn, where the section is
/// turned onto that plane and stretched by 1 / cos(half the turn) across it.
/// Without the stretch every corner narrows the solid, and a leg sampled only
/// at its two corners is narrowed along its whole length (#13107).
///
/// `None` at an open end and at a vertex with no turn. Also `None`, keeping
/// the unmitred section, where the mitre would fold back: a turn sharper than
/// about 151° (a stretch past [`MAX_MITRE_STRETCH`]), or a section `reach`
/// (its furthest point from the directrix) whose mitre runs past half of
/// either leg, where it could cross the mitre at the leg's other end, as
/// `IfcSweptDiskSolid` skips its own short reversals. A closed outline
/// (last point on the first) mitres its closing vertex at both ends.
pub(super) fn corner_mitres(points: &[Point3<f64>], reach: f64) -> Vec<Option<Mitre>> {
    let n = points.len();
    let closed = closes(points);
    let leg = |j: usize| {
        let chord = points[j + 1] - points[j];
        chord.try_normalize(DIRECTION_MIN_LEN).map(|direction| (direction, chord.norm()))
    };
    let mitre = |i: usize| {
        let (incoming, before) = match i {
            0 if closed => leg(n - 2),
            0 => None,
            _ => leg(i - 1),
        }?;
        let (outgoing, after) = match i + 1 {
            end if end == n && closed => leg(0),
            end if end == n => None,
            _ => leg(i),
        }?;
        let bisector = incoming + outgoing;
        let cos_half = bisector.norm() * 0.5;
        let sin_half = (outgoing - incoming).norm() * 0.5;
        // The mitre reaches reach * tan(half the turn) along each leg.
        if cos_half * MAX_MITRE_STRETCH <= 1.0 || reach * sin_half >= 0.5 * before.min(after) * cos_half {
            return None;
        }
        let across = (outgoing - incoming).try_normalize(DIRECTION_MIN_LEN)?;
        Some(Mitre {
            tangent: bisector / (2.0 * cos_half),
            across,
            stretch: cos_half.recip(),
            legs: [incoming, outgoing],
        })
    };
    (0..n).map(mitre).collect()
}

/// The outline returns to its first point (and is more than a retraced leg).
pub(super) fn closes(points: &[Point3<f64>]) -> bool {
    let n = points.len();
    n > 3 && (points[n - 1] - points[0]).iter().all(|d| d.abs() < CURVE_JUNCTION_EPS)
}
