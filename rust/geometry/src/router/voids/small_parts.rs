// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Small parts of a voided host that no opening reaches (#14427).
//!
//! A cut host gets operand cleanup on the kernel's 1/65536 m grid, and the
//! exact route merges its vertices in 100 µm cells. Both can erase or coarsen
//! an authored part whose edges are shorter than that, for the sake of a cut
//! that never comes near it. [`clean_host`] therefore leaves a part alone when
//! operand cleanup would erase it, and [`set_aside`] takes the unreached small
//! parts out before the cut. They get what an element without openings gets:
//! source cleanup before placement, and corners settled after each rounding.
//! The caller puts them back behind the cut host.
//!
//! A part is a set of triangles connected through shared vertex positions. A
//! host with no such part keeps its buffers, and so its cut, bit for bit.

use super::aligned_bodies::shell;
use super::geom::{mesh_point, point_inside_mesh_agreed};
use super::malformed_opening_repair::opening_obb_if_malformed;
use super::strategy::triangle_intersects_inset_box;
use super::{CutterKind, VoidContext};
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::math::v3;
use crate::union_find::UnionFind;
use crate::{Mesh, Point3};
use rustc_hash::FxHashMap;

/// The longest edge whose two ends can share a 100 µm vertex cell (√3 cells).
const MERGEABLE_EDGE: f64 = 1.75e-4;
/// Operand cleanup erases a part when it drops more than this share of its
/// area. Rounding slivers on an ordinary body stay orders of magnitude below.
const ERASED_AREA: f64 = 1.0e-3;

/// Operand cleanup for a host about to be cut. The parts it would erase get
/// source cleanup instead, here in the object frame: placed far out, f32
/// flattens faces that are whole as authored. [`set_aside`] decides on those
/// parts once the openings are known.
/// Only for a host without boolean items (`SourceHygiene::apply_by_origin`).
#[inline(never)]
pub(crate) fn clean_host(mesh: &mut Mesh) {
    let kept = if mesh.needs_degenerate_cleanup() {
        take_parts(mesh, &operand_cleanup_erases)
    } else {
        Vec::new()
    };
    mesh.clean_degenerate_exact_indexed();
    for part in kept {
        let source = shell(mesh, &part);
        let mut cleaned = source.clone();
        cleaned.clean_source_surface(&[]);
        if (&cleaned.positions, &cleaned.indices) == (&source.positions, &source.indices) {
            mesh.indices.extend(part);
        } else {
            mesh.merge(&cleaned);
        }
    }
}

/// Take the small parts no opening reaches out of `mesh`, their corners
/// settled after placement. A reached part that [`clean_host`] kept gets its operand cleanup
/// here instead, and stays to be cut.
#[inline(never)]
pub(crate) fn set_aside(mesh: &mut Mesh, context: &VoidContext) -> Option<Mesh> {
    if !mesh
        .indices
        .chunks_exact(3)
        .any(|t| has_mergeable_edge(mesh, t))
        && !mesh.needs_degenerate_cleanup()
    {
        return None;
    }
    set_aside_slow(mesh, context)
}

#[cold]
#[inline(never)]
fn set_aside_slow(mesh: &mut Mesh, context: &VoidContext) -> Option<Mesh> {
    let wanted = |mesh: &Mesh, part: &[u32]| {
        (part.chunks_exact(3).any(|t| has_mergeable_edge(mesh, t))
            || operand_cleanup_erases(mesh, part))
            && !context
                .openings
                .iter()
                .chain(&context.merged_openings)
                .any(|o| reaches(o, mesh, part))
    };
    let unreached = take_parts(mesh, &wanted);
    let mut aside = Mesh::new();
    for part in &unreached {
        // One at a time: whether a needle is sealed is judged on its own part.
        let mut part = shell(mesh, part);
        part.settle_corners(); // the host is placed already
        if aside.is_empty() {
            aside = part;
        } else {
            aside.merge(&part);
        }
    }
    for mut part in take_parts(mesh, &operand_cleanup_erases) {
        std::mem::swap(&mut mesh.indices, &mut part);
        mesh.clean_degenerate_exact_indexed();
        std::mem::swap(&mut mesh.indices, &mut part);
        mesh.indices.extend(part);
    }
    if !unreached.is_empty() {
        // Drop their vertices too: the cut reads the host's bounds from them.
        *mesh = shell(mesh, &mesh.indices);
    }
    (!aside.indices.is_empty()).then_some(aside)
}

/// Settle the corners of the parts put back into `mesh` from index `from` on:
/// placing the finished cut rounded them once more.
#[cold]
#[inline(never)]
pub(crate) fn settle_aside(mesh: &mut Mesh, from: usize) {
    let aside = mesh.indices.split_off(from.min(mesh.indices.len()));
    let mut indices = std::mem::replace(&mut mesh.indices, aside);
    mesh.settle_corners();
    indices.append(&mut mesh.indices);
    mesh.indices = indices;
}

/// Remove the parts `wanted` selects and return their indices, by first
/// triangle. The other triangles keep their order. A mesh with malformed
/// indices has no parts.
#[cold]
#[inline(never)]
fn take_parts(mesh: &mut Mesh, wanted: &dyn Fn(&Mesh, &[u32]) -> bool) -> Vec<Vec<u32>> {
    let count = mesh.positions.len() / 3;
    if !mesh.indices.len().is_multiple_of(3) || mesh.indices.iter().any(|&i| i as usize >= count) {
        return Vec::new();
    }
    // Reuse the workspace's existing `FxHashMap<[u32; 3], u32>` with signed-zero
    // folded bit keys (matching `VertexKey::BitsZeroFolded`).
    let mut first_at: FxHashMap<[u32; 3], u32> = FxHashMap::default();
    let mut sets = UnionFind::new(count);
    for t in mesh.indices.chunks_exact(3) {
        for &i in t {
            let p = i as usize * 3;
            let key = [
                (if mesh.positions[p] == 0.0 { 0.0f32 } else { mesh.positions[p] }).to_bits(),
                (if mesh.positions[p + 1] == 0.0 { 0.0f32 } else { mesh.positions[p + 1] }).to_bits(),
                (if mesh.positions[p + 2] == 0.0 { 0.0f32 } else { mesh.positions[p + 2] }).to_bits(),
            ];
            sets.union(*first_at.entry(key).or_insert(i), i);
        }
        sets.union(t[0], t[1]);
        sets.union(t[0], t[2]);
    }
    let mut slot_of = vec![u32::MAX; count];
    let mut parts: Vec<Vec<u32>> = Vec::new();
    for t in mesh.indices.chunks_exact(3) {
        let root = sets.find(t[0]) as usize;
        let slot = if slot_of[root] == u32::MAX {
            let idx = parts.len();
            slot_of[root] = idx as u32;
            parts.push(Vec::new());
            idx
        } else {
            slot_of[root] as usize
        };
        parts[slot].extend_from_slice(t);
    }
    let taken: Vec<bool> = parts.iter().map(|part| wanted(mesh, part)).collect();
    if !taken.contains(&true) {
        return Vec::new();
    }
    let mut rest = Vec::with_capacity(mesh.indices.len());
    for t in mesh.indices.chunks_exact(3) {
        if !taken[slot_of[sets.find(t[0]) as usize] as usize] {
            rest.extend_from_slice(t);
        }
    }
    mesh.indices = rest;
    let mut out = Vec::new();
    for (part, is_taken) in parts.into_iter().zip(taken) {
        if is_taken {
            out.push(part);
        }
    }
    out
}

fn corners(mesh: &Mesh, t: &[u32]) -> Option<[Point3<f64>; 3]> {
    Some([
        mesh_point(mesh, t[0])?,
        mesh_point(mesh, t[1])?,
        mesh_point(mesh, t[2])?,
    ])
}

fn has_mergeable_edge(mesh: &Mesh, t: &[u32]) -> bool {
    corners(mesh, t).is_some_and(|[a, b, c]| {
        [(a, b), (b, c), (c, a)]
            .iter()
            .any(|(p, q)| (p - q).norm_squared() <= MERGEABLE_EDGE * MERGEABLE_EDGE)
    })
}

#[cold]
#[inline(never)]
fn operand_cleanup_erases(mesh: &Mesh, part: &[u32]) -> bool {
    let (mut total, mut dropped) = (0.0, 0.0);
    for t in part.chunks_exact(3) {
        let Some([a, b, c]) = corners(mesh, t) else { continue };
        let (a, b, c): (v3::V3, v3::V3, v3::V3) = (a.into(), b.into(), c.into());
        let twice_area = v3::norm(v3::tri_normal(a, b, c));
        total += twice_area;
        if twice_area < SNAP_GRID * v3::dist(a, b).max(v3::dist(b, c)).max(v3::dist(c, a)) {
            dropped += twice_area;
        }
    }
    dropped > ERASED_AREA * total
}

/// The part's inset/expanded AABB about `origin`: a cutter mesh is stored about
/// its own origin.
#[cold]
#[inline(never)]
fn part_box(mesh: &Mesh, part: &[u32], origin: [f64; 3]) -> (Point3<f64>, Point3<f64>) {
    let shift = [
        mesh.origin[0] - origin[0],
        mesh.origin[1] - origin[1],
        mesh.origin[2] - origin[2],
    ];
    let mut lo = [f64::INFINITY; 3];
    let mut hi = [f64::NEG_INFINITY; 3];
    for &i in part {
        if let Some(p) = mesh_point(mesh, i) {
            for k in 0..3 {
                let c = p[k] + shift[k];
                lo[k] = lo[k].min(c);
                hi[k] = hi[k].max(c);
            }
        }
    }
    for k in 0..3 {
        let step = if hi[k] - lo[k] > 2.0 * SNAP_GRID {
            SNAP_GRID
        } else {
            -SNAP_GRID
        };
        lo[k] += step;
        hi[k] -= step;
    }
    (Point3::from(lo), Point3::from(hi))
}

/// Whether `opening`, as authored, reaches into `part`. Contact with a side
/// of the opening does not count, unless the part is flat and lies in that
/// plane: a surface on the face an opening starts from goes with it.
/// Undecided cases count as reached and take the ordinary cut.
#[cold]
#[inline(never)]
fn reaches(opening: &CutterKind, mesh: &Mesh, part: &[u32]) -> bool {
    let cutter = opening.cutter();
    let (lo, hi) = part_box(mesh, part, [0.0; 3]);
    let (min, max) = cutter.world_bounds();
    // A NaN bound separates nothing, so it counts as reached.
    if (0..3).any(|k| hi[k] <= min[k] || lo[k] >= max[k]) {
        return false;
    }
    let Some(solid) = cutter
        .mesh()
        .filter(|m| opening_obb_if_malformed(m).is_none())
    else {
        return true;
    };
    let (lo, hi) = part_box(mesh, part, solid.origin);
    let mid = Point3::from((lo.coords + hi.coords) * 0.5);
    solid.indices.chunks_exact(3).any(|t| {
        corners(solid, t).is_none_or(|points| triangle_intersects_inset_box(points, lo, hi))
    }) || point_inside_mesh_agreed(solid, mid) != Some(false)
}

#[cfg(test)]
#[path = "small_parts_tests.rs"]
mod tests;
