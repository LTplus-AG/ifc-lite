// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Preserve small connected parts of a voided host that no opening reaches
//! (#14427).
//!
//! A host with openings gets operand cleanup on the kernel's 1/65536 m grid,
//! and the exact route merges its vertices in 100 µm cells. Both can erase,
//! open, or coarsen an authored part whose faces or edges are smaller than
//! that, for the sake of a cut that never comes near it. [`clean_host`]
//! therefore preserves components that operand cleanup would erase or break
//! closure on until reach is known, and [`set_aside`] takes unreached small
//! parts out before cutting (giving them the same [`SourceHygiene::Watertight`]
//! cleanup an unvoided host receives) while applying
//! [`SourceHygiene::BooleanOperand`] to reached ones.
//!
//! A host with no such part keeps its buffers, and so its cut, bit for bit.

use super::aligned_bodies::shell;
use super::geom::mesh_point;
use super::{CutterKind, SourceHygiene, VoidContext};
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::math::v3;
use crate::union_find::UnionFind;
use crate::{Mesh, Point3};
use rustc_hash::FxHashMap;

mod reach;

/// Longest edge whose two ends can share a 100 µm vertex cell (√3 cells).
const MERGEABLE_EDGE: f64 = 1.75e-4;
/// Operand cleanup erases a part when it drops more than this share of its
/// area. Rounding slivers on an ordinary body stay orders of magnitude below.
const ERASED_AREA: f64 = 1.0e-3;

/// Object-frame source cleanup for a host with openings. Ordinary components
/// receive [`SourceHygiene::BooleanOperand`]; components that operand cleanup
/// would largely erase or break closure on are preserved until [`set_aside`]
/// tests reach, then receive [`SourceHygiene::Watertight`] if unreached or
/// [`SourceHygiene::BooleanOperand`] if reached.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn clean_host(mesh: &mut Mesh) {
    if !mesh.needs_degenerate_cleanup() {
        return;
    }
    clean_host_slow(mesh);
}

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn clean_host_slow(mesh: &mut Mesh) {
    if !mesh.restored_needles.is_empty() {
        SourceHygiene::BooleanOperand.apply(mesh);
        return;
    }
    let Some((parts, _)) = connected_parts(mesh) else {
        SourceHygiene::BooleanOperand.apply(mesh);
        return;
    };
    let mut harmed = vec![false; parts.len()];
    let mut any = false;
    let mut all = true;
    for (slot, part) in parts.iter().enumerate() {
        let is_harmed = operand_cleanup_harms(mesh, part);
        harmed[slot] = is_harmed;
        any |= is_harmed;
        all &= is_harmed;
    }
    if !any {
        SourceHygiene::BooleanOperand.apply(mesh);
        return;
    }
    if all {
        return;
    }
    let mut keep_indices = Vec::with_capacity(mesh.indices.len());
    let mut spared_indices = Vec::new();
    for (slot, part) in parts.iter().enumerate() {
        if harmed[slot] {
            spared_indices.extend_from_slice(part);
        } else {
            keep_indices.extend_from_slice(part);
        }
    }
    let spared = shell(mesh, &spared_indices);
    mesh.indices = keep_indices;
    mesh.plane_tags = None;
    SourceHygiene::BooleanOperand.apply(mesh);
    mesh.merge(&spared);
}

/// Remove small connected parts of `mesh` that no opening in `context` reaches
/// and return them (cleaned with [`SourceHygiene::Watertight`]) to rejoin after
/// cutting. Reached parts preserved by [`clean_host`] get operand cleanup here
/// and stay to be cut.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn set_aside(mesh: &mut Mesh, context: &VoidContext) -> Option<Mesh> {
    if !has_candidate_triangle(mesh) {
        return None;
    }
    set_aside_slow(mesh, context)
}

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn set_aside_slow(mesh: &mut Mesh, context: &VoidContext) -> Option<Mesh> {
    let (parts, tri_slot) = connected_parts(mesh)?;
    let mut checker = reach::ReachChecker::new(context);
    let mut taken = vec![false; parts.len()];
    let mut any_taken = false;
    let mut remaining_needs_operand_clean = false;
    for (slot, part) in parts.iter().enumerate() {
        let harmed = operand_cleanup_harms(mesh, part);
        let small = harmed || part_has_mergeable_edge(mesh, part);
        if small && checker.misses_all(mesh, part) {
            taken[slot] = true;
            any_taken = true;
        } else if harmed {
            remaining_needs_operand_clean = true;
        }
    }
    if !any_taken {
        if remaining_needs_operand_clean {
            SourceHygiene::BooleanOperand.apply(mesh);
        }
        return None;
    }
    let mut aside_indices = Vec::new();
    let mut keep_indices = Vec::with_capacity(mesh.indices.len());
    for (tri_idx, tri) in mesh.indices.chunks_exact(3).enumerate() {
        if taken[tri_slot[tri_idx] as usize] {
            aside_indices.extend_from_slice(tri);
        } else {
            keep_indices.extend_from_slice(tri);
        }
    }
    let mut aside = shell(mesh, &aside_indices);
    *mesh = shell(mesh, &keep_indices);
    SourceHygiene::Watertight.apply(&mut aside);
    if remaining_needs_operand_clean && !mesh.is_empty() {
        SourceHygiene::BooleanOperand.apply(mesh);
    }
    (!aside.indices.is_empty()).then_some(aside)
}

/// Zero-allocation scan: true only when `mesh` has a triangle with a mergeable
/// short edge (`<= MERGEABLE_EDGE`) or height below `SNAP_GRID`.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn has_candidate_triangle(mesh: &Mesh) -> bool {
    let count = mesh.positions.len() / 3;
    if !mesh.indices.len().is_multiple_of(3) {
        return false;
    }
    let edge_sq = MERGEABLE_EDGE * MERGEABLE_EDGE;
    let snap_sq = SNAP_GRID * SNAP_GRID;
    for t in mesh.indices.chunks_exact(3) {
        if t[0] as usize >= count || t[1] as usize >= count || t[2] as usize >= count {
            return false;
        }
        let Some([a, b, c]) = corners_v3(mesh, t) else {
            return false;
        };
        let e0 = v3::dot(v3::sub(b, a), v3::sub(b, a));
        let e1 = v3::dot(v3::sub(c, b), v3::sub(c, b));
        let e2 = v3::dot(v3::sub(a, c), v3::sub(a, c));
        if e0.min(e1).min(e2) <= edge_sq {
            return true;
        }
        let max_sq = e0.max(e1).max(e2);
        if max_sq <= 0.0 {
            return true;
        }
        let n = v3::tri_normal(a, b, c);
        if v3::dot(n, n) <= snap_sq * max_sq {
            return true;
        }
    }
    false
}

/// Partition `mesh`'s triangles into vertex-connected components (sharing an
/// index or an exact zero-folded f32 position), in first-triangle order.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn connected_parts(mesh: &Mesh) -> Option<(Vec<Vec<u32>>, Vec<u32>)> {
    let count = mesh.vertex_count();
    if count == 0 || !mesh.indices.len().is_multiple_of(3) {
        return None;
    }
    for &i in &mesh.indices {
        if i as usize >= count {
            return None;
        }
    }
    let mut sets = vertex_sets(mesh);
    let mut slot_of = vec![u32::MAX; count];
    let mut parts: Vec<Vec<u32>> = Vec::new();
    let mut tri_slot = Vec::with_capacity(mesh.indices.len() / 3);
    for t in mesh.indices.chunks_exact(3) {
        let root = sets.find(t[0]) as usize;
        let slot = if slot_of[root] == u32::MAX {
            let idx = parts.len() as u32;
            slot_of[root] = idx;
            parts.push(Vec::new());
            idx
        } else {
            slot_of[root]
        };
        parts[slot as usize].extend_from_slice(t);
        tri_slot.push(slot);
    }
    Some((parts, tri_slot))
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn pos_key(mesh: &Mesh, i: u32) -> [u32; 3] {
    let p = i as usize * 3;
    [
        (if mesh.positions[p] == 0.0 { 0.0f32 } else { mesh.positions[p] }).to_bits(),
        (if mesh.positions[p + 1] == 0.0 { 0.0f32 } else { mesh.positions[p + 1] }).to_bits(),
        (if mesh.positions[p + 2] == 0.0 { 0.0f32 } else { mesh.positions[p + 2] }).to_bits(),
    ]
}

/// Connect triangles by exact positions, including across duplicated vertices.
/// Reuses the workspace's `FxHashMap<[u32; 3], u32>` with `-0.0` folded to `0.0`.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn vertex_sets(mesh: &Mesh) -> UnionFind {
    let count = mesh.vertex_count();
    let mut first_at: FxHashMap<[u32; 3], u32> = FxHashMap::default();
    let mut sets = UnionFind::new(count);
    for t in mesh.indices.chunks_exact(3) {
        for &i in t {
            sets.union(*first_at.entry(pos_key(mesh, i)).or_insert(i), i);
        }
        sets.union(t[0], t[1]);
        sets.union(t[0], t[2]);
    }
    sets
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn corners(mesh: &Mesh, t: &[u32]) -> Option<[Point3<f64>; 3]> {
    Some([
        mesh_point(mesh, t[0])?,
        mesh_point(mesh, t[1])?,
        mesh_point(mesh, t[2])?,
    ])
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn corners_v3(mesh: &Mesh, t: &[u32]) -> Option<[v3::V3; 3]> {
    let [a, b, c] = corners(mesh, t)?;
    Some([[a.x, a.y, a.z], [b.x, b.y, b.z], [c.x, c.y, c.z]])
}

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn part_has_mergeable_edge(mesh: &Mesh, part: &[u32]) -> bool {
    let limit_sq = MERGEABLE_EDGE * MERGEABLE_EDGE;
    for t in part.chunks_exact(3) {
        let Some([a, b, c]) = corners_v3(mesh, t) else {
            continue;
        };
        let e0 = v3::dot(v3::sub(b, a), v3::sub(b, a));
        let e1 = v3::dot(v3::sub(c, b), v3::sub(c, b));
        let e2 = v3::dot(v3::sub(a, c), v3::sub(a, c));
        if e0.min(e1).min(e2) <= limit_sq {
            return true;
        }
    }
    false
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn operand_sliver_area(a: v3::V3, b: v3::V3, c: v3::V3) -> Option<(f64, bool)> {
    let twice_area = v3::norm(v3::tri_normal(a, b, c));
    if !twice_area.is_finite() {
        return None;
    }
    let longest = v3::dist(a, b).max(v3::dist(b, c)).max(v3::dist(c, a));
    let dropped = longest.is_finite() && (longest <= 0.0 || twice_area < SNAP_GRID * longest);
    Some((twice_area, dropped))
}

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn operand_cleanup_harms(mesh: &Mesh, part: &[u32]) -> bool {
    let (mut total, mut dropped) = (0.0, 0.0);
    let mut any_dropped = false;
    for t in part.chunks_exact(3) {
        let Some([a, b, c]) = corners_v3(mesh, t) else {
            continue;
        };
        let Some((twice_area, is_dropped)) = operand_sliver_area(a, b, c) else {
            continue;
        };
        total += twice_area;
        if is_dropped {
            dropped += twice_area;
            any_dropped = true;
        }
    }
    if !any_dropped {
        return false;
    }
    (total > 0.0 && dropped > ERASED_AREA * total) || cleanup_breaks_closure(mesh, part)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn weld_vertex(mesh: &Mesh, idx: u32, first_at: &mut FxHashMap<[u32; 3], u32>) -> u32 {
    let next = first_at.len() as u32;
    *first_at.entry(pos_key(mesh, idx)).or_insert(next)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn toggle_edge(edges: &mut FxHashMap<(u32, u32), i32>, u: u32, w: u32, mask: i32) {
    if u != w {
        let key = if u < w { (u, w) } else { (w, u) };
        *edges.entry(key).or_insert(0) ^= mask;
    }
}

/// True when dropping `BooleanOperand` slivers opens a previously even-used
/// welded edge, breaking closure or a paired seam that `Watertight` restores.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn cleanup_breaks_closure(mesh: &Mesh, part: &[u32]) -> bool {
    let mut first_at: FxHashMap<[u32; 3], u32> = FxHashMap::default();
    // Reuses the workspace's `FxHashMap<(u32, u32), i32>` (exact_boundary/open_edges).
    let mut edges: FxHashMap<(u32, u32), i32> = FxHashMap::default();
    for t in part.chunks_exact(3) {
        let Some([a, b, c]) = corners_v3(mesh, t) else {
            continue;
        };
        let is_dropped = operand_sliver_area(a, b, c).is_none_or(|(_, dropped)| dropped);
        let v0 = weld_vertex(mesh, t[0], &mut first_at);
        let v1 = weld_vertex(mesh, t[1], &mut first_at);
        let v2 = weld_vertex(mesh, t[2], &mut first_at);
        // Bit 0: parity before cleanup; bit 1: parity of kept faces.
        let mask = if is_dropped { 1 } else { 3 };
        toggle_edge(&mut edges, v0, v1, mask);
        toggle_edge(&mut edges, v1, v2, mask);
        toggle_edge(&mut edges, v2, v0, mask);
    }
    for &bits in edges.values() {
        if bits == 2 {
            return true;
        }
    }
    false
}

#[cfg(test)]
#[path = "small_parts_tests.rs"]
mod tests;
