// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `Mesh::welded_by_position`'s implementation, split from `mesh.rs` to keep
//! that file under the module-size ratchet. Distinct from `mesh_weld.rs`:
//! this is the position-quantized whole-mesh weld reachable from the public
//! API (`Mesh::welded_by_position`), not the placement-applier weld
//! (`weld_mesh`/`weld_sub_mesh`) that stamps `welded_in_object_frame`.

use super::Mesh;

/// The welding implementation backing `Mesh::welded_by_position`.
///
/// The dedupe key is `quantized_position` only. When the normals are complete
/// (one per position) the welded vertex takes the sum of its contributors'
/// normals, accumulated in f64 in vertex order and normalized once at the end;
/// a sum that cancels falls back to up-Z. Absent or incomplete normals are not
/// accumulated at all and the welded mesh carries none.
pub(super) fn weld_impl(mesh: &Mesh, position_eps: f32) -> Mesh {
    use rustc_hash::FxHashMap;

    let n_verts = mesh.positions.len() / 3;
    if n_verts == 0 {
        return Mesh::new();
    }

    let has_normals = mesh.normals.len() == mesh.positions.len();
    let pos_scale = 1.0 / position_eps.max(f32::MIN_POSITIVE);
    let q_pos = |v: f32| -> i64 { (v * pos_scale).round() as i64 };

    // Dedupe key: quantized position only.
    type Key = [i64; 3];
    let mut canonical: FxHashMap<Key, u32> = FxHashMap::default();
    let mut old_to_new: Vec<u32> = Vec::with_capacity(n_verts);
    let mut new_positions: Vec<f32> = Vec::with_capacity(n_verts * 3);
    // The un-normalized normal sum per welded vertex, parallel to
    // `new_positions` chunks; empty when the normals are not complete.
    let mut normal_accum: Vec<[f64; 3]> = Vec::with_capacity(if has_normals { n_verts } else { 0 });

    for i in 0..n_verts {
        let p = [mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]];
        let key: Key = p.map(q_pos);
        let new_idx = *canonical.entry(key).or_insert_with(|| {
            new_positions.extend_from_slice(&p);
            if has_normals {
                normal_accum.push([-0.0; 3]);
            }
            (new_positions.len() / 3 - 1) as u32
        });
        old_to_new.push(new_idx);
        if has_normals {
            // `-0.0 + n` is `n` exactly, signed zeros included, so the first
            // contributor seeds the sum bit for bit as a direct store would.
            let slot = &mut normal_accum[new_idx as usize];
            for k in 0..3 {
                slot[k] += f64::from(mesh.normals[i * 3 + k]);
            }
        }
    }

    let new_normals: Vec<f32> = normal_accum
        .iter()
        .flat_map(|&[sx, sy, sz]| {
            let len_sq = sx * sx + sy * sy + sz * sz;
            if len_sq > 1e-24 {
                let inv = 1.0 / len_sq.sqrt();
                [(sx * inv) as f32, (sy * inv) as f32, (sz * inv) as f32]
            } else {
                // Degenerate accumulation (opposing normals cancelled);
                // fall back to a neutral up-Z so consumers don't see NaN.
                [0.0, 0.0, 1.0]
            }
        })
        .collect();

    // Re-index triangles, dropping degenerates and out-of-bound input
    // triangles the same way `validate_indices` does so a malformed
    // input mesh weld-then-renders fine instead of panicking later.
    let mut new_indices: Vec<u32> = Vec::with_capacity(mesh.indices.len());
    for chunk in mesh.indices.chunks_exact(3) {
        let i0_raw = chunk[0] as usize;
        let i1_raw = chunk[1] as usize;
        let i2_raw = chunk[2] as usize;
        if i0_raw >= n_verts || i1_raw >= n_verts || i2_raw >= n_verts {
            continue;
        }
        let i0 = old_to_new[i0_raw];
        let i1 = old_to_new[i1_raw];
        let i2 = old_to_new[i2_raw];
        if i0 == i1 || i1 == i2 || i0 == i2 {
            continue;
        }
        new_indices.push(i0);
        new_indices.push(i1);
        new_indices.push(i2);
    }

    // Welding collapses / moves vertices, so carry the placement / frame
    // metadata (origin, rtc, #1474 capture) but drop instance_meta (the welded
    // mesh no longer matches its canonical rep) via `rebuilt_like`.
    mesh.rebuilt_like(new_positions, new_normals, new_indices)
}
