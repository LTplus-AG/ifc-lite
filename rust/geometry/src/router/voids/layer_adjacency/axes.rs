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

    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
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

    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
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

/// Stack-allocated candidate depth axes (`0..=3`) derived from the first opening.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(super) fn extract_candidate_axes(openings: &[CutterKind]) -> ([Vector3<f64>; 3], usize) {
    let mut axes = [Vector3::zeros(); 3];
    let Some(first) = openings.first() else {
        return (axes, 0);
    };
    match first {
        CutterKind::Rectangular(min, max, Some(dir)) => {
            if !finite3(min.coords.as_slice())
                || !finite3(max.coords.as_slice())
                || !finite3(dir.as_slice())
                || !is_axis_aligned_direction(dir)
            {
                return (axes, 0);
            }
            axes[0] = canonical_axis_basis(dir.iamax())[2];
            (axes, 1)
        }
        CutterKind::DiagonalRectangular(_, frame) => {
            let (Some(d), Some(a), Some(b)) = (
                unit_vec(frame.depth),
                unit_vec(frame.cross_a),
                unit_vec(frame.cross_b),
            ) else {
                return (axes, 0);
            };
            if a.dot(&b).abs() > 1.0e-3 || a.dot(&d).abs() > 1.0e-3 || b.dot(&d).abs() > 1.0e-3 {
                return (axes, 0);
            }
            axes[0] = d;
            if frame.depth_is_authored {
                (axes, 1)
            } else {
                axes[1] = a;
                axes[2] = b;
                (axes, 3)
            }
        }
        _ => (axes, 0),
    }
}

/// Populate `out` with every opening aligned to `d_canon`; returns `false` if any
/// opening cannot be represented along `d_canon`.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(super) fn fill_opening_cavities(
    openings: &[CutterKind],
    d_canon: Vector3<f64>,
    out: &mut Vec<OpeningCavity>,
) -> bool {
    out.clear();
    for op in openings {
        let Some(cav) = opening_cavity_aligned(op, d_canon) else {
            return false;
        };
        out.push(cav);
    }
    !out.is_empty()
}

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(super) fn contact_tol_for(c: &OpeningCavity) -> f64 {
    let mag = 1.0_f64
        .max(c.u_range.0.abs())
        .max(c.u_range.1.abs())
        .max(c.v_range.0.abs())
        .max(c.v_range.1.abs())
        .max(c.d_range.0.abs())
        .max(c.d_range.1.abs());
    (4.0 * f64::from(f32::EPSILON) * mag).max(BASE_CONTACT_TOL_M).min(MAX_CONTACT_TOL_M)
}

fn finite3(v: &[f64]) -> bool {
    v.len() == 3 && v[0].is_finite() && v[1].is_finite() && v[2].is_finite()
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
    if !finite3(v.as_slice()) {
        return None;
    }
    let n = v.norm();
    (n > 1.0e-12).then(|| v / n)
}

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn opening_cavity_aligned(op: &CutterKind, d_canon: Vector3<f64>) -> Option<OpeningCavity> {
    match op {
        CutterKind::Rectangular(min, max, Some(dir)) => {
            if !finite3(min.coords.as_slice())
                || !finite3(max.coords.as_slice())
                || !finite3(dir.as_slice())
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
                || !finite3(&mesh.origin)
                || !mesh.positions.iter().all(|x| x.is_finite())
            {
                return None;
            }
            let (a, b, d) = (
                unit_vec(frame.cross_a)?,
                unit_vec(frame.cross_b)?,
                unit_vec(frame.depth)?,
            );
            let (u0, v0, d0) = if frame.depth_is_authored || d.dot(&d_canon).abs() >= COS_ALIGN {
                (a, b, d)
            } else if a.dot(&d_canon).abs() >= COS_ALIGN {
                (b, d, a)
            } else if b.dot(&d_canon).abs() >= COS_ALIGN {
                (d, a, b)
            } else {
                return None;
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

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn box_ranges_in_basis(
    min: &Point3<f64>,
    max: &Point3<f64>,
    u: Vector3<f64>,
    v: Vector3<f64>,
    d: Vector3<f64>,
) -> ((f64, f64), (f64, f64), (f64, f64)) {
    let range = |axis: Vector3<f64>| {
        let (mut lo, mut hi) = (0.0_f64, 0.0_f64);
        for k in 0..3 {
            let (a, b) = (axis[k] * min[k], axis[k] * max[k]);
            lo += a.min(b);
            hi += a.max(b);
        }
        (lo, hi)
    };
    (range(u), range(v), range(d))
}

fn validate_cavity(c: OpeningCavity) -> Option<OpeningCavity> {
    let min_span = 2.0 * SNAP_GRID;
    let su = c.u_range.1 - c.u_range.0;
    let sv = c.v_range.1 - c.v_range.0;
    let sd = c.d_range.1 - c.d_range.0;
    (su.is_finite() && su > min_span && sv.is_finite() && sv > min_span && sd.is_finite() && sd > min_span)
        .then_some(c)
}
