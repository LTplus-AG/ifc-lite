// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The wall between two sections of a loft, where its edge turns on the way.
//!
//! Such a quad is twisted: the wall is the ruled (bilinear) surface through
//! its corners, and the quad's two diagonals lie on opposite sides of it. Two
//! triangles leave the surface to one side or the other, and the volume with
//! it. Whether the errors of a solid's walls cancel or add up depends on how
//! the walls face and turn, so no choice of diagonal is right for every solid.
//!
//! Four triangles around the centre always enclose the ruled volume. Two faces
//! over the same outline (a slab's top and bottom) also stay apart wherever
//! their ruled surfaces do. That does not hold for any two faces: strongly
//! deformed ones that meet at an angle can still cross near their edge.

use nalgebra::Point3;

use crate::{math::tol, Mesh};

/// Emit `quad` as four triangles around the mean of its corners if it is
/// twisted. A planar quad is left to the caller: returns `false`, `mesh`
/// untouched.
///
/// The mean of the corners is the ruled surface's own centre, and the four
/// triangles enclose exactly the volume the ruled surface does (the mean of
/// the two diagonal splits). They use the quad's four edges unsplit, so the
/// walls beside it still meet it edge to edge.
///
/// `reverse` flips the triangles and the normal: unset, they face the side
/// from which the corners run counter-clockwise.
///
/// Planar means that the lines of the two diagonals pass each other within
/// [`tol::F32_ULP_8`] of the longer diagonal: a twist of the size that the f32
/// vertices round away. The test takes only differences, products and one
/// comparison of the f64 corners, so equal corners decide alike on every
/// target. A corner that is not finite counts as planar.
pub(crate) fn add_twisted_quad(mesh: &mut Mesh, quad: &[Point3<f64>; 4], reverse: bool) -> bool {
    let [p0, p1, p2, p3] = quad;
    let (diagonal, other) = (p2 - p0, p3 - p1);
    // Normal to both diagonals, and to the ruled surface at its centre.
    let across = diagonal.cross(&other);
    // The distance between the two lines, times `|across|`.
    let gap = (p1 - p0).dot(&across);
    let size_squared = diagonal.norm_squared().max(other.norm_squared());
    let twisted = gap * gap > tol::F32_ULP_8 * tol::F32_ULP_8 * size_squared * across.norm_squared();
    if !twisted {
        return false;
    }
    let Some(normal) = across.try_normalize(tol::NORMALIZE_NONZERO) else {
        return false;
    };
    let normal = if reverse { -normal } else { normal };
    let centre = Point3::from((p0.coords + p1.coords + p2.coords + p3.coords) / 4.0);

    let base = mesh.vertex_count() as u32;
    for corner in quad {
        mesh.add_vertex(*corner, normal);
    }
    mesh.add_vertex(centre, normal);
    for i in 0..4 {
        let (from, to) = (base + i, base + (i + 1) % 4);
        if reverse {
            mesh.add_triangle(to, from, base + 4);
        } else {
            mesh.add_triangle(from, to, base + 4);
        }
    }
    true
}

#[cfg(test)]
#[path = "twisted_quad_tests.rs"]
mod tests;
