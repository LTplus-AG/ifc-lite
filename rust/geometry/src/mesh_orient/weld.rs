// SPDX-License-Identifier: MPL-2.0

//! Recover shared topology from both indexed geometry and triangle soup.

use crate::Mesh;
use rustc_hash::FxHashMap;

/// Vertex weld grid scale (reciprocal of a 10 µm grid, i.e. positions are
/// quantized to `round(v * WELD_SCALE)`): fine enough not to merge distinct
/// mm-scale features, coarse enough to weld the (usually bit-equal) coincident
/// flat-shaded duplicates so shared edges are found. Under-welding only splits
/// a body into more components (each still oriented); over-welding would fuse
/// distinct vertices and is the dangerous direction, so the grid stays fine.
pub(super) const WELD_SCALE: f64 = 1.0e5;

/// A coordinate's weld-grid key: `(v * WELD_SCALE).round() as i64`, bit for
/// bit, via `grid::round_i64` instead of a libm `round` call per coordinate.
#[inline(always)]
fn grid_key(v: f32) -> i64 {
    // Test builds count the coordinates quantised without libm.
    #[cfg(test)]
    super::tests::note_inline_round();
    crate::grid::round_i64(v as f64 * WELD_SCALE)
}

/// Map each triangle to its three welded vertex IDs in source winding.
/// The caller has checked all indices against the position buffer. The
/// lookup borrows the index and corner buffers until winding is finalized.
pub(super) fn triangle_vertices<'a>(
    mesh: &'a Mesh,
    vertex_count: usize,
    vid_of: &mut FxHashMap<(i64, i64, i64), u32>,
    vpos: &mut Vec<[f64; 3]>,
    corner: &'a mut Vec<u32>,
) -> impl Fn(usize) -> [u32; 3] + Copy + 'a {
    // Empty before use so no stale data leaks in; the reserves restore the
    // original `with_capacity` sizing. `reset_for` keeps the reset O(this mesh)
    // after an outsized one (the map is never iterated, so its size is unseen).
    crate::scratch_map::reset_for(vid_of, vertex_count);
    vpos.clear();
    corner.clear();
    corner.reserve(mesh.indices.len());

    // #3988: indexed corners repeatedly use the SAME source vertex. Reuse its
    // welded id, keeping the original first-corner insertion order. Sparse meshes
    // use corner slots instead, so scratch never exceeds the old corner budget.
    let indexed = vertex_count < mesh.indices.len();
    if indexed {
        corner.resize(vertex_count, u32::MAX);
    }
    let q = grid_key;
    for &idx in &mesh.indices {
        if indexed && corner[idx as usize] != u32::MAX {
            continue;
        }
        let b = idx as usize * 3;
        let key = (
            q(mesh.positions[b]),
            q(mesh.positions[b + 1]),
            q(mesh.positions[b + 2]),
        );
        let vid = *vid_of.entry(key).or_insert_with(|| {
            let id = vpos.len() as u32;
            vpos.push([
                key.0 as f64 / WELD_SCALE,
                key.1 as f64 / WELD_SCALE,
                key.2 as f64 / WELD_SCALE,
            ]);
            id
        });
        if indexed {
            corner[idx as usize] = vid;
        } else {
            corner.push(vid);
        }
    }
    let corner = corner.as_slice();
    move |t: usize| {
        let b = 3 * t;
        if indexed {
            [
                corner[mesh.indices[b] as usize],
                corner[mesh.indices[b + 1] as usize],
                corner[mesh.indices[b + 2] as usize],
            ]
        } else {
            [corner[b], corner[b + 1], corner[b + 2]]
        }
    }
}
