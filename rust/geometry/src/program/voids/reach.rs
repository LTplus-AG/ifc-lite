// SPDX-License-Identifier: MPL-2.0
//! Pure per-component reachability partition for voided host meshes (#14427).
//!
//! Triangles are grouped into connected components by shared vertex position
//! (order-independent Union-Find with `-0.0` folded to `+0.0`). Single-part
//! hosts immediately take the unchanged `main` path (`AllReached`). For
//! multi-part hosts, every opening is treated as lengthened along its authored
//! depth direction across the **whole host's** cut-frame bounds (see
//! [`super::swept`]); any opening lacking a reliable finite authored depth
//! direction marks the whole host reached ("when in doubt: reached").
//! Extracted sub-meshes preserve original vertex order so downstream
//! canonicalization never depends on triangle order.

use std::collections::hash_map::Entry;

use nalgebra::{Matrix4, Point3};
use rustc_hash::FxHashMap;

use super::swept::swept_openings;
use crate::router::transforms::{ObjectPlacement, WorldFrame};
use crate::router::voids::VoidContext;
use crate::Mesh;

/// Partition of one host mesh against a [`VoidContext`].
pub(super) enum Partition {
    AllReached(Mesh),
    AllUntouched(Mesh),
    Split { reached: Mesh, untouched: Mesh },
}

/// True when `mesh` is a valid non-empty triangle soup whose triangles form a
/// single position-connected component.
pub(in crate::program) fn is_single_component(mesh: &Mesh) -> bool {
    if mesh.indices.len() < 3 || !mesh.indices.len().is_multiple_of(3) {
        return false;
    }
    let vertex_count = mesh.positions.len() / 3;
    if !mesh.indices.iter().all(|&vi| (vi as usize) < vertex_count) {
        return false;
    }
    let tri_count = mesh.indices.len() / 3;
    let mut parent = components_by_position(mesh, tri_count);
    let first = find(&mut parent, 0);
    (1..tri_count).all(|t| find(&mut parent, t) == first)
}

/// Cut-frame AABB of a raw (pre-placement) host mesh, or `None` if invalid.
pub(super) fn raw_cut_frame_bounds(
    mesh: &Mesh,
    placement: &ObjectPlacement,
    frame: WorldFrame,
) -> Option<([f64; 3], [f64; 3])> {
    if mesh.indices.is_empty() {
        return Some(([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]));
    }
    if !mesh.origin.iter().all(|v| v.is_finite()) || !placement.transform.iter().all(|v| v.is_finite()) {
        return None;
    }
    let rtc = frame.pending_rtc_offset(mesh);
    mesh_cut_frame_bounds(mesh, &placement.transform, rtc)
}

/// Cut-frame AABB of an already-placed host mesh, or `None` if invalid.
pub(super) fn placed_cut_frame_bounds(mesh: &Mesh) -> Option<([f64; 3], [f64; 3])> {
    if mesh.indices.is_empty() {
        return Some(([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]));
    }
    if !mesh.origin.iter().all(|v| v.is_finite()) {
        return None;
    }
    mesh_cut_frame_bounds(mesh, &Matrix4::identity(), (0.0, 0.0, 0.0))
}

/// Union two cut-frame AABBs.
pub(super) fn union_aabb(a: ([f64; 3], [f64; 3]), b: ([f64; 3], [f64; 3])) -> ([f64; 3], [f64; 3]) {
    (
        [a.0[0].min(b.0[0]), a.0[1].min(b.0[1]), a.0[2].min(b.0[2])],
        [a.1[0].max(b.1[0]), a.1[1].max(b.1[1]), a.1[2].max(b.1[2])],
    )
}

/// Partition a raw (pre-hygiene, pre-placement) host mesh against `ctx`.
/// `host_bounds` is the whole host's cut-frame AABB (`None` forces `AllReached`).
/// When `single_part_host` is true and `mesh` is one connected component,
/// returns `AllReached` immediately for bit-for-bit parity with `main`.
pub(super) fn partition_raw(
    mesh: Mesh,
    placement: &ObjectPlacement,
    frame: WorldFrame,
    ctx: &VoidContext,
    host_bounds: Option<([f64; 3], [f64; 3])>,
    single_part_host: bool,
) -> Partition {
    let rtc = frame.pending_rtc_offset(&mesh);
    partition_impl(mesh, &placement.transform, rtc, ctx, host_bounds, single_part_host)
}

/// Partition an already-placed host mesh (e.g. uncut layer slices) against `ctx`.
pub(super) fn partition_placed(
    mesh: Mesh,
    ctx: &VoidContext,
    host_bounds: Option<([f64; 3], [f64; 3])>,
    single_part_host: bool,
) -> Partition {
    partition_impl(mesh, &Matrix4::identity(), (0.0, 0.0, 0.0), ctx, host_bounds, single_part_host)
}

fn partition_impl(
    mesh: Mesh,
    transform: &Matrix4<f64>,
    rtc: (f64, f64, f64),
    ctx: &VoidContext,
    host_bounds: Option<([f64; 3], [f64; 3])>,
    single_part_host: bool,
) -> Partition {
    if mesh.indices.len() < 3 {
        return if single_part_host { Partition::AllReached(mesh) } else { Partition::AllUntouched(mesh) };
    }
    if !mesh.indices.len().is_multiple_of(3) {
        return Partition::AllReached(mesh);
    }
    if !mesh.origin.iter().all(|v| v.is_finite()) || !transform.iter().all(|v| v.is_finite()) {
        return Partition::AllReached(mesh);
    }
    let Some(part_bounds) = mesh_cut_frame_bounds(&mesh, transform, rtc) else {
        return Partition::AllReached(mesh);
    };

    // Single connected host: take main's path unchanged before any miss test.
    let tri_count = mesh.indices.len() / 3;
    let mut parent = components_by_position(&mesh, tri_count);
    let first_root = find(&mut parent, 0);
    let single_comp = (1..tri_count).all(|t| find(&mut parent, t) == first_root);
    if single_part_host && single_comp {
        return Partition::AllReached(mesh);
    }
    if ctx.is_noop() {
        return Partition::AllUntouched(mesh);
    }

    let Some(whole_bounds) = host_bounds.map(|hb| union_aabb(hb, part_bounds)) else {
        return Partition::AllReached(mesh);
    };
    if !whole_bounds.0.iter().chain(&whole_bounds.1).all(|v| v.is_finite()) {
        return Partition::AllReached(mesh);
    }
    let Some(openings) = swept_openings(ctx, whole_bounds.0, whole_bounds.1) else {
        return Partition::AllReached(mesh);
    };
    if openings.is_empty() || !openings.iter().any(|o| o.touches(part_bounds.0, part_bounds.1)) {
        return Partition::AllUntouched(mesh);
    }
    if single_comp {
        return Partition::AllReached(mesh);
    }

    let comp_boxes = component_bounds(&mesh, &mut parent, transform, rtc);
    let mut reached_bounds = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    let comp_reached: FxHashMap<usize, bool> = comp_boxes
        .into_iter()
        .map(|(root, bounds)| {
            let hit = openings.iter().any(|o| o.touches(bounds.0, bounds.1));
            if hit {
                reached_bounds = union_aabb(reached_bounds, bounds);
            }
            (root, hit)
        })
        .collect();

    let tri_reached: Vec<bool> = (0..tri_count).map(|t| comp_reached[&find(&mut parent, t)]).collect();
    let reached_count = tri_reached.iter().filter(|&&hit| hit).count();
    if reached_count == 0 {
        Partition::AllUntouched(mesh)
    } else if reached_count == tri_count {
        Partition::AllReached(mesh)
    } else if !openings
        .iter()
        .all(|o| o.preserves_extension_bounds(whole_bounds, reached_bounds))
    {
        // Removing untouched components would change the host's cutting-frame
        // depth or thickness extent, which can change cutter extension (#14427).
        Partition::AllReached(mesh)
    } else {
        Partition::Split {
            reached: extract_triangles(&mesh, &tri_reached, true),
            untouched: extract_triangles(&mesh, &tri_reached, false),
        }
    }
}

fn mesh_cut_frame_bounds(
    mesh: &Mesh,
    transform: &Matrix4<f64>,
    rtc: (f64, f64, f64),
) -> Option<([f64; 3], [f64; 3])> {
    let vertex_count = mesh.positions.len() / 3;
    let mut lo = [f64::INFINITY; 3];
    let mut hi = [f64::NEG_INFINITY; 3];
    for &vi in &mesh.indices {
        let idx = vi as usize;
        if idx >= vertex_count {
            return None;
        }
        let b = idx * 3;
        let pos = [mesh.positions[b], mesh.positions[b + 1], mesh.positions[b + 2]];
        if !pos.iter().all(|v| v.is_finite()) {
            return None;
        }
        let w = cut_frame_point(pos, mesh.origin, transform, rtc);
        if !w.iter().all(|v| v.is_finite()) {
            return None;
        }
        for k in 0..3 {
            lo[k] = lo[k].min(w[k]);
            hi[k] = hi[k].max(w[k]);
        }
    }
    Some((lo, hi))
}

fn components_by_position(mesh: &Mesh, tri_count: usize) -> Vec<usize> {
    let mut parent: Vec<usize> = (0..tri_count).collect();
    let mut first_at_pos: FxHashMap<[u32; 3], usize> = FxHashMap::default();
    first_at_pos.reserve(mesh.positions.len() / 3);
    for (t, tri) in mesh.indices.chunks_exact(3).enumerate() {
        for &vi in tri {
            let b = vi as usize * 3;
            let key = [
                bits_zero_folded(mesh.positions[b]),
                bits_zero_folded(mesh.positions[b + 1]),
                bits_zero_folded(mesh.positions[b + 2]),
            ];
            match first_at_pos.entry(key) {
                Entry::Vacant(slot) => {
                    slot.insert(t);
                }
                Entry::Occupied(slot) => union(&mut parent, *slot.get(), t),
            }
        }
    }
    parent
}

fn component_bounds(
    mesh: &Mesh,
    parent: &mut [usize],
    transform: &Matrix4<f64>,
    rtc: (f64, f64, f64),
) -> FxHashMap<usize, ([f64; 3], [f64; 3])> {
    let mut boxes: FxHashMap<usize, ([f64; 3], [f64; 3])> = FxHashMap::default();
    for (t, tri) in mesh.indices.chunks_exact(3).enumerate() {
        let root = find(parent, t);
        let entry = boxes
            .entry(root)
            .or_insert(([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]));
        for &vi in tri {
            let b = vi as usize * 3;
            let w = cut_frame_point(
                [mesh.positions[b], mesh.positions[b + 1], mesh.positions[b + 2]],
                mesh.origin,
                transform,
                rtc,
            );
            for k in 0..3 {
                entry.0[k] = entry.0[k].min(w[k]);
                entry.1[k] = entry.1[k].max(w[k]);
            }
        }
    }
    boxes
}

#[inline]
fn cut_frame_point(pos: [f32; 3], origin: [f64; 3], transform: &Matrix4<f64>, rtc: (f64, f64, f64)) -> [f64; 3] {
    let p = Point3::new(pos[0] as f64 + origin[0], pos[1] as f64 + origin[1], pos[2] as f64 + origin[2]);
    let t = transform.transform_point(&p);
    [t.x - rtc.0, t.y - rtc.1, t.z - rtc.2]
}

#[inline]
fn bits_zero_folded(v: f32) -> u32 {
    if v == 0.0 { 0 } else { v.to_bits() }
}

fn find(parent: &mut [usize], mut x: usize) -> usize {
    while parent[x] != x {
        parent[x] = parent[parent[x]];
        x = parent[x];
    }
    x
}

fn union(parent: &mut [usize], a: usize, b: usize) {
    let (ra, rb) = (find(parent, a), find(parent, b));
    if ra != rb {
        parent[rb] = ra;
    }
}

/// Extract the selected triangles while preserving the mesh's original vertex
/// order (dropping only unreferenced vertices), so downstream vertex welding
/// never depends on triangle order (#14427).
fn extract_triangles(mesh: &Mesh, tri_reached: &[bool], keep_reached: bool) -> Mesh {
    let vertex_count = mesh.positions.len() / 3;
    let has_normals = mesh.normals.len() == mesh.positions.len();
    let mut used = vec![false; vertex_count];
    let mut kept_tris = 0usize;
    for (t, tri) in mesh.indices.chunks_exact(3).enumerate() {
        if tri_reached[t] == keep_reached {
            kept_tris += 1;
            for &old in tri {
                used[old as usize] = true;
            }
        }
    }
    let mut remap = vec![u32::MAX; vertex_count];
    let mut positions = Vec::new();
    let mut normals = Vec::new();
    for (old, &keep) in used.iter().enumerate() {
        if keep {
            remap[old] = (positions.len() / 3) as u32;
            let base = old * 3;
            positions.extend_from_slice(&mesh.positions[base..base + 3]);
            if has_normals {
                normals.extend_from_slice(&mesh.normals[base..base + 3]);
            }
        }
    }
    let mut indices = Vec::with_capacity(kept_tris * 3);
    for (t, tri) in mesh.indices.chunks_exact(3).enumerate() {
        if tri_reached[t] == keep_reached {
            indices.push(remap[tri[0] as usize]);
            indices.push(remap[tri[1] as usize]);
            indices.push(remap[tri[2] as usize]);
        }
    }
    let mut out = Mesh::new();
    out.positions = positions;
    out.normals = normals;
    out.indices = indices;
    out.origin = mesh.origin;
    out.rtc_applied = mesh.rtc_applied;
    out
}

#[cfg(test)]
#[path = "reach_tests.rs"]
mod tests;
