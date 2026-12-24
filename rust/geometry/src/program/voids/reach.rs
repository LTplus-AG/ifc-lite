// SPDX-License-Identifier: MPL-2.0
//! Pure per-component reachability partition for voided host meshes (#14427).
//!
//! Triangles are grouped into connected components by shared vertex position
//! (order-independent Union-Find with `-0.0` folded to `+0.0`). Each component's
//! cut-frame AABB is tested against every opening's conservative AABB (with
//! boundary/through-extension margin); when in doubt (non-finite data or
//! out-of-bounds indices), the mesh stays reached.

use std::collections::hash_map::Entry;

use nalgebra::{Matrix4, Point3, Vector3};
use rustc_hash::FxHashMap;

use crate::router::transforms::{ObjectPlacement, WorldFrame};
use crate::router::voids::VoidContext;
use crate::Mesh;

/// Partition of one host mesh against a [`VoidContext`].
pub(super) enum Partition {
    AllReached(Mesh),
    AllUntouched(Mesh),
    Split { reached: Mesh, untouched: Mesh },
}

/// Partition a raw (pre-hygiene, pre-placement) host mesh against `ctx`.
pub(super) fn partition_raw(
    mesh: Mesh,
    placement: &ObjectPlacement,
    frame: WorldFrame,
    ctx: &VoidContext,
) -> Partition {
    let rtc = frame.pending_rtc_offset(&mesh);
    partition_impl(mesh, &placement.transform, rtc, ctx)
}

/// Partition an already-placed host mesh (e.g. uncut layer slices) against `ctx`.
pub(super) fn partition_placed(mesh: Mesh, ctx: &VoidContext) -> Partition {
    partition_impl(mesh, &Matrix4::identity(), (0.0, 0.0, 0.0), ctx)
}

fn partition_impl(
    mesh: Mesh,
    transform: &Matrix4<f64>,
    rtc: (f64, f64, f64),
    ctx: &VoidContext,
) -> Partition {
    if mesh.indices.len() < 3 || ctx.is_noop() {
        return Partition::AllUntouched(mesh);
    }
    if !mesh.indices.len().is_multiple_of(3) {
        return Partition::AllReached(mesh);
    }
    if !mesh.origin.iter().all(|v| v.is_finite()) || !transform.iter().all(|v| v.is_finite()) {
        return Partition::AllReached(mesh);
    }

    let Some((host_min, host_max)) = host_bounds(&mesh, transform, rtc) else {
        return Partition::AllReached(mesh);
    };
    let Some(openings) = opening_boxes(ctx, host_min, host_max) else {
        return Partition::AllReached(mesh);
    };
    if openings.is_empty() || !openings.iter().any(|&(lo, hi)| boxes_touch(host_min, host_max, lo, hi)) {
        return Partition::AllUntouched(mesh);
    }

    let tri_count = mesh.indices.len() / 3;
    let mut parent = components_by_position(&mesh, tri_count);
    let first_root = find(&mut parent, 0);
    if (1..tri_count).all(|t| find(&mut parent, t) == first_root) {
        return Partition::AllReached(mesh);
    }

    let comp_boxes = component_bounds(&mesh, &mut parent, transform, rtc);
    let comp_reached: FxHashMap<usize, bool> = comp_boxes
        .into_iter()
        .map(|(root, (c_min, c_max))| {
            let hit = openings.iter().any(|&(o_min, o_max)| boxes_touch(c_min, c_max, o_min, o_max));
            (root, hit)
        })
        .collect();

    let tri_reached: Vec<bool> = (0..tri_count).map(|t| comp_reached[&find(&mut parent, t)]).collect();
    let reached_count = tri_reached.iter().filter(|&&hit| hit).count();
    if reached_count == 0 {
        Partition::AllUntouched(mesh)
    } else if reached_count == tri_count {
        Partition::AllReached(mesh)
    } else {
        Partition::Split {
            reached: extract_triangles(&mesh, &tri_reached, true),
            untouched: extract_triangles(&mesh, &tri_reached, false),
        }
    }
}

fn host_bounds(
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

/// Conservative `CutFrame` AABBs of every opening in `ctx`. Returns `None` if
/// any opening carries non-finite coordinates ("when in doubt: reached").
fn opening_boxes(
    ctx: &VoidContext,
    host_min: [f64; 3],
    host_max: [f64; 3],
) -> Option<Vec<([f64; 3], [f64; 3])>> {
    let host_ext = [host_max[0] - host_min[0], host_max[1] - host_min[1], host_max[2] - host_min[2]];
    let thickness = host_ext[0].min(host_ext[1]).min(host_ext[2]) * 1.05;
    let mut boxes = Vec::with_capacity(ctx.openings.len() + ctx.merged_openings.len());
    for opening in ctx.openings.iter().chain(&ctx.merged_openings) {
        let (lo, hi, dir, is_diagonal) = opening.reach_bounds();
        let mut o_min = [lo.x, lo.y, lo.z];
        let mut o_max = [hi.x, hi.y, hi.z];
        if !o_min.iter().chain(&o_max).all(|v| v.is_finite()) {
            return None;
        }
        if is_diagonal {
            if let Some(d) = dir {
                if !d.iter().all(|v| v.is_finite()) {
                    return None;
                }
                let ext = [o_max[0] - o_min[0], o_max[1] - o_min[1], o_max[2] - o_min[2]];
                let diag = (ext[0] * ext[0] + ext[1] * ext[1] + ext[2] * ext[2]).sqrt();
                let proj = (ext[0] * d.x.abs() + ext[1] * d.y.abs() + ext[2] * d.z.abs()).min(diag);
                let pad = 0.35 * proj;
                for k in 0..3 {
                    o_min[k] -= pad * d[k].abs();
                    o_max[k] += pad * d[k].abs();
                }
            }
        } else {
            let d = dir.unwrap_or_else(|| infer_penetration_dir(o_min, o_max, host_min, host_max));
            if !d.iter().all(|v| v.is_finite()) {
                return None;
            }
            let axis = d.iamax();
            if d[axis].abs() > 0.99
                && host_ext[axis] <= thickness
                && (o_max[axis] - o_min[axis]) <= thickness
            {
                o_min[axis] = o_min[axis].min(host_min[axis]);
                o_max[axis] = o_max[axis].max(host_max[axis]);
            }
        }
        boxes.push((o_min, o_max));
    }
    if let Some(param) = &ctx.param {
        for op in &param.openings {
            if !op.center.coords.iter().chain(&op.half).chain(op.r.iter()).all(|v| v.is_finite()) {
                return None;
            }
            let ext = [0, 1, 2].map(|row| (0..3).map(|col| op.r[(row, col)].abs() * op.half[col]).sum::<f64>());
            let o_min = [op.center.x - ext[0], op.center.y - ext[1], op.center.z - ext[2]];
            let o_max = [op.center.x + ext[0], op.center.y + ext[1], op.center.z + ext[2]];
            boxes.push((o_min, o_max));
        }
    }
    Some(boxes)
}

fn infer_penetration_dir(
    o_min: [f64; 3],
    o_max: [f64; 3],
    h_min: [f64; 3],
    h_max: [f64; 3],
) -> Vector3<f64> {
    let mut best = None;
    let mut best_past = 1.0e-6;
    for a in 0..3 {
        let past = (h_min[a] - o_min[a]).max(0.0) + (o_max[a] - h_max[a]).max(0.0);
        if past > best_past {
            best_past = past;
            best = Some(a);
        }
    }
    let axis = best.unwrap_or_else(|| {
        let ext = [o_max[0] - o_min[0], o_max[1] - o_min[1], o_max[2] - o_min[2]];
        if ext[0] <= ext[1] && ext[0] <= ext[2] {
            0
        } else if ext[1] <= ext[2] {
            1
        } else {
            2
        }
    });
    match axis {
        0 => Vector3::new(1.0, 0.0, 0.0),
        1 => Vector3::new(0.0, 1.0, 0.0),
        _ => Vector3::new(0.0, 0.0, 1.0),
    }
}

fn boxes_touch(a_min: [f64; 3], a_max: [f64; 3], b_min: [f64; 3], b_max: [f64; 3]) -> bool {
    let mag = [a_min, a_max, b_min, b_max]
        .into_iter()
        .flatten()
        .fold(0.0_f64, |m, v| m.max(v.abs()));
    let pad = 1.0e-4_f64.max(mag * 1.0e-5);
    (0..3).all(|k| a_min[k] <= b_max[k] + pad && b_min[k] <= a_max[k] + pad)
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

fn extract_triangles(mesh: &Mesh, tri_reached: &[bool], keep_reached: bool) -> Mesh {
    let vertex_count = mesh.positions.len() / 3;
    let has_normals = mesh.normals.len() == mesh.positions.len();
    let mut remap = vec![u32::MAX; vertex_count];
    let mut positions = Vec::new();
    let mut normals = Vec::new();
    let mut indices = Vec::new();
    for (t, tri) in mesh.indices.chunks_exact(3).enumerate() {
        if tri_reached[t] != keep_reached {
            continue;
        }
        for &old in tri {
            let slot = &mut remap[old as usize];
            if *slot == u32::MAX {
                let next = (positions.len() / 3) as u32;
                *slot = next;
                let base = old as usize * 3;
                positions.extend_from_slice(&mesh.positions[base..base + 3]);
                if has_normals {
                    normals.extend_from_slice(&mesh.normals[base..base + 3]);
                }
            }
            indices.push(*slot);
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
