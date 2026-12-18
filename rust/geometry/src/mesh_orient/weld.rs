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

/// Whether `v` keys exactly on the weld grid. A NaN coordinate keys to 0 and
/// an infinite or huge one saturates, so either fuses with unrelated vertices
/// and the welded topology says nothing about the mesh.
#[inline(always)]
fn on_grid(v: f32) -> bool {
    (v as f64 * WELD_SCALE).abs() < i64::MAX as f64
}

/// Map each triangle to its three welded vertex IDs in source winding, and
/// report whether every referenced position keyed exactly (see [`on_grid`]).
/// The caller has checked all indices against the position buffer. The
/// lookup borrows the index and corner buffers until winding is finalized.
pub(super) fn triangle_vertices<'a>(
    mesh: &'a Mesh,
    vertex_count: usize,
    vid_of: &mut FxHashMap<(i64, i64, i64), u32>,
    vpos: &mut Vec<[f64; 3]>,
    corner: &'a mut Vec<u32>,
) -> (impl Fn(usize) -> [u32; 3] + Copy + 'a, bool) {
    // #3988: indexed corners repeatedly use the SAME source vertex. Reuse its
    // welded id, keeping the original first-corner insertion order. Sparse meshes
    // use corner slots instead, so scratch never exceeds the old corner budget.
    let indexed = vertex_count < mesh.indices.len();
    // At most `min(vertex_count, corners)` distinct vertices are welded: an
    // unreferenced position is never keyed, so it is not room the map needs.
    let keyed = vertex_count.min(mesh.indices.len());
    // Empty before use so no stale data leaks in. `reset_for` keeps the reset
    // O(this mesh) after an outsized one (the map is never iterated, so its
    // size is unseen). `corner` is sized to what this mesh fills: one slot per
    // source vertex when indexed, one per corner otherwise. A corner-count
    // reserve on an indexed mesh asked for ~6x that, and the pooled buffer kept
    // the excess for the worker's lifetime.
    crate::scratch_map::reset_for(vid_of, keyed);
    vpos.clear();
    corner.clear();
    if indexed {
        corner.resize(vertex_count, u32::MAX);
    } else {
        corner.reserve(mesh.indices.len());
    }
    let q = grid_key;
    let mut all_on_grid = true;
    for &idx in &mesh.indices {
        if indexed && corner[idx as usize] != u32::MAX {
            continue;
        }
        let b = idx as usize * 3;
        let p = [mesh.positions[b], mesh.positions[b + 1], mesh.positions[b + 2]];
        all_on_grid &= p.iter().all(|&c| on_grid(c));
        let key = (q(p[0]), q(p[1]), q(p[2]));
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
    let lookup = move |t: usize| {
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
    };
    (lookup, all_on_grid)
}
