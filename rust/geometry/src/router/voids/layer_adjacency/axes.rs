// SPDX-License-Identifier: MPL-2.0
//! Per-part proven stacking axes, unwind-safe frame rotation guard, and
//! opening-cavity basis extraction for [`super::prove_ordered_layer_parts`]
//! (#15940).

use super::contact::mesh_ranges_in_basis;
use super::{BASE_CONTACT_TOL_M, COS_ALIGN, MAX_CONTACT_TOL_M};
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::router::voids::geom::is_axis_aligned_direction;
use crate::router::voids::CutterKind;
use crate::{Point3, Vector3};
use std::cell::Cell;

/// Up to three distinct orthonormal unit axes (in the current execution frame)
/// along which one host part was proven to belong to a strict ordered
/// face-to-face layer chain at every opening relevant to it.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct ProvenAxes {
    axes: [Vector3<f64>; 3],
    len: u8,
}

impl ProvenAxes {
    pub(crate) fn is_empty(&self) -> bool {
        self.len == 0
    }

    #[cfg(test)]
    pub(crate) fn from_axis(axis: Vector3<f64>) -> Self {
        let mut out = Self::default();
        out.push(axis);
        out
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(crate) fn push(&mut self, axis: Vector3<f64>) {
        if self.contains_axis(axis) || usize::from(self.len) >= 3 {
            return;
        }
        self.axes[usize::from(self.len)] = axis;
        self.len += 1;
    }

    pub(crate) fn contains_axis(&self, dir: Vector3<f64>) -> bool {
        self.axes[..usize::from(self.len)]
            .iter()
            .any(|a| a.dot(&dir).abs() >= COS_ALIGN)
    }

    pub(crate) fn aligned_with_cardinal(&self, axis: usize) -> bool {
        self.axes[..usize::from(self.len)]
            .iter()
            .any(|a| a[axis].abs() >= COS_ALIGN)
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(crate) fn in_frame(&self, frame: &[Vector3<f64>; 3]) -> Self {
        let mut out = Self::default();
        for a in &self.axes[..usize::from(self.len)] {
            out.axes[usize::from(out.len)] =
                Vector3::new(a.dot(&frame[0]), a.dot(&frame[1]), a.dot(&frame[2]));
            out.len += 1;
        }
        out
    }
}

/// Restores an [`Execution`](crate::program::openings::execute::Execution)'s
/// proven layer axes when a rotated frame scope exits or unwinds.
pub(crate) struct LayerFrameGuard<'a> {
    slot: &'a Cell<ProvenAxes>,
    previous: ProvenAxes,
}

impl<'a> LayerFrameGuard<'a> {
    pub(crate) fn enter(slot: &'a Cell<ProvenAxes>, frame: &[Vector3<f64>; 3]) -> Self {
        let previous = slot.get();
        slot.set(previous.in_frame(frame));
        Self { slot, previous }
    }
}

impl Drop for LayerFrameGuard<'_> {
    fn drop(&mut self) {
        self.slot.set(self.previous);
    }
}

#[derive(Clone, Copy)]
pub(super) struct OpeningCavity {
    pub(super) u: Vector3<f64>,
    pub(super) v: Vector3<f64>,
    pub(super) d: Vector3<f64>,
    pub(super) u_range: (f64, f64),
    pub(super) v_range: (f64, f64),
    pub(super) d_range: (f64, f64),
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn extract_opening_cavity_sets(
    openings: &[CutterKind],
) -> Option<Vec<(Vector3<f64>, Vec<OpeningCavity>)>> {
    let mut base_axes: Vec<[Vector3<f64>; 3]> = Vec::new();
    match openings.first()? {
        CutterKind::Rectangular(min, max, Some(dir)) => {
            if !min.iter().all(|x| x.is_finite())
                || !max.iter().all(|x| x.is_finite())
                || !dir.iter().all(|x| x.is_finite())
                || !is_axis_aligned_direction(dir)
            {
                return None;
            }
            base_axes.push(canonical_axis_basis(dir.iamax()));
        }
        CutterKind::DiagonalRectangular(_, frame) => {
            let (d, a, b) = (unit_vec(frame.depth)?, unit_vec(frame.cross_a)?, unit_vec(frame.cross_b)?);
            if a.dot(&b).abs() > 1.0e-3 || a.dot(&d).abs() > 1.0e-3 || b.dot(&d).abs() > 1.0e-3 {
                return None;
            }
            base_axes.push(make_right_handed(a, b, d));
            if !frame.depth_is_authored {
                base_axes.push(make_right_handed(b, d, a));
                base_axes.push(make_right_handed(d, a, b));
            }
        }
        _ => return None,
    }

    let mut sets = Vec::new();
    for basis in base_axes {
        let mut cavities = Vec::with_capacity(openings.len());
        let mut ok = true;
        for op in openings {
            let Some(cav) = opening_cavity_aligned(op, basis[2]) else {
                ok = false;
                break;
            };
            cavities.push(cav);
        }
        if ok && !cavities.is_empty() {
            sets.push((basis[2], cavities));
        }
    }
    (!sets.is_empty()).then_some(sets)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn contact_tol_for(c: &OpeningCavity) -> f64 {
    let mag = [c.u_range.0, c.u_range.1, c.v_range.0, c.v_range.1, c.d_range.0, c.d_range.1]
        .into_iter()
        .fold(1.0_f64, |acc, x| acc.max(x.abs()));
    (4.0 * f64::from(f32::EPSILON) * mag).max(BASE_CONTACT_TOL_M).min(MAX_CONTACT_TOL_M)
}

fn canonical_axis_basis(d_axis: usize) -> [Vector3<f64>; 3] {
    match d_axis {
        0 => [Vector3::y(), Vector3::z(), Vector3::x()],
        1 => [Vector3::z(), Vector3::x(), Vector3::y()],
        _ => [Vector3::x(), Vector3::y(), Vector3::z()],
    }
}

fn make_right_handed(u: Vector3<f64>, v: Vector3<f64>, d: Vector3<f64>) -> [Vector3<f64>; 3] {
    if u.cross(&v).dot(&d) < 0.0 { [u, -v, d] } else { [u, v, d] }
}

fn unit_vec(v: Vector3<f64>) -> Option<Vector3<f64>> {
    v.iter().all(|x| x.is_finite()).then(|| v.try_normalize(1.0e-12)).flatten()
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn opening_cavity_aligned(op: &CutterKind, d_canon: Vector3<f64>) -> Option<OpeningCavity> {
    match op {
        CutterKind::Rectangular(min, max, Some(dir)) => {
            if !min.iter().all(|x| x.is_finite())
                || !max.iter().all(|x| x.is_finite())
                || !dir.iter().all(|x| x.is_finite())
                || !is_axis_aligned_direction(dir)
            {
                return None;
            }
            let [u, v, d] = canonical_axis_basis(dir.iamax());
            let dot_d = d.dot(&d_canon);
            if dot_d.abs() < COS_ALIGN {
                return None;
            }
            let [u, v, d] = if dot_d < 0.0 { [u, -v, -d] } else { [u, v, d] };
            let (u_range, v_range, d_range) = box_ranges_in_basis(min, max, u, v, d);
            validate_cavity(OpeningCavity { u, v, d, u_range, v_range, d_range })
        }
        CutterKind::DiagonalRectangular(mesh, frame) => {
            if mesh.positions.len() < 9
                || !mesh.origin.iter().all(|x| x.is_finite())
                || !mesh.positions.iter().all(|x| x.is_finite())
            {
                return None;
            }
            let cands = [
                (unit_vec(frame.cross_a)?, unit_vec(frame.cross_b)?, unit_vec(frame.depth)?),
                (unit_vec(frame.cross_b)?, unit_vec(frame.depth)?, unit_vec(frame.cross_a)?),
                (unit_vec(frame.depth)?, unit_vec(frame.cross_a)?, unit_vec(frame.cross_b)?),
            ];
            let (u0, v0, d0) = if frame.depth_is_authored {
                cands[0]
            } else {
                cands.into_iter().find(|(_, _, d)| d.dot(&d_canon).abs() >= COS_ALIGN)?
            };
            let dot_d = d0.dot(&d_canon);
            if dot_d.abs() < COS_ALIGN {
                return None;
            }
            let [u, v, d] = make_right_handed(u0, v0, if dot_d < 0.0 { -d0 } else { d0 });
            let (u_range, v_range, d_range) = mesh_ranges_in_basis(mesh, u, v, d);
            validate_cavity(OpeningCavity { u, v, d, u_range, v_range, d_range })
        }
        _ => None,
    }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn box_ranges_in_basis(
    min: &Point3<f64>,
    max: &Point3<f64>,
    u: Vector3<f64>,
    v: Vector3<f64>,
    d: Vector3<f64>,
) -> ((f64, f64), (f64, f64), (f64, f64)) {
    let range = |axis: Vector3<f64>| {
        (0..3).fold((0.0_f64, 0.0_f64), |(lo, hi), k| {
            let (a, b) = (axis[k] * min[k], axis[k] * max[k]);
            (lo + a.min(b), hi + a.max(b))
        })
    };
    (range(u), range(v), range(d))
}

fn validate_cavity(c: OpeningCavity) -> Option<OpeningCavity> {
    [c.u_range.1 - c.u_range.0, c.v_range.1 - c.v_range.0, c.d_range.1 - c.d_range.0]
        .iter()
        .all(|&s| s.is_finite() && s > 2.0 * SNAP_GRID)
        .then_some(c)
}
