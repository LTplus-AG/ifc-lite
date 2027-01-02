// SPDX-License-Identifier: MPL-2.0
//! Choose the local frame after the world bounds are known.

/// Whether an f32 coordinate of this size is rounded as coarsely as the cutting
/// grid, or more: from 128 m, as long as the grid is 1/65536 m.
pub(crate) fn coarse_radius(radius: f32) -> bool {
    f64::from(radius.next_up() - radius) >= crate::kernel::mesh_bridge::SNAP_GRID
}

pub(super) fn local_origin(min: [f64; 3], max: [f64; 3], recovered: bool) -> [f64; 3] {
    const G: f64 = crate::kernel::mesh_bridge::SNAP_GRID;
    let centre = std::array::from_fn(|k| (min[k] + max[k]) * 0.5);
    // Once local f32 spacing reaches the grid pitch, the vertices can
    // no longer carry the sub-grid part of a rigid translation. Keep it
    // in the f64 centre only for a fully recovered direct face set (#15939).
    // Mapped bodies, merged items and Boolean operands keep their old frame.
    if recovered
        && (0..3).any(|k| {
            let radius = ((max[k] - min[k]) * 0.5) as f32;
            coarse_radius(radius)
        })
    {
        return centre;
    }
    // Void CSG subtracts the origin before snapping. Only a grid multiple
    // keeps the operands on the same lattice and avoids slivers at cuts.
    centre.map(|v| (v / G).round() * G)
}

/// The exact narrowing used both for the recovery check and the stored buffer.
pub(super) fn local_position(world: [f64; 3], origin: [f64; 3]) -> [f32; 3] {
    crate::math::v3::sub(world, origin).map(|v| v as f32)
}

/// #15939. Distinct object-space keys can still collapse or change winding
/// when the recovered centre is subtracted and the result narrowed to f32.
pub(super) fn preserves_faces(mesh: &crate::Mesh, world: &[[f64; 3]], origin: [f64; 3]) -> bool {
    use crate::math::v3::{cross, dot, sub};
    let normal = |[a, b, c]: [[f64; 3]; 3]| cross(sub(b, a), sub(c, a));
    let normals = mesh.normals.as_chunks::<3>().0;
    mesh.indices.as_chunks::<3>().0.iter().all(|triangle| {
        if triangle.iter().any(|&i| i as usize >= world.len()) {
            return false;
        }
        let before = triangle.map(|i| world[i as usize]);
        let after = before.map(|p| local_position(p, origin).map(f64::from));
        // Recovery can already have reversed the face *before* narrowing.
        // The retained flat normals came from the original f32 face set.
        let face = normal(after);
        dot(normal(before), face) > 0.0
            && triangle.iter().all(|&i| {
                normals.get(i as usize).is_some_and(|n| dot(face, n.map(f64::from)) > 0.0)
            })
    })
}
