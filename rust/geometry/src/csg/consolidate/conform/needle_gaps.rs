// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Put back a dropped needle where dropping it left a gap.
//!
//! `emit_region` drops a needle whose short edge lies on a ring, because the two
//! rim vertices there are near-duplicates and the neighbours close the seam
//! without it. That holds only while no neighbour keeps the short edge. On a long
//! steel member the edge can be a real piece of a cut's rim, 0.45 mm long: the cut
//! face keeps both of its ends, and dropping the needle leaves a gap as long as
//! the member.
//!
//! No width tells the two apart (see `tri_is_needle`), but the finished mesh does:
//! the gap is there when each edge of the needle is open, and three open edges in
//! a ring have one triangle that closes them. That triangle comes from the cut
//! face's own triangulation, so it covers no opening.
//!
//! Corners are compared as they are stored, bit for bit, so a needle goes back only
//! where all three of its edges are paired in this mesh. The mesh is scaled to metres
//! later, which rounds every corner again: two that differ now can then be one, and
//! two faces that were apart can meet. So the edges must be paired after that too.
//!
//! Two later cleanups drop triangles again, in metres: the source cleanup those lower
//! than its 15.3 um grid (`Mesh::clean_degenerate_watertight`), and an element's last
//! cleanup (`Mesh::drop_degenerate_triangles_unless_closed`) those 100,000 times as
//! long as their shortest edge whose edges are not paired `(1, 1)`. So needles below
//! twice the source grid (`Mesh::is_below_the_grid`) stay out, and neighbour triangles
//! a cleanup may drop (`Mesh::a_cleanup_may_drop`) do not count as staying. Restored
//! triangles are recorded in `Mesh::restored_needles` so a later merge with a duplicate
//! original face or a placement that opens an edge drops only the restored copy.
//!
//! Not covered: a needle that never went through a region (`emit_triangle` drops
//! it: one alone on its plane, which is what removes the #1007 flap, or any on a
//! plane whose 2D union came back empty), one a later cleanup may drop, a
//! neighbour that splits one of the long edges or keeps a corner on a plane it is
//! farther from than rounding explains (see `corners`), and rim vertices the ring weld
//! already merged.

use crate::csg::consolidate::supported_cells;
use crate::mesh::Mesh;
use crate::mesh_check::{bits_zero_folded, Degenerate, EdgeLedger, Key3, VertexKey};
use crate::router::processing::scale_positions;
use nalgebra::{Point3, Vector3};
use rustc_hash::FxHashSet;

/// A dropped triangle and the normal of its face.
pub(in crate::csg::consolidate) type Needle = ([Point3<f64>; 3], Vector3<f64>);

/// How many needles all rounds together may look at. A chain with a loose end loses
/// one needle per round; past this the mesh stays as it is.
const MAX_LOOKS: usize = 1 << 18;

/// How often the needles that fit before the scaling and those that fit after it may
/// differ before the mesh stays as it is.
const MAX_ROUNDS: usize = 8;

/// Append the needles of `dropped` whose every edge is then used exactly once each
/// way, by `output` or by another needle that goes back, both as the mesh is and once
/// it is scaled to metres. Every other needle stays out. One unit is `metres` long.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(in crate::csg::consolidate) fn close_needle_gaps(output: &mut Mesh, dropped: &[Needle], metres: f64) {
    let mut loose = Mesh::new();
    for (v, normal) in dropped {
        supported_cells::append(&mut loose, v, normal);
    }
    let loose_scaled = scaled(&loose, metres);
    let loose_in_metres = loose_scaled.as_ref().unwrap_or(&loose);
    let mut needles: Vec<usize> =
        (0..dropped.len()).filter(|&n| !loose_in_metres.is_below_the_grid(triangle(n))).collect();
    if needles.is_empty() {
        return;
    }
    let output_scaled = scaled(output, metres);
    let in_metres = output_scaled.as_ref().unwrap_or(output);
    for _ in 0..MAX_ROUNDS {
        needles = fitting(output, &loose, in_metres, needles);
        let before = needles.len();
        if before > 0 && output_scaled.is_some() {
            needles = fitting(in_metres, loose_in_metres, in_metres, needles);
        }
        if needles.len() == before {
            if !needles.is_empty() {
                let first = (output.indices.len() / 3) as u32;
                for (v, normal) in needles.iter().map(|&n| &dropped[n]) {
                    supported_cells::append(output, v, normal);
                }
                output.plane_tags = None; // one per triangle
                let end = (output.indices.len() / 3) as u32;
                output.restored_needles.extend(first..end);
            }
            return;
        }
    }
}

/// `mesh` as [`scale_positions`] will leave it, or `None` where that changes nothing.
fn scaled(mesh: &Mesh, metres: f64) -> Option<Mesh> {
    (metres != 1.0).then(|| {
        let mut mesh = mesh.clone();
        scale_positions(&mut mesh, metres);
        mesh
    })
}

/// The corners of needle `n` in the mesh that holds all of them.
fn triangle(n: usize) -> [u32; 3] {
    [0, 1, 2].map(|corner| (n * 3 + corner) as u32)
}

/// Those of `needles`, triangles of `loose`, that fit into `mesh` together.
/// `in_metres` is `mesh` in metres.
fn fitting(mesh: &Mesh, loose: &Mesh, in_metres: &Mesh, needles: Vec<usize>) -> Vec<usize> {
    // Two consolidations of one input can drop the same needle: take it once.
    let mut seen = FxHashSet::default();
    let mut needles: Vec<([Key3; 3], usize)> = needles
        .into_iter()
        .filter_map(|n| {
            let [a, b, c] = corners(loose, triangle(n));
            let ids = if a < b && a < c { [a, b, c] } else if b < c { [b, c, a] } else { [c, a, b] };
            (a != b && b != c && c != a && seen.insert(ids)).then_some((ids, n))
        })
        .collect();
    let known: FxHashSet<Key3> = needles.iter().flat_map(|(ids, _)| *ids).collect();
    let empty = || EdgeLedger::build_raw(&[], &[], VertexKey::Index, Degenerate::SkipTriangle);
    let mut around = empty();
    // Edges and triangles, corners sorted, that no needle may share.
    let (mut unsure, mut copies) = (FxHashSet::default(), FxHashSet::default());
    for t in mesh.indices.chunks_exact(3).map(|t| [t[0], t[1], t[2]]) {
        let ids = corners(mesh, t);
        if ids.iter().filter(|id| known.contains(*id)).count() < 2 {
            continue;
        }
        // A later cleanup may drop this one or keep it. An edge of it is wrong with
        // a needle in one of the two cases.
        let stays = !in_metres.a_cleanup_may_drop(t);
        for (a, b) in sides(&ids) {
            if !stays {
                unsure.insert([a.min(b), a.max(b)]);
            } else if a != b {
                around.record_edge(a, b);
            }
        }
        copies.insert(sorted(ids));
    }
    // A needle beside its own copy would only make a sheet without thickness.
    needles.retain(|(ids, _)| {
        !copies.contains(&sorted(*ids)) && !sides(ids).iter().any(|&(a, b)| unsure.contains(&[a.min(b), a.max(b)]))
    });

    let mut looks = 0;
    // First without the needles that would leave an edge open, so none of them
    // stands in the way of a good one; then without any that crowds an edge.
    // Each round drops all it finds at once, so which one comes first in `dropped`
    // does not decide which one stays.
    let rules: [fn((u32, u32)) -> bool; 2] = [|(_, back)| back > 0, |uses| uses == (1, 1)];
    for fits in rules {
        loop {
            let before = needles.len();
            looks += before;
            if looks > MAX_LOOKS {
                return Vec::new();
            }
            let mut own = empty();
            for (a, b) in needles.iter().flat_map(|(ids, _)| sides(ids)) {
                own.record_edge(a, b);
            }
            needles.retain(|(ids, _)| {
                sides(ids).iter().all(|&(a, b)| {
                    let (mesh, needle) = (around.directed_uses(a, b), own.directed_uses(a, b));
                    fits((mesh.0 + needle.0, mesh.1 + needle.1))
                })
            });
            if needles.len() == before {
                break;
            }
        }
    }
    // Needles that only close each other are a loose sheet, not a gap in the mesh.
    // One that goes back is part of the mesh around the next.
    let mut fit = Vec::new();
    loop {
        let before = needles.len();
        looks += before;
        if looks > MAX_LOOKS {
            return Vec::new();
        }
        needles.retain(|&(ids, n)| {
            let joined = sides(&ids).iter().any(|&(a, b)| around.directed_uses(b, a).0 > 0);
            if joined {
                for (a, b) in sides(&ids) {
                    around.record_edge(a, b);
                }
                fit.push(n);
            }
            !joined
        });
        if needles.len() == before {
            return fit;
        }
    }
}

/// Where triangle `t` of `mesh` has its corners, bit for bit.
fn corners(mesh: &Mesh, t: [u32; 3]) -> [Key3; 3] {
    t.map(|i| {
        let at = i as usize * 3;
        bits_zero_folded([mesh.positions[at], mesh.positions[at + 1], mesh.positions[at + 2]])
    })
}

/// The directed edges of a triangle.
fn sides(&[a, b, c]: &[Key3; 3]) -> [(Key3, Key3); 3] {
    [(a, b), (b, c), (c, a)]
}

/// The corners in one order for every winding.
fn sorted(mut ids: [Key3; 3]) -> [Key3; 3] {
    ids.sort_unstable();
    ids
}

#[cfg(test)]
#[path = "needle_gaps_tests.rs"]
mod tests;
