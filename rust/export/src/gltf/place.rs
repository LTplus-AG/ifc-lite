// SPDX-License-Identifier: MPL-2.0
//! Where a shared shape stands, and whether a mesh really is a copy of it.
//!
//! The matrix comes from the f64 placement of each copy and the shape's own
//! coordinates. No copy serves as a template for the others, so hiding one
//! changes nothing for the rest.

use ifc_lite_geometry::math::{frame, mat4, tol};
use ifc_lite_geometry::InstanceMeta;
use ifc_lite_processing::MeshCoordinateSpace;

use super::matrix::{baked_basis_yup, compose_world_meta};

/// From the native placement frame (IFC axes, before the model offset) to the
/// frame the vertices are baked in, turned to Y-up.
pub(super) struct BakedFrame([f64; 16]);

/// Where a copy stands. The matrix turns, moves, mirrors and scales along the
/// shape's own axes, so one shape serves copies of every size.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Placement {
    pub(super) matrix: [f64; 16],
}

/// A mesh as the pipeline hands it out: IFC axes, positions relative to `origin`.
#[derive(Clone, Copy)]
pub(super) struct Triangles<'a> {
    pub(super) positions: &'a [f32],
    pub(super) normals: &'a [f32],
    pub(super) indices: &'a [u32],
    pub(super) origin: [f64; 3],
}

impl Placement {
    /// Of a shape whose vertex `v` (IFC axes) stands at
    /// `matrix * (scale * (origin + v))` in the baked frame. Nothing is rounded
    /// here, and `origin` may be any point.
    pub(super) fn of_use(matrix: &[f64; 16], scale: [f64; 3], origin: [f64; 3]) -> Self {
        let mut m = *matrix;
        for row in m.chunks_exact_mut(4) {
            (0..3).for_each(|k| row[k] *= scale[k]);
            row[3] += (0..3).map(|k| row[k] * origin[k]).sum::<f64>();
        }
        // The last row of a placement is 0 0 0 1 and stays so.
        Self { matrix: mat4::mul(&mat4::mul(&frame::ZUP_TO_YUP, &m), &frame::YUP_TO_ZUP) }
    }
}

impl BakedFrame {
    pub(super) fn new(space: MeshCoordinateSpace, rtc: [f64; 3], site: Option<&[f64]>) -> Self {
        Self(baked_basis_yup(space, rtc, site))
    }

    /// From the shape's Y-up coordinates to its place (row-major), or `None`
    /// for a sheared copy, which gets its own triangles.
    ///
    /// A copy under several mappings was rounded to f32 once per level, and
    /// only the product of the levels is known here. [`is_copy`] allows nothing
    /// extra for that: such a copy may fail and then gets its own triangles.
    pub(super) fn placement(&self, meta: &InstanceMeta) -> Option<Placement> {
        if !meta.instanceable || meta.canonical_transform.is_some() {
            return None;
        }
        self.placement_of(&compose_world_meta(meta))
    }

    /// [`Self::placement`] from a composed world placement (native, row-major).
    pub(super) fn placement_of(&self, world: &[f64; 16]) -> Option<Placement> {
        let matrix = mat4::mul(&mat4::mul(&self.0, world), &frame::YUP_TO_ZUP);
        axis_scales(&matrix)?;
        Some(Placement { matrix })
    }
}

/// Lengths of the three columns if they stand at right angles; `None` for a
/// shear or a collapsed axis. A mirror passes.
fn axis_scales(m: &[f64; 16]) -> Option<[f64; 3]> {
    const RIGHT_ANGLE: f64 = 1e-9;
    let dot = |a: usize, b: usize| (0..3).map(|r| m[r * 4 + a] * m[r * 4 + b]).sum::<f64>();
    let len: [f64; 3] = std::array::from_fn(|k| dot(k, k).sqrt());
    let upright = |a: usize, b: usize| dot(a, b).abs() <= RIGHT_ANGLE * len[a] * len[b];
    let usable = len.iter().all(|l| l.is_finite() && *l > 0.0);
    (usable && upright(0, 1) && upright(0, 2) && upright(1, 2)).then_some(len)
}

/// Whether `placed` is `source` moved by `placement`, corner for corner.
///
/// Two copies of one mapped item can differ (one of them clipped, say), and
/// then sharing would show the wrong shape. Every corner of every triangle is
/// compared in order, position and normal, so a triangle that is missing, out of
/// order or turned over fails, and a different joining of equal vertices passes.
/// Positions use the bound of the #3666 gate in `instancing::verify`.
pub(super) fn is_copy(source: Triangles<'_>, placed: Triangles<'_>, placement: &Placement) -> bool {
    if source.indices.len() != placed.indices.len() {
        return false;
    }
    let matrix = &placement.matrix;
    let Some(scales) = axis_scales(matrix) else { return false };
    // Placing a mirrored copy swaps the second and third corner of a triangle;
    // a glTF reader does the same for a node that mirrors.
    let swap = if mirrors(matrix) { [0, 2, 1] } else { [0, 1, 2] };
    let corner = |t: Triangles<'_>, values: &[f32], i: usize| -> Option<[f64; 3]> {
        let at = t.indices[i] as usize * 3;
        let v = values.get(at..at + 3)?;
        Some(frame::zup_to_yup([v[0] as f64, v[1] as f64, v[2] as f64]))
    };
    let (from, to) = (frame::zup_to_yup(source.origin), frame::zup_to_yup(placed.origin));
    let same = |i: usize| -> Option<bool> {
        let j = i / 3 * 3 + swap[i % 3];
        let (a, na) = (corner(source, source.positions, j)?, corner(source, source.normals, j)?);
        let (b, nb) = (corner(placed, placed.positions, i)?, corner(placed, placed.normals, i)?);
        let moved = mat4::transform_point(matrix, std::array::from_fn(|k| a[k] + from[k]));
        let distance = length(std::array::from_fn(|k| moved[k] - (b[k] + to[k])));
        // A normal shrinks where the shape grows; readers do the same.
        let turned = mat4::transform_vector(matrix, std::array::from_fn(|k| na[k] / (scales[k] * scales[k])));
        let size = length(turned);
        let turned = if size > 0.0 { turned.map(|c| c / size) } else { turned };
        let bend = length(std::array::from_fn(|k| turned[k] - nb[k]));
        let stored = (0..3).fold(0.0, |m: f64, k| m.max(a[k].abs() * scales[k]).max(b[k].abs()));
        let limit = (stored * tol::F32_ULP_8).max(1e-6);
        // Written so that a NaN on either side fails.
        Some(stored.is_finite() && distance <= limit && bend <= NORMAL_TOL)
    };
    (0..source.indices.len()).all(|i| same(i) == Some(true))
}

/// Joining equal vertices keeps the first of two normals up to a thousandth
/// apart per axis; a turned-over triangle is 2 away.
const NORMAL_TOL: f64 = 2e-3;

fn length(v: [f64; 3]) -> f64 {
    (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt()
}

fn mirrors(m: &[f64; 16]) -> bool {
    let at = |r, c| m_at(m, r, c);
    let minor = |a, b| at(1, a) * at(2, b) - at(1, b) * at(2, a);
    at(0, 0) * minor(1, 2) - at(0, 1) * minor(0, 2) + at(0, 2) * minor(0, 1) < 0.0
}

fn m_at(m: &[f64; 16], row: usize, column: usize) -> f64 {
    m[row * 4 + column]
}

#[cfg(test)]
#[path = "place_tests.rs"]
mod tests;
