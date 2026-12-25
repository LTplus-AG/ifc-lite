// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Recognise a host mesh that is exactly one axis-aligned box.

use super::SNAP_GRID;
use crate::mesh::Mesh;
use crate::mesh_check::{closed_enough_to_emit, signed_volume, Degenerate, EdgeLedger, VertexKey};

/// An axis-aligned box AABB extracted from a host mesh, plus a check that every
/// face is axis-aligned (the precondition for the world-coord cut).
pub(super) struct AlignedBox {
    pub(super) min: [f64; 3],
    pub(super) max: [f64; 3],
}

/// The fewest triangles a box can have.
const BOX_TRIANGLES: usize = 12;

/// Verify `mesh` is an axis-aligned box (every triangle normal ≈ ±X/±Y/±Z, and
/// the surface spans exactly the AABB on all 6 sides) and return its AABB.
/// Conservative: any deviation ⇒ `None` ⇒ defer to the exact kernel.
pub(super) fn aligned_box(mesh: &Mesh) -> Option<AlignedBox> {
    if mesh.indices.len() < 3 * (BOX_TRIANGLES - 1) {
        return None; // a box that lacks more than one triangle
    }
    let p = |i: u32| -> [f64; 3] {
        let b = i as usize * 3;
        [
            mesh.positions[b] as f64,
            mesh.positions[b + 1] as f64,
            mesh.positions[b + 2] as f64,
        ]
    };
    let (mn_f, mx_f) = mesh.bounds();
    let min = [mn_f.x as f64, mn_f.y as f64, mn_f.z as f64];
    let max = [mx_f.x as f64, mx_f.y as f64, mx_f.z as f64];
    // Degenerate extent on any axis ⇒ not a 3D box.
    for k in 0..3 {
        if max[k] - min[k] <= SNAP_GRID {
            return None;
        }
    }
    // Every triangle must be axis-aligned (normal along one axis) AND lie on the
    // corresponding min or max face plane — i.e. the mesh is exactly the AABB
    // shell, nothing protruding or interior.
    const PLANE_TOL: f64 = 1e-4;
    let mut outward = mesh.indices.clone();
    let mut seen_face = [false; 6]; // -x,+x,-y,+y,-z,+z
    for tri in outward.chunks_exact_mut(3) {
        let (a, b, c) = (p(tri[0]), p(tri[1]), p(tri[2]));
        let e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        let e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        let n = [
            e1[1] * e2[2] - e1[2] * e2[1],
            e1[2] * e2[0] - e1[0] * e2[2],
            e1[0] * e2[1] - e1[1] * e2[0],
        ];
        let len = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
        if len == 0.0 {
            continue; // degenerate tri — ignore (hygiene drops it anyway)
        }
        // which axis is the normal along?
        let mut axis = usize::MAX;
        for k in 0..3 {
            if (n[k].abs() / len) > 0.999 {
                axis = k;
            }
        }
        if axis == usize::MAX {
            return None; // a non-axis-aligned face ⇒ not an aligned box
        }
        // all 3 verts must sit on the min or max plane of that axis
        let on_min = a[axis] <= min[axis] + PLANE_TOL
            && b[axis] <= min[axis] + PLANE_TOL
            && c[axis] <= min[axis] + PLANE_TOL;
        let on_max = a[axis] >= max[axis] - PLANE_TOL
            && b[axis] >= max[axis] - PLANE_TOL
            && c[axis] >= max[axis] - PLANE_TOL;
        if on_min {
            seen_face[axis * 2] = true;
        } else if on_max {
            seen_face[axis * 2 + 1] = true;
        } else {
            return None; // an interior / protruding triangle ⇒ not a clean box
        }
        // A face wound the wrong way is still that face: the cut makes its own winding.
        if (n[axis] > 0.0) == on_min {
            tri.swap(1, 2);
        }
    }
    (seen_face.iter().all(|&s| s) && covers_box_once(mesh, outward, min, max, PLANE_TOL))
        .then_some(AlignedBox { min, max })
}

/// Whether `mesh`, whose triangles all lie on the faces of the box `min..max` and
/// are wound outwards in `outward`, covers that surface once. Corners first move
/// onto the planes they are within `tol` of. A closed surface there winds `n` times
/// around the inside and has `n` times the volume of the box, so closed edges and
/// `n = 1` rule out a missing triangle, also when another one is listed twice in
/// its place. Two faces may split the edge they share at different points: the cut
/// does not reuse them. A gap within the tolerance of the closure check, up to about
/// 0.25 mm, is a seam and not a missing face: the cut is made as if it were shut.
///
/// [`is_damaged_box`] takes the box with a hole of any size, as long as the surface
/// keeps more than half the volume: the cut is made on the whole box.
fn covers_box_once(mesh: &Mesh, outward: Vec<u32>, min: [f64; 3], max: [f64; 3], tol: f64) -> bool {
    let mut squared = Mesh::new();
    squared.indices = outward;
    squared.positions = mesh.positions.clone();
    for p in squared.positions.chunks_exact_mut(3) {
        for (k, c) in p.iter_mut().enumerate() {
            if f64::from(*c) <= min[k] + tol {
                *c = min[k] as f32;
            } else if f64::from(*c) >= max[k] - tol {
                *c = max[k] as f32;
            }
        }
    }
    let volume: f64 = (0..3).map(|k| max[k] - min[k]).product();
    (signed_volume(&squared) / volume - 1.0).abs() < 0.5
        && (closed_enough_to_emit(&squared) || is_damaged_box(&squared))
}

/// Whether an open surface with about the volume of its box is that box with a hole.
/// The exact kernel would keep the hole and leave more open edges where an opening
/// meets it. No edge runs twice the same way: a triangle that is listed twice in place
/// of a missing one is a broken mesh. With fewer triangles than a box needs, exactly
/// three edges may lack a partner, all in one plane along the axes: a triangle is missing
/// on one face. Three edges across a corner are a box with that corner cut off.
fn is_damaged_box(squared: &Mesh) -> bool {
    let edges = EdgeLedger::build(squared, VertexKey::GridDiv(1e-4), Degenerate::SkipTriangle);
    let one_triangle_missing = || {
        let open: Vec<_> = edges.unbalanced().collect();
        let on_one_plane =
            |k: usize| open.iter().all(|(a, b, _)| a[k] == open[0].0[k] && b[k] == open[0].0[k]);
        open.len() == 3 && (0..3).any(on_one_plane)
    };
    edges.each_direction_once()
        && (squared.triangle_count() >= BOX_TRIANGLES || one_triangle_missing())
}
