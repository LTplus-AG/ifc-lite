// SPDX-License-Identifier: MPL-2.0
//! Where a shared shape stands, and whether a mesh really is a copy of it.
//!
//! The matrix comes from the f64 placement of each copy and the shape's own
//! coordinates. No copy serves as a template for the others, so hiding one
//! changes nothing for the rest.

use ifc_lite_geometry::math::{frame, mat4};
use ifc_lite_geometry::InstanceMeta;
use ifc_lite_processing::MeshCoordinateSpace;

use super::matrix::{baked_basis_yup, compose_world_meta};

/// From the native placement frame (IFC axes, before the model offset) to the
/// frame the vertices are baked in, turned to Y-up.
pub(super) struct BakedFrame([f64; 16]);

/// Where a copy stands. The matrix only turns, moves and mirrors; a scaled copy
/// is a shape of its own, shared by the copies with the same scale.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Placement {
    pub(super) matrix: [f64; 16],
    /// Applied to the shape itself. Exactly 1 for a copy at its own size.
    pub(super) scale: f32,
}

/// A mesh as the pipeline hands it out: IFC axes, positions relative to `origin`.
#[derive(Clone, Copy)]
pub(super) struct Triangles<'a> {
    pub(super) positions: &'a [f32],
    pub(super) normals: &'a [f32],
    pub(super) indices: &'a [u32],
    pub(super) origin: [f64; 3],
}

impl BakedFrame {
    pub(super) fn new(space: MeshCoordinateSpace, rtc: [f64; 3], site: Option<&[f64]>) -> Self {
        Self(baked_basis_yup(space, rtc, site))
    }

    /// From the shape's Y-up coordinates to its place (row-major), or `None`
    /// for a sheared or unevenly scaled copy, which gets its own triangles.
    pub(super) fn placement(&self, meta: &InstanceMeta) -> Option<Placement> {
        if !meta.instanceable || meta.canonical_transform.is_some() {
            return None;
        }
        self.placement_of(&compose_world_meta(meta))
    }

    /// [`Self::placement`] from a composed world placement (native, row-major).
    pub(super) fn placement_of(&self, world: &[f64; 16]) -> Option<Placement> {
        let mut matrix = mat4::mul(&mat4::mul(&self.0, world), &frame::YUP_TO_ZUP);
        let scale = even_scale(&matrix)?;
        if (scale - 1.0).abs() <= SCALE_TOL {
            return Some(Placement { matrix, scale: 1.0 });
        }
        // Turning leaves noise in the last f64 digits; f32 gives equal scales
        // one key. What the rounding drops stays in the matrix.
        let scale = scale as f32;
        for row in 0..3 {
            for column in 0..3 {
                matrix[row * 4 + column] /= scale as f64;
            }
        }
        Some(Placement { matrix, scale })
    }
}

const SCALE_TOL: f64 = 1e-6;

/// The one length of three columns at right angles; a mirror passes.
fn even_scale(m: &[f64; 16]) -> Option<f64> {
    let dot = |a: usize, b: usize| (0..3).map(|r| m[r * 4 + a] * m[r * 4 + b]).sum::<f64>();
    let len = dot(0, 0);
    let even = len.is_finite()
        && len > 0.0
        && [dot(1, 1) - len, dot(2, 2) - len, dot(0, 1), dot(0, 2), dot(1, 2)]
            .iter()
            .all(|d| d.abs() <= SCALE_TOL * len);
    even.then(|| len.sqrt())
}

/// Whether `placed` is `source` scaled and moved by `placement`, corner for corner.
///
/// Two copies of one mapped item can differ (one of them clipped, say), and
/// then sharing would show the wrong shape. The comparison is by triangle
/// corner, so a different weld of the same triangles still counts as equal.
/// Allowed distance: what storing both sides in f32 can lose.
pub(super) fn is_copy(source: Triangles<'_>, placed: Triangles<'_>, placement: &Placement) -> bool {
    if source.indices.len() != placed.indices.len() {
        return false;
    }
    let (matrix, scale) = (&placement.matrix, placement.scale as f64);
    let reach = |t: Triangles<'_>| t.positions.iter().fold(0.0f32, |a, p| a.max(p.abs())) as f64;
    // Half a step per stored coordinate, twice over for the three axes and for
    // meshing steps that already worked in f32.
    let tol = 4.0 * f32::EPSILON as f64 * (reach(source) * scale + reach(placed)).max(1e-3);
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
        let moved = mat4::transform_point(matrix, std::array::from_fn(|k| (a[k] + from[k]) * scale));
        let turned = mat4::transform_vector(matrix, na);
        Some((0..3).all(|k| {
            (moved[k] - (b[k] + to[k])).abs() <= tol && (turned[k] - nb[k]).abs() <= 1e-3
        }))
    };
    (0..source.indices.len()).all(|i| same(i) == Some(true))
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
