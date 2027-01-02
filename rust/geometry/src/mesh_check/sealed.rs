// SPDX-License-Identifier: MPL-2.0
//! Whether triangles bound one solid without a gap. For a repair that redraws a part of
//! a solid and keeps what it drew only if the whole still holds (#14983).

use super::area::corners;
use super::{Degenerate, EdgeLedger, VertexKey};
use crate::math::geom2d::orientation;
use crate::{orient_mesh_outward_verdict, Mesh};

/// Most triangles that are looked at; the answer above it is no. The work and the
/// memory grow with their number.
const MAX_TRIANGLES: usize = 1 << 20;

/// Whether the triangles are one closed shell: each edge belongs to exactly two of them,
/// every one is reached from every other over edges, all of them can be turned to face
/// the same side, and none is without area. Corners are one if their bits are, and -0
/// is 0. The triangles of such a shell face outwards afterwards. Some may be turned even if
/// the answer is no.
///
/// How the triangles run before does not count: two of them may use their edge the same
/// way. Whether walls cross or touch is not looked at either, not even where two parts of
/// the shell meet in a single corner.
pub(crate) fn is_sealed(mesh: &mut Mesh) -> bool {
    is_sealed_up_to(MAX_TRIANGLES, mesh)
}

fn is_sealed_up_to(most: usize, mesh: &mut Mesh) -> bool {
    let (triangles, rest) = mesh.indices.as_chunks::<3>();
    if !rest.is_empty() || triangles.len() > most {
        return false;
    }
    // Without area its corners lie on one line in every view, and the test is exact.
    let has_area = |triangle: &[u32; 3]| {
        corners(mesh, triangle).is_some_and(|t| {
            let seen = |u: usize, v: usize| orientation([t[0][u], t[0][v]], [t[1][u], t[1][v]], [t[2][u], t[2][v]]) != 0;
            t.iter().flatten().all(|v| v.is_finite()) && (seen(0, 1) || seen(1, 2) || seen(2, 0))
        })
    };
    triangles.iter().all(has_area)
        && EdgeLedger::build(mesh, VertexKey::BitsZeroFolded, Degenerate::Reject).undirected_defects() == 0
        // Closed by the bits alone, so it joins no corners that are only near.
        && orient_mesh_outward_verdict(mesh).is_single_closed_solid()
}

#[cfg(test)]
#[path = "sealed_tests.rs"]
mod tests;
